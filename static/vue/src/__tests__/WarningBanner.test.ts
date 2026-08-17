import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { MotionPlugin } from 'motion-v'
import i18n from '../i18n'
import WarningBanner from '../portal/WarningBanner.vue'
import { store } from '../portal/store'

/* ═══════════════════════════════════════════════════════════
 * C5: WarningBanner tests — storage warning for empty media dir.
 * (a) Renders when store.mediaDirEmpty = true.
 * (b) Does NOT render when store.mediaDirEmpty = false.
 * (c) Shows correct i18n text.
 * (d) Has role="alert" for accessibility.
 * (e) Shows dot indicator.
 * ═══════════════════════════════════════════════════════════ */

beforeEach(() => {
  store.mediaDirEmpty = false
  i18n.global.locale.value = 'en'
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function mountBanner(): ReturnType<typeof mount> {
  return mount(WarningBanner, {
    global: {
      plugins: [MotionPlugin, i18n],
    },
  })
}

describe('WarningBanner', () => {
  it('(a) renders banner when mediaDirEmpty is true', () => {
    store.mediaDirEmpty = true
    const wrapper = mountBanner()

    expect(wrapper.find('.v2c-banner').exists()).toBe(true)
  })

  it('(b) does not render banner when mediaDirEmpty is false', () => {
    store.mediaDirEmpty = false
    const wrapper = mountBanner()

    expect(wrapper.find('.v2c-banner').exists()).toBe(false)
  })

  it('(c) shows correct warning text in English', () => {
    i18n.global.locale.value = 'en'
    store.mediaDirEmpty = true
    const wrapper = mountBanner()

    expect(wrapper.find('.v2c-banner-text').text()).toContain('media directory is empty')
  })

  it('(d) shows correct warning text in Russian', () => {
    i18n.global.locale.value = 'ru'
    store.mediaDirEmpty = true
    const wrapper = mountBanner()

    expect(wrapper.find('.v2c-banner-text').exists()).toBe(true)
    expect(wrapper.find('.v2c-banner-text').text().length).toBeGreaterThan(0)
  })

  it('(e) has role="alert" for accessibility', () => {
    store.mediaDirEmpty = true
    const wrapper = mountBanner()

    expect(wrapper.find('.v2c-banner').attributes('role')).toBe('alert')
  })

  it('(f) shows dot indicator', () => {
    store.mediaDirEmpty = true
    const wrapper = mountBanner()

    expect(wrapper.find('.v2c-banner-dot').exists()).toBe(true)
  })

  it('(g) reactivity: toggling mediaDirEmpty shows/hides banner', async () => {
    store.mediaDirEmpty = false
    const wrapper = mountBanner()

    expect(wrapper.find('.v2c-banner').exists()).toBe(false)

    store.mediaDirEmpty = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.v2c-banner').exists()).toBe(true)

    store.mediaDirEmpty = false
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.v2c-banner').exists()).toBe(false)
  })
})
