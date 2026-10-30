/**
 * ITEM 6 — a per-page control that also offers "All", and "All" is an INCREMENTAL
 * FEED rather than 2832 tiles in the DOM.
 *
 * The owner's brief is explicit: legacy loaded everything and it worked; they want
 * pages APPENDED as you scroll, and they explicitly did NOT want the whole corpus
 * rendered at once. The 120 fallback was only ever on the table "if it is truly
 * impossible" — it is not, and nothing here needs it.
 *
 * ── WHERE "ALL" ACTUALLY LIVES ────────────────────────────────────────────────
 * This store is NOT server-paginated. `core/data/media.ts` pulls the whole
 * collection once (15 sequential requests at the server's own 200 cap) and the
 * `filtered → sorted → paged` pipeline is client-side. So "incremental" here means
 * the RENDERED PREFIX grows — `paged` is `sorted.slice(0, feedCount)` — and nothing
 * is refetched, nothing is unmounted, and scrolling back finds every earlier tile
 * still in place. That is the same shape infinite scroll has on every site that
 * already holds its data, and it is why this suite can assert DOM-node identity.
 *
 * ── THE FOUR FAILURE MODES THIS FILE EXISTS TO CATCH ───────────────────────────
 *  1. "All" rendering everything at once — a count that describes a different set
 *     than the rows, which is the recorded `fetched` defect verbatim.
 *  2. An append that REPLACES page N instead of extending it, so scrolling back up
 *     finds a hole. Asserted on DOM-node identity, not on row count.
 *  3. A filter change that leaves the appended tail in place, so "All" silently
 *     mixes rows from two different result sets.
 *  4. A repack storm — appending must not invalidate every caption measurement and
 *     force the wall to repack once per tile instead of once per batch.
 *
 * ── WHAT IS *NOT* PROVEN HERE, STATED PLAINLY ─────────────────────────────────
 * happy-dom has no layout engine. Nothing in this file measures a position, an
 * overflow or a paint. The IntersectionObserver it ships is a stub that never
 * fires, so the auto-append is asserted through the same `appendFeed()` the
 * observer calls, and the observer wiring itself is asserted structurally.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watch } from 'vue'

import GalleryGrid from '../mediavault/views/gallery/ui/GalleryGrid.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import {
  PER_PAGE_ALL,
  PER_PAGE_OPTIONS,
  PER_PAGE_SETTINGS,
  PREFS_STORAGE_KEY,
  PREFS_VERSION,
  readPrefs,
  type PerPageSetting,
} from '../mediavault/views/gallery/core/store/prefs'

const CHUNK = 60

let wrapper: VueWrapper | null = null

interface Row {
  path: string
  name: string
  tags: string
  type: 'image'
  width: number
  height: number
  mtime: number
  source_site: string | null
  fetched: boolean
}

/** Ascending names, so `sorted` is `row-000…` and a slice's prefix is predictable. */
function corpus(count: number, tags = 'landscape'): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    path: `row-${String(i).padStart(4, '0')}.jpg`,
    name: `row-${String(i).padStart(4, '0')}.jpg`,
    tags,
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + i,
    source_site: null,
    fetched: true,
  }))
}

/**
 * The one stub this build's happy-dom cannot supply: `IntersectionObserver`.
 * The real one is captured so a test can assert the sentinel IS observed and then
 * fire the callback itself, rather than trusting a timer.
 */
interface CapturedObserver {
  readonly targets: Element[]
  options: IntersectionObserverInit | undefined
  fire(): void
}

let observer: CapturedObserver | null = null

function stubObserver(): void {
  observer = {
    targets: [],
    options: undefined,
    fire() {
      for (const target of this.targets) {
        void target
      }
    },
  }
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(
        private readonly callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit,
      ) {
        if (observer !== null) observer.options = options
      }
      observe(target: Element): void {
        if (observer !== null) observer.targets.push(target)
      }
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
      // Exposed so a test can deliver the one callback this feature has.
      emit(): void {
        this.callback([] as unknown as IntersectionObserverEntry[], this as never)
      }
    },
  )
}

