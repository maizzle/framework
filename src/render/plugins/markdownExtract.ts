import { dirname, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import type { Plugin } from 'vite'

/** Escape content for safe embedding in a static attribute value. */
function escapeAttr(content: string): string {
  return content
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Vite plugin that pre-processes <Markdown> tags:
 * - Extracts slot content, dedents it, and passes as :content prop
 * - Resolves `src` prop to read file contents at build time
 */
export function markdownExtract(): Plugin {
  // Matches <Markdown ... /> and <Markdown ...>content</Markdown>
  const re = /<(Markdown|markdown)((?:\s[^>]*?)?)(?:\/>|(?<!\/)>([\s\S]*?)<\/\1>)/g
  const srcRe = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/
  const contentRe = /\s(?::|v-bind:)?content\s*=\s*(?:"[^"]*"|'[^']*')/

  return {
    name: 'maizzle:markdown-extract',
    enforce: 'pre',
    transform(code: string, id: string) {
      if (!id.endsWith('.vue') && !id.endsWith('.md')) return
      if (!code.includes('Markdown') && !code.includes('markdown')) return

      const transformed = code.replace(re, (_match, tag, attrs, slot = '') => {
        // Handle <Markdown src="./file.md" /> — resolve and inline file content
        const src = attrs.match(srcRe)
        if (src) {
          const srcPath = src[1] ?? src[2]

          try {
            const fileContent = readFileSync(resolve(dirname(id), srcPath), 'utf-8').trim()

            // Drop src and any existing content, so there's a single content attribute
            const cleanAttrs = attrs.replace(srcRe, '').replace(contentRe, '')

            return `<${tag}${cleanAttrs} content="${escapeAttr(fileContent)}" />`
          } catch {
            console.warn(`[maizzle] Could not read "${srcPath}", used by <Markdown> in ${id}`)
          }
        }

        // Handle <Markdown>content</Markdown>
        if (/(?:^|\s):?content\b/.test(attrs) || /v-bind:content\b/.test(attrs)) return _match

        const stripped = slot.replace(/^\n+/, '').replace(/\s+$/, '')
        if (!stripped) return _match

        const minIndent = stripped.match(/^[ \t]*(?=\S)/gm)
          ?.reduce((min: number, ws: string) => Math.min(min, ws.length), Infinity) ?? 0

        const dedented = minIndent > 0
          ? stripped.replace(new RegExp(`^[ \\t]{${minIndent}}`, 'gm'), '')
          : stripped

        return `<${tag}${attrs} content="${escapeAttr(dedented)}" />`
      })

      if (transformed !== code) {
        return { code: transformed, map: null }
      }
    },
  }
}
