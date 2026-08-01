import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import LightboxShell from '../components/LightboxShell.vue'

/**
 * LightboxShell is renderless — it registers a document-level keydown
 * listener on mount. Tests dispatch real KeyboardEvents on `document`
 * (cancelable: true so `defaultPrevented` can be asserted) and check
 * the emitted events + preventDefault side-effect.
 */

function mountShell(props: Record<string, unknown> = {}): VueWrapper {
  return mount(LightboxShell, {
    props: {
      isOpen: true,
      prefix: 'lb',
      mode: 'manga',
      isVideo: false,
      isZoomed: false,
      ...props,
    },
  })
}

function fireKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init })
  document.dispatchEvent(ev)
  return ev
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('LightboxShell.vue', () => {
  /* (a) Space in manga/gallery — always preventDefault; video-toggle-play only when isVideo */
  it('manga mode, Space, isVideo=false → preventDefault called, NO video-toggle-play', () => {
    const wrapper = mountShell({ mode: 'manga', isVideo: false })
    const preventSpy = vi.spyOn(KeyboardEvent.prototype, 'preventDefault')
    fireKey(' ')
    expect(preventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('video-toggle-play')).toBeFalsy()
    wrapper.unmount()
  })

  it('manga mode, Space, isVideo=true → preventDefault + video-toggle-play emitted', () => {
    const wrapper = mountShell({ mode: 'manga', isVideo: true })
    const preventSpy = vi.spyOn(KeyboardEvent.prototype, 'preventDefault')
    fireKey(' ')
    expect(preventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('video-toggle-play')).toBeTruthy()
    wrapper.unmount()
  })

  it('gallery mode, Space, isVideo=false → preventDefault, NO video-toggle-play', () => {
    const wrapper = mountShell({ mode: 'gallery', isVideo: false })
    const preventSpy = vi.spyOn(KeyboardEvent.prototype, 'preventDefault')
    fireKey(' ')
    expect(preventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('video-toggle-play')).toBeFalsy()
    wrapper.unmount()
  })

  /* (b) default mode: PageUp → navigate-prev (unchanged mapping) */
  it('default mode, PageUp → emits navigate-prev, not page-up', () => {
    const wrapper = mountShell({ mode: 'default' })
    fireKey('PageUp')
    expect(wrapper.emitted('navigate-prev')).toBeTruthy()
    expect(wrapper.emitted('page-up')).toBeFalsy()
    wrapper.unmount()
  })

  /* (c) manga mode: PageUp → page-up (dispatch happens in Lightbox.vue) */
  it('manga mode, PageUp → emits page-up, NOT navigate-prev', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('PageUp')
    expect(wrapper.emitted('page-up')).toBeTruthy()
    expect(wrapper.emitted('navigate-prev')).toBeFalsy()
    wrapper.unmount()
  })

  it('manga mode, PageDown → emits page-down, NOT navigate-next', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('PageDown')
    expect(wrapper.emitted('page-down')).toBeTruthy()
    expect(wrapper.emitted('navigate-next')).toBeFalsy()
    wrapper.unmount()
  })

  /* (d) '?' and '/' in manga/gallery → toggle-help (Б3c wave-g); '?' in default keeps previous behavior */
  it('manga mode, ? → emits toggle-help', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('?')
    expect(wrapper.emitted('toggle-help')).toBeTruthy()
    wrapper.unmount()
  })

  it('manga mode, / → emits toggle-help', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('/')
    expect(wrapper.emitted('toggle-help')).toBeTruthy()
    wrapper.unmount()
  })

  it('gallery mode, ? → emits toggle-help', () => {
    const wrapper = mountShell({ mode: 'gallery' })
    fireKey('?')
    expect(wrapper.emitted('toggle-help')).toBeTruthy()
    wrapper.unmount()
  })

  it('default mode, ? → emits toggle-help (previous behavior)', () => {
    const wrapper = mountShell({ mode: 'default' })
    fireKey('?')
    expect(wrapper.emitted('toggle-help')).toBeTruthy()
    wrapper.unmount()
  })

  /* Ignored when closed or typing in an input */
  it('does nothing when isOpen=false', () => {
    const wrapper = mountShell({ isOpen: false })
    fireKey('PageUp')
    expect(wrapper.emitted()).toEqual({})
    wrapper.unmount()
  })
})