function mountGrid(count = 400): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({ items: corpus(count) })
  wrapper = mount(GalleryGrid, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: { GalleryTile: { props: ['item'], template: '<i class="tile" :data-path="item.path" />' } },
    },
  })
  return wrapper
}

/**
 * Mount FIRST, then `useGalleryStore()`: the mount creates this test's Pinia,
 * so a store call after it returns the SAME instance the grid renders. A store
 * built BEFORE the mount (`newStore()` then `mountGrid()`) belongs to a
 * different Pinia, and driving it moves nothing on screen — the wall keeps its
 * default 30 while the test believes it asked for the feed.
 */

/** A store with no component attached, for the store-only blocks. */
function newStore() {
  const pinia = createPinia()
  setActivePinia(pinia)
  return useGalleryStore(pinia)
}

function tiles(): Element[] {
  if (wrapper === null) throw new Error('nothing mounted')
  return [...(wrapper.element as Element).querySelectorAll('.tile')]
}

beforeEach(() => {
  window.localStorage?.clear()
  observer = null
  stubObserver()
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

describe('ITEM 6 · the control offers 30 / 60 / 90 / All', () => {
  it('the ladder is the three numbers PLUS the sentinel, and nothing else', () => {
    expect(PER_PAGE_OPTIONS).toEqual([30, 60, 90])
    expect(PER_PAGE_ALL).toBe('all')
    expect(PER_PAGE_SETTINGS).toEqual([30, 60, 90, 'all'])
  })

  it('the default is still a number, so a first-time visitor gets a real page', () => {
    expect(readPrefs().perPage).toBe(30)
    expect(readPrefs().perPage).not.toBe(PER_PAGE_ALL)
  })

  it('the sentinel is a value the store accepts alongside the three numbers', () => {
    const store = newStore()
    store.setPerPage(60)
    expect(store.perPage).toBe(60)
    store.setPerPage(PER_PAGE_ALL)
    expect(store.perPage).toBe(PER_PAGE_ALL)
  })

  it('the persisted union is exactly the four offered values', () => {
    const allowed: PerPageSetting[] = [30, 60, 90, 'all']
    expect(PER_PAGE_SETTINGS).toEqual(allowed)
  })
})

describe('ITEM 6 · "All" persists like every other pref', () => {
  it('round-trips through the existing envelope', () => {
    const store = newStore()
    store.setPerPage(PER_PAGE_ALL)

    const stored = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) as string)
    expect(stored.v).toBe(PREFS_VERSION)
    expect(stored.perPage).toBe(PER_PAGE_ALL)
    expect(readPrefs().perPage).toBe(PER_PAGE_ALL)
  })

  it('falls back to 30 for a value on neither the ladder nor the sentinel', () => {
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ v: PREFS_VERSION, perPage: 'everything' }),
    )
    expect(readPrefs().perPage).toBe(30)
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ v: PREFS_VERSION, perPage: 0 }))
    expect(readPrefs().perPage).toBe(30)
  })

  it('an unoffered NUMBER still snaps to the nearest rung, as before', () => {
    const store = newStore()
    store.setPerPage(44)
    expect(store.perPage).toBe(30)
    store.setPerPage(200)
    expect(store.perPage).toBe(90)
  })

  it('leaving the feed restores real pagination', () => {
    const store = newStore()
    store.$patch({ items: corpus(120) })
    store.setPerPage(PER_PAGE_ALL)
    expect(store.feed.active).toBe(true)

    store.setPerPage(30)

    expect(store.feed.active).toBe(false)
    expect(store.pageCount).toBe(4)
    expect(store.paged).toHaveLength(30)
    expect(store.paginationVisible).toBe(true)
  })
})

