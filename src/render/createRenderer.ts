import { dirname, isAbsolute, relative as relPath, resolve } from 'node:path'
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isLaravel } from '../utils/detect.ts'
import { rowSourceLocation } from './plugins/rowSourceLocation.ts'
import { rawExtract } from './plugins/rawExtract.ts'
import { codeBlockExtract } from './plugins/codeBlockExtract.ts'
import { markdownExtract } from './plugins/markdownExtract.ts'
import { previewProps } from './plugins/previewProps.ts'
import { createServer, mergeConfig, normalizePath, type InlineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import Markdown from 'unplugin-vue-markdown/vite'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { unheadVueComposablesImports } from '@unhead/vue'
import { defu as merge } from 'defu'
import { glob, globSync } from 'tinyglobby'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createHead } from '@unhead/vue/server'
import { MaizzleConfigKey } from '../composables/useConfig.ts'
import { RenderContextKey } from '../composables/renderContext.ts'
import { componentNameFromPath, type NormalizedComponentSource } from '../utils/componentSources.ts'
import { shikiToCodeBlock } from '../components/utils.ts'
import { outputMarkers } from '../utils/output-markers.ts'
import type { Component, InjectionKey } from 'vue'
import type { MaizzleConfig, MarkdownConfig, VueConfig } from '../types/index.ts'
import type { MarkdownExit } from 'markdown-exit'
import type { RenderContext } from '../composables/renderContext.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))

const vuePkgDir = dirname(fileURLToPath(import.meta.resolve('vue/package.json')))
const vueServerRendererPkgDir = dirname(fileURLToPath(import.meta.resolve('@vue/server-renderer/package.json')))
const unheadVuePkgDir = resolve(dirname(fileURLToPath(import.meta.resolve('@unhead/vue'))), '..')
const vueRouterPkgDir = dirname(fileURLToPath(import.meta.resolve('vue-router/package.json')))

export interface RenderedTemplate {
  html: string
  doctype?: string
  templateConfig: MaizzleConfig
  sfcEventHandlers: RenderContext['sfcEventHandlers']
  plaintext?: RenderContext['plaintext']
  outputPath?: RenderContext['outputPath']
  tailwindBlocks?: RenderContext['tailwindBlocks']
  raw?: RenderContext['raw']
  /** Per-render nonce of the output markers, for `stripForHtml` / `stripForPlaintext`. */
  nonce?: RenderContext['nonce']
  /**
   * Absolute paths of every project file in the template's module
   * import closure (the template itself, its components, imported
   * modules). Undefined for virtual/pre-compiled renders where no
   * file entry exists.
   */
  sourceFiles?: string[]
}

export interface Renderer {
  render(input: string | Component, config: MaizzleConfig, opts?: { source?: string; props?: Record<string, any> }): Promise<RenderedTemplate>
  invalidate(filePath: string): Promise<void>
  invalidateAll(): Promise<void>
  close(): Promise<void>
}

export interface CreateRendererOptions {
  /** Generate .d.ts files for auto-imports and components (default: false) */
  dts?: boolean
  /** Options passed to unplugin-vue-markdown */
  markdown?: MarkdownConfig
  /** Root directory for resolving user component dirs and .d.ts output */
  root?: string
  /**
   * Additional component sources to register for auto-import. Already
   * normalized — pass through `normalizeComponentSources()` first.
   */
  componentDirs?: NormalizedComponentSource[]
  /** User Vite config options to merge into the internal SSR server */
  vite?: InlineConfig
  /**
   * Extra tags to treat as native custom elements (in addition to the
   * built-in `amp-*`), so the compiler skips component resolution for them.
   */
  customElements?: VueConfig['customElements']
}

/**
 * Build a predicate from the user's `vue.customElements` option. Accepts an
 * exact tag name, a `RegExp`, an array of either, or a predicate function.
 */
