import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import type { ViteDevServer } from 'vite'
import { serve } from '../serve.ts'
import { render } from '../render/index.ts'
import { getActiveRenderer } from '../render/active.ts'
import * as rendererMod from '../render/createRenderer.ts'
import * as emailMod from '../server/email.ts'
import type { Renderer } from '../render/createRenderer.ts'

const realCreateRenderer = rendererMod.createRenderer

describe('serve dev server', () => {
  let tempDir: string
  let server: ViteDevServer | undefined
  const originalCwd = process.cwd()

  beforeEach(() => {
    // The temp folder is a symlink on macOS, but the server uses real paths
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'maizzle-serve-')))
    process.chdir(tempDir)
  })

  afterEach(async () => {
    await server?.close()
    server = undefined
    process.chdir(originalCwd)
    rmSync(tempDir, { recursive: true, force: true })
  })

  const baseUrl = () => server!.resolvedUrls!.local[0].replace(/\/$/, '')

  it('serves static.source directories at /<static.destination>', async () => {
    mkdirSync(join(tempDir, 'images'), { recursive: true })
    writeFileSync(join(tempDir, 'images', 'logo.png'), 'png-bytes')

    server = await serve({ config: { static: { source: ['images/**/*.*'], destination: 'images' } }, port: 3157, silent: true })

    const res = await fetch(`${baseUrl()}/images/logo.png`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('png-bytes')

    expect((await fetch(`${baseUrl()}/images/missing.png`)).status).toBe(404)
  }, 30000)

  it('serves the default public/ directory at / and /public', async () => {
    mkdirSync(join(tempDir, 'public'), { recursive: true })
    writeFileSync(join(tempDir, 'public', 'logo.png'), 'png-bytes')

    server = await serve({ port: 3157, silent: true })

    expect((await fetch(`${baseUrl()}/logo.png`)).status).toBe(200)
    expect((await fetch(`${baseUrl()}/public/logo.png`)).status).toBe(200)
  }, 30000)

  it('serves static files added after the server started', async () => {
    server = await serve({ config: { static: { source: ['images/**/*.*'], destination: 'images' } }, port: 3157, silent: true })

    mkdirSync(join(tempDir, 'images'), { recursive: true })
    writeFileSync(join(tempDir, 'images', 'late.png'), 'late')

    const res = await fetch(`${baseUrl()}/images/late.png`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('late')
  }, 30000)

  it('re-mounts static directories when the config changes', async () => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), "export default { static: { source: ['images/**/*.*'], destination: 'images' } }\n")
    mkdirSync(join(tempDir, 'images'), { recursive: true })
    mkdirSync(join(tempDir, 'assets'), { recursive: true })
    writeFileSync(join(tempDir, 'images', 'a.png'), 'a')
    writeFileSync(join(tempDir, 'assets', 'b.png'), 'b')

    server = await serve({ port: 3157, silent: true })

    expect((await fetch(`${baseUrl()}/images/a.png`)).status).toBe(200)
    expect((await fetch(`${baseUrl()}/assets/b.png`)).status).toBe(404)

    writeFileSync(join(tempDir, 'maizzle.config.js'), "export default { static: { source: ['assets/**/*.*'], destination: 'assets' } }\n")
    server.watcher.emit('change', resolve(tempDir, 'maizzle.config.js'))

    await vi.waitFor(async () => {
      expect((await fetch(`${baseUrl()}/assets/b.png`)).status).toBe(200)
      expect((await fetch(`${baseUrl()}/images/a.png`)).status).toBe(404)
    }, { timeout: 15000, interval: 100 })
  }, 30000)

  it('refreshes the active renderer when the config file changes', async () => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), 'export default {}\n')

    server = await serve({ port: 3157, silent: true })

    const before = getActiveRenderer()
    expect(before).toBeTruthy()

    // Drive the watcher's config-change branch directly.
    server.watcher.emit('change', resolve(tempDir, 'maizzle.config.js'))

    await vi.waitFor(() => {
      const after = getActiveRenderer()
      expect(after).toBeTruthy()
      expect(after).not.toBe(before)
    }, { timeout: 15000, interval: 100 })
  }, 30000)

  it('detects a root-level config change when config.root is a subdirectory', async () => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), 'export default {}\n')
    mkdirSync(join(tempDir, 'emails'), { recursive: true })

    server = await serve({ config: { root: 'emails' }, port: 3157, silent: true })

    const before = getActiveRenderer()

    // Config file lives at cwd, not under root — the watcher must still match it.
    server.watcher.emit('change', resolve(tempDir, 'maizzle.config.js'))

    await vi.waitFor(() => {
      expect(getActiveRenderer()).not.toBe(before)
    }, { timeout: 15000, interval: 100 })
  }, 30000)

  it('serializes rapid config changes so no renderer is leaked', async () => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), 'export default {}\n')

    // Wrap createRenderer to record every instance and whether it was closed.
    // The race closes the same (stale) renderer repeatedly and leaks the
    // intermediate ones; serialized reloads close each before the next.
    const created: Renderer[] = []
    const closed = new Set<Renderer>()
    const spy = vi.spyOn(rendererMod, 'createRenderer').mockImplementation(async (opts) => {
      const r = await realCreateRenderer(opts)
      created.push(r)
      const origClose = r.close.bind(r)
      r.close = async () => { closed.add(r); return origClose() }
      return r
    })

    try {
      server = await serve({ port: 3157, silent: true })
      const before = getActiveRenderer()
      expect(before).toBeTruthy()

      const cfg = resolve(tempDir, 'maizzle.config.js')
      server.watcher.emit('change', cfg)
      server.watcher.emit('change', cfg)

      await vi.waitFor(() => {
        expect(getActiveRenderer()).not.toBe(before)
      }, { timeout: 20000, interval: 100 })

      // Let in-flight reloads settle (close() carries a 600ms dts drain).
      await new Promise(r => setTimeout(r, 2000))

      // Every renderer ever created except the current active one must have
      // been closed. A leaked intermediate renderer fails this.
      const active = getActiveRenderer()
      for (const r of created) {
        if (r !== active) expect(closed.has(r)).toBe(true)
      }
    } finally {
      spy.mockRestore()
    }
  }, 40000)

  it.each([
    ['after', true],
    ['during', false],
  ])('closes every renderer when closed %s a config reload', async (_, waitForReload) => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), 'export default {}\n')

    const open = new Set<Renderer>()
    const spy = vi.spyOn(rendererMod, 'createRenderer').mockImplementation(async (opts) => {
      const renderer = await realCreateRenderer(opts)
      open.add(renderer)
      const close = renderer.close.bind(renderer)
      renderer.close = async () => {
        open.delete(renderer)
        return close()
      }
      return renderer
    })

    try {
      server = await serve({ port: 3157, silent: true })
      const before = getActiveRenderer()

      server.watcher.emit('change', resolve(tempDir, 'maizzle.config.js'))
      if (waitForReload) {
        await vi.waitFor(() => expect(getActiveRenderer()).not.toBe(before), { timeout: 15000, interval: 100 })
      }

      await server.close()
      server = undefined

      // A reload that is still running would create its renderer after this
      await new Promise(r => setTimeout(r, 1500))

      expect(open.size).toBe(0)
      expect(getActiveRenderer()).toBeNull()
    } finally {
      spy.mockRestore()
    }
  }, 30000)

  it('clears the active renderer on close', async () => {
    server = await serve({ port: 3157, silent: true })
    expect(getActiveRenderer()).toBeTruthy()

    await server.close()
    server = undefined

    expect(getActiveRenderer()).toBeNull()
  }, 30000)

  it('emits a template-updated HMR event when a template changes', async () => {
    server = await serve({ port: 3157, silent: true })

    const events: string[] = []
    const origSend = server.ws.send.bind(server.ws)
    server.ws.send = ((payload: any) => {
      if (payload?.type === 'custom') events.push(payload.event)
      return origSend(payload)
    }) as typeof server.ws.send

    server.watcher.emit('change', resolve(tempDir, 'emails/welcome.vue'))

    await vi.waitFor(() => {
      expect(events).toContain('maizzle:template-updated')
    }, { timeout: 15000, interval: 100 })
  }, 30000)

  it('prefers options.host over config.server.host', async () => {
    server = await serve({
      host: '127.0.0.1',
      config: { server: { host: '0.0.0.0' } },
      port: 3157,
      silent: true,
    })

    expect(server.config.server.host).toBe('127.0.0.1')
  }, 30000)

  it('falls back to config.server.host when options.host is undefined', async () => {
    server = await serve({
      config: { server: { host: '127.0.0.1' } },
      port: 3157,
      silent: true,
    })

    expect(server.config.server.host).toBe('127.0.0.1')
  }, 30000)

  it('passes config.vite.server options (watch.ignored) to the dev server', async () => {
    server = await serve({
      config: { vite: { server: { watch: { ignored: ['**/some-share/**'] } } } },
      port: 3157,
      silent: true,
    })

    expect(server.config.server.watch?.ignored).toContain('**/some-share/**')
  }, 30000)

  it('keeps Maizzle fs.allow when config.vite.server.fs.allow is set', async () => {
    server = await serve({
      config: { vite: { server: { fs: { allow: ['/custom/allowed'] } } } },
      port: 3157,
      silent: true,
    })

    // User path merged in, Maizzle's cwd still present (not replaced).
    expect(server.config.server.fs.allow).toContain('/custom/allowed')
    expect(server.config.server.fs.allow).toContain(process.cwd())
  }, 30000)

  it('fires beforeRender/afterRender/afterTransform when rendering a template', async () => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), `
      export default {
        beforeRender({ template }) {
          return template.source.replace('Original', 'BeforeRender')
        },
        afterRender({ html }) {
          return html.replace('BeforeRender', 'AfterRender')
        },
        afterTransform({ html }) {
          return html + '<!-- transformed -->'
        },
      }
    `)
    mkdirSync(join(tempDir, 'emails'), { recursive: true })
    writeFileSync(join(tempDir, 'emails/welcome.vue'), '<template><div>Original</div></template>\n')

    server = await serve({ port: 3157, silent: true })

    const res = await fetch('http://localhost:3157/__maizzle/render/emails/welcome')
    const html = await res.text()

    expect(html).toContain('AfterRender')
    expect(html).not.toContain('Original')
    expect(html).toContain('<!-- transformed -->')
  }, 30000)

  it('applies plaintext.options in the plaintext preview', async () => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), `
      export default {
        plaintext: { options: { ignoreTags: ['b'] } },
      }
    `)
    mkdirSync(join(tempDir, 'emails'), { recursive: true })
    writeFileSync(join(tempDir, 'emails/welcome.vue'), '<template><p>Hello <b>World</b></p></template>\n')

    server = await serve({ port: 3157, silent: true })

    const res = await fetch('http://localhost:3157/__maizzle/plaintext/emails/welcome')
    const text = await res.text()

    expect(text).toContain('<b>World</b>')
  }, 30000)

  it('prefers usePlaintext() options over global ones in the plaintext preview', async () => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), `
      export default {
        plaintext: { options: { dumpLinkHrefsNearby: { enabled: true } } },
      }
    `)
    mkdirSync(join(tempDir, 'emails'), { recursive: true })
    writeFileSync(join(tempDir, 'emails/welcome.vue'), `
      <script setup>
      usePlaintext({ options: { dumpLinkHrefsNearby: { enabled: false } } })
      </script>
      <template><p><a href="https://example.com">Visit</a></p></template>
    `)

    server = await serve({ port: 3157, silent: true })

    const res = await fetch('http://localhost:3157/__maizzle/plaintext/emails/welcome')
    const text = await res.text()

    expect(text).toContain('Visit')
    expect(text).not.toContain('https://example.com')
  }, 30000)

  it('applies plaintext.options to the test email text', async () => {
    writeFileSync(join(tempDir, 'maizzle.config.js'), `
      export default {
        plaintext: { options: { ignoreTags: ['b'] } },
      }
    `)
    mkdirSync(join(tempDir, 'emails'), { recursive: true })
    writeFileSync(join(tempDir, 'emails/welcome.vue'), '<template><p>Hello <b>World</b></p></template>\n')

    const spy = vi.spyOn(emailMod, 'sendEmail').mockResolvedValue({ success: true } as any)

    try {
      server = await serve({ port: 3157, silent: true })

      const res = await fetch('http://localhost:3157/__maizzle/email/emails/welcome', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: ['test@example.com'], subject: 'Test' }),
      })

      expect(res.status).toBe(200)
      expect(spy).toHaveBeenCalledOnce()
      expect(spy.mock.calls[0][0].text).toContain('<b>World</b>')
    } finally {
      spy.mockRestore()
    }
  }, 30000)

  it('renders definePreviewProps() sample data in the dev server but not in render()', async () => {
    mkdirSync(join(tempDir, 'emails'), { recursive: true })
    writeFileSync(join(tempDir, 'emails/welcome.vue'), `
      <script setup lang="ts">
      interface Props { name: string; plan: 'Free' | 'Pro' }
      defineProps<Props>()
      definePreviewProps<Props>({ name: 'Ava', plan: 'Pro' })
      </script>
      <template><div>Hi {{ name }} on {{ plan }}</div></template>
    `)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    server = await serve({ port: 3157, silent: true })

    const res = await fetch(`${baseUrl()}/__maizzle/render/emails/welcome`)
    expect(await res.text()).toContain('Hi Ava on Pro')
    expect(warn.mock.calls.flat().join(' ')).not.toContain('Missing required prop')

    // render() reuses the dev server's renderer here (setActiveRenderer).
    const { html } = await render('emails/welcome.vue', { props: { name: 'Real' } })
    expect(html).toContain('Hi Real on')
    expect(html).not.toContain('Ava')
    expect(html).not.toContain('Pro')

    warn.mockRestore()
  }, 30000)

  it('serves the project public/ directory so template image paths resolve', async () => {
    mkdirSync(join(tempDir, 'public'), { recursive: true })
    writeFileSync(join(tempDir, 'public/logo.png'), 'png')

    server = await serve({ port: 3157, silent: true })

    const res = await fetch('http://localhost:3157/logo.png')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('png')
  }, 30000)

  it('compiles the dev UI stylesheet', async () => {
    server = await serve({ port: 3157, silent: true })

    const file = resolve(import.meta.dirname, '../server/ui/main.css')
    const res = await fetch(`${baseUrl()}/@fs/${file}`, { headers: { accept: 'text/css' } })
    expect(res.status).toBe(200)

    const css = await res.text()
    expect(css).toContain('.animate-in {')
    expect(css).toContain('.bg-background {')
  }, 30000)
})