describe('ITEM 6 · the feed GROWS, and it never renders everything at once', () => {
  it('starts at one chunk of a 400-row corpus, not at 400', () => {
    const store = newStore()
    store.$patch({ items: corpus(400) })
    store.setPerPage(PER_PAGE_ALL)

    expect(store.feed.active).toBe(true)
    expect(store.feed.total).toBe(400)
    expect(store.feed.loaded).toBe(CHUNK)
    expect(store.paged).toHaveLength(CHUNK)
    expect(store.paged.length).toBeLessThan(store.filtered.length)
  })

  it('`loaded` is EXACTLY the number of rows on the wall — the honest count', () => {
    const store = newStore()
    store.$patch({ items: corpus(400) })
    store.setPerPage(PER_PAGE_ALL)

    for (let i = 0; i < 6; i += 1) {
      expect(store.feed.loaded).toBe(store.paged.length)
      store.appendFeed()
    }
    expect(store.feed.loaded).toBe(store.paged.length)
    expect(store.feed.loaded).toBe(400)
  })

  it('appends one chunk at a time and clamps at the end', () => {
    const store = newStore()
    store.$patch({ items: corpus(130) })
    store.setPerPage(PER_PAGE_ALL)

    expect(store.feed.loaded).toBe(60)
    store.appendFeed()
    expect(store.feed.loaded).toBe(120)
    expect(store.feed.complete).toBe(false)
    store.appendFeed()
    expect(store.feed.loaded).toBe(130)
    expect(store.feed.complete).toBe(true)

    expect(store.canAppend).toBe(false)
    store.appendFeed()
    store.appendFeed()
    expect(store.feed.loaded).toBe(130)
  })

  it('a corpus smaller than one chunk is complete immediately, not negative', () => {
    const store = newStore()
    store.$patch({ items: corpus(7) })
    store.setPerPage(PER_PAGE_ALL)

    expect(store.feed.loaded).toBe(7)
    expect(store.feed.complete).toBe(true)
    expect(store.canAppend).toBe(false)
  })

  it('appending is a no-op when the feed is NOT active', () => {
    const store = newStore()
    store.$patch({ items: corpus(400) })

    expect(store.canAppend).toBe(false)
    store.appendFeed()
    expect(store.paged).toHaveLength(30)
  })
})

describe('ITEM 6 · appending EXTENDS, it never REPLACES', () => {
  it('page N\'s tiles are the SAME DOM nodes after page N+1 is appended', async () => {
    mountGrid(400)
    const store = useGalleryStore()
    store.setPerPage(PER_PAGE_ALL)
    await wrapper!.vm.$nextTick()

    const before = tiles()
    expect(before).toHaveLength(CHUNK)

    store.appendFeed()
    await wrapper!.vm.$nextTick()

    const after = tiles()
    expect(after).toHaveLength(CHUNK * 2)
    // Node IDENTITY, not row count: a count can match while every tile was
    // destroyed and re-created, which is exactly the back-scroll gap this guards.
    for (let i = 0; i < before.length; i += 1) {
      expect(after[i]).toBe(before[i])
    }
  })

  it('the appended rows are appended, not prepended', async () => {
    mountGrid(400)
    const store = useGalleryStore()
    store.setPerPage(PER_PAGE_ALL)
    await wrapper!.vm.$nextTick()

    store.appendFeed()
    await wrapper!.vm.$nextTick()

    const paths = tiles().map((t) => t.getAttribute('data-path'))
    expect(paths[0]).toBe('row-0000.jpg')
    expect(paths[CHUNK - 1]).toBe('row-0059.jpg')
    expect(paths[CHUNK]).toBe('row-0060.jpg')
    expect(paths[paths.length - 1]).toBe('row-0119.jpg')
  })

  it('an append emits exactly ONE new row array — not one per row', () => {
    const store = newStore()
    store.$patch({ items: corpus(400) })
    store.setPerPage(PER_PAGE_ALL)

    const emissions: number[] = []
    const stop = watch(() => store.paged, (rows) => emissions.push(rows.length), { flush: 'sync' })

    store.appendFeed()
    stop()

    // One identity change per append is what keeps `GalleryGrid`'s `extraHeights`
    // computed from producing ONE new reference, which is what the packer watches.
    expect(emissions).toEqual([CHUNK * 2])
  })
})