function toCustomElementPredicate(
  value: VueConfig['customElements'],
): (tag: string) => boolean {
  if (typeof value === 'function') return value
  if (value == null) return () => false

  const patterns = Array.isArray(value) ? value : [value]
  const exact = new Set<string>()
  const regexes: RegExp[] = []
  for (const pattern of patterns) {
    if (pattern instanceof RegExp) {
      /**
       * Strip `g`/`y` flags: `test()` on a global/sticky regex advances
       * `lastIndex`, so reusing the user's instance across tags would
       * match intermittently. Clone without them (and don't mutate the
       * user's regex) — for a tag test these flags carry no useful meaning.
       */
      regexes.push(new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '')))
    }
    else exact.add(pattern)
  }

  return (tag: string) => exact.has(tag) || regexes.some(re => re.test(tag))
}

/**
 * Lightweight Vite SSR loader for rendering Vue SFC email templates.
 *
 * Uses only Vue + unplugin for component/auto-import resolution.
 * Tailwind CSS compilation is handled by the transformer pipeline.
 */
export async function createRenderer(
  options: CreateRendererOptions = {},
): Promise<Renderer> {
  const { dts = false, markdown: markdownOptionsRaw, root = process.cwd(), componentDirs = [], vite: userViteConfig, customElements } = options
  const isUserCustomElement = toCustomElementPredicate(customElements)
  const { shikiTheme = 'github-light', markdownSetup: userMarkdownSetup, ...restMarkdownConfig } = markdownOptionsRaw ?? {}

  /**
   * Sources without an explicit prefix get registered via unplugin's `dirs`
   * (folder name auto-namespaces). Sources with an explicit `prefix` are
   * registered through a custom resolver below so we fully control naming.
   */
  const dirSources = componentDirs.filter(s => s.prefix === undefined)
  const prefixedSources = componentDirs.filter(s => s.prefix !== undefined)

  /**
   * Absolute component dirs — used to skip auto-wrapping `.md` files that
   * are imported as reusable components (vs. entry-point email templates).
   */
  const componentDirsAbs = [resolve(root, 'components'), ...componentDirs.map(s => s.path)]

  const dtsDir = isLaravel()
    ? resolve(process.cwd(), 'resources/js/types/maizzle')
    : resolve(root, '.maizzle')

  /**
   * Built-in framework components live at this path. When a user provides
   * a top-level file with the same (PascalCased) basename, drop the
   * built-in from unplugin's scan so the user's component is the only
   * candidate. This avoids the "naming conflicts" warning and the
   * alphabetical-glob ordering pitfall that decides who wins when
   * both are present in `dirs`.
   */
  const frameworkComponentsDir = resolve(__dirname, '../components')

  function topLevelBasenamesLower(dir: string): Set<string> {
    if (!existsSync(dir)) return new Set()
    const files = globSync(['*.vue', '*.md'], { cwd: dir, absolute: false })
    return new Set(files.map(f => f.replace(/\.(vue|md)$/, '').toLowerCase()))
  }

  const frameworkFiles = globSync(['*.vue', '*.md'], { cwd: frameworkComponentsDir, absolute: false })
  const frameworkByLower = new Map(
    frameworkFiles.map(f => [f.replace(/\.(vue|md)$/, '').toLowerCase(), f]),
  )

  const shadowedNames = new Set<string>()
  for (const dir of [resolve(root, 'components'), ...dirSources.map(s => s.path)]) {
    for (const lower of topLevelBasenamesLower(dir)) {
      if (frameworkByLower.has(lower)) shadowedNames.add(lower)
    }
  }

  const frameworkExcludes = [...shadowedNames]
    .map(lower => `${frameworkComponentsDir}/${frameworkByLower.get(lower)}`)

  /**
   * Pre-scanned name → absolute-path map for prefixed sources. Rebuilt
   * on file add/unlink via the watcher hook plugin further down. Drives
   * the runtime resolver and the d.ts we emit for IDE autocompletion.
   */
  const prefixedNameMap = new Map<string, string>()

  async function scanPrefixedSources(): Promise<void> {
    prefixedNameMap.clear()
    const seen = new Map<string, string>()
    for (const source of prefixedSources) {
      const files = await glob(['**/*.vue', '**/*.md'], { cwd: source.path, absolute: true })
      for (const file of files) {
        const name = componentNameFromPath({
          filePath: file,
          dirRoot: source.path,
          prefix: source.prefix,
          pathPrefix: source.pathPrefix,
        })
        const existing = seen.get(name)
        if (existing && existing !== file) {
          throw new Error(
            `[maizzle] Component name collision: "${name}" resolved from both "${existing}" and "${file}". `
            + 'Rename one of the files or split them into separate sources with distinct prefixes.',
          )
        }
        seen.set(name, file)
        prefixedNameMap.set(name, file)
      }
    }
  }

  await scanPrefixedSources()

  const prefixedResolver = (name: string) => prefixedNameMap.get(name)

  /**
   * unplugin-vue-components' own d.ts only covers components found via
   * `dirs`; its `types` option emits named-import entries which break
   * for SFC `default` exports. Write a sibling d.ts for prefixed
   * sources so editors get correct autocompletion via TypeScript
   * interface merging on `vue.GlobalComponents`.
   */
  const prefixedDtsPath = resolve(dtsDir, 'prefixed-components.d.ts')

  function writePrefixedDts(): void {
    if (!dts) return
    if (prefixedNameMap.size === 0) {
      if (existsSync(prefixedDtsPath)) rmSync(prefixedDtsPath)
      return
    }
    const dtsBase = dirname(prefixedDtsPath)
    mkdirSync(dtsBase, { recursive: true })
    const lines = Array.from(prefixedNameMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, file]) => {
        const relativePath = relPath(dtsBase, file).replace(/\\/g, '/')
        const importPath = relativePath.startsWith('.') ? relativePath : `./${relativePath}`
        return `    ${name}: typeof import('${importPath}')['default']`
      })
      .join('\n')
    writeFileSync(
      prefixedDtsPath,
      `/* eslint-disable */\n// @ts-nocheck\n// biome-ignore lint: disable\n// oxlint-disable\n// Generated by Maizzle for prefixed component sources\n\nexport {}\n\n/* prettier-ignore */\ndeclare module 'vue' {\n  export interface GlobalComponents {\n${lines}\n  }\n}\n`,
    )
  }

  writePrefixedDts()

  /**
   * Type Maizzle's custom HTML attributes, so editors can autocomplete
   * them on HTML tags and on components that pass them through.
   */
  if (dts) {
    mkdirSync(dtsDir, { recursive: true })
    writeFileSync(
      resolve(dtsDir, 'attributes.d.ts'),
      `/* eslint-disable */\n// biome-ignore lint: disable\n// oxlint-disable\n// Generated by Maizzle for custom HTML attributes\n\nexport {}\n\n/* prettier-ignore */\ndeclare module 'vue' {\n  interface HTMLAttributes {\n    /** Keep this element's URLs as authored, without prepending \`url.base\`. */\n    'no-base-url'?: boolean\n  }\n  interface AllowedComponentProps {\n    /** Keep this element's URLs as authored, without prepending \`url.base\`. */\n    'no-base-url'?: boolean\n  }\n}\n`,
    )
  }

  /**
   * Watches prefixed source dirs and rebuilds {@link prefixedNameMap} when
   * files are added/removed. Vite's watcher already covers `dirSources`
   * via unplugin-vue-components' own filesystem hooks.
   */
  const prefixedSourceWatcher: Plugin | null = prefixedSources.length > 0
    ? {
      name: 'maizzle:prefixed-component-watcher',
      configureServer(server) {
        for (const source of prefixedSources) {
          server.watcher.add(source.path)
        }
        const refresh = async (file: string) => {
          if (!prefixedSources.some(s => file.startsWith(`${s.path}/`))) return
          if (!/\.(vue|md)$/.test(file)) return
          await scanPrefixedSources()
          writePrefixedDts()
        }
        server.watcher.on('add', refresh)
        server.watcher.on('unlink', refresh)
      },
    }
    : null

  const VIRTUAL_SFC_ID = 'virtual:maizzle-sfc.vue'
  let virtualSfcSource = ''

  /**
   * String templates share one virtual module id, so overlapping renders
   * on the same renderer would overwrite each other's source before Vite
   * loads it. Serialize the set-source → load critical section behind a
   * promise chain; renderToString still runs concurrently outside it.
   * One id keeps the module graph and plugin-vue's descriptor cache
   * bounded, which per-render ids would not.
   */
  let virtualSfcLock: Promise<void> = Promise.resolve()

  /**
   * Per-render source overrides keyed by template module id. Lets the
   * build's beforeRender event rewrite a template's source before compile
   * while keeping the real file id — so relative imports, asset URLs and
   * component resolution still resolve against the actual file location
   * (which the virtual-SFC path can't do).
   */
  const sourceOverrides = new Map<string, string>()

  /**
   * Never load the host project's vite.config.ts here. Doing so pulls
   * every host plugin (Nitro, TanStack Start, the Maizzle plugin
   * itself, …) into this isolated SSR pipeline, where they override
   * env factories, re-trigger configureServer hooks, and break
   * Vite's hot channel wiring. Users who need extra Vite plugins
   * for SSR pass them explicitly via the `vite` option.
   */
  const maizzleConfig: InlineConfig = {
    configFile: false,
    /**
     * Without an explicit root, Vite roots this SSR server at
     * process.cwd() and its watcher recursively watches the entire host
     * project — on large projects this exhausts inotify watch limits.
     * The renderer only needs its watcher for component dirs (unplugin
     * d.ts regeneration); template invalidation is driven externally via
     * invalidateAll(). Root at the Maizzle root instead; component dirs
     * outside it are re-added to the watcher after createServer below.
     */
    root: resolve(root),
    plugins: [
      rawExtract(),
      codeBlockExtract(),
      markdownExtract(),
      rowSourceLocation(),
      {
        name: 'maizzle:virtual-sfc',
        resolveId(id) {
          if (id === VIRTUAL_SFC_ID) return id
        },
        load(id) {
          if (id === VIRTUAL_SFC_ID) return virtualSfcSource
        },
      },
      {
        name: 'maizzle:source-override',
        load(id) {
          const override = sourceOverrides.get(id)
          if (override !== undefined) return override
        },
      },
      vue({
        include: [/\.vue$/, /\.md$/],
        template: {
          transformAssetUrls: false,
          compilerOptions: {
            /**
             * Keep template whitespace intact — the default `condense`
             * mode collapses/strips whitespace between tags,
             * which can alter plaintext output.
             */
            whitespace: 'preserve',
            /**
             * AMP4Email tags (<amp-carousel>, <amp-img>, <amp-list> ...)
             * render verbatim — skip the component resolver. Users who
             * want to wrap an amp tag in a Vue component should register
             * it under a PascalCase name (e.g. `components/AmpCarousel.vue`
             * → `<AmpCarousel>`).
             *
             * User-defined tags (config `vue.customElements`, e.g. VML `v:*`)
             * extend this — they render verbatim for the same reason.
             */
            isCustomElement: (tag: string) => tag.startsWith('amp-') || isUserCustomElement(tag),
          },
        },
      }),
      Markdown(merge(restMarkdownConfig, {
        headEnabled: true,
        wrapperDiv: false,
        wrapperClasses: 'prose',
        wrapperComponent: (id: string, raw: string) => {
          const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1]
          const layout = fm?.match(/^[ \t]*layout[ \t]*:[ \t]*['"]?([A-Za-z][\w-]*|false|none)['"]?[ \t]*$/m)?.[1]
          if (layout === 'false' || layout === 'none') return null
          if (layout) return layout
          /**
           * No `layout:` set — default to the built-in `MarkdownLayout`
           * for entry-template `.md` files. Skip for `.md` files inside
           * component dirs, which are reusable fragments imported into
           * other templates.
           */
          const inComponentDir = componentDirsAbs.some(d => id === d || id.startsWith(`${d}/`))
          return inComponentDir ? null : 'MarkdownLayout'
        },
        markdownOptions: {
          async highlight(code: string, lang: string) {
            const { codeToHtml } = await import('shiki')
            try {
              return await codeToHtml(code, { lang, theme: shikiTheme })
            } catch {
              return ''
            }
          },
        },
        /**
         * Run the user's `markdownSetup` first (defu would otherwise drop the
         * built-in one when both are functions), then always install the
         * email-safe code-block wrapping on top — mirroring the `<Markdown>`
         * component so `.md` templates and the component behave identically.
         */
        async markdownSetup(md: MarkdownExit) {
          // `md` is cast because unplugin-vue-markdown bundles its own
          // markdown-exit copy, so its `MarkdownExit` is nominally distinct
          // from ours despite being structurally identical.
          await userMarkdownSetup?.(md as unknown as Parameters<NonNullable<typeof userMarkdownSetup>>[0])

          const defaultFence = md.renderer.rules.fence!
          md.renderer.rules.fence = (...args) =>
            Promise.resolve(defaultFence(...args)).then(shikiToCodeBlock)

          const defaultCodeBlock = md.renderer.rules.code_block!
          md.renderer.rules.code_block = (...args) => shikiToCodeBlock(defaultCodeBlock(...args) as string)
        },
      })),
      AutoImport({
        dirs: [
          resolve(__dirname, '../composables'),
          resolve(__dirname, '../filters'),
        ],
        imports: ['vue', unheadVueComposablesImports],
        /**
         * unplugin-auto-import's default `include` doesn't match `.md`, so
         * auto-imports (Vue, unhead and Maizzle composables/filters) were
         * never injected into Markdown templates — `useConfig()` and friends
         * threw at runtime. Extend the default list with `.md` (and its
         * `?vue` script sub-requests) to mirror the `.md` coverage the
         * Components plugin already declares below.
         */
        include: [/\.[jt]sx?$/, /\.vue$/, /\.vue\?vue/, /\.md$/, /\.md\?vue/],
        dts: dts ? resolve(dtsDir, 'auto-imports.d.ts') : false,
        /**
         * Don't pre-bundle auto-imported packages for the browser, we only
         * render via SSR. Vite writes them to a shared cache directory,
         * and renderers running in parallel would fail to replace it.
         */
        viteOptimizeDeps: false,
      }),
      Components({
        extensions: ['vue', 'md'],
        include: [/\.vue$/, /\.vue\?vue/, /\.md$/],
        dirs: [
          frameworkComponentsDir,
          resolve(root, 'components'),
          ...dirSources.map(s => s.path),
        ],
        /**
         * Drop built-in component files whose name the user has shadowed.
         * This makes the user's version the only match — no "naming
         * conflicts" warning, no glob-ordering games.
         */
        globsExclude: frameworkExcludes,
        directoryAsNamespace: true,
        collapseSamePrefixes: true,
        resolvers: prefixedSources.length > 0 ? [prefixedResolver] : undefined,
        dts: dts ? resolve(dtsDir, 'components.d.ts') : false,
      }),
      previewProps(resolve(__dirname, './withPreviewProps')),
      ...(prefixedSourceWatcher ? [prefixedSourceWatcher] : []),
    ],
    resolve: {
      alias: {
        'vue/server-renderer': resolve(vueServerRendererPkgDir, 'dist/server-renderer.esm-bundler.js'),
        'vue': resolve(vuePkgDir, 'dist/vue.runtime.esm-bundler.js'),
        'vue-router': vueRouterPkgDir,
        '@unhead/vue/server': resolve(unheadVuePkgDir, 'dist/server.mjs'),
        '@unhead/vue': resolve(unheadVuePkgDir, 'dist/index.mjs'),
      },
    },
    server: {
      middlewareMode: true,
      hmr: false,
      /**
       * Watcher is required so unplugin-vue-components and unplugin-auto-import
       * detect added/removed component files and rewrite their .d.ts on the fly.
       * (We only render via SSR — HMR is off, but chokidar still drives plugins.)
       */
      fs: {
        allow: [process.cwd(), root, ...componentDirs.map(s => s.path), vuePkgDir, vueServerRendererPkgDir, unheadVuePkgDir, vueRouterPkgDir],
      },
    },
    appType: 'custom',
    logLevel: 'silent',
    optimizeDeps: {
      noDiscovery: true,
    },
  }

  /**
   * Merge user's vite config (from config.vite) under Maizzle's config.
   * mergeConfig(a, b) → b overrides a for scalars, arrays concatenate.
   * This ensures Maizzle's critical settings (middlewareMode, appType,
   * etc.) always win, while user plugins and other options remain.
   */
  const finalConfig = userViteConfig
    ? mergeConfig(userViteConfig, maizzleConfig)
    : maizzleConfig

  const server = await createServer(finalConfig)

  /**
   * With the narrowed root above, component dirs outside the Maizzle root
   * are no longer covered by the root watch — add them explicitly so
   * unplugin still sees add/unlink events.
   */
  for (const dir of [resolve(root, 'components'), ...dirSources.map(s => s.path)]) {
    server.watcher.add(dir)
  }

  /**
   * Walk the SSR module graph from a template entry and collect every
   * project file it (transitively) imports — components resolved by
   * unplugin appear as real static imports, so built-ins and userland
   * components are all reachable here. node_modules deps are skipped.
   */
  function collectSourceFiles(entryFile: string): string[] | undefined {
    const mods = server.moduleGraph.getModulesByFile(normalizePath(entryFile))
    if (!isAbsolute(entryFile) || !mods || mods.size === 0) return undefined
    const builtinsDir = normalizePath(frameworkComponentsDir)
    const files = new Set<string>()
    const visited = new Set<unknown>()
    const queue = [...mods]
    while (queue.length) {
      const m = queue.pop() as any
      if (!m || visited.has(m)) continue
      visited.add(m)
      const file = normalizePath(m.file)
      /**
       * Prune node_modules subtrees (their imports can't be project
       * files), but keep the framework's own built-in components
       * (in node_modules when installed from npm).
       */
      if (file.includes('/node_modules/') && !file.startsWith(`${builtinsDir}/`)) continue
      if (isAbsolute(file)) files.add(file)
      /**
       * Traversal is tracked per module node, not per file, so virtual
       * modules (no real file) and query variants of an already-seen file
       * still contribute their imports.
       */
      for (const dep of [...m.ssrImportedModules, ...m.importedModules]) queue.push(dep)
    }
    return [...files]
  }

  return {
    async render(input: string | Component, config: MaizzleConfig, opts?: { source?: string; props?: Record<string, any> }): Promise<RenderedTemplate> {
      let component: Component
      let configKey: InjectionKey<MaizzleConfig>
      let contextKey: InjectionKey<RenderContext>
      let entryFile: string | undefined

      if (typeof input === 'string') {
        /**
         * String input goes through Vite — must use ssrLoadModule for
         * injection keys so they share the same module instance as SFC.
         */
        const configModule = await server.ssrLoadModule(resolve(__dirname, '../composables/useConfig'))
        const contextModule = await server.ssrLoadModule(resolve(__dirname, '../composables/renderContext'))
        configKey = configModule.MaizzleConfigKey
        contextKey = contextModule.RenderContextKey

        if (input.includes('<template') || input.includes('<script')) {
          const previous = virtualSfcLock
          let release!: () => void
          virtualSfcLock = new Promise<void>(resolve => { release = resolve })
          await previous
          try {
            virtualSfcSource = input
            const mod = server.moduleGraph.getModuleById(VIRTUAL_SFC_ID)
            if (mod) server.moduleGraph.invalidateModule(mod)
            component = (await server.ssrLoadModule(VIRTUAL_SFC_ID)).default
          } finally {
            release()
          }
        } else {
          /**
           * Vite resolves symlinks and plugins can add a query, so the module
           * can have a different path than the input. Overrides must use the
           * exact id: Vue loads a template's <style> and <script> blocks
           * from the same path, with a query, and they need their own code.
           */
          const mod = await server.moduleGraph.ensureEntryFromUrl(input, true)
          entryFile = mod.id!.split('?')[0]

          /**
           * A beforeRender handler may have rewritten the source. Register it
           * under the real path id and invalidate so ssrLoadModule compiles
           * the override; clear + invalidate afterwards so the override never
           * leaks into a later render of the same path.
           */
          const hasOverride = opts?.source !== undefined
          // Vue compiles some blocks as separate modules of the same file, like <script lang="tsx">
          const invalidateFile = () => {
            for (const m of server.moduleGraph.getModulesByFile(mod.file!)!) server.moduleGraph.invalidateModule(m)
          }
          if (hasOverride) {
            sourceOverrides.set(mod.id!, opts!.source!)
            invalidateFile()
          }
          try {
            component = (await server.ssrLoadModule(input)).default
          } finally {
            if (hasOverride) {
              sourceOverrides.delete(mod.id!)
              invalidateFile()
            }
          }
        }
      } else {
        // Pre-compiled component — use directly imported keys
        component = input
        configKey = MaizzleConfigKey
        contextKey = RenderContextKey
      }

      const renderContext: RenderContext = {
        doctype: undefined,
        sfcConfig: undefined,
        sfcEventHandlers: [],
      }

      const head = createHead({ disableDefaults: true })
      const app = createSSRApp(component, opts?.props)
      app.use(head)

      // Register user Vue plugins, directives, and global properties
      if (config.vue) {
        const plugins = typeof config.vue.plugins === 'function'
          ? config.vue.plugins()
          : config.vue.plugins ?? []
        for (const plugin of plugins) {
          app.use(plugin)
        }
        for (const [name, directive] of Object.entries(config.vue.directives ?? {})) {
          app.directive(name, directive)
        }
        Object.assign(app.config.globalProperties, config.vue.globalProperties)
      }

      app.provide(configKey, config)
      app.provide(contextKey, renderContext)

      const ssrContext: Record<string, any> = {}
      let html: string = await renderToString(app, ssrContext)

      const { headTags, bodyTags, bodyTagsOpen, htmlAttrs, bodyAttrs } = head.render()

      // Inject head entries into the rendered HTML
      if (htmlAttrs) {
        html = html.replace(/<html([^>]*)>/, `<html$1 ${htmlAttrs}>`)
      }
      if (headTags) {
        html = html.replace('</head>', `${headTags}\n</head>`)
      }
      if (bodyAttrs) {
        html = html.replace(/<body([^>]*)>/, `<body$1 ${bodyAttrs}>`)
      }
      if (bodyTagsOpen) {
        html = html.replace(/<body([^>]*)>/, `<body$1>\n${bodyTagsOpen}`)
      }
      if (bodyTags) {
        html = html.replace('</body>', `${bodyTags}\n</body>`)
      }

      /**
       * Strip Vue SSR fragment markers + teleport anchor comments. These
       * are rendering hygiene, not transformer concerns — must run
       * regardless of `useTransformers` state. Fragment markers contain
       * `-->`, which would prematurely terminate MSO conditional
       * comments downstream — including in the DOM round-trip below,
       * whose parser would otherwise close `<!--[if mso]>` at a
       * marker's `-->` and mangle the conditional on re-serialize.
       */
      const stripSsrMarkers = (str: string) => str
        .replaceAll('<!--[-->', '')
        .replaceAll('<!--]-->', '')
        .replaceAll('<!--teleport start anchor-->', '')
        .replaceAll('<!--teleport anchor-->', '')
        .replaceAll('<!--teleport start-->', '')
        .replaceAll('<!--teleport end-->', '')

      html = stripSsrMarkers(html)

      // Inject SSR teleport content into their target elements
      const hasTeleports = ssrContext.teleports && Object.keys(ssrContext.teleports).length > 0
      const hasFonts = (renderContext.fonts?.length ?? 0) > 0

      if (hasTeleports || hasFonts) {
        const { parse: parseDom, serialize: serializeDom, walk } = await import('../utils/ast/index.ts')
        let dom = parseDom(html)

        if (hasTeleports) {
          for (const [rawTarget, content] of Object.entries(ssrContext.teleports) as [string, string][]) {
            const prepend = rawTarget.endsWith(':start')
            const target = prepend ? rawTarget.slice(0, -6) : rawTarget
            const targetChildren = parseDom(stripSsrMarkers(content))

            walk(dom, (node) => {
              const el = node as import('domhandler').Element

              if (!el.name) return

              const matched
                = target === el.name
                || (target.startsWith('#') && el.attribs?.id === target.slice(1))
                || (target.startsWith('.') && el.attribs?.class?.split(/\s+/).includes(target.slice(1)))

              if (matched) {
                for (const child of targetChildren) {
                  child.parent = el as any
                }

                el.children = prepend
                  ? [...targetChildren, ...el.children] as any
                  : [...el.children, ...targetChildren] as any
              }
            })
          }
        }

        if (hasFonts) {
          const { injectFonts } = await import('./injectFonts.ts')
          injectFonts(dom, renderContext.fonts!, parseDom, walk)
        }

        html = serializeDom(dom)
      }

      // Inject preheader text from usePreheader() composable
      if (renderContext.preheader) {
        const { text, fillerCount } = renderContext.preheader
        const filler = '\u2007\uFEFF\u034F '.repeat(fillerCount)
        const [start, end] = outputMarkers(renderContext, 'HO')
        const previewHtml = `${start}<div style="display:none">${text}${filler}\u00A0</div>${end}`
        html = html.replace(/<body([^>]*)>/, `<body$1>${previewHtml}`)
      }

      const sourceFiles = entryFile ? collectSourceFiles(entryFile) : undefined

      return {
        html,
        doctype: renderContext.doctype,
        sourceFiles,
        /**
         * Layer sfcConfig over config — sfcConfig is a partial override
         * emitted by composables (defineConfig, useTransformers, etc.).
         * A naive replacement (`sfcConfig ?? config`) drops defaults
         * from the resolved config when the SFC only sets a single
         * key, since the composables' inject() of globalConfig can
         * return `{}` in dev when ssrLoadModule and the SFC's
         * auto-imported module resolve to different module
         * instances (different Symbols).
         */
        templateConfig: renderContext.sfcConfig ? merge(renderContext.sfcConfig, config) : config,
        sfcEventHandlers: renderContext.sfcEventHandlers,
        plaintext: renderContext.plaintext,
        outputPath: renderContext.outputPath,
        tailwindBlocks: renderContext.tailwindBlocks,
        raw: renderContext.raw,
        nonce: renderContext.nonce,
      }
    },

    async invalidate(filePath: string): Promise<void> {
      const mod = await server.moduleGraph.getModuleByUrl(filePath)
      if (mod) {
        server.moduleGraph.invalidateModule(mod)
      }
    },

    async invalidateAll(): Promise<void> {
      for (const mod of server.moduleGraph.idToModuleMap.values()) {
        server.moduleGraph.invalidateModule(mod)
      }
    },

    async close(): Promise<void> {
      await server.close()
      /**
       * unplugin-auto-import schedules a 500ms-throttled, fire-and-forget
       * d.ts write on its first scan. server.close() doesn't drain that
       * pending write, so callers tearing down the working dir right
       * after close (tests, ephemeral build pipelines) can race the
       * mkdir against a missing parent directory. Wait one throttle
       * window past close so the lingering write resolves while
       * the dir still exists.
       */
      if (dts) {
        await new Promise(resolve => setTimeout(resolve, 600))
      }
    },
  }
}
