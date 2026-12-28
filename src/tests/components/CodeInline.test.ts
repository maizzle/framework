// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createSSRApp, h, Suspense } from 'vue'
import { renderToString } from '@vue/server-renderer'
import CodeInline from '../../components/CodeInline.vue'

function render(props: Record<string, string> = {}, slotContent?: unknown) {
  const app = createSSRApp({
    render: () => h(Suspense, null, {
      default: () => h(CodeInline, props, slotContent
        ? { default: () => slotContent }
        : undefined
      ),
    }),
  })

  return renderToString(app)
}

describe('CodeInline', () => {
  describe('rendering', () => {
    it('renders code from prop', async () => {
      const html = await render({ code: 'npm install' })

      expect(html).toContain('<code')
      expect(html).toContain('npm install')
    })

    it('renders code from slot', async () => {
      const html = await render({}, 'npm install')

      expect(html).toContain('npm install')
    })

    it('keeps the text of nested elements in the slot', async () => {
      const html = await render({}, [h('b', ['npm ', h('i', 'install')]), ' maizzle'])

      expect(html).toContain('>npm install maizzle</code>')
    })

    it('prefers code prop over slot', async () => {
      const html = await render({ code: 'from prop' }, 'from slot')

      expect(html).toContain('from prop')
      expect(html).not.toContain('from slot')
    })

    it('renders nothing when empty', async () => {
      const html = await render({ code: '' })

      expect(html).not.toContain('<code')
    })
  })

  describe('escaping', () => {
    it('escapes HTML entities', async () => {
      const html = await render({ code: '<div class="foo">' })

      expect(html).toContain('&lt;div class=&quot;foo&quot;&gt;')
      expect(html).not.toContain('<div class="foo">')
    })

    it('escapes ampersands', async () => {
      const html = await render({ code: 'a && b' })

      expect(html).toContain('a &amp;&amp; b')
    })
  })

  describe('styles', () => {
    it('emits default styling as classes', async () => {
      const html = await render({ code: 'test' })

      expect(html).toMatch(/<code class="[^"]*\bwhitespace-normal\b/)
      expect(html).toMatch(/<code class="[^"]*\brounded-md\b/)
      expect(html).toContain('[border:1px_solid_#d1d5db]')
      expect(html).toMatch(/<code class="[^"]*\bbg-gray-100\b/)
      expect(html).toMatch(/<code class="[^"]*\bpy-0\.5\b/)
      expect(html).toMatch(/<code class="[^"]*\bpx-1\.5\b/)
      expect(html).toMatch(/<code class="[^"]*\btext-\[11px\]/)
      expect(html).toMatch(/<code class="[^"]*\btext-inherit\b/)
    })

    it('passes user style through unmodified', async () => {
      const html = await render({ code: 'test', style: 'font-weight:bold' })

      expect(html).toContain('style="font-weight:bold"')
      expect(html).toMatch(/<code class="[^"]*\bwhitespace-normal\b/)
    })
  })

  describe('attrs forwarding', () => {
    it('merges class onto the code element', async () => {
      const html = await render({ code: 'test', class: 'font-mono' })

      expect(html).toMatch(/<code class="[^"]*\bfont-mono\b/)
      // Base styling still present alongside user class
      expect(html).toMatch(/<code class="[^"]*\bwhitespace-normal\b/)
    })
  })

  describe('shiki highlighting (opt-in via theme prop)', () => {
    it('emits token spans with §MZLT§/§MZGT§ markers when theme is set', async () => {
      const html = await render({ code: '<div>x</div>', theme: 'github-light' })

      /**
       * CodeInline replaces real `<`/`>` with private markers so oxfmt
       * sees text content (not inline tags) and doesn't reflow.
       * minifyCodeInline decodes back to real angle brackets at end.
       */
      expect(html).toContain('§MZLT§span')
      expect(html).toContain('§MZGT§')
      expect(html).toMatch(/style="[^"]*color:/)
      expect(html).toContain('div')
    })

    it('uses the theme background color and skips the default gray border styling', async () => {
      const html = await render({ code: 'foo', theme: 'github-light' })

      // github-light bg is white-ish; just assert the default gray bg/border classes aren't there.
      expect(html).not.toContain('bg-gray-100')
      expect(html).not.toContain('[border:1px_solid_#d1d5db]')
      // Base styling still applied as classes.
      expect(html).toMatch(/<code class="[^"]*\brounded-md\b/)
      expect(html).toMatch(/<code class="[^"]*\bpy-0\.5\b/)
      expect(html).toMatch(/<code class="[^"]*\bpx-1\.5\b/)
      expect(html).toMatch(/<code class="[^"]*\btext-\[11px\]/)
    })

    it('passes user style through when theme is set', async () => {
      const html = await render({ code: 'foo', theme: 'github-light', style: 'font-weight:bold' })

      expect(html).toMatch(/<code class="[^"]*" style="font-weight:bold"/)
    })

    it('strips shiki\'s <pre><code> wrapper and emits a single <code>', async () => {
      const html = await render({ code: 'foo', theme: 'github-light' })

      // No real <pre> tag (shiki's <pre> is consumed before marker-escape).
      expect(html).not.toMatch(/<pre[\s>]/)
      // Exactly one real <code> element.
      expect((html.match(/<code[\s>]/g) ?? []).length).toBe(1)
    })

    it('respects the language prop', async () => {
      const html = await render({ code: 'const x = 1', language: 'ts', theme: 'github-light' })

      // ts keyword `const` ends up wrapped in a token span (marker-escaped).
      expect(html).toMatch(/§MZLT§span style="color:[^"]*"§MZGT§const§MZLT§\/span§MZGT§/)
    })

    it('emits data-minify-inline so the post-format transformer collapses the whitespace shiki/oxfmt inject between token spans', async () => {
      const html = await render({ code: '<table>', theme: 'github-light' })
      expect(html).toContain('data-minify-inline')
    })

    it('does not emit data-minify-inline on the plain path (no shiki, no inter-tag whitespace to clean)', async () => {
      const html = await render({ code: 'foo' })
      expect(html).not.toContain('data-minify-inline')
    })

    it('falls back to plain styling when theme is not set', async () => {
      const html = await render({ code: 'foo', language: 'ts' })

      expect(html).toContain('bg-gray-100')
      expect(html).toContain('[border:1px_solid_#d1d5db]')
      // No shiki marker spans without a theme.
      expect(html).not.toContain('§MZLT§')
    })
  })
})