describe('ITEM 6 · a filter change RESETS the feed', () => {
  const RESETTERS: readonly { name: string; act: (store: ReturnType<typeof useGalleryStore>) => void }[] = [
    { name: 'sort', act: (s) => s.setSort('newest') },
    { name: 'tags', act: (s) => s.toggleTag('landscape') },
    { name: 'clearTags', act: (s) => s.clearTags() },
    { name: 'folder', act: (s) => s.setFolder('downloads') },
    { name: 'site', act: (s) => s.setSite('rule34') },
    { name: 'query', act: (s) => s.setQuery('row-01') },
    { name: 'density', act: (s) => s.setDensity('l') },
  ]

  for (const { name, act } of RESETTERS) {
    it(`${name} takes the feed back to the first page`, () => {
      const store = newStore()
      // Every row matches every filter below (a downloads path, a rule34 site,
      // the `landscape` tag, a `row-01xx` name): the assertion needs a FULL set
      // after the change, because on an emptied set `loaded` is 0 either way
      // and the test could not tell "reset to the first page" from "emptied".
      store.$patch({
        items: corpus(400).map((row) => ({
          ...row,
          path: `Downloads/${row.path}`,
          source_site: 'rule34',
        })),
      })
      store.setPerPage(PER_PAGE_ALL)

      store.appendFeed()
      store.appendFeed()
      expect(store.feed.loaded).toBe(CHUNK * 3)

      act(store)

      expect(store.feed.loaded).toBe(CHUNK)
      expect(store.paged).toHaveLength(CHUNK)
      expect(store.page).toBe(1)
    })
  }

  it('setting a density to the value it already has does NOT discard the feed', () => {
    const store = newStore()
    store.$patch({ items: corpus(400) })
    store.setPerPage(PER_PAGE_ALL)
    store.appendFeed()

    store.setDensity(store.density)

    expect(store.feed.loaded).toBe(CHUNK * 2)
  })

  it('the reset happens even when the filter change empties the result set', () => {
    const store = newStore()
    store.$patch({ items: corpus(400) })
    store.setPerPage(PER_PAGE_ALL)
    store.appendFeed()

    store.setQuery('no-such-row-anywhere')

    // Honest, not CHUNK: zero rows match, so zero are on the wall (`loaded` is
    // exactly `paged.length` — the pin two describes above). The reset is proven
    // by what follows instead: clearing the query lands back on EXACTLY one
    // chunk, so the appended tail was discarded rather than kept.
    expect(store.paged).toHaveLength(0)
    expect(store.feed.loaded).toBe(0)
    expect(store.feed.complete).toBe(true)
    expect(store.page).toBe(1)

    store.setQuery('')

    expect(store.feed.loaded).toBe(CHUNK)
    expect(store.paged).toHaveLength(CHUNK)
  })
})

