/**
 * PORTED 2026-10-11 from `gallery-mockup/src/ui/chrome-controls.spec.ts`.
 *
 * Chrome placement, asserted on the RENDERED tree rather than on the source text.
 *
 * ── WHY THIS FILE MOUNTS INSTEAD OF READING ───────────────────────────────────
 * `GalleryUiAccessibilityFloor` reads stylesheets and templates as text, because
 * happy-dom computes no styles. That is the right tool for "is this declaration
 * present" and useless for "how many of this control are on the screen". The bug
 * this file exists to pin was a COUNTING problem — three page-size controls for
 * one `perPage` — and a source grep can only prove the pager no longer mentions
 * `PER_PAGE_OPTIONS`; only a mounted tree can prove ONE control is left, and that
 * it is the toolbar's.
 *
 * ── WHAT IS MOUNTED ──────────────────────────────────────────────────────────
 * `ui/GalleryView.vue` itself, with `GalleryGrid` stubbed. The wall is the only
 * child that renders controls, and it renders none — it is 30–90 tiles and a
 * `ResizeObserver` the test has no reason to run. Stubbing it keeps the assertion
 * about CHROME while still exercising the real composition: both pagination
 * mounts, the real toolbar, the real panel.
 *
 * `attachTo: document.body` because `aria-controls` is checked against a live
 * `document.getElementById`, and a detached tree cannot answer that.
 *
 * ── WHAT WAS DROPPED, AND WHY IT IS NOT A COVERAGE HOLE ──────────────────────
 * The mockup's second describe, "the sidebar toggle lives in the header bar",
 * is GONE with the mockup's `AppHeader.vue`. That component was not ported: the
 * owner did not ask for a second header, MediaVault's shell already renders the
 * only one (`MediaVaultApp.vue:30` → `shared/AppHeader.vue`), and the seam is
 * written down in `ui/GalleryView.vue:71-90` where the slot header would go —
 * including the cost, stated rather than buried: the gallery therefore has no
 * in-view sidebar collapse control, and the store's `toggleSidebar()` is waiting
 * for whoever owns the header.
 *
 * So the absence is asserted HERE instead, because "the gallery did not grow a
 * second header" is exactly as much a regression as "the toggle is in the one
 * header". A silent re-introduction would give the page two headers, which is
 * the defect `ui/GalleryView.vue`'s own comment names.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, readUi } from './galleryCss'

let wrapper: VueWrapper | null = null

/**
 * `items` rows, because `GalleryPagination` is `v-if="store.paginationVisible"`
 * and that is `pageCount >= 2` (`core/pagination/window.ts:114`). The mockup's
 * store was full of seed rows; here it starts EMPTY — the demo seed is cut and
 * the live load is stubbed away — so without a seeded store both pagers render
 * nothing and every assertion about them would pass vacuously.
 */
function seed(items = 60): void {
  const store = useGalleryStore()
  store.$patch({
    items: Array.from({ length: items }, (_, i) => ({
      path: `row-${i}.jpg`,
      name: `row-${i}.jpg`,
      tags: 'landscape',
      type: 'image' as const,
      width: 1000,
      height: 1500,
      mtime: 1_700_000_000 + i,
      source_site: null,
      fetched: true,
    })),
  })
}

function mountView(items?: number): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  if (items !== undefined) seed(items)
  wrapper = mount(GalleryView, {
    attachTo: document.body,
    global: { plugins: [pinia], stubs: { GalleryGrid: true } },
  })
  return wrapper
}

function root(): Element {
  if (wrapper === null) throw new Error('nothing mounted')
  return wrapper.element as Element
}

function buttonLabelled(text: string): HTMLButtonElement[] {
  return [...root().querySelectorAll('button')].filter(
    (button) => (button.textContent ?? '').trim() === text,
  ) as HTMLButtonElement[]
}

// `sidebarOpen` is persisted, and a test that toggles it would otherwise decide the
// opening state of every test after it. Guarded rather than assumed.
//
// `fetch` too: the store fires `load()` from its setup body, so without a stub every
// `mountView` starts a real request that outlives the test.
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
  vi.unstubAllGlobals()
})

