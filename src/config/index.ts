import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname, extname, join } from 'pathe'
import { createJiti } from 'jiti'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createDefu } from 'defu'

// defu that replaces arrays: if user provides content: ['x'], it replaces the default, not appends
const merge = createDefu((obj, key, value) => {
  if (Array.isArray(obj[key])) {
    obj[key] = value
    return true
  }
})
import { defaults } from './defaults.ts'
import { cloneConfig } from '../utils/cloneConfig.ts'
import type { MaizzleConfig } from '../types/index.ts'

export { defineConfig } from '../composables/defineConfig.ts'
export { defaults } from './defaults.ts'

const CONFIG_FILES = [
  'maizzle.config.ts',
  'maizzle.config.js',
]

/**
 * Resolve the Maizzle config.
 *
 * Always loads from the config file on disk (maizzle.config.{ts,js}),
 * then merges the programmatic config on top, then fills in defaults.
 */
export async function resolveConfig(
  config?: Partial<MaizzleConfig> | string,
  cwd: string = process.cwd(),
): Promise<MaizzleConfig> {
  // If a string path was provided, load that specific file
  const fileConfig = await loadConfig(
    typeof config === 'string' ? config : undefined,
    cwd,
  )

  // Programmatic config (object) overrides file config, which overrides defaults
  const programmaticConfig = typeof config === 'object' && config !== null ? config : {}

  return normalizeConfig(programmaticConfig, fileConfig, cwd)
}

/**
 * Resolve config from a programmatic object only — never touches disk.
 *
 * `render()` uses this so a stray `maizzle.config.{ts,js}` in `cwd` can't
 * silently alter output: the config you pass is the config you get, layered
 * over defaults. Callers who want the project's file config load it
 * explicitly via {@link resolveConfig} and pass the result in.
 */
export function resolveConfigObject(
  config?: Partial<MaizzleConfig>,
  cwd: string = process.cwd(),
): MaizzleConfig {
  const programmaticConfig = config && typeof config === 'object' ? config : {}
  return normalizeConfig(programmaticConfig, {}, cwd)
}

/**
 * Merge programmatic config over file config over defaults, then resolve
 * filesystem paths (root, content, static, components) relative to cwd/root.
 */
function normalizeConfig(
  programmaticConfig: Partial<MaizzleConfig>,
  fileConfig: Partial<MaizzleConfig>,
  cwd: string,
): MaizzleConfig {
  // Clone defaults, since the merged config keeps references to the objects in them
  const merged = merge(programmaticConfig, fileConfig, cloneConfig(defaults)) as MaizzleConfig

  // Check if root was explicitly provided before resolving
  const hasExplicitRoot = !!(programmaticConfig.root ?? fileConfig.root)

  // Resolve root to an absolute path (defaults to cwd)
  const root = resolve(cwd, merged.root ?? '.')
  merged.root = root

  // Resolve content patterns relative to root
  if (merged.content) {
    merged.content = merged.content.map(p => {
      // Skip already-absolute or negated patterns
      if (p.startsWith('/') || p.startsWith('!')) return p
      return resolve(root, p)
    })
  }

  // Resolve static source patterns relative to root
  if (merged.static?.source) {
    merged.static.source = merged.static.source.map(p => {
      if (p.startsWith('/') || p.startsWith('!')) return p
      return resolve(root, p)
    })
  }

  /**
   * Resolve components.source paths relative to cwd (not root), since extra
   * component dirs often live outside the root directory. String
   * entries → resolve in-place. Object entries → resolve
   * `path`, preserve `prefix`/`pathPrefix`.
   */
  if (merged.components?.source) {
    const dirs = Array.isArray(merged.components.source)
      ? merged.components.source
      : [merged.components.source]

    const source = dirs.map(entry => {
      if (typeof entry === 'string') {
        return entry.startsWith('/') ? entry : resolve(cwd, entry)
      }
      return {
        ...entry,
        path: entry.path.startsWith('/') ? entry.path : resolve(cwd, entry.path),
      }
    })
    merged.components = { ...merged.components, source }
  }

  /**
   * Default css.base to root when root is explicitly set, so Tailwind resolves
   * @source from the right directory. When root is not set, leave
   * css.base undefined so Tailwind uses its own default (the
   * template file's directory).
   */
  if (hasExplicitRoot && !merged.css?.base) {
    if (!merged.css) merged.css = {}
    merged.css.base = root
  }

  return merged
}

/**
 * Whether Node can natively `import()` this file as ESM — true for `.mjs`
 * and for `.js` whose nearest package.json declares `"type": "module"`.
 * jiti hands such files to Node's native loader, which caches them in the
 * (unbustable) module registry, so we import them ourselves with a fresh
 * query instead. Everything else (CJS, TS) goes through jiti.
 */
export function isNativeESM(absolutePath: string): boolean {
  const ext = extname(absolutePath)
  if (ext === '.mjs') return true
  if (ext === '.cjs' || ext === '.ts' || ext === '.mts' || ext === '.cts') return false

  let dir = dirname(absolutePath)
  for (;;) {
    const pkgPath = join(dir, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        return JSON.parse(readFileSync(pkgPath, 'utf-8')).type === 'module'
      } catch {
        return false
      }
    }
    const parent = dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

/**
 * Monotonic nonce appended to native-import URLs so each load is fresh even
 * when two reloads land in the same millisecond.
 */
let configLoadNonce = 0

async function importConfig(absolutePath: string, jiti: ReturnType<typeof createJiti>): Promise<MaizzleConfig> {
  if (isNativeESM(absolutePath)) {
    const url = `${pathToFileURL(absolutePath).href}?t=${Date.now()}-${configLoadNonce++}`
    const mod = await import(url) as any
    return mod.default ?? mod
  }

  /**
   * jiti loads CommonJS files through Node, which caches them, so config
   * changes would be ignored until restarting. When forced to transpile
   * the file, jiti evaluates it by itself and we get a fresh config.
   */
  const mod = await (['.js', '.cjs'].includes(extname(absolutePath))
    ? jiti.evalModule(readFileSync(absolutePath, 'utf-8'), { filename: absolutePath, async: true, forceTranspile: true })
    : jiti.import(absolutePath)) as any
  return mod.default ?? mod
}

async function loadConfig(
  configPath?: string,
  cwd: string = process.cwd(),
): Promise<MaizzleConfig> {
  const jiti = createJiti(fileURLToPath(import.meta.url), { moduleCache: false })

  // If an explicit path was provided, use it directly
  if (configPath) {
    const absolutePath = resolve(cwd, configPath)

    if (!existsSync(absolutePath)) {
      throw new Error(`Config file not found: ${absolutePath}`)
    }

    return importConfig(absolutePath, jiti)
  }

  // Otherwise scan cwd for known config file names
  for (const filename of CONFIG_FILES) {
    const filepath = resolve(cwd, filename)

    if (existsSync(filepath)) {
      return importConfig(filepath, jiti)
    }
  }

  // No config file found, return empty (defaults will be applied by resolveConfig)
  return {}
}
