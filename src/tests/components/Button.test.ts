import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import Button from '../../components/Button.vue'

function mountButton(props = {}, attrs = {}) {
  return mount(Button, {
    props: { href: 'https://example.com', ...props },
    attrs,
    slots: { default: 'Click' },
  })
}

function classOf(props = {}, attrs = {}) {
  return mountButton(props, attrs).find('a').classes()
}

describe('Button', () => {
  describe('mso-padding-alt', () => {
    it('zeroes Outlook padding on the solid variant', () => {
      expect(classOf()).toContain('mso-padding-alt-0')
    })

    it('zeroes Outlook padding on the outline variant', () => {
      expect(classOf({ variant: 'outline' })).toContain('mso-padding-alt-0')
    })

    it('zeroes Outlook padding on the ghost variant', () => {
      expect(classOf({ variant: 'ghost' })).toContain('mso-padding-alt-0')
    })

    it('does not add it to the link variant', () => {
      expect(classOf({ variant: 'link' })).not.toContain('mso-padding-alt-0')
    })

    it('does not add it when outlookFallback is false', () => {
      expect(classOf({ outlookFallback: false })).not.toContain('mso-padding-alt-0')
    })

    it('lets a user mso-padding-alt-* class override it', () => {
      const classes = classOf({ variant: 'outline' }, { class: 'mso-padding-alt-2' })
      expect(classes).toContain('mso-padding-alt-2')
      expect(classes).not.toContain('mso-padding-alt-0')
    })
  })

  describe('align', () => {
    it.each([
      ['left', 'text-left'],
      ['center', 'text-center'],
      ['right', 'text-right'],
    ])('adds the %s alignment class to the wrapper', (align, expected) => {
      expect(mountButton({ align }).find('div').classes()).toEqual([expected])
    })

    it('adds no alignment class by default', () => {
      expect(mountButton().find('div').classes()).toEqual([])
    })

    it('ignores an unknown align value', () => {
      expect(mountButton({ align: 'justify' }).find('div').classes()).toEqual([])
    })
  })

  describe('msoPx', () => {
    it('treats a bare number as a percentage', () => {
      expect(mountButton({ msoPx: 200 }).html()).toContain('mso-font-width: 200%;')
    })

    it('passes a value with a unit through', () => {
      expect(mountButton({ msoPx: '120%' }).html()).toContain('mso-font-width: 120%;')
      expect(mountButton({ msoPx: '120%' }).html()).not.toContain('120%%')
    })
  })

  describe('icon', () => {
    it('renders the icon after the label by default', () => {
      const wrapper = mountButton({ icon: 'icon.png', iconWidth: '16', iconAlt: 'Arrow', iconClass: 'ml-2' })
      const spans = wrapper.findAll('a > span')
      const img = wrapper.find('img')

      expect(spans[0].text()).toBe('Click')
      expect(spans[1].find('img').exists()).toBe(true)
      expect(img.attributes('src')).toBe('icon.png')
      expect(img.attributes('width')).toBe('16')
      expect(img.attributes('alt')).toBe('Arrow')
      expect(img.classes()).toEqual(['max-w-full', 'align-baseline', 'ml-2'])
      expect(wrapper.html()).toContain('mso-font-width: 30%;')
    })

    it('renders the icon before the label with iconPosition left', () => {
      const spans = mountButton({ icon: 'icon.png', iconPosition: 'left' }).findAll('a > span')

      expect(spans[0].find('img').exists()).toBe(true)
      expect(spans[1].text()).toBe('Click')
    })

    it('skips the Outlook icon gap when outlookFallback is false', () => {
      const html = mountButton({ icon: 'icon.png', outlookFallback: false }).html()

      expect(html).toContain('<img')
      expect(html).not.toContain('mso-font-width')
    })

    it('does not render the icon on the link variant', () => {
      expect(mountButton({ icon: 'icon.png', variant: 'link' }).find('img').exists()).toBe(false)
    })
  })
})