describe('chrome · the page size has exactly one control', () => {
  it('renders one 30/60/90/All group on the whole screen, and it is the toolbar\'s', () => {
    const view = mountView()

    const sizes = buttonLabelled('30')
    expect(sizes).toHaveLength(1)

    const group = sizes[0]!.parentElement!
    expect(group.getAttribute('role')).toBe('group')
    expect(group.getAttribute('aria-label')).toBe('Items per page')
    expect(group.closest('[data-slot="toolbar"]')).not.toBeNull()
    expect(group.closest('.gv-pagination')).toBeNull()
    expect(group.closest('[data-slot="header"]')).toBeNull()

    // The group is four buttons wide, all wired to the same store value. ITEM 6
    // (owner, 2026-10-14) added the fourth: "All" is the incremental feed, not
    // a fetch-all, and it lives here — in the toolbar's group — rather than as
    // a second control anywhere else, which is what this suite still guards.
    expect([...group.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([
      '30',
      '60',
      '90',
      'All',
    ])
    expect(group.querySelector('[aria-pressed="true"]')?.textContent?.trim()).toBe('30')
    expect(view.find('[data-slot="toolbar"]').exists()).toBe(true)
  })

  it('still writes one `perPage` from that one control, whichever button is pressed', async () => {
    const view = mountView()
    const store = useGalleryStore()
    const group = buttonLabelled('30')[0]!.parentElement!

    const ninety = [...group.querySelectorAll('button')].find((b) => b.textContent?.trim() === '90')!
    ninety.click()
    await view.vm.$nextTick()

    expect(store.perPage).toBe(90)
    expect(group.querySelector('[aria-pressed="true"]')?.textContent?.trim()).toBe('90')
  })

  it('leaves both pagination bars with their navigation and no sizes, and no readout', () => {
    mountView(60)

    const bars = [...root().querySelectorAll('.gv-pagination')]
    expect(bars).toHaveLength(2)

    for (const bar of bars) {
      expect(bar.querySelector('[data-testid="gallery-page-prev"]')).not.toBeNull()
      expect(bar.querySelector('[data-testid="gallery-page-next"]')).not.toBeNull()
      // The readout was here and is deliberately GONE: the owner asked for the
      // `Page N of M · N items` line to be deleted, and one component fills both
      // seams, so deleting one copy is not deleting it. Nothing else about the bars
      // moved, which is what the rest of this loop is here to say.
      expect(bar.querySelector('[data-testid="gallery-pagination-readout"]')).toBeNull()
      expect(bar.querySelector('.gv-pagination__meta')).toBeNull()
      expect(bar.querySelector('.gv-pagination__sizes')).toBeNull()
      expect(bar.querySelector('[data-testid="gallery-per-page-step"]')).toBeNull()
    }
  })
})

describe('chrome · the gallery grew NO second header', () => {
  // The mockup's `AppHeader.vue` was not ported on purpose. This is the guard for
  // that decision: it is a guard, not a gap, because a second header is a defect
  // (two `<header>` landmarks, a duplicated wordmark, a duplicated theme toggle)
  // and nothing else in the suite would notice one appearing.
  it('renders no header landmark and no header-labelled seam anywhere', () => {
    mountView()

    expect(root().querySelector('header')).toBeNull()
    expect(root().querySelector('[data-slot="header"]')).toBeNull()
    expect(root().querySelector('.gv-header')).toBeNull()
    // Nor the mockup's collapse toggle, which lived in it.
    expect(root().querySelector('[data-testid="sidebar-toggle"]')).toBeNull()
    expect(root().querySelector('.gv-toggle--collapsed')).toBeNull()
  })

  it('still publishes the sidebar panel the toggle WOULD control', () => {
    // The id is the seam's whole contract with whoever adds the control: the
    // store owns `toggleSidebar()` and the panel must already be addressable.
    mountView()

    const panel = document.getElementById('gv-sidebar-panel')
    expect(panel).not.toBeNull()
    expect(panel!.closest('.gv-sidebar')).not.toBeNull()
    expect(panel!.getAttribute('data-testid')).toBe('sidebar-panel')
  })

  it('the sidebar holds exactly the scrim and the panel — nothing else in flow', () => {
    mountView()

    const sidebar = root().querySelector('.gv-sidebar')!
    // STRUCTURE, not `getComputedStyle(...).position`. The mockup filtered on the
    // computed value because its vitest config injected stylesheets; this one does
    // NOT enable `css: true`, so `position` comes back as `''` for every element
    // and the filter would keep all of them — a green assertion of nothing.
    // Which of the two is the fixed one is therefore asserted from the sheet,
    // which is the only place the declaration exists.
    expect([...sidebar.children].map((child) => child.className)).toEqual(['gv-scrim', 'gv-panel'])

    const panel = root().querySelector('.gv-panel')!
    const first = panel.firstElementChild!
    expect(first.querySelector('[data-testid="sidebar-search"]')).not.toBeNull()
    expect(cssBlock(readUi('GallerySidebar.css'), '.gv-scrim')).toMatch(/position:\s*fixed/)
    expect(cssBlock(readUi('GallerySidebar.css'), '.gv-panel')).not.toMatch(/position:\s*fixed/)
  })

  it('the collapse state is still a real store value the panel reflects', () => {
    // `sidebarOpen` survives the header's absence — it is what a future control
    // would flip, and what `GallerySidebar.vue` reads for `--collapsed`.
    const view = mountView()
    const store = useGalleryStore()
    const sidebar = root().querySelector('.gv-sidebar')!

    expect(store.sidebarOpen).toBe(true)
    expect(sidebar.classList.contains('gv-sidebar--collapsed')).toBe(false)

    store.toggleSidebar()
    return view.vm.$nextTick().then(() => {
      expect(sidebar.classList.contains('gv-sidebar--collapsed')).toBe(true)
      expect(sidebar.getAttribute('data-open')).toBe('false')
    })
  })
})
