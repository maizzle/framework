import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, isNativeESM } from '../config/index.ts'
import { defaults } from '../config/defaults.ts'

describe('resolveConfig', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'maizzle-test-'))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('returns defaults when no config file exists', async () => {
    const config = await resolveConfig(undefined, tempDir)

    expect(config.content).toEqual(defaults.content!.map(p => resolve(tempDir, p).replace(/\\/g, '/')))
    expect(config.output?.path).toBe('dist')
    expect(config.output?.extension).toBe('html')
    expect(config.server?.port).toBe(3000)
    expect(config.useTransformers).toBe(true)
    expect(config.css?.preferUnitless).toBe(true)
  })

  it('loads maizzle.config.js from cwd', async () => {
    writeFileSync(
      join(tempDir, 'maizzle.config.js'),
      'export default { content: ["src/**/*.vue"] }'
    )

    const config = await resolveConfig(undefined, tempDir)

    expect(config.content).toEqual([resolve(tempDir, 'src/**/*.vue').replace(/\\/g, '/')])
    // defaults are still applied for missing keys
    expect(config.output?.path).toBe('dist')
  })

  it.each(['maizzle.config.js', 'maizzle.config.cjs'])('reloads a CommonJS %s after it changes', async (file) => {
    writeFileSync(join(tempDir, 'package.json'), '{}')
    writeFileSync(join(tempDir, 'shared.js'), 'module.exports = { shared: true }')

    writeFileSync(join(tempDir, file), 'module.exports = { ...require("./shared"), foo: "first", dir: __dirname }')
    const config = await resolveConfig(file, tempDir)
    expect(config).toMatchObject({ shared: true, foo: 'first', dir: tempDir })

    writeFileSync(join(tempDir, file), 'module.exports = { foo: "second" }')
    expect((await resolveConfig(file, tempDir)).foo).toBe('second')
  })

  it('loads maizzle.config.ts from cwd', async () => {
    writeFileSync(
      join(tempDir, 'maizzle.config.ts'),
      'export default { output: { path: "dist", extension: "htm" } }'
    )

    const config = await resolveConfig(undefined, tempDir)

    expect(config.output?.path).toBe('dist')
    expect(config.output?.extension).toBe('htm')
    // defaults for non-overridden keys
    expect(config.content).toEqual(defaults.content!.map(p => resolve(tempDir, p).replace(/\\/g, '/')))
  })

  it('prefers maizzle.config.ts over maizzle.config.js', async () => {
    writeFileSync(
      join(tempDir, 'maizzle.config.ts'),
      'export default { content: ["from-ts"] }'
    )
    writeFileSync(
      join(tempDir, 'maizzle.config.js'),
      'export default { content: ["from-js"] }'
    )

    const config = await resolveConfig(undefined, tempDir)

    expect(config.content).toEqual([resolve(tempDir, 'from-ts').replace(/\\/g, '/')])
  })

  it('loads from explicit config path', async () => {
    writeFileSync(
      join(tempDir, 'custom.config.js'),
      'export default { content: ["custom/**/*.vue"] }'
    )

    const config = await resolveConfig('custom.config.js', tempDir)

    expect(config.content).toEqual([resolve(tempDir, 'custom/**/*.vue').replace(/\\/g, '/')])
  })

  it('throws when explicit config path does not exist', async () => {
    await expect(
      resolveConfig('nonexistent.config.js', tempDir)
    ).rejects.toThrow('Config file not found')
  })

  it('loads and reloads maizzle.config.js in a "type": "module" project', async () => {
    writeFileSync(join(tempDir, 'package.json'), '{ "type": "module" }')

    writeFileSync(join(tempDir, 'maizzle.config.js'), 'export default { foo: "first" }')
    expect((await resolveConfig(undefined, tempDir)).foo).toBe('first')

    writeFileSync(join(tempDir, 'maizzle.config.js'), 'export default { foo: "second" }')
    expect((await resolveConfig(undefined, tempDir)).foo).toBe('second')
  })

  it.each(['maizzle.config.js', 'maizzle.config.ts'])('supports named exports in %s', async (file) => {
    writeFileSync(join(tempDir, 'package.json'), '{ "type": "module" }')
    writeFileSync(join(tempDir, file), 'export const foo = "bar"')

    expect((await resolveConfig(undefined, tempDir)).foo).toBe('bar')
  })

  describe('isNativeESM', () => {
    // Native ESM is loaded via Node's import() (cache-busted on reload);
    // everything else goes through jiti. Misclassifying drives both stale
    // configs (false negatives) and load failures (false positives).
    it('treats .mjs as native ESM regardless of package.json', () => {
      writeFileSync(join(tempDir, 'package.json'), '{ "type": "commonjs" }')
      expect(isNativeESM(join(tempDir, 'maizzle.config.mjs'))).toBe(true)
    })

    it('treats .cjs and TS configs as non-native', () => {
      expect(isNativeESM(join(tempDir, 'maizzle.config.cjs'))).toBe(false)
      expect(isNativeESM(join(tempDir, 'maizzle.config.ts'))).toBe(false)
      expect(isNativeESM(join(tempDir, 'maizzle.config.mts'))).toBe(false)
    })

    it('treats a .js config as native only under "type": "module"', () => {
      writeFileSync(join(tempDir, 'package.json'), '{ "type": "module" }')
      expect(isNativeESM(join(tempDir, 'maizzle.config.js'))).toBe(true)
    })

    it('treats a .js config as non-native without "type": "module"', () => {
      writeFileSync(join(tempDir, 'package.json'), '{}')
      expect(isNativeESM(join(tempDir, 'maizzle.config.js'))).toBe(false)
    })

    it('treats a .js config as non-native when package.json is invalid', () => {
      writeFileSync(join(tempDir, 'package.json'), '{ "type": "module"')
      expect(isNativeESM(join(tempDir, 'maizzle.config.js'))).toBe(false)
    })
  })

  it('merges user config with defaults using defu', async () => {
    writeFileSync(
      join(tempDir, 'maizzle.config.js'),
      'export default { css: { sixHex: true }, server: { port: 4000 } }'
    )

    const config = await resolveConfig(undefined, tempDir)

    // User values
    expect(config.css?.sixHex).toBe(true)
    expect(config.server?.port).toBe(4000)
    // Defaults preserved for unset nested keys
    expect(config.css?.preferUnitless).toBe(true)
    expect(config.server?.watch).toEqual([])
  })

  it('resolves components.source string relative to cwd', async () => {
    const config = await resolveConfig({
      root: 'project',
      components: { source: 'src/shared' },
    }, tempDir)

    expect(config.components?.source).toEqual([resolve(tempDir, 'src/shared')])
  })

  it('resolves components.source array relative to cwd', async () => {
    const config = await resolveConfig({
      root: 'project',
      components: { source: ['layouts', 'partials'] },
    }, tempDir)

    expect(config.components?.source).toEqual([
      resolve(tempDir, 'layouts'),
      resolve(tempDir, 'partials'),
    ])
  })

  it('resolves components.source object entries while preserving prefix options', async () => {
    const config = await resolveConfig({
      root: 'project',
      components: {
        source: [
          'shared',
          { path: 'widgets', prefix: 'W' },
          { path: 'icons', prefix: 'Icon', pathPrefix: false },
        ],
      },
    }, tempDir)

    expect(config.components?.source).toEqual([
      resolve(tempDir, 'shared'),
      { path: resolve(tempDir, 'widgets'), prefix: 'W' },
      { path: resolve(tempDir, 'icons'), prefix: 'Icon', pathPrefix: false },
    ])
  })

  it('passes through arbitrary user data', async () => {
    writeFileSync(
      join(tempDir, 'maizzle.config.js'),
      'export default { foo: "bar", myData: { nested: true } }'
    )

    const config = await resolveConfig(undefined, tempDir)

    expect(config.foo).toBe('bar')
    expect((config as any).myData).toEqual({ nested: true })
  })

  it('does not carry resolved paths over to the next call', async () => {
    await resolveConfig({ root: 'emails' }, join(tempDir, 'first'))
    const config = await resolveConfig({}, join(tempDir, 'second'))

    expect(config.css?.base).toBeUndefined()
    expect(config.static?.source).toEqual([resolve(tempDir, 'second/public/**/*.*').replace(/\\/g, '/')])
  })

  it('does not carry changes to a resolved config over to the next call', async () => {
    const config = await resolveConfig({}, tempDir)
    config.css!.inline = false

    expect((await resolveConfig({}, tempDir)).css?.inline).toBe(true)
  })

  it('does not modify the config it is given', async () => {
    const config = { components: { source: 'shared' } }
    await resolveConfig(config, tempDir)

    expect(config).toEqual({ components: { source: 'shared' } })
  })
})
