/**
 * GUARD — the two mobile overlays are ONE modality, and Back closes them.
 *
 * ── WHAT WAS BROKEN, MEASURED IN THE LIVE GALLERY ───────────────────────────
 * `?page=N` and the lightbox were made history entries (`8330419`), but the
 * drawer and the filter sheet were not: with either open, the browser's Back left
 * the gallery and took the overlay with the route it belonged to. And while the
 * sheet was a real `<dialog>` (top layer, Esc, focus trap, inert background), the
 * drawer was only DRAWN as a modal — `position: fixed` plus a scrim, with no
 * `role`, no `aria-modal`, no inert background and no Tab trap — so Tab walked
 * into the wall behind it.
 *
 * ── WHAT IS DRIVEN HERE, AND WHY IT IS NOT A STRING TEST ────────────────────
 * The suite's DOM (happy-dom) implements `showModal()` as `setAttribute('open')`;
 * it does not implement the platform's focus trap or inertness. So a test that
 * merely asserts "a `<dialog>` exists" would stay green after the trap was
 * deleted. This file therefore drives the REAL mechanism the change introduced:
 *
 *   · real `PopStateEvent('popstate')` for Back — delete the listener in
 *     `useOverlayHistory` and the close assertions fail;
 *   · real `KeyboardEvent('keydown', { key: 'Tab' | 'Escape' })` against
 *     `document.activeElement` for the trap — delete the handler in
 *     `useModalSurface` and `happy-dom` does nothing, so the active element does
 *     not move and the cycle assertions fail;
 *   · `HTMLElement.focus()` behind the overlay, refused by the explicit `inert`
 *     attribute (`happy-dom` implements inertness for focus), for the background.
 *
 * The controls are found by the same `data-testid`s the components publish, and
 * the wall is whatever the inert walk reaches: `.gv-main` for the drawer (the
 * drawer is a sibling of the main column) and the phone bar for the sheet (the
 * sheet lives inside the main column, so the bar is its sibling).
 */

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'

const PHONE_QUERY = '(max-width: 599.98px)'
const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

let wrapper: VueWrapper | null = null
let restoreMatchMedia: (() => void) | null = null
let pushSpy: ReturnType<typeof vi.spyOn>
let backSpy: ReturnType<typeof vi.spyOn>

function mockPhone(): void {
  const original = window.matchMedia
  window.matchMedia = vi.fn((query: string) => ({
    matches: query === PHONE_QUERY,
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

async function mountPhone(): Promise<VueWrapper> {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(GalleryView, {
    attachTo: document.body,
    global: { plugins: [pinia], stubs: { GalleryGrid: true } },
  })
  // One tick for `useMediaQuery` to learn the width, one for the phone's
  // "drawer starts closed" write to land.
  await nextTick()
  await nextTick()
  return wrapper
}

function store(): ReturnType<typeof useGalleryStore> {
  return useGalleryStore()
}

function panel(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-testid="sidebar-panel"]')
  if (el === null) throw new Error('sidebar panel is not rendered')
  return el
}

function sheet(): HTMLDialogElement {
  const el = document.querySelector<HTMLDialogElement>('#gvm-filters')
  if (el === null) throw new Error('filter sheet is not rendered')
  return el
}

function box(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector)
  if (el === null) throw new Error(`${selector} is not rendered`)
  return el
}

function tab(target: Element, shiftKey = false): void {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }),
  )
}

function escape(target: Element): void {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
}

/** The focusables the trap itself would see, in DOM order. */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true',
  )
}

