import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { markdownExtract } from '../../render/plugins/markdownExtract.ts'

const plugin = markdownExtract()
const transform = (code: string, id: string) =>
  (plugin.transform as any)(code, id) as { code: string } | undefined

describe('markdownExtract', () => {
  it('moves slot content into a content prop', () => {
    const result = transform('<Markdown>**hi**</Markdown>', '/x/a.vue')
    expect(result?.code).toContain('content="**hi**"')
  })

  it('removes the shared indentation from slot content', () => {
    const result = transform('<Markdown>\n    # Title\n\n      nested\n  </Markdown>', '/x/a.vue')
    expect(result?.code).toContain('content="# Title\n\n  nested"')
  })

  it('supports slot content starting with a non-breaking space', () => {
    const result = transform('<Markdown>\u00a0**hi**</Markdown>', '/x/a.vue')
    expect(result?.code).toContain('content="\u00a0**hi**"')
  })

  it('leaves a tag that already has a :content binding untouched', () => {
    expect(transform('<Markdown :content="md">ignored</Markdown>', '/x/a.vue')).toBeUndefined()
  })

  it('leaves a Markdown tag with empty content untouched', () => {
    expect(transform('<Markdown>   \n  </Markdown>', '/x/a.vue')).toBeUndefined()
  })

  it('skips files that mention neither Markdown nor markdown', () => {
    expect(transform('<div>nope</div>', '/x/a.vue')).toBeUndefined()
  })

  it('skips non-vue/md files', () => {
    expect(transform('<Markdown>hi</Markdown>', '/x/a.ts')).toBeUndefined()
  })

  it('inlines file content for <Markdown src="..." />', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mdx-'))
    try {
      writeFileSync(join(dir, 'note.md'), '# Title')
      const result = transform('<Markdown src="./note.md" />', join(dir, 'page.vue'))
      expect(result?.code).toContain('content="# Title"')
      expect(result?.code).not.toContain('src=')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves a tag that already has a plain content attribute untouched', () => {
    expect(transform('<Markdown content="x">ignored</Markdown>', '/x/a.vue')).toBeUndefined()
  })

  it('does not emit duplicate content when src and slot are both present', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mdx-'))
    try {
      writeFileSync(join(dir, 'note.md'), '# File')
      const result = transform('<Markdown src="./note.md">slot</Markdown>', join(dir, 'page.vue'))
      expect(result?.code).toContain('content="# File"')
      expect(result?.code).not.toContain('src=')
      expect((result?.code.match(/content=/g) ?? []).length).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    '<Markdown src="./note.md"></Markdown>',
    '<Markdown src="./note.md">\n</Markdown>',
    "<Markdown src='./note.md' />",
    "<Markdown src='./note.md'></Markdown>",
    '<Markdown :content="md" src="./note.md" />',
  ])('inlines file content for %s', (code) => {
    const dir = mkdtempSync(join(tmpdir(), 'mdx-'))
    try {
      writeFileSync(join(dir, 'note.md'), '# Title')
      const result = transform(code, join(dir, 'page.vue'))
      expect(result?.code).toMatch(/^<Markdown\s+content="# Title" \/>$/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not treat a self-closing tag as the start of a later one', () => {
    const result = transform('<Markdown content="a" /><p>b</p><Markdown>c</Markdown>', '/x/a.vue')
    expect(result?.code).toBe('<Markdown content="a" /><p>b</p><Markdown content="c" />')
  })

  it('does not treat src in slot content as the prop', () => {
    const result = transform("<Markdown>Use src='./note.md' here</Markdown>", '/x/a.vue')
    expect(result?.code).toBe('<Markdown content="Use src=\'./note.md\' here" />')
  })

  it('leaves the tag untouched and warns when the src file cannot be read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const code = '<Markdown src="./missing.md" />'
    expect(transform(code, '/x/page.vue')).toBeUndefined()
    expect(warn).toHaveBeenCalledExactlyOnceWith('[maizzle] Could not read "./missing.md", used by <Markdown> in /x/page.vue')
    warn.mockRestore()
  })

  it('falls back to slot content when the src file cannot be read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = transform('<Markdown src="./missing.md">slot</Markdown>', '/x/page.vue')
    expect(result?.code).toContain('content="slot"')
    warn.mockRestore()
  })
})
