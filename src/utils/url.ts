import isUrl from 'is-url-superb'

export const defaultTags: Record<string, string[]> = {
  a: ['href'],
  img: ['src', 'srcset'],
  video: ['src', 'poster'],
  source: ['src', 'srcset'],
  link: ['href'],
  script: ['src'],
  object: ['data'],
  embed: ['src'],
  iframe: ['src'],
  'v:image': ['src'],
  'v:fill': ['src'],
}

export const urlAttributes = [...new Set(Object.values(defaultTags).flat())]

export function isAbsoluteUrl(url: string): boolean {
  if (!url) return true

  return url.startsWith('//') || url.startsWith('#') || url.startsWith('?') || isUrl(url)
}

/**
 * Values that start with a template language tag (Twig, Liquid, Blade,
 * ERB etc.) are resolved later by that language, so leave them alone.
 */
export function isTemplateExpression(value: string): boolean {
  return /^\s*(?:\{\{|\{%|<%)/.test(value)
}

/**
 * The parts of a srcset candidate, each matched where the last one ended.
 * Template tags are matched whole, because they can have whitespace and
 * commas of their own. An unclosed tag runs to the end of the value.
 *
 * Plain characters are matched in runs, since matching them one by one
 * overflows the regex engine's stack on very long data URIs.
 */
const templateTag = String.raw`\{\{[\s\S]*?(?:\}\}|$)|\{%[\s\S]*?(?:%\}|$)|<%[\s\S]*?(?:%>|$)`
const srcsetSeparator = /[\s,]*/y
const srcsetUrl = new RegExp(String.raw`(?:[^\s{<]+|${templateTag}|[{<])+`, 'y')
const srcsetDescriptors = new RegExp(String.raw`(?:[^,{<(]+|${templateTag}|\([^)]*\)?|[{<])*`, 'y')

/**
 * Cheaper than `isAbsoluteUrl`, which parses the URL. That is slow for
 * long data URIs, and for relative URLs, where the parser throws.
 */
const absoluteUrl = /^(?:[a-z][a-z\d+.-]*:|\/\/|[#?])/i

/**
 * Prepend a base URL to the relative URLs in a srcset. A URL runs until
 * whitespace, as in the HTML spec, so it can have commas inside it. If
 * it ends with a comma, then the candidate has no descriptors.
 *
 * Use `isSkipped` to also leave some of the relative URLs as authored.
 */
export function processSrcset(srcset: string, baseUrl: string, isSkipped?: (url: string) => boolean): string {
  let position = 0
  let result = ''

  const take = (pattern: RegExp): string => {
    pattern.lastIndex = position
    const text = pattern.exec(srcset)?.[0] ?? ''
    position += text.length
    return text
  }

  while (position < srcset.length) {
    result += take(srcsetSeparator)

    const url = take(srcsetUrl)
    if (!url) break

    result += isTemplateExpression(url) || absoluteUrl.test(url) || isSkipped?.(url) ? url : baseUrl + url
    if (!url.endsWith(',')) result += take(srcsetDescriptors)
  }

  return result
}