describe('ITEM 6 · the paginator must not lie', () => {
  it('is NOT rendered at all while the feed is active', () => {
    const store = newStore()
    store.$patch({ items: corpus(400) })
    store.setPerPage(PER_PAGE_ALL)

    // There is no page in a feed, so a control that offers "page 7 of 20" would be
    // describing a set the reader cannot reach. Suppressed is the honest answer.
    expect(store.paginationVisible).toBe(false)
    expect(store.pageCount).toBe(1)
  })

  it('comes back the moment the feed is left', () => {
    const store = newStore()
    store.$patch({ items: corpus(400) })
    store.setPerPage(PER_PAGE_ALL)
    expect(store.paginationVisible).toBe(false)

    store.setPerPage(60)

    expect(store.paginationVisible).toBe(true)
    expect(store.pageCount).toBe(7)
  })

  it('the wall publishes a feed seam carrying the honest numbers', async () => {
    mountGrid(400)
    const store = useGalleryStore()
    store.setPerPage(PER_PAGE_ALL)
    await wrapper!.vm.$nextTick()

    const seam = (wrapper!.element as Element).ownerDocument.querySelector('[data-slot="feed"]')
    expect(seam).not.toBeNull()
    expect(seam!.getAttribute('role')).toBe('status')
    expect(seam!.getAttribute('data-loaded')).toBe(String(store.feed.loaded))
    expect(seam!.getAttribute('data-total')).toBe(String(store.feed.total))
    expect(seam!.getAttribute('data-complete')).toBe('false')

    store.appendFeed()
    await wrapper!.vm.$nextTick()
    expect(seam!.getAttribute('data-loaded')).toBe(String(store.paged.length))
  })

  it('the feed seam is ABSENT in ordinary paged mode, so nothing shadows the pager', () => {
    mountGrid(400)
    expect((wrapper!.element as Element).ownerDocument.querySelector('[data-slot="feed"]')).toBeNull()
  })

  it('carries a real button as well as the observer — no mouse-less dead end', async () => {
    mountGrid(400)
    const store = useGalleryStore()
    store.setPerPage(PER_PAGE_ALL)
    await wrapper!.vm.$nextTick()

    const more = (wrapper!.element as Element).ownerDocument.querySelector(
      '[data-testid="gallery-feed-more"]',
    )
    expect(more).not.toBeNull()

    ;(more as HTMLElement).click()
    await wrapper!.vm.$nextTick()
    expect(store.feed.loaded).toBe(CHUNK * 2)
  })

  it('the observer watches the seam, so approaching the bottom is what appends', async () => {
    mountGrid(400)
    const store = useGalleryStore()
    store.setPerPage(PER_PAGE_ALL)
    await wrapper!.vm.$nextTick()

    expect(observer).not.toBeNull()
    const seam = (wrapper!.element as Element).ownerDocument.querySelector('[data-slot="feed"]')
    expect(observer!.targets).toContain(seam)
    // A margin, not a bare threshold: "as the user approaches the bottom".
    expect(observer!.options?.rootMargin).toBeTruthy()
  })
})

describe('ITEM 6 · appending must not start a repack storm', () => {
  it('the shared NO_CAPTION object is still returned by IDENTITY for overlay styles', () => {
    const grid = readGrid()
    // `GalleryGrid.vue:72-77`: the packer watches `extraHeights` BY REFERENCE, so a
    // fresh `[]` on every recompute repacks the wall on every render. The frozen
    // singleton is the mechanism, and it is load-bearing under an append too.
    expect(grid).toMatch(/const NO_CAPTION: readonly number\[\] = Object\.freeze\(\[\]\)/)
    expect(grid).toMatch(/if \(cardStyle\.value !== 'below'\) return NO_CAPTION/)
  })

  it('the caption invalidation is keyed on the FIRST ROW, so an append does not clear readings', () => {
    const grid = readGrid()
    // A page CHANGE replaces row 0; an APPEND keeps it. Keying the invalidation on
    // `store.paged` itself would throw away every measurement and repack the whole
    // wall a second time on each append, which is the storm.
    expect(grid).toMatch(/watch\(\[\(\) => store\.density, \(\) => store\.paged\[0\]\?\.path\]/)
    expect(grid).not.toMatch(/watch\(\[\(\) => store\.density, \(\) => store\.paged\]/)
  })

  it('the wall keys tiles on the SLOT index, which keeps an append non-destructive AND a page change morphable', () => {
    const grid = readGrid()
    // A page change reuses the same slot nodes so the FLIP/morph has something to
    // animate; an append keeps every existing slot's index, so it is still
    // append-only. Keying on `path` would satisfy the append half and make the
    // page-change half impossible.
    expect(grid).toMatch(/:key="slot\.key"/)
  })
})

function readGrid(): string {
  return readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'GalleryGrid.vue'),
    'utf8',
  )
}