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

const templateTag = String.raw`\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|<%[\s\S]*?%>`

/**
 * Matches one srcset candidate as separator, URL and descriptors. A URL
 * runs until whitespace, as in the HTML spec, so it may have commas
 * in it but not at the end. Template tags are matched whole, as
 * they can contain whitespace and commas of their own.
 *
 * Plain characters are matched in runs, because matching them one by
 * one overflows the regex engine's stack on very long data URIs.
 */
const srcsetCandidate = new RegExp(
  String.raw`([\s,]*)((?:[^\s,{<]+|${templateTag}|[{<]|,(?!,*(?:\s|$)))+)((?:[^,{<]+|${templateTag}|[{<])*)`,
  'g',
)

export function processSrcset(srcset: string, baseUrl: string): string {
  return srcset.replace(srcsetCandidate, (match, separator, url, descriptors) => {
    // `isUrl` rejects spaces, which a template tag inside the URL may contain
    if (isTemplateExpression(url) || isAbsoluteUrl(url.split(/\s/)[0])) return match

    return separator + baseUrl + url + descriptors
  })
}