beforeEach(() => {
  window.localStorage?.clear()
  mockPhone()
  pushSpy = vi.spyOn(window.history, 'pushState').mockImplementation(() => {})
  backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {})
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
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/* ────────────────────────────────────────────────────────────────────────────
   THE DRAWER IS GONE (2026-12-08)
   ──────────────────────────────────────────────────────────────────────────── */

describe('the phone has no drawer · the bar owns the tag search', () => {
  it('renders no drawer control, no scrim, no drawer head and no modal panel', async () => {
    await mountPhone()

    expect(document.querySelector('[data-testid="mobile-drawer-toggle"]')).toBeNull()
    expect(document.querySelector('[data-testid="sidebar-scrim"]')).toBeNull()
    expect(document.querySelector('[data-testid="drawer-close"]')).toBeNull()
    expect(document.getElementById('gv-drawer-title')).toBeNull()

    // The COMPONENT is still mounted — it hosts the tag-selection and `?tags=`
    // mirrors, which must exist exactly once for the view's life — but on a phone
    // it is not drawn and declares no modality.
    expect(document.querySelector('.gv-sidebar')).not.toBeNull()
    expect(panel().getAttribute('role')).toBeNull()
    expect(panel().getAttribute('aria-modal')).toBeNull()

    // …and switching the store no longer opens anything, because there is no
    // control that could switch it and no overlay to appear.
    pushSpy.mockClear()
    store().toggleSidebar()
    await nextTick()
    await nextTick()
    expect(pushSpy, 'no history marker: the drawer is not a surface any more').not.toHaveBeenCalled()
    expect(box('.gv-main').hasAttribute('inert')).toBe(false)
  })

  it('the bar mounts the ONE search block, and the sidebar does not render a second', async () => {
    await mountPhone()

    const inputs = document.querySelectorAll<HTMLInputElement>('[data-testid="sidebar-search"]')
    expect(inputs, 'one input, one listbox id, at any width').toHaveLength(1)
    const field = inputs[0]!
    expect(field.getAttribute('role')).toBe('combobox')
    expect(field.getAttribute('aria-controls')).toBe('gsb-suggestions')
    // It is a real input inside the bar, not a button that reaches for one.
    expect(field.closest('[data-testid="mobile-search"]')).not.toBeNull()
    expect(field.closest('[data-testid="sidebar-panel"]')).toBeNull()
  })
})

/* ────────────────────────────────────────────────────────────────────────────
   THE FILTER SHEET
   ──────────────────────────────────────────────────────────────────────────── */

describe('filter sheet · the same contract, not a second mechanism', () => {
  it('opening pushes one marker, inerts the phone bar, and keeps focus in the sheet', async () => {
    await mountPhone()
    pushSpy.mockClear()

    box('[data-testid="mobile-filters"]').click()
    await nextTick()
    await nextTick()

    expect(pushSpy).toHaveBeenCalledTimes(1)
    expect(pushSpy.mock.calls[0]?.[0]).toMatchObject({ mvOverlay: true })
    expect(sheet().open).toBe(true)
    // The sheet lives INSIDE `.gv-main`, so its sibling is the compact bar —
    // that is the wall-facing chrome the inert walk must reach.
    expect(box('[data-slot="mobile-chrome"]').hasAttribute('inert')).toBe(true)
    // The sheet's own `autofocus` (Done) is where the hook puts the caret.
    expect(sheet().contains(document.activeElement)).toBe(true)
  })

  it('Back closes the sheet without leaving the gallery', async () => {
    await mountPhone()
    box('[data-testid="mobile-filters"]').click()
    await nextTick()
    await nextTick()

    window.dispatchEvent(new PopStateEvent('popstate'))
    await nextTick()
    await nextTick()

    expect(sheet().open).toBe(false)
    expect(backSpy).not.toHaveBeenCalled()
    expect(box('[data-slot="mobile-chrome"]').hasAttribute('inert')).toBe(false)
    expect(box('[data-testid="mobile-filters"]').getAttribute('aria-expanded')).toBe('false')
  })

  it('Tab cycles inside, Escape closes, and a UI close consumes the marker', async () => {
    await mountPhone()
    box('[data-testid="mobile-filters"]').click()
    await nextTick()
    await nextTick()

    const root = sheet()
    const items = focusables(root)
    expect(items.length).toBeGreaterThan(2)
    expect(root.contains(document.activeElement)).toBe(true)

    // Two real Tab presses: each advances the ring, none escapes the dialog.
    const before = items.indexOf(document.activeElement as HTMLElement)
    tab(document.activeElement!)
    const afterOne = items.indexOf(document.activeElement as HTMLElement)
    expect(afterOne, 'Tab advanced inside the sheet').toBe(before + 1)
    tab(document.activeElement!)
    expect(items.indexOf(document.activeElement as HTMLElement)).toBe(afterOne + 1)

    // Esc is the hook's close, not the UA's (happy-dom has no UA).
    escape(document.activeElement!)
    await nextTick()
    expect(sheet().open).toBe(false)
    expect(backSpy, 'Escape is a UI close and steps over its own marker').toHaveBeenCalledTimes(1)
  })

  it('opening the sheet opens ONE modality — a phone has no second overlay left', async () => {
    // Until 2026-12-08 this asserted that opening the sheet did not also open the
    // tag drawer, and that Back closed the sheet without opening the drawer behind
    // it. The owner removed the phone drawer entirely, so the second modality no
    // longer exists and the old assertion was measuring a state nobody can see.
    // What survives is the part that is still true: the sheet is the only overlay,
    // and there is no drawer scrim or drawer head in the phone tree at all.
    await mountPhone()
    box('[data-testid="mobile-filters"]').click()
    await nextTick()
    await nextTick()
    expect(sheet().open).toBe(true)
    expect(document.querySelector('[data-testid="drawer-close"]')).toBeNull()
    expect(document.querySelector('.gv-sidebar__scrim')).toBeNull()

    // Back closes the sheet, and nothing appears in its place.
    window.dispatchEvent(new PopStateEvent('popstate'))
    await nextTick()
    expect(sheet().open).toBe(false)
    expect(document.querySelector('.gv-sidebar__scrim')).toBeNull()
    expect(store().sidebarOpen).toBe(true)
  })
})
