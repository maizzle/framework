import postcss from 'postcss'
import safeParser from 'postcss-safe-parser'
import valueParser from 'postcss-value-parser'
import { walk, serialize, parse } from '../utils/ast/index.ts'
import { isAbsoluteUrl, isTemplateExpression, defaultTags, processSrcset } from '../utils/url.ts'
import type { ChildNode, Comment, Element } from 'domhandler'

/**
 * Options for the `base` transformer.
 */
export interface BaseUrlOptions {
  /** Base URL to prepend to relative links. */
  url?: string
  /**
   * Tag/attribute scope for prepending. Omit to use the built-in defaults
   * (`a[href]`, `img[src]`, `link[href]`, etc.).
   *
   * - Array of tag names — restrict the built-in defaults to these tags.
   * - Object — explicit per-tag attribute map. Each attribute value is
   *   `true` (use the base url) or a string (use that string as the url
   *   for this attribute only).
   *
   * VML is always rewritten, since Outlook images depend on it. Use the
   * object format to give it a different url, or `no-base-url` to skip.
   */
  tags?: string[] | Record<string, Record<string, string | boolean>>
  /**
   * Custom attributes to rewrite globally, regardless of tag. Each key
   * is the attribute name; the value is the URL to prepend.
   */
  attributes?: Record<string, string>
  /**
   * Rewrite `url()` references inside `<style>` tag contents.
   *
   * @default true
   */
  styleTag?: boolean
  /**
   * Rewrite `url()` references inside inline `style` attributes.
   *
   * @default true
   */
  inlineCss?: boolean
}

const sourceAttributes = ['src', 'href', 'srcset', 'poster', 'background', 'data']

/**
 * VML elements that load an image from `src`. Outlook needs these, so
 * they are rewritten even if the `tags` option doesn't list them.
 */
const vmlImageTags = ['v:image', 'v:fill', 'v:imagedata']

/**
 * Quoted attributes in a serialized tag. Values are matched whole, with
 * their names, so that nothing inside of them is ever rewritten.
 */
