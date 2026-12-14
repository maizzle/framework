import { describe, it, expect } from 'vitest'
import { parseAst } from 'vite'
import { previewProps } from '../../../render/plugins/previewProps.ts'

type TransformResult = { code: string; map: null } | undefined

function transform(code: string, id = '/abs/email.vue'): TransformResult {
  return (previewProps('/rt').transform as unknown as (
    code: string,
    id: string,
  ) => TransformResult)(code, id)
}

/**
 * Roughly the shape plugin-vue compiles a `<script setup>` to,
 * with `setup` dropped into the body and `head` at the top.
 */
function sfc(setup: string, head = '', returned = '{}'): string {
  return `${head}
const _sfc_main = {
  setup(__props) {
    ${setup}
    const __returned__ = ${returned}
    return __returned__
  }
}
export default _sfc_main
`
}

describe('previewProps', () => {
  it.each(['a', 'c', 'rest', 'd', 'e'])('rejects destructured local `%s`', (name) => {
    const result = transform(sfc(`
      const { a, b: c, ...rest } = x
      const [, d = 1, ...e] = y
      definePreviewProps({ v: ${name} })
    `))

    expect(result?.code).toContain(`cannot use \`${name}\` declared in this template`)
  })

  it('rejects locals exported from a normal <script>', () => {
    const result = transform(sfc(`definePreviewProps({ v: foo })`, `
      export const foo = 1
      export { _sfc_main as named }
    `))

    expect(result?.code).toContain('cannot use `foo` declared in this template')
  })

  it.each([
    ['destructured arrow params', `[{ a: 1 }].map(({ a }) => a)`],
    ['inner variables', `(() => { const a = 1; return a })()`],
    ['catch params', `(() => { try { return f() } catch (a) { return a } })()`],
  ])('allows names the argument declares itself (%s)', (_, value) => {
    const result = transform(sfc(`
      const a = 2
      definePreviewProps({ v: ${value} })
    `))

    expect(result?.code).not.toContain('throw new Error')
    expect(result?.code).toContain(`__maizzle_sfc, () => ({ v: ${value} })`)
  })

  it('loads string-named imports in the factory', () => {
    const result = transform(sfc(`definePreviewProps({ v: ab })`, `import { 'a-b' as ab } from './x'`))

    expect(result?.code).not.toContain(`import { 'a-b' as ab }`)
    expect(result?.code).toContain(`const { "a-b": ab } = await import("./x")`)
  })

  it('keeps imports with attributes in place', () => {
    const head = `import data from './d.json' with { type: 'json' }`
    const result = transform(sfc(`definePreviewProps({ v: data })`, head))

    expect(result?.code).toContain(head)
    expect(result?.code).toContain('__maizzle_sfc, () => ({ v: data })')
  })

  it('blanks a moved import getter that has no trailing comma', () => {
    const result = transform(sfc(
      `definePreviewProps({ v: sample })`,
      `import { sample } from './x'`,
      `{ x, get sample() { return sample } }`,
    ))

    expect(result?.code).not.toContain('get sample')
    expect(() => parseAst(result!.code)).not.toThrow()
  })

  it.each([
    ['a member call', `foo.definePreviewProps({ v: 1 })`],
    ['a string', `const s = 'definePreviewProps'`],
  ])('ignores the macro name in %s', (_, setup) => {
    expect(transform(sfc(setup))).toBeUndefined()
  })

  it('uses an empty factory when the macro has no argument', () => {
    expect(transform(sfc(`definePreviewProps()`))?.code).toContain('__maizzle_sfc, () => ({}))')
  })

  it('ignores code without a default export', () => {
    expect(transform(`definePreviewProps({ v: 1 })`)).toBeUndefined()
  })
})
