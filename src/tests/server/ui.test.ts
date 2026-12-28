import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { globSync } from 'tinyglobby'
import { compileScript, parse } from 'vue/compiler-sfc'

const uiDir = resolve(import.meta.dirname, '../../server/ui')
const files = globSync('**/*.vue', { cwd: uiDir, ignore: ['**/node_modules/**'] }).sort()

describe('dev UI components', () => {
  it('finds components to compile', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  it.each(files)('compiles %s', (file) => {
    const filename = resolve(uiDir, file)
    const { descriptor, errors } = parse(readFileSync(filename, 'utf8'), { filename })

    expect(errors).toEqual([])

    if (descriptor.script || descriptor.scriptSetup) {
      expect(() => compileScript(descriptor, { id: file })).not.toThrow()
    }
  })
})
