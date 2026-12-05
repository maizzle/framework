export type FilterFunction = (str: string, value: string) => string

/**
 * Tells whether a character stands in for nested markup, so that
 * the filters that count characters can count only the text.
 */
export type MarkupTest = (char: string) => boolean

type BuiltinFilter = (str: string, value: string, isMarkup?: MarkupTest) => string

export const noMarkup: MarkupTest = () => false

const escapeMap: Record<string, string> = {
  '"': '&#34;',
  '&': '&amp;',
  "'": '&#39;',
  '<': '&lt;',
  '>': '&gt;',
}

const escapeRegex = /["&'<>]/g

function escapeHtml(str: string): string {
  return str.replace(escapeRegex, ch => escapeMap[ch])
}

/**
 * Indexes of the text characters in a string, skipping markup.
 */
function textPositions(str: string, isMarkup: MarkupTest): number[] {
  const positions: number[] = []

  for (let i = 0; i < str.length; i++) {
    if (!isMarkup(str[i])) positions.push(i)
  }

  return positions
}

/**
 * Like `String.prototype.slice`, but `start` and `end` count only the
 * text. Markup at the start cut is kept with the text after it,
 * and so is markup at the end cut, which gets dropped.
 */
function textSlice(str: string, start: number, end: number | undefined, isMarkup: MarkupTest): string {
  const positions = textPositions(str, isMarkup)
  const length = positions.length

  const clamp = (n: number): number => {
    const int = Number.isNaN(n) ? 0 : Math.trunc(n)
    return int < 0 ? Math.max(length + int, 0) : Math.min(int, length)
  }

  const first = clamp(start)
  const last = end === undefined ? length : clamp(end)

  // Nothing is cut away, so keep the markup too, even if there's no text
  if (first === 0 && last === length) return str

  if (last <= first) return ''

  const from = first === 0 ? 0 : positions[first - 1] + 1
  const to = last === length ? str.length : positions[last - 1] + 1

  return str.slice(from, to)
}

export const defaults: Record<string, BuiltinFilter> = {
  append: (str, value) => str + value,
  prepend: (str, value) => value + str,
  uppercase: str => str.toUpperCase(),
  lowercase: str => str.toLowerCase(),
  capitalize: str => str.charAt(0).toUpperCase() + str.slice(1),
  ceil: str => String(Math.ceil(Number.parseFloat(str))),
  floor: str => String(Math.floor(Number.parseFloat(str))),
  round: str => String(Math.round(Number.parseFloat(str))),
  escape: str => escapeHtml(str),
  'escape-once': str => {
    const decoded = str
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#34;/g, '"')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")

    return escapeHtml(decoded)
  },
  lstrip: str => str.trimStart(),
  rstrip: str => str.trimEnd(),
  trim: str => str.trim(),
  minus: (str, value) => String(Number.parseFloat(str) - Number.parseFloat(value)),
  plus: (str, value) => String(Number.parseFloat(str) + Number.parseFloat(value)),
  multiply: (str, value) => String(Number.parseFloat(str) * Number.parseFloat(value)),
  times: (str, value) => String(Number.parseFloat(str) * Number.parseFloat(value)),
  'divide-by': (str, value) => String(Number.parseFloat(str) / Number.parseFloat(value)),
  divide: (str, value) => String(Number.parseFloat(str) / Number.parseFloat(value)),
  modulo: (str, value) => String(Number.parseFloat(str) % Number.parseFloat(value)),
  'newline-to-br': str => str.replace(/\n/g, '<br>'),
  'strip-newlines': str => str.replace(/\n/g, ''),
  remove: (str, value) => str.split(value).join(''),
  'remove-first': (str, value) => {
    const i = str.indexOf(value)
    return i === -1 ? str : str.slice(0, i) + str.slice(i + value.length)
  },
  replace: (str, value) => {
    const [search = '', replacement = ''] = value.split('|')
    return str.split(search).join(replacement)
  },
  'replace-first': (str, value) => {
    const [search = '', replacement = ''] = value.split('|')
    const i = str.indexOf(search)
    return i === -1 ? str : str.slice(0, i) + replacement + str.slice(i + search.length)
  },
  size: (str, _, isMarkup = noMarkup) => String(textPositions(str, isMarkup).length),
  slice: (str, value, isMarkup = noMarkup) => {
    const args = value.split(',').map(s => Number.parseInt(s.trim(), 10))
    return textSlice(str, args[0], args[1], isMarkup)
  },
  truncate: (str, value, isMarkup = noMarkup) => {
    const commaIndex = value.indexOf(',')
    const length = Number.parseInt(commaIndex === -1 ? value : value.slice(0, commaIndex), 10)
    const ellipsis = commaIndex === -1 ? '...' : value.slice(commaIndex + 1)

    if (textPositions(str, isMarkup).length <= length) return str

    return textSlice(str, 0, length, isMarkup) + ellipsis
  },
  'truncate-words': (str, value, isMarkup = noMarkup) => {
    const commaIndex = value.indexOf(',')
    const count = Number.parseInt(commaIndex === -1 ? value : value.slice(0, commaIndex), 10)
    const ellipsis = commaIndex === -1 ? '...' : value.slice(commaIndex + 1)
    const words = str.split(/\s+/).filter(Boolean)
    const textWords = words.flatMap((word, i) => textPositions(word, isMarkup).length ? [i] : [])

    if (textWords.length <= count) return str

    const last = textWords.slice(0, count).at(-1)

    return (last === undefined ? '' : words.slice(0, last + 1).join(' ')) + ellipsis
  },
  'url-decode': str => decodeURIComponent(str.replace(/\+/g, ' ')),
  'url-encode': str => encodeURIComponent(str),
}