const attributeRegex = /(?<![^\s"'<>/=])([^\s"'<>/=]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/g

/**
 * Elements with this attribute keep their URLs as authored. It is
 * removed from the output, even when no base URL is configured.
 */
const ignoreAttribute = 'no-base-url'
const ignoreAttributeRegex = /"[^"]*"|'[^']*'|(?<!\s)\s+no-base-url(?:=(?:"[^"]*"|'[^']*'|[^\s/>]*))?(?=[\s/>]|$)/gi

function isSkippedUrl(value: string): boolean {
  return isAbsoluteUrl(value) || isTemplateExpression(value)
}

/**
 * Find where a serialized tag ends, or -1 if it never does. Any `>` that
 * is inside a quoted value or an ERB tag does not end it. As in HTML,
 * a quote only opens a value when it comes right after the `=`.
 *
 * An ERB tag that is never closed is text. The position of the last `%>`
 * is passed in, so that they're not searched for over and over again.
 */
function findTagEnd(html: string, position: number, lastErbEnd: number): number {
  const tokens = /<%|>|=\s*["']|["']/g
  tokens.lastIndex = position

  let quote = ''
  let match: RegExpExecArray | null

  while ((match = tokens.exec(html))) {
    const token = match[0]

    if (token === '<%') {
      if (tokens.lastIndex <= lastErbEnd) {
        tokens.lastIndex = html.indexOf('%>', tokens.lastIndex) + 2
      }
    } else if (quote) {
      if (token.endsWith(quote)) quote = ''
    } else if (token === '>') {
      return tokens.lastIndex
    } else if (token.length > 1) {
      quote = token.slice(-1)
    }
  }

  return -1
}

/**
 * Replace the opening tags in serialized HTML, in a single forward pass.
 * It stops at a tag that never ends, since there is no way to know
 * what comes after it, and trying again from there is slow.
 */
function replaceOpeningTags(html: string, replacer: (tag: string, tagName: string) => string): string {
  const tagStart = /<([a-z][^\s"'<>/]*)/gi
  const lastErbEnd = html.lastIndexOf('%>')
  let result = ''
  let position = 0
  let match: RegExpExecArray | null

  while ((match = tagStart.exec(html))) {
    const end = findTagEnd(html, tagStart.lastIndex, lastErbEnd)
    if (end === -1) break

    result += html.slice(position, match.index) + replacer(html.slice(match.index, end), match[1]!.toLowerCase())
    position = tagStart.lastIndex = end
  }

  return result + html.slice(position)
}

/**
 * Remove the ignore attribute from a serialized tag, but leave quoted
 * values that only mention it alone. Returns the same string when
 * the tag doesn't have it, so this also works as a check.
 */
function stripIgnoreAttribute(tag: string): string {
  if (!tag.toLowerCase().includes(ignoreAttribute)) return tag
  return tag.replace(ignoreAttributeRegex, match => /^["']/.test(match) ? match : '')
}

/**
 * Convert the shared `defaultTags` (tag → string[]) into the richer format
 * the transformer needs (tag → Record<attr, true>).
 */
const defaultTagConfig: Record<string, Record<string, string | boolean>> = Object.fromEntries(
  Object.entries(defaultTags).map(([tag, attrs]) => [
    tag,
    Object.fromEntries(attrs.map(attr => [attr, true])),
  ]),
)

const postcssBaseUrl: postcss.PluginCreator<{ url: string }> = (opts) => {
  const rewriteDecl = (decl: postcss.Declaration) => {
    if (!decl.value.includes('url(')) return

    const parsed = valueParser(decl.value)
    let changed = false

    parsed.walk(node => {
      if (node.type !== 'function' || node.value !== 'url') return

      const urlNode = node.nodes[0]
      if (!urlNode) return

      if (isSkippedUrl(urlNode.value)) return

      urlNode.value = opts!.url + urlNode.value
      changed = true
    })

    if (changed) {
      decl.value = parsed.toString()
    }
  }

  return {
    postcssPlugin: 'postcss-base-url',
    /**
     * Walk declarations once, in `OnceExit`, rather than via the visitor
     * `Declaration` hook. The visitor re-runs on nodes it mutates, and a
     * relative base (e.g. `/images/`) never makes the URL absolute — so the
     * guard `isAbsoluteUrl` stays false and it re-prepends the base forever
     * (`/images//images/…`), hanging the build. A single manual pass rewrites
     * each declaration exactly once.
     */
    OnceExit(root) {
      root.walkDecls(rewriteDecl)
    },
  }
}
postcssBaseUrl.postcss = true

function processCss(css: string, url: string): string {
  const { css: result } = postcss([postcssBaseUrl({ url })]).process(css, { parser: safeParser, from: undefined })
  return result
}

function processInlineStyle(style: string, url: string): string {
  const { css } = postcss([postcssBaseUrl({ url })]).process(`a{${style}}`, { parser: safeParser, from: undefined })
  return css.slice(css.indexOf('{') + 1, css.lastIndexOf('}')).trim()
}

function resolveOptions(input: string | BaseUrlOptions | undefined | null | false): BaseUrlOptions | undefined {
  if (!input) return undefined
  if (typeof input === 'string') {
    return { url: input, styleTag: true, inlineCss: true }
  }
  if (typeof input === 'object' && 'url' in input) {
    return {
      url: input.url ?? '',
      tags: input.tags,
      attributes: input.attributes,
      styleTag: input.styleTag ?? true,
      inlineCss: input.inlineCss ?? true,
    }
  }
  return undefined
}

/**
 * Look up a tag or attribute name in an object. Names come from markup, so
 * they can match something all objects inherit, such as `constructor`.
 */
function getOwn<T>(object: Record<string, T> | undefined, name: string): T | undefined {
  return object && Object.hasOwn(object, name) ? object[name] : undefined
}

function getTagConfig(
  tagName: string,
  options: BaseUrlOptions
): Record<string, string | boolean> | undefined {
  const { tags } = options

  if (vmlImageTags.includes(tagName)) {
    return { src: true, ...(Array.isArray(tags) ? undefined : tags?.[tagName]) }
  }

  if (tags === undefined) {
    return defaultTagConfig[tagName]
  }

  if (Array.isArray(tags)) {
    if (!tags.includes(tagName)) return undefined
    return defaultTagConfig[tagName]
  }

  if (typeof tags === 'object') {
    return tags[tagName]
  }

  return undefined
}

/**
 * The base URL for an attribute in an MSO comment, or undefined if it must
 * not be rewritten. Without the `tags` option every tag is allowed, as
 * MSO markup uses attributes that are not in the default tags. VML
 * doesn't have to be listed in `tags`, but can be configured there.
 */
function getMsoAttributeUrl(tagName: string, attr: string, { url, tags }: BaseUrlOptions): string | undefined {
  const attrConfig = Array.isArray(tags) ? undefined : getOwn(getOwn(tags, tagName), attr)

  if (attrConfig !== undefined) {
    return attrConfig === true ? url : attrConfig || undefined
  }

  const isAllowed = tags === undefined
    || tagName.startsWith('v:')
    || (Array.isArray(tags) && tags.includes(tagName))

  return isAllowed && sourceAttributes.includes(attr) ? url : undefined
}

/**
 * Prepend a base URL to relative `src`/`href`/etc. references throughout
 * the document, including inside `<style>` blocks, inline `style`
 * attributes, MSO conditional comments, and VML tags.
 *
 * @param html    HTML string to transform.
 * @param options Either a base URL string, or a {@link BaseUrlOptions} object
 *                for finer control.
 * @returns       The transformed HTML string.
 *
 * @example
 * import { base } from '@maizzle/framework'
 *
 * // Just a URL — applied with the built-in tag/attribute defaults.
 * const out = base('<img src="/a.png">', 'https://cdn.example.com/')
 *
 * // Restrict to specific tags, opt out of style rewriting:
 * const limited = base(html, {
 *   url: 'https://cdn.example.com/',
 *   tags: ['img'],
 *   styleTag: false,
 *   inlineCss: false,
 * })
 */
export function base(html: string, options: string | BaseUrlOptions): string {
  return serialize(baseDom(parse(html), options))
}

/**
 * DOM-form of {@link base} used by the internal transformer pipeline.
 * Takes a parsed DOM, returns a parsed DOM — avoids redundant
 * serialize/parse round-trips when chained with other transformers.
 */
export function baseDom(dom: ChildNode[], options: string | BaseUrlOptions | undefined | null | false): ChildNode[] {
  const resolved = resolveOptions(options)
  if (!resolved || !resolved.url) return removeIgnoreAttribute(dom)

  const { url: baseUrl, styleTag = true, inlineCss = true, attributes = {} } = resolved

  walk(dom, (node) => {
    if (node.type === 'comment') {
      rewriteComment(node as Comment, resolved)
      return
    }

    const el = node as Element
    if (!el.name || ignoreAttribute in el.attribs) return

    // Process <style> tag content with PostCSS
    if (el.name === 'style' && styleTag && el.children) {
      for (const child of el.children) {
        if (child.type === 'text') {
          const textNode = child as unknown as { data: string }
          const processed = processCss(textNode.data, baseUrl)
          if (processed !== textNode.data) {
            textNode.data = processed
          }
        }
      }
      return
    }

    // Rewrite url() in an inline style attribute. Controlled by `inlineCss`
    // only — NOT the `tags` filter, which restricts source-attribute rewriting
    // (src/href/…). A `tags: ['img']` config must still rewrite the background
    // image on a `<td style="…url(bg.jpg)…">`, matching how <style> tags work.
    if (inlineCss && el.attribs.style?.includes('url(')) {
      const newStyle = processInlineStyle(el.attribs.style, baseUrl)
      if (newStyle !== el.attribs.style) {
        el.attribs.style = newStyle
      }
    }

    // Process tag-specific source attributes (respects tags filter)
    const tagConfig = getTagConfig(el.name, resolved)

    if (tagConfig || resolved.tags === undefined) {
      for (const [attr, value] of Object.entries(el.attribs)) {
        if (!value || attr === 'style' || (attr !== 'srcset' && isTemplateExpression(value))) continue

        const attrConfig = getOwn(tagConfig, attr)
        if (!attrConfig) continue

        // VML that already has the base URL is left alone, same as in comments
        if (attr !== 'srcset' && vmlImageTags.includes(el.name) && isUnderBase(value, attrConfig === true ? baseUrl : attrConfig)) continue

        if (attr === 'srcset' && (attrConfig === true || typeof attrConfig === 'string')) {
          const newSrcset = processSrcset(value, typeof attrConfig === 'string' ? attrConfig : baseUrl)
          if (newSrcset !== value) {
            el.attribs.srcset = newSrcset
          }
        } else if (attrConfig === true && !isAbsoluteUrl(value)) {
          el.attribs[attr] = baseUrl + value
        } else if (typeof attrConfig === 'string' && !isAbsoluteUrl(value)) {
          el.attribs[attr] = attrConfig + value
        }
      }
    }

    // Process custom attributes (not affected by tags filter)
    for (const [attr, url] of Object.entries(attributes)) {
      if (el.attribs[attr] && !isSkippedUrl(el.attribs[attr])) {
        el.attribs[attr] = url + el.attribs[attr]
      }
    }
  })

  return removeIgnoreAttribute(dom)
}

/**
 * Drop the ignore attribute from elements and from tags inside
 * comments, like the ones in MSO conditionals.
 */
function removeIgnoreAttribute(dom: ChildNode[]): ChildNode[] {
  walk(dom, (node) => {
    if (node.type === 'comment') {
      const comment = node as Comment
      if (comment.data.includes(ignoreAttribute)) {
        comment.data = replaceOpeningTags(comment.data, stripIgnoreAttribute)
      }
      return
    }

    const el = node as Element
    if (el.attribs && ignoreAttribute in el.attribs) {
      delete el.attribs[ignoreAttribute]
    }
  })

  return dom
}

/**
 * True when `value` already sits under `url`, so an authored `/images/a.png`
 * is not prefixed with a base of `/images`. That must not include paths
 * like `/images2/…`, so the match has to end at a path boundary.
 */
function isUnderBase(value: string, url: string): boolean {
  return value === url || value.startsWith(url.endsWith('/') ? url : `${url}/`)
}

/**
 * Rewrite the markup in an MSO conditional comment, VML included. This is
 * the only place that needs string matching. Content of comments like
 * `<!--[if !mso]><!-->` is already in the DOM as regular elements.
 *
 * In any other comment, only the `src` of VML images is rewritten. This
 * includes conditionals written loosely, such as `<!-- [if mso]>`.
 */
function rewriteComment(comment: Comment, options: BaseUrlOptions): void {
  const isMso = /^\[if [^\]]+\]>/.test(comment.data)
  if (!isMso && !/<v:(?:image|fill)/i.test(comment.data)) return

  comment.data = replaceOpeningTags(comment.data, (tag, tagName) => {
    if (!isMso && !vmlImageTags.includes(tagName)) return tag
    if (stripIgnoreAttribute(tag) !== tag) return tag

    return tag.replace(attributeRegex, (match, attr, equals, doubleQuoted, singleQuoted, offset) => {
      const name = attr.toLowerCase()
      if (!isMso && name !== 'src') return match

      // Not an attribute but a string in template code, like `<%= "src='" + url + "'" %>`
      if (singleQuoted !== undefined && /["']/.test(tag[offset - 1]!)) return match

      const value: string = doubleQuoted ?? singleQuoted
      const replaceValue = (newValue: string) => {
        if (singleQuoted === undefined) return `${attr}${equals}"${newValue}"`
        if (!newValue.includes(`'`)) return `${attr}${equals}'${newValue}'`

        // The base URL has an apostrophe, which would end a single-quoted value
        return `${attr}${equals}"${newValue.replaceAll('"', '&quot;')}"`
      }

      if (name === 'style') {
        return options.inlineCss && value.includes('url(')
          ? replaceValue(processInlineStyle(value, options.url!))
          : match
      }

      const url = getMsoAttributeUrl(tagName, name, options) ?? getOwn(options.attributes, name)
      if (!url) return match

      if (name === 'srcset') {
        return replaceValue(processSrcset(value, url, candidate => isUnderBase(candidate, url)))
      }

      return isSkippedUrl(value) || isUnderBase(value, url) ? match : replaceValue(url + value)
    })
  })
}
