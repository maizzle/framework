import { describe, it, expect } from 'vitest'
import { base, type BaseUrlOptions } from '../../transformers/base.ts'
import { processSrcset } from '../../utils/url.ts'
import type { UrlConfig } from '../../types/config.ts'

function run(html: string, config: { url?: UrlConfig } = {}): string {
  const baseOption = config.url?.base
  if (!baseOption) return html
  return base(html, baseOption as string | BaseUrlOptions)
}

describe('base URL', () => {
  describe('default behavior', () => {
    it('does nothing when url.base is not set', () => {
      const html = '<img src="image.jpg">'
      expect(run(html)).toBe(html)
    })

    it('does nothing when url.base is false', () => {
      const html = '<img src="image.jpg">'
      expect(run(html, { url: { base: false as unknown as undefined } })).toBe(html)
    })

    it('does nothing when url.base is empty string', () => {
      const html = '<img src="image.jpg">'
      expect(run(html, { url: { base: '' } })).toBe(html)
    })
  })

  describe('string url.base', () => {
    it('prepends base URL to img src', () => {
      const result = run('<img src="image.jpg">', { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<img src="https://cdn.example.com/image.jpg">')
    })

    it('prepends base URL to anchor href', () => {
      const result = run('<a href="page.html">Link</a>', { url: { base: 'https://example.com/' } })
      expect(result).toBe('<a href="https://example.com/page.html">Link</a>')
    })

    it('prepends base URL to multiple img src', () => {
      const html = '<img src="a.jpg"><img src="b.jpg">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://cdn.example.com/a.jpg"')
      expect(result).toContain('src="https://cdn.example.com/b.jpg"')
    })

    it('does not modify absolute URLs', () => {
      const html = '<img src="https://other.com/image.jpg">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe(html)
    })

    it('does not modify data URIs', () => {
      const html = '<img src="data:image/png;base64,abc123">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe(html)
    })

    it('handles mailto: URLs', () => {
      const html = '<a href="mailto:test@example.com">Email</a>'
      const result = run(html, { url: { base: 'https://example.com/' } })
      expect(result).toBe(html)
    })

    it('handles tel: URLs', () => {
      const html = '<a href="tel:+1234567890">Call</a>'
      const result = run(html, { url: { base: 'https://example.com/' } })
      expect(result).toBe(html)
    })

    it('does not modify protocol-relative URLs', () => {
      const html = '<img src="//cdn.example.com/image.jpg">'
      const result = run(html, { url: { base: 'https://example.com/' } })
      expect(result).toBe(html)
    })

    it('does not modify fragment-only URLs', () => {
      const html = '<a href="#section">Jump</a>'
      const result = run(html, { url: { base: 'https://example.com/' } })
      expect(result).toBe(html)
    })

    it('does not modify query-only URLs', () => {
      const html = '<a href="?param=value">Link</a>'
      const result = run(html, { url: { base: 'https://example.com/' } })
      expect(result).toBe(html)
    })
  })

  describe('srcset attribute', () => {
    it('prepends base URL to srcset URLs', () => {
      const html = '<img srcset="image.jpg 1x, image@2x.jpg 2x">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<img srcset="https://cdn.example.com/image.jpg 1x, https://cdn.example.com/image@2x.jpg 2x">')
    })

    it('preserves width descriptors in srcset', () => {
      const html = '<img srcset="small.jpg 320w, large.jpg 1024w">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<img srcset="https://cdn.example.com/small.jpg 320w, https://cdn.example.com/large.jpg 1024w">')
    })

    it('does not modify absolute URLs in srcset', () => {
      const html = '<img srcset="https://other.com/image.jpg 1x">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe(html)
    })

    it('handles very long data URIs', () => {
      const dataUri = `data:image/png;base64,${'A'.repeat(20_000_000)}`
      const result = processSrcset(`${dataUri} 1x, b.jpg 2x`, 'https://cdn.example.com/')
      // Compare outside of `expect`, so that a failure doesn't print 20 MB
      expect(result === `${dataUri} 1x, https://cdn.example.com/b.jpg 2x`).toBe(true)
    })

    // Backtracking on these used to take longer than the default test timeout
    it('handles long runs of trailing commas', () => {
      const commas = ','.repeat(6000)
      expect(processSrcset(`a.jpg 1x${commas}`, 'https://cdn.example.com/')).toBe(`https://cdn.example.com/a.jpg 1x${commas}`)
      expect(processSrcset(`a.jpg${commas} b.jpg`, 'https://cdn.example.com/')).toBe(`https://cdn.example.com/a.jpg${commas} https://cdn.example.com/b.jpg`)
    })

    describe.each([
      ['in the document', (html: string) => html],
      ['inside MSO comments', (html: string) => `<!--[if mso]>${html}<![endif]-->`],
    ])('%s', (_, wrap) => {
      it.each([
        ['data URIs', 'data:image/png;base64,iVBORw0KGgo= 1x', 'data:image/png;base64,iVBORw0KGgo= 1x'],
        ['data URIs without a descriptor', 'data:image/png;base64,iVBORw0KGgo=', 'data:image/png;base64,iVBORw0KGgo='],
        ['data URIs with several commas', 'data:image/svg+xml,%3Csvg%20d=%270,0,8,8%27/%3E 1x, b.jpg 2x', 'data:image/svg+xml,%3Csvg%20d=%270,0,8,8%27/%3E 1x, https://cdn.example.com/b.jpg 2x'],
        ['commas in absolute URLs', 'https://other.com/w_400,h_300/a.jpg 1x', 'https://other.com/w_400,h_300/a.jpg 1x'],
        ['commas in relative URLs', 'w_400,h_300/a.jpg 1x, b.jpg 2x', 'https://cdn.example.com/w_400,h_300/a.jpg 1x, https://cdn.example.com/b.jpg 2x'],
        ['candidates without a descriptor', 'a.jpg, b.jpg 2x', 'https://cdn.example.com/a.jpg, https://cdn.example.com/b.jpg 2x'],
        ['candidates without a space between them', 'a.jpg 1x,b.jpg 2x', 'https://cdn.example.com/a.jpg 1x,https://cdn.example.com/b.jpg 2x'],
        ['trailing commas', 'a.jpg 1x, ', 'https://cdn.example.com/a.jpg 1x, '],
        ['commas in parentheses', 'a.jpg (1,2), b.jpg 2x', 'https://cdn.example.com/a.jpg (1,2), https://cdn.example.com/b.jpg 2x'],
        ['unclosed template tags', 'a.jpg 1x, {{ b, c.jpg 2x', 'https://cdn.example.com/a.jpg 1x, {{ b, c.jpg 2x'],
        ['a protocol-relative URL first', '//other.com/a.jpg 1x, b.jpg 2x', '//other.com/a.jpg 1x, https://cdn.example.com/b.jpg 2x'],
        ['a URL under the base first', 'https://cdn.example.com/a.jpg 1x, b.jpg 2x', 'https://cdn.example.com/a.jpg 1x, https://cdn.example.com/b.jpg 2x'],
        ['a template tag first', '{{ a }} 1x, b.jpg 2x', '{{ a }} 1x, https://cdn.example.com/b.jpg 2x'],
        ['a template tag after the first candidate', 'a.jpg 1x, {{ b }} 2x', 'https://cdn.example.com/a.jpg 1x, {{ b }} 2x'],
        ['template tags without descriptors', '{{ a }}, {{ b }}, c.jpg', '{{ a }}, {{ b }}, https://cdn.example.com/c.jpg'],
        ['commas in template tags', 'a.jpg 1x, {{ b | f: 1, 2 }} 2x, {% c 1, 2 %} 3x, <%= d(1, 2) %> 4x', 'https://cdn.example.com/a.jpg 1x, {{ b | f: 1, 2 }} 2x, {% c 1, 2 %} 3x, <%= d(1, 2) %> 4x'],
        ['template tags inside URLs', 'https://other.com/{{ a }}.jpg 1x, img/{{ b }}.jpg 2x', 'https://other.com/{{ a }}.jpg 1x, https://cdn.example.com/img/{{ b }}.jpg 2x'],
      ])('handles %s', (_, srcset, expected) => {
        const result = run(wrap(`<img srcset="${srcset}">`), { url: { base: 'https://cdn.example.com/' } })
        expect(result).toBe(wrap(`<img srcset="${expected}">`))
      })
    })
  })

  describe('video elements', () => {
    it('prepends base URL to video src', () => {
      const html = '<video src="video.mp4"></video>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<video src="https://cdn.example.com/video.mp4"></video>')
    })

    it('prepends base URL to video poster', () => {
      const html = '<video poster="poster.jpg"></video>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<video poster="https://cdn.example.com/poster.jpg"></video>')
    })
  })

  describe('source elements', () => {
    it('prepends base URL to source src', () => {
      const html = '<source src="video.mp4">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<source src="https://cdn.example.com/video.mp4">')
    })

    it('prepends base URL to source srcset', () => {
      const html = '<source srcset="video.mp4">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<source srcset="https://cdn.example.com/video.mp4">')
    })
  })

  describe('link elements', () => {
    it('prepends base URL to link href', () => {
      const html = '<link rel="stylesheet" href="styles.css">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<link rel="stylesheet" href="https://cdn.example.com/styles.css">')
    })
  })

  describe('script elements', () => {
    it('prepends base URL to script src', () => {
      const html = '<script src="app.js"></script>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<script src="https://cdn.example.com/app.js"></script>')
    })
  })

  describe('object and embed elements', () => {
    it('prepends base URL to object data', () => {
      const html = '<object data="file.swf"></object>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<object data="https://cdn.example.com/file.swf"></object>')
    })

    it('prepends base URL to embed src', () => {
      const html = '<embed src="file.swf">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<embed src="https://cdn.example.com/file.swf">')
    })
  })

  describe('iframe elements', () => {
    it('prepends base URL to iframe src', () => {
      const html = '<iframe src="page.html"></iframe>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<iframe src="https://cdn.example.com/page.html"></iframe>')
    })
  })

  describe('CSS in style attribute', () => {
    it('prepends base URL to url() in style attribute', () => {
      const html = '<div style="background-image: url(bg.jpg)"></div>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://cdn.example.com/bg.jpg)')
    })

    it('prepends base URL to background in style attribute', () => {
      const html = '<div style="background: url(bg.jpg)"></div>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://cdn.example.com/bg.jpg)')
    })

    it('does not process style without url()', () => {
      const html = '<div style="color: red; font-size: 16px"></div>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe(html)
    })

    it('handles quoted url() in style attribute', () => {
      const html = '<div style="background: url(\'bg.jpg\')"></div>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('https://cdn.example.com/bg.jpg')
    })

    it('does not modify absolute url() in style attribute', () => {
      const html = '<div style="background: url(https://other.com/bg.jpg)"></div>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://other.com/bg.jpg)')
    })
  })

  describe('CSS in style tags', () => {
    it('prepends base URL to url() in style tags', () => {
      const html = '<style>.bg { background-image: url(bg.jpg) }</style>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://cdn.example.com/bg.jpg)')
    })

    it('handles @font-face url() in style tags', () => {
      const html = '<style>@font-face { src: url(font.woff2); }</style>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://cdn.example.com/font.woff2)')
    })

    it('handles multiple url() in a single declaration', () => {
      const html = '<style>.bg { background: url(a.jpg), url(b.jpg) }</style>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://cdn.example.com/a.jpg)')
      expect(result).toContain('url(https://cdn.example.com/b.jpg)')
    })

    it('does not modify absolute url() in style tags', () => {
      const html = '<style>.bg { background: url(https://other.com/bg.jpg) }</style>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://other.com/bg.jpg)')
    })

    it('handles multiple style tags', () => {
      const html = '<style>.a { background: url(a.jpg) }</style><style>.b { background: url(b.jpg) }</style>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://cdn.example.com/a.jpg)')
      expect(result).toContain('url(https://cdn.example.com/b.jpg)')
    })

    it('does not modify style tag without url()', () => {
      const html = '<style>.text { color: red }</style>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe(html)
    })

    it('prepends a relative base to url() exactly once (no infinite re-prepend)', () => {
      // A relative base never makes the URL absolute; the PostCSS declaration
      // must not be re-visited, or it re-prepends forever and hangs.
      const html = '<style>.bg { background-image: url(bg.jpg) }</style>'
      const result = run(html, { url: { base: '/images/' } })
      expect(result).toContain('url(/images/bg.jpg)')
      expect(result).not.toContain('/images//images/')
    })

    it('prepends a relative base in an inline style exactly once', () => {
      const html = '<div style="background-image: url(bg.jpg)"></div>'
      const result = run(html, { url: { base: '/images/' } })
      expect(result).toContain('url(/images/bg.jpg)')
      expect(result).not.toContain('/images//images/')
    })
  })

  describe('inlineCss option', () => {
    it('disables CSS processing in style attribute when inlineCss is false', () => {
      const html = '<div style="background-image: url(bg.jpg)"></div>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', inlineCss: false } } })
      expect(result).toContain('url(bg.jpg)')
      expect(result).not.toContain('url(https://cdn.example.com/bg.jpg)')
    })

    it('still processes style tags when only inlineCss is false', () => {
      const html = '<style>.bg { background: url(bg.jpg) }</style><div style="background: url(bg.jpg)"></div>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', inlineCss: false } } })
      expect(result).toContain('<style>.bg { background: url(https://cdn.example.com/bg.jpg) }</style>')
      expect(result).toContain('style="background: url(bg.jpg)"')
    })
  })

  describe('styleTag option', () => {
    it('disables CSS processing in style tags when styleTag is false', () => {
      const html = '<style>.bg { background-image: url(bg.jpg) }</style>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', styleTag: false } } })
      expect(result).toContain('url(bg.jpg)')
      expect(result).not.toContain('url(https://cdn.example.com/bg.jpg)')
    })

    it('still processes inline styles when only styleTag is false', () => {
      const html = '<style>.bg { background: url(bg.jpg) }</style><div style="background: url(inline.jpg)"></div>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', styleTag: false } } })
      expect(result).toContain('url(bg.jpg)')
      expect(result).toContain('url(https://cdn.example.com/inline.jpg)')
    })
  })

  describe('tags option', () => {
    it('applies base URL only to specified tags (array)', () => {
      const html = '<img src="a.jpg"><a href="b.html">Link</a>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', tags: ['img'] } } })
      expect(result).toContain('src="https://cdn.example.com/a.jpg"')
      expect(result).toContain('href="b.html"')
    })

    it('accepts array of multiple tags', () => {
      const html = '<img src="a.jpg"><script src="b.js"></script>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', tags: ['img', 'script'] } } })
      expect(result).toContain('src="https://cdn.example.com/a.jpg"')
      expect(result).toContain('src="https://cdn.example.com/b.js"')
    })

    it('still rewrites inline style url() when tags are restricted', () => {
      // The tags filter restricts source attributes (src/href/…), not the
      // CSS url() rewriting — that is governed by `inlineCss`. A background
      // image on a non-listed tag (<td>) must still be prefixed.
      const html = '<td style="background-image: url(bg.jpg)"></td>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', tags: ['img'] } } })
      expect(result).toContain('url(https://cdn.example.com/bg.jpg)')
    })

    it('accepts object-format tags with per-attribute config', () => {
      const html = '<img src="a.jpg" srcset="b.jpg 1x"><a href="page.html">Link</a>'
      const result = run(html, {
        url: {
          base: {
            url: 'https://cdn.example.com/',
            tags: {
              img: { src: true, srcset: true },
            },
          },
        },
      })
      expect(result).toContain('src="https://cdn.example.com/a.jpg"')
      expect(result).toContain('srcset="https://cdn.example.com/b.jpg 1x"')
      // <a> not in the tags config, should be untouched
      expect(result).toContain('href="page.html"')
    })

    it('supports per-attribute custom base URL in object-format tags', () => {
      const html = '<img src="photo.jpg">'
      const result = run(html, {
        url: {
          base: {
            url: 'https://cdn.example.com/',
            tags: {
              img: { src: 'https://images.example.com/' },
            },
          },
        },
      })
      expect(result).toContain('src="https://images.example.com/photo.jpg"')
    })

    it('uses custom per-attribute URL for srcset', () => {
      const html = '<img srcset="small.jpg 320w, large.jpg 1024w">'
      const result = run(html, {
        url: {
          base: {
            url: 'https://cdn.example.com/',
            tags: {
              img: { srcset: 'https://images.example.com/' },
            },
          },
        },
      })
      expect(result).toContain('https://images.example.com/small.jpg 320w')
      expect(result).toContain('https://images.example.com/large.jpg 1024w')
    })

    it('skips attributes not listed in object-format tag config', () => {
      const html = '<img src="photo.jpg" srcset="photo.jpg 1x">'
      const result = run(html, {
        url: {
          base: {
            url: 'https://cdn.example.com/',
            tags: {
              img: { src: true },
            },
          },
        },
      })
      expect(result).toContain('src="https://cdn.example.com/photo.jpg"')
      expect(result).toContain('srcset="photo.jpg 1x"')
    })

    it('leaves tags untouched when the tags option is neither an array nor an object', () => {
      const html = '<img src="a.jpg">'
      // Misconfigured `tags` (not array/object) — no tag is processed.
      const result = base(html, { url: 'https://cdn.example.com/', tags: 'img' as any })
      expect(result).toContain('src="a.jpg"')
      expect(result).not.toContain('cdn.example.com')
    })

    it('applies to tags inside MSO comments (array)', () => {
      const html = '<!--[if mso]><a href="page.html"><img src="a.jpg" srcset="//other.com/a.jpg 1x, b.jpg 2x"></a><![endif]-->'
      const url = 'https://cdn.example.com/'
      expect(base(html, { url, tags: ['a'] })).toBe('<!--[if mso]><a href="https://cdn.example.com/page.html"><img src="a.jpg" srcset="//other.com/a.jpg 1x, b.jpg 2x"></a><![endif]-->')
      expect(base(html, { url, tags: ['img'] })).toBe('<!--[if mso]><a href="page.html"><img src="https://cdn.example.com/a.jpg" srcset="//other.com/a.jpg 1x, https://cdn.example.com/b.jpg 2x"></a><![endif]-->')
      expect(base(html, { url, tags: 'img' as any })).toBe(html)
    })

    it('applies to tags inside MSO comments (object)', () => {
      const html = '<!--[if mso]><a href="page.html"><img src="a.jpg" srcset="b.jpg 1x"></a><![endif]-->'
      const url = 'https://cdn.example.com/'
      expect(base(html, { url, tags: { img: { src: true } } })).toBe('<!--[if mso]><a href="page.html"><img src="https://cdn.example.com/a.jpg" srcset="b.jpg 1x"></a><![endif]-->')
      expect(base(html, { url, tags: { img: { srcset: 'https://images.example.com/' } } })).toBe('<!--[if mso]><a href="page.html"><img src="a.jpg" srcset="https://images.example.com/b.jpg 1x"></a><![endif]-->')
    })

    it.each([
      ['in the document', '<v:image src="a.jpg"></v:image><v:fill src="b.jpg"></v:fill>'],
      ['inside MSO comments', '<!--[if mso]><v:image src="a.jpg" /><v:fill src="b.jpg" /><![endif]-->'],
    ])('always rewrites VML %s', (_, html) => {
      const url = 'https://cdn.example.com/'
      const rewritten = html.replace('a.jpg', `${url}a.jpg`).replace('b.jpg', `${url}b.jpg`)

      expect(base(html, url)).toBe(rewritten)
      expect(base(html, { url, tags: [] })).toBe(rewritten)
      expect(base(html, { url, tags: ['img'] })).toBe(rewritten)
      expect(base(html, { url, tags: ['v:fill'] })).toBe(rewritten)
      expect(base(html, { url, tags: { img: { src: true } } })).toBe(rewritten)
      expect(base(html, { url, tags: { 'v:image': { src: '/images/' } } })).toBe(rewritten.replace(`${url}a.jpg`, '/images/a.jpg'))
      expect(base(html, { url, tags: { 'v:image': { src: false } } })).toBe(rewritten.replace(`${url}a.jpg`, 'a.jpg'))
      expect(base(html.replaceAll('src=', 'no-base-url src='), { url, tags: ['img'] })).toBe(html)
    })

    it('always rewrites other VML elements inside MSO comments', () => {
      const html = '<!--[if gte mso 9]><v:rect href="page.html"><v:imagedata src="a.jpg" /></v:rect><a href="page.html"></a><![endif]-->'
      const url = 'https://cdn.example.com/'
      const result = '<!--[if gte mso 9]><v:rect href="https://cdn.example.com/page.html"><v:imagedata src="https://cdn.example.com/a.jpg" /></v:rect><a href="page.html"></a><![endif]-->'
      expect(base(html, { url, tags: ['img'] })).toBe(result)
      expect(base(html, { url, tags: { img: { src: true } } })).toBe(result)
    })

    it('does not prefix VML that is already under a relative base', () => {
      const html = '<v:image src="/images/a.jpg"></v:image><!--[if mso]><v:fill src="/images/b.jpg" /><![endif]-->'
      expect(base(html, '/images')).toBe(html)
      expect(base(html, { url: '/images/', tags: ['img'] })).toBe(html)
    })

    it('matches full attribute names inside MSO comments', () => {
      const html = '<!--[if mso]><img src="a.jpg" data-src="b.jpg"><![endif]-->'
      const url = 'https://cdn.example.com/'
      expect(base(html, url)).toBe('<!--[if mso]><img src="https://cdn.example.com/a.jpg" data-src="b.jpg"><![endif]-->')
      expect(base(html, { url, tags: { img: { 'data-src': true } } })).toBe('<!--[if mso]><img src="a.jpg" data-src="https://cdn.example.com/b.jpg"><![endif]-->')
      expect(base(html, { url, tags: { img: { src: 'https://images.example.com/' } } })).toBe('<!--[if mso]><img src="https://images.example.com/a.jpg" data-src="b.jpg"><![endif]-->')
    })

    it('still rewrites inline style url() inside MSO comments when tags are restricted', () => {
      const html = '<!--[if mso]><td style="background: url(bg.jpg)"></td><![endif]-->'
      expect(base(html, { url: 'https://cdn.example.com/', tags: ['img'] })).toBe('<!--[if mso]><td style="background: url(https://cdn.example.com/bg.jpg)"></td><![endif]-->')
    })
  })

  describe('custom attributes', () => {
    it('prepends base URL to custom attributes', () => {
      const html = '<div data-url="file.txt"></div>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', attributes: { 'data-url': 'https://cdn.example.com/' } } } })
      expect(result).toContain('data-url="https://cdn.example.com/file.txt"')
    })

    it('does not modify absolute custom attributes', () => {
      const html = '<div data-url="https://other.com/file.txt"></div>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/', attributes: { 'data-url': 'https://cdn.example.com/' } } } })
      expect(result).toContain('data-url="https://other.com/file.txt"')
    })

    it('custom attributes work regardless of tags filter', () => {
      const html = '<div data-bg="bg.jpg"></div>'
      const result = run(html, {
        url: {
          base: {
            url: 'https://cdn.example.com/',
            tags: ['img'],
            attributes: { 'data-bg': 'https://assets.example.com/' },
          },
        },
      })
      expect(result).toContain('data-bg="https://assets.example.com/bg.jpg"')
    })

    it('applies custom attributes inside MSO comments', () => {
      const html = '<!--[if mso]><td data-bg="a.jpg"></td><td data-bg="https://other.com/b.jpg"></td><td data-bg="c.jpg" no-base-url></td><![endif]-->'
      const result = '<!--[if mso]><td data-bg="https://assets.example.com/a.jpg"></td><td data-bg="https://other.com/b.jpg"></td><td data-bg="c.jpg"></td><![endif]-->'
      const options = { url: 'https://cdn.example.com/', attributes: { 'data-bg': 'https://assets.example.com/' } }
      expect(base(html, options)).toBe(result)
      expect(base(html, { ...options, tags: ['img'] })).toBe(result)
    })
  })

  describe('VML elements', () => {
    it('handles v:image elements', () => {
      const html = '<v:image src="image.png"/>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://cdn.example.com/image.png"')
    })

    it('handles v:fill elements', () => {
      const html = '<v:fill src="bg.png"/>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://cdn.example.com/bg.png"')
    })

    it('handles v:image inside MSO comments', () => {
      const html = '<!--[if gte vml 1]><v:image src="image.png"/><![endif]-->'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://cdn.example.com/image.png"')
    })

    it('handles v:fill inside MSO comments', () => {
      const html = '<!--[if gte vml 1]><v:fill src="bg.png"/><![endif]-->'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://cdn.example.com/bg.png"')
    })

    it('does not modify absolute v:image URLs', () => {
      const html = '<v:image src="https://other.com/image.png"/>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://other.com/image.png"')
    })

    it('does not modify absolute v:fill URLs', () => {
      const html = '<v:fill src="https://other.com/bg.png"/>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://other.com/bg.png"')
    })

    it('prefixes v:fill in MSO comments once with a relative base', () => {
      // rewriteVMLs and rewriteMsoComments both target src inside MSO
      // comments; a relative base never trips isAbsoluteUrl, so without the
      // startsWith guard the src is prefixed twice (/images//images/…).
      const html = '<!--[if gte vml 1]><v:fill src="bg.png"/><![endif]-->'
      const result = run(html, { url: { base: '/images/' } })
      expect(result).toContain('src="/images/bg.png"')
      expect(result).not.toContain('/images//images/')
    })

    it('prefixes v:image in MSO comments once with a relative base', () => {
      const html = '<!--[if gte vml 1]><v:image src="hero.png"/><![endif]-->'
      const result = run(html, { url: { base: '/images/' } })
      expect(result).toContain('src="/images/hero.png"')
      expect(result).not.toContain('/images//images/')
    })

    it('rewrites v:image/v:fill under /images2 with a no-trailing-slash base /images', () => {
      // The skip guard must match at a path boundary, not a bare string
      // prefix — base `/images` must not swallow a `/images2/…` source.
      const image = run('<v:image src="/images2/hero.png"/>', { url: { base: '/images' } })
      expect(image).toContain('src="/images/images2/hero.png"')

      const fill = run('<v:fill src="/images2/bg.png"/>', { url: { base: '/images' } })
      expect(fill).toContain('src="/images/images2/bg.png"')
    })
  })

  describe('MSO comments', () => {
    it('handles URLs inside MSO conditional comments', () => {
      const html = '<!--[if mso]><img src="a.jpg"><![endif]-->'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://cdn.example.com/a.jpg"')
    })

    it('does not modify absolute URLs in MSO comments', () => {
      const html = '<!--[if mso]><img src="https://other.com/a.jpg"><![endif]-->'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://other.com/a.jpg"')
    })

    it('rewrites srcset inside MSO comments', () => {
      const html = '<!--[if mso]><img srcset="small.jpg 1x, large.jpg 2x"><![endif]-->'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('https://cdn.example.com/small.jpg 1x')
      expect(result).toContain('https://cdn.example.com/large.jpg 2x')
    })

    it('rewrites style url() inside MSO comments', () => {
      const html = '<!--[if mso]><div style="background: url(bg.jpg)"></div><![endif]-->'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('url(https://cdn.example.com/bg.jpg)')
    })

    it('does not modify style without url() inside MSO comments', () => {
      const html = '<!--[if mso]><div style="color: red"></div><![endif]-->'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('style="color: red"')
    })

    it('rewrites multiple attributes inside MSO comments', () => {
      const html = '<!--[if mso]><a href="page.html"><img src="a.jpg"></a><![endif]-->'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('href="https://cdn.example.com/page.html"')
      expect(result).toContain('src="https://cdn.example.com/a.jpg"')
    })
  })

  describe('VML outside of MSO comments', () => {
    const url = 'https://cdn.example.com/'

    it('rewrites v:imagedata in the document', () => {
      expect(base('<v:imagedata src="a.png"></v:imagedata>', url)).toBe('<v:imagedata src="https://cdn.example.com/a.png"></v:imagedata>')
    })

    it.each([
      ['a regular comment', '<!-- ', ' -->'],
      ['a space before the condition', '<!-- [if mso]>', '<![endif]-->'],
      ['a new line before the condition', '<!--\n[if mso]>', '<![endif]-->'],
      ['a space after the condition', '<!--[if mso] >', '<![endif]-->'],
      ['an uppercase condition', '<!--[IF mso]>', '<![endif]-->'],
    ])('only rewrites VML images in %s', (_, open, close) => {
      const html = `${open}<v:image src="a.png" /><v:fill src="b.png" /><v:imagedata src="c.png" /><img src="d.png"><v:fill src="e.png" no-base-url />${close}`
      const result = `${open}<v:image src="${url}a.png" /><v:fill src="${url}b.png" /><v:imagedata src="${url}c.png" /><img src="d.png"><v:fill src="e.png" />${close}`
      expect(base(html, url)).toBe(result)
      expect(base(html, { url, tags: ['img'] })).toBe(result)
    })
  })

  describe('MSO comments and VML, single pass', () => {
    it.each([
      ['VML in the document', '<v:fill src="a.png"></v:fill>', '<v:fill src="/imagesa.png"></v:fill>'],
      ['VML inside MSO comments', '<!--[if mso]><v:fill src="a.png"/><![endif]-->', '<!--[if mso]><v:fill src="/imagesa.png"/><![endif]-->'],
      ['src in [if !mso]', '<!--[if !mso]><!--><img src="a.png"><!--<![endif]-->', '<!--[if !mso]><!--><img src="/imagesa.png"><!--<![endif]-->'],
      ['srcset in [if !mso]', '<!--[if !mso]><!--><img srcset="a.png 1x, b.png 2x"><!--<![endif]-->', '<!--[if !mso]><!--><img srcset="/imagesa.png 1x, /imagesb.png 2x"><!--<![endif]-->'],
      ['style in [if !mso]', '<!--[if !mso]><!--><td style="background: url(a.png)"></td><!--<![endif]-->', '<!--[if !mso]><!--><td style="background: url(/imagesa.png)"></td><!--<![endif]-->'],
    ])('prefixes %s once with a relative base', (_, html, expected) => {
      expect(base(html, '/images')).toBe(expected)
      expect(base(html, '/images/')).toBe(expected.replaceAll('/images', '/images/'))
    })

    it('prefixes VML once with a per-attribute relative base', () => {
      const html = '<!--[if mso]><v:fill src="a.png"/><![endif]-->'
      const result = base(html, { url: 'https://cdn.example.com/', tags: { 'v:fill': { src: '/images' } } })
      expect(result).toBe('<!--[if mso]><v:fill src="/imagesa.png"/><![endif]-->')
    })

    it('leaves inline style url() inside MSO comments alone when inlineCss is false', () => {
      const html = '<!--[if mso]><td style="background: url(a.png)"><img src="b.png"></td><![endif]-->'
      const result = base(html, { url: 'https://cdn.example.com/', inlineCss: false })
      expect(result).toBe('<!--[if mso]><td style="background: url(a.png)"><img src="https://cdn.example.com/b.png"></td><![endif]-->')
    })

    it('leaves markup inside single-quoted values alone', () => {
      const html = `<!--[if mso]><img alt='src="a.png"' src="b.png"><![endif]-->`
      expect(base(html, 'https://cdn.example.com/')).toBe(`<!--[if mso]><img alt='src="a.png"' src="https://cdn.example.com/b.png"><![endif]-->`)
    })

    it('ignores stray quotes that are not around a value', () => {
      const html = `<!--[if mso]><p title="a"b" it's>it's</p><img src="b.png"><![endif]-->`
      expect(base(html, 'https://cdn.example.com/')).toBe(`<!--[if mso]><p title="a"b" it's>it's</p><img src="https://cdn.example.com/b.png"><![endif]-->`)
    })

    it.each([
      ['single-quoted src', `<img src='a.png'>`, `<img src='https://cdn.example.com/a.png'>`],
      ['single-quoted VML src', `<v:fill src='a.png' />`, `<v:fill src='https://cdn.example.com/a.png' />`],
      ['single-quoted srcset', `<img srcset='a.png 1x, b.png 2x'>`, `<img srcset='https://cdn.example.com/a.png 1x, https://cdn.example.com/b.png 2x'>`],
      ['single-quoted style', `<td style='background: url("a.png")'></td>`, `<td style='background: url("https://cdn.example.com/a.png")'></td>`],
      ['spaces around =', '<img src = "a.png">', '<img src = "https://cdn.example.com/a.png">'],
      ['an apostrophe in a value with spaces around =', `<img alt = "It's fine" src="a.png" width='600'>`, `<img alt = "It's fine" src="https://cdn.example.com/a.png" width='600'>`],
      ['an apostrophe in an unquoted value', `<img alt=It's src="a.png" width='600'>`, `<img alt=It's src="https://cdn.example.com/a.png" width='600'>`],
    ])('rewrites tags with %s inside MSO comments', (_, html, expected) => {
      const url = 'https://cdn.example.com/'
      expect(base(`<!--[if mso]>${html}<![endif]-->`, url)).toBe(`<!--[if mso]>${expected}<![endif]-->`)
    })

    it.each([
      ['src', `<img src='a.png'>`, `<img src="https://cdn.example.com/it's/a.png">`],
      ['srcset', `<img srcset='a.png 1x'>`, `<img srcset="https://cdn.example.com/it's/a.png 1x">`],
      ['style', `<td style='background: url("a.png")'></td>`, `<td style="background: url(&quot;https://cdn.example.com/it's/a.png&quot;)"></td>`],
      ['double-quoted src', '<img src="a.png">', `<img src="https://cdn.example.com/it's/a.png">`],
    ])('keeps %s valid inside MSO comments when the base URL has an apostrophe', (_, html, expected) => {
      expect(base(`<!--[if mso]>${html}<![endif]-->`, `https://cdn.example.com/it's/`)).toBe(`<!--[if mso]>${expected}<![endif]-->`)
    })

    it('leaves single-quoted attributes in ERB strings inside MSO comments alone', () => {
      const url = 'https://cdn.example.com/'
      const dynamic = `<!--[if mso]><img <%= x ? "src='" + url + "'" : "" %> alt=""><![endif]-->`
      const literal = `<!--[if mso]><img <%= x ? "src='a.png'" : "" %> alt=""><![endif]-->`
      expect(base(dynamic, url)).toBe(dynamic)
      expect(base(literal, url)).toBe(literal)
    })

    it('still rewrites double-quoted attributes in ERB strings inside MSO comments', () => {
      const html = `<!--[if mso]><img <%= x ? 'src="a.png"' : '' %> alt=""><![endif]-->`
      expect(base(html, 'https://cdn.example.com/')).toBe(`<!--[if mso]><img <%= x ? 'src="https://cdn.example.com/a.png"' : '' %> alt=""><![endif]-->`)
    })

    it('handles names that all objects inherit', () => {
      const url = 'https://cdn.example.com/'
      const vml = '<v:image constructor="x" src="a.png"></v:image>'
      const mso = '<!--[if mso]><td constructor="x"></td><constructor name="x"></constructor><![endif]-->'
      expect(base(vml, url)).toBe('<v:image constructor="x" src="https://cdn.example.com/a.png"></v:image>')
      expect(base(mso, { url, attributes: { 'data-bg': url } })).toBe(mso)
      expect(base(mso, { url, tags: { td: { background: true } } })).toBe(mso)
    })

    it('treats an unclosed ERB tag inside MSO comments as text', () => {
      const html = '<!--[if mso]><img alt="Save <% today" src="a.png"><img no-base-url src="b.png"><img src="c.png"><![endif]-->'
      expect(base(html, 'https://cdn.example.com/')).toBe('<!--[if mso]><img alt="Save <% today" src="https://cdn.example.com/a.png"><img src="b.png"><img src="https://cdn.example.com/c.png"><![endif]-->')
    })

    it('leaves srcset URLs that are already under a relative base alone inside MSO comments', () => {
      const html = '<!--[if mso]><img srcset="/images/a.png 1x, b.png 2x, /images2/c.png 3x"><![endif]-->'
      expect(base(html, '/images/')).toBe('<!--[if mso]><img srcset="/images/a.png 1x, /images/b.png 2x, /images//images2/c.png 3x"><![endif]-->')
    })

    it('checks each URL in a VML srcset', () => {
      const html = '<v:image srcset="https://cdn.example.com/a.png 1x, b.png 2x"></v:image>'
      const result = base(html, { url: 'https://cdn.example.com/', tags: { 'v:image': { srcset: true } } })
      expect(result).toBe('<v:image srcset="https://cdn.example.com/a.png 1x, https://cdn.example.com/b.png 2x"></v:image>')
    })

    it('handles many unclosed ERB tags', () => {
      const html = `<!--[if mso]>${'<img alt="<% " src="a.png">'.repeat(50_000)}<![endif]-->`
      expect(base(html, '/images/') === html.replaceAll('a.png', '/images/a.png')).toBe(true)
    })

    // Rescanning from every tag here used to take longer than the test timeout
    it('handles many tags before one that never ends', () => {
      const html = `<!--[if mso]>${'<img alt="x" '.repeat(20_000)}title="<![endif]-->`
      expect(base(html, 'https://cdn.example.com/') === html).toBe(true)
    })
  })

  describe('trailing slash handling', () => {
    it('handles base URL without trailing slash', () => {
      const html = '<img src="folder/image.jpg">'
      const result = run(html, { url: { base: 'https://cdn.example.com' } })
      expect(result).toBe('<img src="https://cdn.example.comfolder/image.jpg">')
    })

    it('handles absolute URLs correctly', () => {
      const html = '<img src="/folder/image.jpg">'
      const result = run(html, { url: { base: 'https://cdn.example.com/img/' } })
      expect(result).toBe('<img src="https://cdn.example.com/img//folder/image.jpg">')
    })
  })

  describe('object-format base config', () => {
    it('works with url property', () => {
      const html = '<img src="a.jpg">'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/' } } })
      expect(result).toContain('src="https://cdn.example.com/a.jpg"')
    })

    it('short-circuits when url is empty string', () => {
      const html = '<img src="a.jpg">'
      const result = run(html, { url: { base: { url: '' } } })
      expect(result).toBe(html)
    })

    it('short-circuits when object has no url property', () => {
      const html = '<img src="a.jpg">'
      const result = run(html, { url: { base: { tags: ['img'] } as any } })
      expect(result).toBe(html)
    })

    it('defaults styleTag and inlineCss to true', () => {
      const html = '<style>.bg { background: url(a.jpg) }</style><div style="background: url(b.jpg)"></div>'
      const result = run(html, { url: { base: { url: 'https://cdn.example.com/' } } })
      expect(result).toContain('url(https://cdn.example.com/a.jpg)')
      expect(result).toContain('url(https://cdn.example.com/b.jpg)')
    })
  })

  describe('edge cases', () => {
    it('handles empty HTML', () => {
      expect(run('', { url: { base: 'https://cdn.example.com/' } })).toBe('')
    })

    it('handles HTML with no matching elements', () => {
      const html = '<div>Content</div>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe(html)
    })

    it('handles elements without attributes', () => {
      const html = '<div><span>Text</span></div>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe(html)
    })

    it('preserves existing attributes', () => {
      const html = '<img src="a.jpg" alt="Photo" class="img">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('alt="Photo"')
      expect(result).toContain('class="img"')
    })

    it('skips empty attribute values', () => {
      const html = '<img src="">'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toBe('<img src>')
    })

    it('handles mixed absolute and relative URLs in the same document', () => {
      const html = '<img src="local.jpg"><img src="https://other.com/remote.jpg"><a href="page.html">Link</a><a href="mailto:test@test.com">Email</a>'
      const result = run(html, { url: { base: 'https://cdn.example.com/' } })
      expect(result).toContain('src="https://cdn.example.com/local.jpg"')
      expect(result).toContain('src="https://other.com/remote.jpg"')
      expect(result).toContain('href="https://cdn.example.com/page.html"')
      expect(result).toContain('href="mailto:test@test.com"')
    })
  })

  describe('edge cases', () => {
    it('leaves an empty url() untouched', () => {
      const result = base('<div style="background: url()"></div>', 'https://cdn.example.com/')
      expect(result).toContain('url()')
      expect(result).not.toContain('cdn.example.com')
    })

    it('leaves a quoted empty url() untouched', () => {
      const html = '<style>.a { background: url("") }</style>'
      expect(base(html, 'https://cdn.example.com/')).toBe(html)
    })

    it('returns the HTML unchanged when the base option is falsy', () => {
      const html = '<a href="page.html">Link</a>'
      expect(base(html, '')).toBe(html)
    })

    it('does nothing when the options object has a nullish url', () => {
      const html = '<img src="a.jpg">'
      const result = base(html, { url: null, tags: ['img'] } as any)
      expect(result).toBe(html)
    })
  })
  describe('no-base-url attribute', () => {
    const url = 'https://cdn.example.com/'

    it('skips the element and removes the attribute', () => {
      expect(base('<img src="logo.png" no-base-url>', url)).toBe('<img src="logo.png">')
    })

    it('still rewrites elements without the attribute', () => {
      const result = base('<img src="a.png" no-base-url><img src="b.png">', url)
      expect(result).toBe('<img src="a.png"><img src="https://cdn.example.com/b.png">')
    })

    it('removes the attribute when it has a value', () => {
      expect(base('<a href="page.html" no-base-url="true">x</a>', url)).toBe('<a href="page.html">x</a>')
    })

    it('skips every URL attribute on the element', () => {
      const result = base('<img src="a.png" srcset="a.png 1x, a@2x.png 2x" no-base-url>', url)
      expect(result).toBe('<img src="a.png" srcset="a.png 1x, a@2x.png 2x">')
    })

    it('skips url() in the element\'s inline style', () => {
      const result = base('<td style="background-image: url(bg.jpg)" no-base-url></td>', url)
      expect(result).toBe('<td style="background-image: url(bg.jpg)"></td>')
    })

    it('skips a <style> tag with the attribute', () => {
      const result = base('<style no-base-url>.a { background: url(bg.jpg) }</style>', url)
      expect(result).toBe('<style>.a { background: url(bg.jpg) }</style>')
    })

    it('skips custom attributes on the element', () => {
      const result = base('<div data-bg="bg.jpg" no-base-url></div>', {
        url,
        attributes: { 'data-bg': url },
      })
      expect(result).toBe('<div data-bg="bg.jpg"></div>')
    })

    it('only applies to the element, not its children', () => {
      const result = base('<a href="page.html" no-base-url><img src="a.png"></a>', url)
      expect(result).toBe('<a href="page.html"><img src="https://cdn.example.com/a.png"></a>')
    })

    it('skips VML tags with the attribute', () => {
      const result = base('<v:fill type="frame" src="bg.jpg" no-base-url /><v:fill type="frame" src="bg2.jpg" />', url)
      expect(result).toContain('src="bg.jpg"')
      expect(result).toContain('src="https://cdn.example.com/bg2.jpg"')
      expect(result).not.toContain('no-base-url')
    })

    it('skips tags with the attribute inside MSO comments', () => {
      const result = base('<!--[if mso]><img src="a.png" no-base-url><img src="b.png"><![endif]-->', url)
      expect(result).toBe('<!--[if mso]><img src="a.png"><img src="https://cdn.example.com/b.png"><![endif]-->')
    })

    it('skips VML and inline style inside MSO comments', () => {
      const result = base(
        '<!--[if mso]><v:image src="a.png" no-base-url /><td style="background: url(bg.jpg)" no-base-url></td><![endif]-->',
        url,
      )
      expect(result).toBe('<!--[if mso]><v:image src="a.png" /><td style="background: url(bg.jpg)"></td><![endif]-->')
    })

    it.each([
      ['> in a value', '<img src="a.png" alt="a > b" no-base-url>', '<img src="a.png" alt="a > b">'],
      ['< in a value', '<img no-base-url alt="a < b" src="a.png">', '<img alt="a < b" src="a.png">'],
      ['a template tag in a value', '<img no-base-url alt="<%= a %>" src="a.png">', '<img alt="<%= a %>" src="a.png">'],
      ['a template tag in srcset', '<img srcset="<%= a %> 1x, b.png 2x" no-base-url>', '<img srcset="<%= a %> 1x, b.png 2x">'],
      ['a template tag between attributes', '<img src="a.png" <%= attrs %> no-base-url>', '<img src="a.png" <%= attrs %>>'],
      ['> in a value, on VML', '<v:fill src="a.png" title="a > b" no-base-url />', '<v:fill src="a.png" title="a > b" />'],
      ['> in a value, with inline style', '<td style="background: url(a.png)" title="a > b" no-base-url></td>', '<td style="background: url(a.png)" title="a > b"></td>'],
    ])('skips tags with the attribute and %s inside MSO comments', (_, html, expected) => {
      const next = '<img src="b.png">'
      expect(base(`<!--[if mso]>${html}${next}<![endif]-->`, url)).toBe(`<!--[if mso]>${expected}<img src="https://cdn.example.com/b.png"><![endif]-->`)
    })

    it('leaves attribute values that mention the attribute alone inside MSO comments', () => {
      const result = base('<!--[if mso]><img src="a.png" alt="Use no-base-url here"><![endif]-->', url)
      expect(result).toBe('<!--[if mso]><img src="https://cdn.example.com/a.png" alt="Use no-base-url here"><![endif]-->')
    })

    it('removes the attribute when no base URL is set', () => {
      expect(base('<img src="logo.png" no-base-url>', '')).toBe('<img src="logo.png">')
      expect(base('<!--[if mso]><img src="a.png" no-base-url><![endif]-->', '')).toBe('<!--[if mso]><img src="a.png"><![endif]-->')
    })

    it('leaves text that mentions the attribute alone', () => {
      const html = '<p>Use the no-base-url attribute</p>'
      expect(base(html, url)).toBe(html)
    })
  })

  describe('template expressions', () => {
    const url = 'https://cdn.example.com/'

    it('skips values that start with a template tag', () => {
      expect(base('<img src="{{ image.getUrl({ width: 1200 }) }}">', url)).toBe('<img src="{{ image.getUrl({ width: 1200 }) }}">')
      expect(base('<a href="{% url \'home\' %}">x</a>', url)).toBe('<a href="{% url \'home\' %}">x</a>')
      expect(base('<img src="<%= logo_url %>">', url)).toBe('<img src="<%= logo_url %>">')
    })

    it('skips a srcset that starts with a template tag', () => {
      const html = '<img srcset="{{ a }} 1x, {{ b }} 2x">'
      expect(base(html, url)).toBe(html)
    })

    it('still prepends to relative paths that contain a template tag', () => {
      expect(base('<img src="img/{{ name }}.png">', url)).toBe('<img src="https://cdn.example.com/img/{{ name }}.png">')
    })

    it('skips template tags in url() and custom attributes', () => {
      expect(base('<td style="background: url({{ bg }})"></td>', url)).toBe('<td style="background: url({{ bg }})"></td>')
      expect(base('<div data-bg="{{ bg }}"></div>', { url, attributes: { 'data-bg': url } })).toBe('<div data-bg="{{ bg }}"></div>')
    })

    it('skips template tags inside MSO comments and VML', () => {
      const html = '<!--[if mso]><v:fill src="{{bg}}" /><img src="{{ logo }}"><![endif]-->'
      expect(base(html, url)).toBe(html)
    })
  })
})
