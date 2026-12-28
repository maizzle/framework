// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '../../render/index.ts'
import { createRenderer } from '../../render/createRenderer.ts'
import { resolveConfig } from '../../config/index.ts'
import { PreviewPropsKey } from '../../render/withPreviewProps.ts'
import { createTempProject, writeSfc } from './_helpers.ts'

describe('createRenderer', () => {
  let tempDir: string
  const originalCwd = process.cwd()

  beforeEach(() => {
    tempDir = createTempProject()
    process.chdir(tempDir)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(tempDir, { recursive: true, force: true })
  })

  // Renderers running in parallel used to fail when replacing this cache at the same time
  it('does not write a Vite dependency cache', async () => {
    // Only packages that are installed in the current directory are cached
    process.chdir(originalCwd)

    const cacheDir = join(tempDir, '.vite')
    const renderer = await createRenderer({ root: tempDir, vite: { cacheDir } })
    await renderer.close()
    expect(existsSync(join(cacheDir, 'deps'))).toBe(false)
  })

  it('resolves defineProps() types imported from another file', async () => {
    writeSfc(tempDir, 'types.ts', `export interface Props { name: string }`)
    writeSfc(tempDir, 'emails/typed.vue', `
      <script setup lang="ts">
      import type { Props } from '../types'
      defineProps<Props>()
      </script>
      <template><div>Hi {{ name }}</div></template>
    `)

    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    try {
      const { html } = await renderer.render(join(tempDir, 'emails/typed.vue'), config, { props: { name: 'Ava' } })
      expect(html).toContain('Hi Ava')
    } finally {
      await renderer.close()
    }
  })

  it('merges definePreviewProps() under real props only when the config is flagged', async () => {
    writeSfc(tempDir, 'helpers.ts', `export const upper = (s: string) => s.toUpperCase()`)
    writeSfc(tempDir, 'emails/welcome.vue', `
      <script setup lang="ts">
      import { upper } from '../helpers'
      interface Props { name: string; plan: string }
      const props = defineProps<Props>()
      definePreviewProps<Props>({ name: upper('ava'), plan: 'Pro' })
      const greeting = computed(() => 'Hi ' + props.name)
      </script>
      <template><div>{{ greeting }} on {{ plan }}</div></template>
    `)

    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    const file = join(tempDir, 'emails/welcome.vue')
    try {
      const preview = await renderer.render(file, { ...config, [PreviewPropsKey]: true })
      expect(preview.html).toContain('Hi AVA on Pro')

      const merged = await renderer.render(file, { ...config, [PreviewPropsKey]: true }, { props: { name: 'Real' } })
      expect(merged.html).toContain('Hi Real on Pro')

      const plain = await renderer.render(file, config, { props: { name: 'Real', plan: 'Free' } })
      expect(plain.html).toContain('Hi Real on Free')
    } finally {
      await renderer.close()
    }
  })

  it.each([
    ['a computed local', `const prefix = upper('dr.')`, `definePreviewProps({ name: prefix })`, 'cannot use `prefix` declared in this template'],
    ['a literal local', `const prefix = 'Dr.'`, 'definePreviewProps({ name: `${prefix} Jane` })', 'cannot use `prefix` declared in this template'],
    ['a shorthand property', `const name = 'Jane'`, `definePreviewProps({ name })`, 'cannot use `name` declared in this template'],
    ['a whole local object', `const user = { name: 'Jane' }`, `definePreviewProps(user)`, 'cannot use `user` declared in this template'],
    ['two calls', '', `definePreviewProps({ name: 'A' })\ndefinePreviewProps({ name: 'B' })`, 'can only be called once per template'],
  ])('throws for definePreviewProps() with %s only in dev server renders', async (_, local, macro, message) => {
    writeSfc(tempDir, 'helpers.ts', `export const upper = (s: string) => s.toUpperCase()`)
    writeSfc(tempDir, 'emails/local.vue', `
      <script setup lang="ts">
      import { upper } from '../helpers'
      ${local}
      defineProps<{ name: string }>()
      ${macro}
      </script>
      <template><div>Hi {{ $props.name }}</div></template>
    `)

    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    const file = join(tempDir, 'emails/local.vue')
    try {
      const { html } = await renderer.render(file, config, { props: { name: 'Real' } })
      expect(html).toContain('Hi Real')

      await expect(renderer.render(file, { ...config, [PreviewPropsKey]: true }))
        .rejects.toThrow(`definePreviewProps() ${message}`)
    } finally {
      await renderer.close()
    }
  })

  it.each([
    ['TS', ' lang="ts"'],
    ['JS', ''],
  ])('only loads definePreviewProps() imports in dev server renders (%s)', async (_, lang) => {
    writeSfc(tempDir, 'fixtures.ts', `
      if (!globalThis.__maizzlePreview) throw new Error('fixtures loaded')
      export const sample = { name: 'Ava' }
      export default { plan: 'Pro' }
    `)
    writeSfc(tempDir, 'emails/fixtures.vue', `
      <script setup${lang}>
      import plans, { sample } from '../fixtures'
      import * as all from '../fixtures'
      defineProps({ name: String, plan: String })
      definePreviewProps({ name: sample.name, plan: plans.plan, more: all.sample })
      </script>
      <template><div>Hi {{ $props.name }} on {{ $props.plan }}</div></template>
    `)

    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    const file = join(tempDir, 'emails/fixtures.vue')
    try {
      const { html } = await renderer.render(file, config, { props: { name: 'Real', plan: 'Free' } })
      expect(html).toContain('Hi Real on Free')

      ;(globalThis as any).__maizzlePreview = true
      const preview = await renderer.render(file, { ...config, [PreviewPropsKey]: true })
      expect(preview.html).toContain('Hi Ava on Pro')
    } finally {
      delete (globalThis as any).__maizzlePreview
      await renderer.close()
    }
  })

  it.each([
    ['a local', `const prefix = 'Dr.'\ndefinePreviewProps({ name: prefix + sample.name })`, 'cannot use `prefix`'],
    ['two calls', `definePreviewProps({ name: 'A' })\ndefinePreviewProps({ name: sample.name })`, 'can only be called once'],
  ])('does not load definePreviewProps() imports when the macro uses %s', async (_, macro, message) => {
    writeSfc(tempDir, 'fixtures.ts', `
      throw new Error('fixtures loaded')
      export const sample = { name: 'Ava' }
    `)
    writeSfc(tempDir, 'emails/invalid.vue', `
      <script setup lang="ts">
      import { sample } from '../fixtures'
      defineProps({ name: String })
      ${macro}
      </script>
      <template><div>Hi {{ $props.name }}</div></template>
    `)

    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    const file = join(tempDir, 'emails/invalid.vue')
    try {
      const { html } = await renderer.render(file, config, { props: { name: 'Real' } })
      expect(html).toContain('Hi Real')

      await expect(renderer.render(file, { ...config, [PreviewPropsKey]: true }))
        .rejects.toThrow(message)
    } finally {
      await renderer.close()
    }
  })

  it.each([
    ['TS', ' lang="ts"'],
    ['JS', ''],
  ])('keeps definePreviewProps() imports the template also uses (%s)', async (_, lang) => {
    writeSfc(tempDir, 'labels.ts', `export const label = 'Plan'`)
    writeSfc(tempDir, 'emails/shared.vue', `
      <script setup${lang}>
      import { label } from '../labels'
      defineProps({ plan: String })
      definePreviewProps({ plan: label + ' Pro' })
      </script>
      <template><div>{{ label }}: {{ $props.plan }}</div></template>
    `)

    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    const file = join(tempDir, 'emails/shared.vue')
    try {
      const { html } = await renderer.render(file, config, { props: { plan: 'Free' } })
      expect(html).toContain('Plan: Free')

      const preview = await renderer.render(file, { ...config, [PreviewPropsKey]: true })
      expect(preview.html).toContain('Plan: Plan Pro')
    } finally {
      await renderer.close()
    }
  })

  it('allows definePreviewProps() names that only look like template locals', async () => {
    writeSfc(tempDir, 'emails/shadow.vue', `
      <script setup lang="ts">
      const n = 10
      const items = ['local']
      defineProps<{ items: number[] }>()
      definePreviewProps({ items: [1, 2].map(n => n * 2) })
      </script>
      <template><div>{{ $props.items.join(',') }}</div></template>
    `)

    const renderer = await createRenderer({ root: tempDir })
    try {
      const config = await resolveConfig({ root: tempDir })
      const { html } = await renderer.render(join(tempDir, 'emails/shadow.vue'), { ...config, [PreviewPropsKey]: true })
      expect(html).toContain('2,4')
    } finally {
      await renderer.close()
    }
  })

  it('invalidate is a no-op for an unknown module path', async () => {
    const renderer = await createRenderer({ root: tempDir })
    try {
      await renderer.render('<template><div>x</div></template>', await resolveConfig({ root: tempDir }))
      await expect(renderer.invalidate('/does/not/exist.vue')).resolves.toBeUndefined()
    } finally {
      await renderer.close()
    }
  })

  it('keeps overlapping string renders on one renderer isolated', async () => {
    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    try {
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => renderer.render(`<template><div>template-${i}</div></template>`, config)),
      )
      results.forEach((result, i) => expect(result.html).toContain(`template-${i}`))
    } finally {
      await renderer.close()
    }
  })

  it('compiles a source override for a template it already rendered, without keeping it', async () => {
    writeSfc(tempDir, 'emails/test.vue', '<template><div>ORIGINAL</div></template>')

    const path = join(tempDir, 'emails/test.vue')
    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    try {
      expect((await renderer.render(path, config)).html).toContain('ORIGINAL')

      const source = '<template><div>REWRITTEN</div></template>'
      expect((await renderer.render(path, config, { source })).html).toContain('REWRITTEN')

      expect((await renderer.render(path, config)).html).toContain('ORIGINAL')
    } finally {
      await renderer.close()
    }
  })

  it.each([
    ['by default', false, 'real/test.vue'],
    ['with preserveSymlinks', true, 'emails/test.vue'],
  ])('supports symlinked templates %s', async (_, preserveSymlinks, sourceFile) => {
    writeSfc(tempDir, 'real/test.vue', '<template><div>ORIGINAL</div></template>')
    symlinkSync(join(tempDir, 'real'), join(tempDir, 'emails'))

    const path = join(tempDir, 'emails/test.vue')
    const renderer = await createRenderer({ root: tempDir, vite: { resolve: { preserveSymlinks } } })
    const config = await resolveConfig({ root: tempDir })
    try {
      const rewritten = await renderer.render(path, config, { source: '<template><div>REWRITTEN</div></template>' })
      expect(rewritten.html).toContain('REWRITTEN')

      const { html, sourceFiles } = await renderer.render(path, config)
      expect(html).toContain('ORIGINAL')
      expect(sourceFiles).toEqual([join(tempDir, sourceFile)])
    } finally {
      await renderer.close()
    }
  })

  // Vue compiles <script lang="tsx"> as a separate module, but inlines <script lang="ts">
  it.each(['ts', 'tsx'])('compiles a source override for a template with %s script and style blocks', async (lang) => {
    const source = (text: string) => `
      <script lang="${lang}">export const a: string = '${text}'</script>
      <script setup lang="${lang}">const b: string = '${text}'</script>
      <template><div>{{ a }} {{ b }}</div></template>
      <style>.x { color: red }</style>
    `
    writeSfc(tempDir, 'emails/test.vue', source('ORIGINAL'))

    const path = join(tempDir, 'emails/test.vue')
    const renderer = await createRenderer({ root: tempDir })
    const config = await resolveConfig({ root: tempDir })
    try {
      const first = await renderer.render(path, config, { source: source('FIRST') })
      expect(first.html).toContain('FIRST FIRST')

      expect((await renderer.render(path, config)).html).toContain('ORIGINAL ORIGINAL')

      const second = await renderer.render(path, config, { source: source('SECOND') })
      expect(second.html).toContain('SECOND SECOND')
    } finally {
      await renderer.close()
    }
  })

  it('supports templates that a Vite plugin resolves with a query', async () => {
    writeSfc(tempDir, 'emails/test.vue', '<template><div>ORIGINAL</div></template>')

    const path = join(tempDir, 'emails/test.vue')
    const renderer = await createRenderer({
      root: tempDir,
      vite: {
        plugins: [{
          name: 'mz-test-query',
          enforce: 'pre',
          resolveId(id: string) {
            if (id === path) return `${path}?variant=email`
          },
        }],
      },
    })
    const config = await resolveConfig({ root: tempDir })
    try {
      const rewritten = await renderer.render(path, config, { source: '<template><div>REWRITTEN</div></template>' })
      expect(rewritten.html).toContain('REWRITTEN')

      const { html, sourceFiles } = await renderer.render(path, config)
      expect(html).toContain('ORIGINAL')
      expect(sourceFiles).toEqual([path])
    } finally {
      await renderer.close()
    }
  })

  it('invalidate recompiles a template that changed on disk', async () => {
    const path = join(tempDir, 'emails/test.vue')
    writeSfc(tempDir, 'emails/test.vue', '<template><div>ONE</div></template>')

    // Without a watcher, only invalidate() can make the renderer read the file again
    const renderer = await createRenderer({ root: tempDir, vite: { server: { watch: null } } })
    const config = await resolveConfig({ root: tempDir })
    try {
      expect((await renderer.render(path, config)).html).toContain('ONE')

      writeSfc(tempDir, 'emails/test.vue', '<template><div>TWO</div></template>')
      expect((await renderer.render(path, config)).html).toContain('ONE')

      await renderer.invalidate(path)
      expect((await renderer.render(path, config)).html).toContain('TWO')
    } finally {
      await renderer.close()
    }
  })

  it('surfaces the original error when a template with a source override fails to load', async () => {
    writeSfc(tempDir, 'emails/test.vue', '<template><div>ORIGINAL</div></template>')

    const path = join(tempDir, 'emails/test.vue')
    let fail = true
    const renderer = await createRenderer({
      root: tempDir,
      vite: {
        plugins: [{
          name: 'mz-test-load-error',
          load(id: string) {
            if (fail && id === path) throw new Error('could not load template')
          },
        }],
      },
    })
    const config = await resolveConfig({ root: tempDir })
    try {
      await expect(renderer.render(path, config, { source: '<template><div>REWRITTEN</div></template>' }))
        .rejects.toThrow('could not load template')

      fail = false
      expect((await renderer.render(path, config)).html).toContain('ORIGINAL')
    } finally {
      await renderer.close()
    }
  })

  it('returns no sourceFiles for a template provided by a Vite plugin', async () => {
    const renderer = await createRenderer({
      root: tempDir,
      vite: {
        plugins: [{
          name: 'mz-test-virtual-template',
          resolveId(id: string) {
            if (id === 'virtual:mz-email') return '\0virtual:mz-email'
          },
          load(id: string) {
            if (id === '\0virtual:mz-email') return `import { h } from 'vue'\nexport default { render: () => h('div', 'Virtual') }`
          },
        }],
      },
    })
    try {
      const result = await renderer.render('virtual:mz-email', await resolveConfig({ root: tempDir }))
      expect(result.html).toContain('<div>Virtual</div>')
      expect(result.sourceFiles).toBeUndefined()
    } finally {
      await renderer.close()
    }
  })

  it('invalidateAll clears the module graph without error', async () => {
    const renderer = await createRenderer({ root: tempDir })
    try {
      await renderer.render('<template><div>x</div></template>', await resolveConfig({ root: tempDir }))
      await expect(renderer.invalidateAll()).resolves.toBeUndefined()
    } finally {
      await renderer.close()
    }
  })

  it('injects fonts registered via the Font component', async () => {
    const config = await resolveConfig({ root: tempDir })
    const result = await render(
      `<template><html><head><Font family="Roboto" /></head><body><p>Hi</p></body></html></template>`,
      config,
    )
    expect(result.html).toContain('fonts.googleapis.com')
  })

  it('keeps MSO conditionals intact when Preheader triggers the teleport DOM round-trip', async () => {
    const config = await resolveConfig({ root: tempDir })
    const result = await render(
      `<template>
        <Html>
          <Head />
          <Body>
            <Preheader>Preview text</Preheader>
            <Outlook><img src="https://example.com/image-a.gif"></Outlook>
            <NotOutlook><img src="https://example.com/image-b.gif"></NotOutlook>
          </Body>
        </Html>
      </template>`,
      config,
    )
    expect(result.html).toContain('<!--[if mso]><img src="https://example.com/image-a.gif" alt><![endif]-->')
    expect(result.html).toContain('<!--[if !mso]><!--><img src="https://example.com/image-b.gif"')
    expect(result.html).not.toContain('---->')
  })

  it('collects sourceFiles through virtual modules and query variants', async () => {
    /**
     * deep.ts is only reachable through a virtual module, and Styled.vue's
     * <style> block creates a query-variant module node for the same file.
     * Both must survive the module graph traversal.
     */
    writeFileSync(join(tempDir, 'deep.ts'), 'export const token = "tracking-widest"\n')
    writeFileSync(join(tempDir, 'Styled.vue'), '<template><div class="underline">s</div></template>\n<style>.x { color: red }</style>\n')
    writeFileSync(join(tempDir, 'entry.vue'), [
      '<script setup>',
      "  import 'virtual:mz-test'",
      "  import Styled from './Styled.vue'",
      '</script>',
      '<template><Styled /></template>',
    ].join('\n'))

    const config = await resolveConfig({
      root: tempDir,
      vite: {
        plugins: [{
          name: 'mz-test-virtual',
          resolveId(id: string) {
            if (id === 'virtual:mz-test') return '\0virtual:mz-test'
          },
          load(id: string) {
            if (id === '\0virtual:mz-test') return `import '${join(tempDir, 'deep.ts')}'`
          },
        }],
      },
    })

    const renderer = await createRenderer(config)
    try {
      const result = await renderer.render(join(tempDir, 'entry.vue'), config)
      expect(result.sourceFiles).toContain(join(tempDir, 'entry.vue'))
      expect(result.sourceFiles).toContain(join(tempDir, 'Styled.vue'))
      expect(result.sourceFiles).toContain(join(tempDir, 'deep.ts'))
    } finally {
      await renderer.close()
    }
  })

  it('wraps a markdown code fence in a table with shiki highlighting', async () => {
    writeFileSync(join(tempDir, 'page.md'), '# Title\n\n```js\nconst x = 1\n```\n')
    const result = await render(join(tempDir, 'page.md'), { useTransformers: false })
    expect(result.html).toContain('<table class="w-full">')
    expect(result.html).toContain('style="color:')
  })

  it('wraps an indented markdown code block in a table', async () => {
    writeFileSync(join(tempDir, 'page.md'), '# Title\n\n    const x = 1\n')
    const result = await render(join(tempDir, 'page.md'), { useTransformers: false })
    expect(result.html).toContain('<table class="w-full">')
    expect(result.html).toContain('const x = 1')
  })
})
