/**
 * GUARD — the phone has its OWN chrome, and the desktop one is not painted there.
 *
 * The owner chose the second frame of `mobile-gallery-variants.html` §«Чем
 * заменить notch»: below 600px the silhouette and its eighteen controls are not
 * drawn, and a compact bar takes their place. That is a FORM-FACTOR decision, so
 * the test that matters is not "a class exists in a stylesheet" — it is that at a
 * phone width the bar MOUNTS and the notch DOES NOT, and the reverse above 600px.
 *
 * ── WHAT happy-dom CAN AND CANNOT SAY ────────────────────────────────────────
 * It has no layout engine and resolves no media queries, so `matchMedia` is
 * stubbed here. That is exactly enough for the assertion this file exists for —
 * which subtree Vue mounts — and it is NOT proof of geometry. The screenshots at
 * 390×844 and 360×640 are the visual evidence; this suite is the regression that
 * fires if the bar is deleted, renamed or re-gated behind the desktop chrome.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration, readUi, stripComments, stripSfcComments } from './galleryCss'

const PHONE_QUERY = '(max-width: 599.98px)'
const MOBILE_CSS = readUi('MobileChrome.css')
const MOBILE_VUE = readUi('MobileChrome.vue')

let wrapper: VueWrapper | null = null
let restoreMatchMedia: (() => void) | null = null

/** A `MediaQueryList`-shaped object; only `matches` and the listener pair are read. */
function mockMatchMedia(phone: boolean): void {
  const original = window.matchMedia
  window.matchMedia = vi.fn((query: string) => ({
    matches: phone && query === PHONE_QUERY,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
  restoreMatchMedia = () => {
    window.matchMedia = original
  }
}

function mountView(seed?: (store: ReturnType<typeof useGalleryStore>) => void): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  if (seed !== undefined) seed(useGalleryStore())
  wrapper = mount(GalleryView, {
    attachTo: document.body,
    global: { plugins: [pinia], stubs: { GalleryGrid: true } },
  })
  return wrapper
}

beforeEach(() => {
  window.localStorage?.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: [],
        total: 0,
        pages: 1,
        page: 1,
        per_page: 200,
        categories: {},
        folder_counts: {},
        site_counts: {},
        media_dir_set: true,
        current_folder: 'all',
        current_site: 'all',
      }),
    })),
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  restoreMatchMedia?.()
  restoreMatchMedia = null
  vi.unstubAllGlobals()
})

describe('phone chrome · the bar replaces the silhouette below 600px', () => {
  it('mounts the compact bar and does NOT mount the notch at a phone width', async () => {
    mockMatchMedia(true)
    const view = mountView()
    await nextTick()

    expect(view.find('[data-slot="mobile-chrome"]').exists()).toBe(true)
    expect(view.find('[data-testid="mobile-filters"]').exists()).toBe(true)
    // This is the assertion the task exists for: no silhouette, no notch, not even
    // hidden in the DOM.
    expect(view.find('[data-slot="chrome"]').exists()).toBe(false)
    expect(view.find('.gv-chrome__shape').exists()).toBe(false)
  })

  it('keeps the desktop silhouette, and mounts no phone bar, above 600px', () => {
    mockMatchMedia(false)
    const view = mountView()

    expect(view.find('[data-slot="chrome"]').exists()).toBe(true)
    expect(view.find('.gv-chrome__shape').exists()).toBe(true)
    expect(view.find('[data-slot="mobile-chrome"]').exists()).toBe(false)
  })

  it('leaves a desktop sidebar preference alone on a phone — there is no drawer to close', async () => {
    // Until 2026-12-08 the phone closed a restored-open drawer because it covered
    // the wall. The drawer is gone, so the write had no subject and kept a side
    // effect: `toggleSidebar()` persists, so every phone visit closed the reader's
    // DESKTOP column for a panel a phone never draws. The state is now left as the
    // desktop left it.
    mockMatchMedia(true)
    const captured: { store?: ReturnType<typeof useGalleryStore> } = {}
    mountView((s) => {
      s.$patch({ sidebarOpen: true })
      captured.store = s
    })
    await nextTick()

    expect(captured.store?.sidebarOpen).toBe(true)
  })

  it('renders the frame’s chip row: page readout, the three kinds, and the sheet count', async () => {
    mockMatchMedia(true)
    const view = mountView()
    await nextTick()

    expect(view.find('[data-testid="mobile-page"]').text()).toContain('1/1')
    const kindChips = view.findAll('.gvm__chip[data-kind]')
    expect(kindChips.map((chip) => chip.attributes('data-kind'))).toEqual(['all', 'art', 'real'])
    expect(kindChips[0]!.attributes('aria-pressed')).toBe('true')
    // `+n` counts the groups the row is not showing, not a magic literal.
    expect(view.find('[data-testid="mobile-more-filters"]').text()).toMatch(/^\+\d+$/)
  })

  it('opens the SAME settings groups in a sheet, with the page size still owned once', async () => {
    mockMatchMedia(true)
    const view = mountView()
    await nextTick()

    const sheet = view.find('#gvm-filters')
    expect(sheet.exists()).toBe(true)
    const toolbar = sheet.find('.gv-toolbar--sheet')
    expect(toolbar.exists()).toBe(true)
    // Every group is flat in the sheet — no disclosure trigger, no measuring rail.
    expect(toolbar.findAll('.gv-trigger')).toHaveLength(0)
    expect(toolbar.find('.gv-measure').exists()).toBe(false)
    expect(toolbar.findAll('.gv-group[data-group]').length).toBeGreaterThanOrEqual(7)
    // And `per-page` is one of them, so the setting is reachable on a phone.
    expect(toolbar.find('.gv-group[data-group="per-page"]').exists()).toBe(true)
  })
})

describe('phone chrome · the rules the frame is built on', () => {
  it('is sticky and hides on the same `data-hidden` contract as the desktop bar', () => {
    expect(declaration(cssBlock(MOBILE_CSS, '.gvm'), 'position')).toBe('sticky')
    const away = cssBlock(MOBILE_CSS, ".gvm[data-hidden='true']")
    expect(declaration(away, 'visibility')).toBe('hidden')
    expect(declaration(away, 'transform')).toContain('translateY')
  })

  it('sizes every phone control to the 44px touch floor', () => {
    const icon = cssBlock(MOBILE_CSS, '.gvm__icon')
    expect(declaration(icon, 'width')).toBe('44px')
    expect(declaration(icon, 'height')).toBe('44px')
    expect(declaration(cssBlock(MOBILE_CSS, '.gvm__chip'), 'min-height')).toBe('44px')
  })

  it('never reads the viewport width, and never falls back to a system font', () => {
    // Declarations only: both files quote the ban in their prose by design.
    for (const source of [stripSfcComments(MOBILE_VUE), stripComments(MOBILE_CSS)]) {
      expect(source).not.toMatch(/innerWidth/)
    }
    // A form control inherits nothing by default; the two-font system is the only
    // legal answer (`GalleryUiFontPurity`).
    expect(MOBILE_CSS).toContain("font-family: var(--font, 'Medeo Sans', sans-serif)")
    expect(MOBILE_CSS).not.toMatch(/font-family:\s*inherit/)
  })
})
