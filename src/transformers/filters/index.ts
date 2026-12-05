import { Text } from 'domhandler'
import type { ChildNode, Element } from 'domhandler'
import { parse, serialize } from '../../utils/ast/index.ts'
import { protectMarkers } from '../../utils/output-markers.ts'
import { defaults, noMarkup } from './defaults.ts'
import type { MarkupTest } from './defaults.ts'

export type { FilterFunction } from './defaults.ts'
export type FiltersConfig = false | Record<string, (str: string, value: string) => string>

/**
 * Process children before parents so nested filter elements work correctly.
 */
function walkBottomUp(nodes: ChildNode[], callback: (node: ChildNode) => void): void {
  for (const node of nodes.slice()) {
    if ('children' in node && node.children?.length) {
      walkBottomUp(node.children as ChildNode[], callback)
    }

    callback(node)
  }
}

/**
 * Built-in filters that are meant to work on the markup itself,
 * so they get the raw HTML instead of the text-only view.
 */
const MARKUP_FILTERS = new Set(['escape', 'escape-once', 'url-encode'])

const PLACEHOLDER_FIRST = 0xE100
const PLACEHOLDER_LAST = 0xF8FF
const PLACEHOLDER = /[\uE100-\uF8FF]/g
const SENTINEL = '\uFFFF'

/**
 * Run a text filter on HTML without letting it touch the markup.
 * Every tag and comment is swapped for a single private-use
 * character the filter won't change, then put back. This
 * keeps the content as one string, so `append` etc.
 * still apply once to the whole element. The filter
 * also gets a test for those characters, so the
 * ones that count can count only the text.
 */
function filterText(html: string, fn: (str: string, isMarkup: MarkupTest) => string): string {
  if (!html.includes('<')) return fn(html, noMarkup)

  const taken = new Set(html.match(PLACEHOLDER))
  const markup = new Map<string, string>()
  let code = PLACEHOLDER_FIRST
  let overflow = false

  const hide = (piece: string): string => {
    while (taken.has(String.fromCharCode(code))) code++
    if (code > PLACEHOLDER_LAST) {
      overflow = true
      return ''
    }

    const char = String.fromCharCode(code++)
    markup.set(char, piece)
    return char
  }

  const walk = (nodes: ChildNode[]): string => nodes.map((node) => {
    if (node.type === 'text') return serialize([node])

    const el = node as Element

    if (el.type !== 'tag' || !el.children.length) return hide(serialize([node]))

    const children = el.children
    el.children = [new Text(SENTINEL)]
    const [open, close = ''] = serialize([el]).split(SENTINEL)

    return hide(open) + walk(children) + (close && hide(close))
  }).join('')

  const hidden = walk(parse(html))

  // More tags than placeholders: fall back to filtering the raw HTML
  if (overflow) return fn(html, noMarkup)

  return fn(hidden, char => markup.has(char)).replace(PLACEHOLDER, char => markup.get(char) ?? char)
}

/**
 * Apply transformation functions to the content of elements that have
 * matching filter attributes. Multiple filters on the same element are
 * executed in the order the attributes are defined.
 *
 * Default filters include string manipulation (`uppercase`, `lowercase`,
 * `trim`, etc.), math operations (`plus`, `minus`, `multiply`, etc.),
 * and more.
 *
 * @param html    HTML string to transform.
 * @param custom  Custom filters to merge with the defaults. Pass `false`
 *                to disable all filters (including the defaults).
 * @returns       The transformed HTML string.
 *
 * @example
 * import { filters } from '@maizzle/framework'
 *
 * // Defaults only
 * const out = filters('<p uppercase>foo</p>') // → '<p>FOO</p>'
 *
 * // Add a custom filter
 * filters('<p suffix=" world">hello</p>', {
 *   suffix: (s, v) => s + v,
 * })
 *
 * // Disable all filters
 * filters('<p uppercase>foo</p>', false)
 */
export function filters(html: string, custom: FiltersConfig = {}): string {
  return serialize(filtersDom(parse(html), custom))
}

/**
 * DOM-form of {@link filters} used by the internal transformer pipeline.
 * Takes a parsed DOM, returns a parsed DOM — avoids redundant
 * serialize/parse round-trips when chained with other transformers.
 */
export function filtersDom(dom: ChildNode[], custom: FiltersConfig = {}): ChildNode[] {
  if (custom === false) return dom

  const allFilters = { ...defaults, ...custom }
  const filterNames = new Set(Object.keys(allFilters))

  walkBottomUp(dom, (node) => {
    const el = node as Element

    if (!el.attribs) return

    // Collect matching filter attributes in source order
    const matched: Array<{ name: string; value: string }> = []

    for (const attr of Object.keys(el.attribs)) {
      if (filterNames.has(attr)) {
        matched.push({ name: attr, value: el.attribs[attr] })
      }
    }

    if (matched.length === 0) return

    // Serialize children to get innerHTML
    let content = serialize(el.children as ChildNode[])

    // Apply each filter in attribute order, leaving output and <Raw> markers intact
    content = protectMarkers(content, str =>
      matched.reduce((acc, { name, value }) => {
        const fn = allFilters[name]

        return fn === defaults[name] && !MARKUP_FILTERS.has(name)
          ? filterText(acc, (s, isMarkup) => fn(s, value, isMarkup))
          : fn(acc, value)
      }, str),
    )

    for (const { name } of matched) {
      delete el.attribs[name]
    }

    // Replace children with the filtered content
    if (content === '') {
      el.children = []
    } else if (/<[a-z/!]/i.test(content)) {
      // Result contains HTML elements — parse back to DOM
      const newChildren = parse(content)

      for (const child of newChildren) {
        child.parent = el as any
      }

      el.children = newChildren as ChildNode[]
    } else {
      // Text-only result — create a text node directly to preserve entity strings
      const textNode = new Text(content)
      textNode.parent = el as any
      el.children = [textNode]
    }
  })

  return dom
}
