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

export function processSrcset(srcset: string, baseUrl: string): string {
  let position = 0
  let result = ''

  while (position < srcset.length) {
    const start = position
    while (position < srcset.length && /[\t\n\f\r ,]/.test(srcset[position]!)) position++
    result += srcset.slice(start, position)

    // A srcset URL ends at ASCII whitespace, not at an embedded comma.
    const urlStart = position
    while (position < srcset.length && !/[\t\n\f\r ]/.test(srcset[position]!)) position++
    const token = srcset.slice(urlStart, position)
    if (!token) break

    let urlEnd = token.length
    while (urlEnd > 0 && token[urlEnd - 1] === ',') urlEnd--
    const url = token.slice(0, urlEnd)
    result += (isAbsoluteUrl(url) ? '' : baseUrl) + token
    if (token.endsWith(',')) continue

    const descriptorStart = position
    let inParens = false
    while (position < srcset.length) {
      const char = srcset[position++]!
      if (char === '(') inParens = true
      else if (char === ')') inParens = false
      else if (char === ',' && !inParens) break
    }
    result += srcset.slice(descriptorStart, position)
  }

  return result
}
