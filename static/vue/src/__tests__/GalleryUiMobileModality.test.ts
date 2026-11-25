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
   THE DRAWER
   ──────────────────────────────────────────────────────────────────────────── */

describe('drawer · it is a modal surface, not a fixed box', () => {
  it('opening declares the dialog, inerts the main column, and pushes one marker', async () => {
    await mountPhone()
    const pinia = store()
    expect(pinia.sidebarOpen, 'the phone starts with the drawer closed').toBe(false)
    pushSpy.mockClear()

    pinia.toggleSidebar()
    await nextTick()
    await nextTick()

    expect(pushSpy, 'one history entry per open').toHaveBeenCalledTimes(1)
    expect(pushSpy.mock.calls[0]?.[0]).toMatchObject({ mvOverlay: true })
    expect(panel().getAttribute('role')).toBe('dialog')
    expect(panel().getAttribute('aria-modal')).toBe('true')
    // The drawer is a sibling of the main column, so `.gv-main` (the wall, the
    // bar, both pagers) is exactly what the inert walk must reach.
    expect(box('.gv-main').hasAttribute('inert'), 'the wall behind is inert').toBe(true)
    expect(document.getElementById('gv-drawer-title')?.textContent).toContain('Tags')
  })

  it('Back closes the drawer and leaves the gallery standing', async () => {
    await mountPhone()
    store().toggleSidebar()
    await nextTick()
    await nextTick()

    window.dispatchEvent(new PopStateEvent('popstate'))
    await nextTick()

    expect(store().sidebarOpen, 'the browser Back closed the drawer').toBe(false)
    expect(backSpy, 'the entry is already gone — no second step').not.toHaveBeenCalled()
    expect(box('.gv-main').hasAttribute('inert')).toBe(false)
  })

  it('closing from the drawer itself consumes the entry, so the next Back still works', async () => {
    await mountPhone()
    store().toggleSidebar()
    await nextTick()
    await nextTick()
    expect(pushSpy).toHaveBeenCalledTimes(1)

    box('[data-testid="drawer-close"]').click()
    await nextTick()
    expect(store().sidebarOpen).toBe(false)
    expect(backSpy, 'a UI close steps over its own marker').toHaveBeenCalledTimes(1)

    // The popstate our own `back()` produces must not close anything twice.
    window.dispatchEvent(new PopStateEvent('popstate'))
    await flushPromises()
    expect(store().sidebarOpen).toBe(false)
  })

  it('Tab cycles inside the panel and cannot reach the wall', async () => {
    await mountPhone()
    store().toggleSidebar()
    await nextTick()
    await nextTick()

    const root = panel()
    const items = focusables(root)
    expect(items.length, 'the panel has focusables to cycle').toBeGreaterThanOrEqual(2)

    // The hook puts the caret in the drawer's one search field.
    const search = root.querySelector<HTMLElement>('[data-testid="sidebar-search"]')
    expect(document.activeElement, 'initial focus is the search field').toBe(search)

    // Forward twice: the ring advances and never leaves the panel.
    const at = items.indexOf(search as HTMLElement)
    tab(document.activeElement!)
    expect(document.activeElement).toBe(items[(at + 1) % items.length])
    tab(document.activeElement!)
    expect(document.activeElement).toBe(items[(at + 2) % items.length])
    expect(root.contains(document.activeElement)).toBe(true)

    // Wrap at both ends: last → first, first → last.
    items[items.length - 1]!.focus()
    tab(document.activeElement!)
    expect(document.activeElement).toBe(items[0])
    items[0]!.focus()
    tab(document.activeElement!, true)
    expect(document.activeElement).toBe(items[items.length - 1])

    // A scripted focus on the inert background is refused and pulled back.
    const bar = box('[data-testid="mobile-drawer-toggle"]')
    bar.focus()
    expect(document.activeElement).not.toBe(bar)
    expect(root.contains(document.activeElement)).toBe(true)
  })

  it('Escape closes it and releases the wall', async () => {
    await mountPhone()
    store().toggleSidebar()
    await nextTick()
    await nextTick()

    escape(document.activeElement ?? document.body)
    await nextTick()

    expect(store().sidebarOpen).toBe(false)
    expect(box('.gv-main').hasAttribute('inert')).toBe(false)
    expect(panel().hasAttribute('aria-modal')).toBe(false)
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

  it('opening either overlay leaves the other one closed — one modality at a time', async () => {
    await mountPhone()
    box('[data-testid="mobile-filters"]').click()
    await nextTick()
    await nextTick()
    expect(sheet().open).toBe(true)
    expect(store().sidebarOpen).toBe(false)

    // Back closes the sheet; the drawer must not have been opened behind it.
    window.dispatchEvent(new PopStateEvent('popstate'))
    await nextTick()
    expect(sheet().open).toBe(false)
    expect(store().sidebarOpen).toBe(false)
  })
})
