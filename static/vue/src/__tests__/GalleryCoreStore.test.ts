/**
 * PORTED 2026-10-11 from `gallery-mockup/src/core/store/gallery.spec.ts`.
 *
 * ── WHAT CHANGED AND WHY, ASSERTION BY ASSERTION ─────────────────────────────
 * Four things about the mockup's store are not true in MediaVault, and each one
 * moves a different row:
 *
 *  1. THE DEMO SEED IS CUT. `core/data/` ships `media.ts` only; `seed.ts` and
 *     `vocabulary.ts` were not ported. Every row that counted seed rows
 *     (`SEED_TOTAL`, "yields 42 pages for 1260 items", "narrows to the selected
 *     folder … by first path segment") is rebuilt here on an explicit corpus,
 *     because a count of rows this build never generates proves nothing.
 *  2. `inFolder` IS NOT THE MOCKUP'S. The store header records the measurement:
 *     `SELECT COUNT(*) … (instr(path,'/')=0) != (folder_type='gallery')` → 0 over
 *     2832 live rows, so the classifier is by PATH SHAPE — no separator means
 *     `gallery`, a separator means `downloads`. The mockup's first-segment
 *     equality is false for this corpus, so those rows are rewritten against the
 *     live rule and the mockup's own case (a file NAMED `gallery-night.jpg`) is
 *     kept as the discriminator it was.
 *  3. `folderCounts` / `siteCounts` ARE SERVER-OWNED. They are hoisted from the
 *     first response of `load()` and never computed client-side, so the rows that
 *     compared `store.folderCounts['x']` against a client-side filter are
 *     rewritten to assert they are read VERBATIM from the response — including
 *     for a key the client cannot classify.
 *  4. THE STORE LOADS ON CONSTRUCTION. `loadStarted` is module-scoped and
 *     `load()` fires from the setup body, so every test stubs `fetch` with one
 *     honest empty gallery response. Without that the suite races a real request.
 *
 * Everything else — the whole-segment chip rule, the substring query rule, the
 * page resets, the `Math.max(1, …)` page count, the no-tiebreaker sort, the
 * persistence envelope — is the mockup's row for a row, because the store ports
 * those unchanged.
 */

import { Storage } from 'happy-dom'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DENSITY_TARGET_WIDTH as LAYOUT_DENSITY_TARGET_WIDTH } from '../mediavault/views/gallery/core/layout/density'
import { PREFS_STORAGE_KEY, PREFS_VERSION } from '../mediavault/views/gallery/core/store/prefs'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { DENSITY_TARGET_WIDTH, useGalleryStore } from '../mediavault/stores/useGallery'

/** One page of the real endpoint, empty. `load()` runs from the setup body. */
const EMPTY_RESPONSE = {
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
}

function item(overrides: Partial<GalleryFile> = {}): GalleryFile {
  return {
    path: 'a.jpg',
    name: 'a.jpg',
    tags: '',
    type: 'image',
    width: 100,
    height: 100,
    mtime: 1_700_000_000,
    source_site: null,
    fetched: false,
    ...overrides,
  }
}

/**
 * A corpus of `count` rows shaped like the live one: every fifth row is a video
 * (0/0 dimensions, a NULL `source_site`) and every third carries a `source_site`.
 * `path` is SHAPE-correct for this build — a gallery row has NO separator.
 */
function corpus(count: number, over: (index: number) => Partial<GalleryFile> = () => ({})): GalleryFile[] {
  return Array.from({ length: count }, (_, index) =>
    item({
      path: `row-${index}.jpg`,
      name: `row-${index}.jpg`,
      type: index % 5 === 0 ? 'video' : 'image',
      width: index % 5 === 0 ? 0 : 1000,
      height: index % 5 === 0 ? 0 : 1500,
      source_site: index % 3 === 0 ? 'rule34' : null,
      ...over(index),
    }),
  )
}

/** The CSV as the UI reads it: split on commas, trimmed. */
function segmentsOf(tags: string): string[] {
  return tags
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
}

beforeEach(() => {
  // vitest + happy-dom 16 installs NO `localStorage`: the key is dropped from
  // vitest's global copy (`k in global` is already true because Node ships its
  // own experimental `localStorage`, which is `undefined` without
  // `--localstorage-file`), so the code would see `undefined`, not a Storage.
  // happy-dom's own `Storage` is a complete implementation of the interface, so
  // the store's real read/write path runs against it instead of a fake.
  vi.stubGlobal('localStorage', new Storage())
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ ...EMPTY_RESPONSE }) })),
  )
  setActivePinia(createPinia())
})

describe('gallery store — tag filtering', () => {
  it('keeps only items whose tags CSV carries the selected token as a WHOLE segment', () => {
    const store = useGalleryStore()
    store.$patch({ items: corpus(6, (i) => ({ tags: i % 2 === 0 ? 'sunset,photo' : 'night' })) })

    store.toggleTag('sunset')

    expect(store.filtered).toHaveLength(3)
    for (const row of store.filtered) {
      expect(segmentsOf(row.tags)).toContain('sunset')
    }
  })

  it('does not fire a chip on a prefix: "art" excludes "artist" and "official art"', () => {
    const store = useGalleryStore()
    store.$patch({
      items: [
        item({ name: 'plain.jpg', tags: 'art' }),
        item({ name: 'artist.jpg', tags: 'artist' }),
        item({ name: 'official.jpg', tags: 'official art' }),
        item({ name: 'none.jpg', tags: 'landscape' }),
      ],
    })

    store.toggleTag('art')

    expect(store.filtered.map((row) => row.name)).toEqual(['plain.jpg'])
    expect(store.filtered.map((row) => row.tags)).toEqual(['art'])
  })
})

describe('gallery store — query filtering', () => {
  it('matches a tag without matching any name, and a name without matching any tag', () => {
    const store = useGalleryStore()
    store.$patch({
      items: [
        item({ name: 'aurora.jpg', tags: 'landscape' }),
        item({ name: 'basalt.jpg', tags: 'sunset' }),
      ],
    })

    store.setQuery('sunset')
    expect(store.filtered.map((row) => row.name)).toEqual(['basalt.jpg'])

    store.setQuery('aurora')
    expect(store.filtered.map((row) => row.name)).toEqual(['aurora.jpg'])

    // The query IS a substring search and is case-insensitive, unlike a chip.
    store.setQuery('SUNSET')
    expect(store.filtered.some((row) => row.name.toLowerCase().includes('sunset'))).toBe(false)
    expect(store.filtered).toHaveLength(1)
  })
})

describe('gallery store — pagination', () => {
  it('yields 2 pages for 60 items at perPage 30', () => {
    const store = useGalleryStore()
    store.$patch({ items: corpus(60) })

    expect(store.filtered).toHaveLength(60)
    expect(store.pageCount).toBe(2)
  })

  it('never reports zero pages for an empty collection', () => {
    const store = useGalleryStore()

    expect(store.filtered).toHaveLength(0)
    expect(store.pageCount).toBe(1)
    expect(store.paged).toHaveLength(0)
    // And the pager is HIDDEN for it — a lone "1" button is not a pager.
    expect(store.paginationVisible).toBe(false)
  })

  it('resets the page to 1 on every filter, sort and page-size change', () => {
    const store = useGalleryStore()
    store.$patch({ items: corpus(180, (i) => ({ tags: i % 3 === 0 ? 'sunset' : 'night' })) })

    store.setPage(2)
    expect(store.page).toBe(2)
    store.setSort('newest')
    expect(store.page).toBe(1)

    store.setPage(2)
    expect(store.page).toBe(2)
    store.toggleTag('sunset')
    expect(store.page).toBe(1)

    // Narrowing to the 60 `sunset` rows still leaves 2 pages, so the clamp cannot
    // mask a missing reset below.
    store.clearTags()
    store.setPage(2)
    expect(store.page).toBe(2)
    store.setFolder('downloads')
    expect(store.page).toBe(1)

    store.setFolder('all')
    store.setPage(2)
    expect(store.page).toBe(2)
    store.setSite('rule34')
    expect(store.page).toBe(1)

    store.setSite('all')
    store.setPage(2)
    expect(store.page).toBe(2)
    store.setPerPage(60)
    expect(store.page).toBe(1)
  })

  it('yields 1 page at perPage 90 for the same 60 rows', () => {
    const store = useGalleryStore()
    store.$patch({ items: corpus(60) })

    store.setPerPage(90)

    expect(store.pageCount).toBe(1)
    expect(store.paged).toHaveLength(60)
  })

  it('snaps an unoffered page size to the nearest one on the ladder', () => {
    // `setPerPage` accepts any number — a `<select>` hands over `string` — so the
    // contract is "nearest offered", not "reject". 44 is 14 from 30 and 16 from
    // 60, so it must land low; a naive `>=` tie-break would push it to 60.
    const store = useGalleryStore()

    store.setPerPage(44)
    expect(store.perPage).toBe(30)
    store.setPerPage(200)
    expect(store.perPage).toBe(90)
  })

  it('clamps an out-of-range page to the last existing page instead of yielding nothing', () => {
    const store = useGalleryStore()
    store.$patch({ items: corpus(60) })

    store.setPage(999)

    expect(store.page).toBe(2)
    expect(store.paged).toHaveLength(30)
  })
})

describe('gallery store — persisted settings', () => {
  it('restores every persisted field into a freshly created store', () => {
    const first = useGalleryStore()
    first.setDensity('l')
    first.setGridMode('fixed')
    first.setFit('contain')
    first.setSort('oldest')
    first.setPerPage(90)
    first.setFolder('downloads')
    first.toggleTag('sunset')
    first.setLightboxIndex(7)

    setActivePinia(createPinia())
    const second = useGalleryStore()

    expect(second.density).toBe('l')
    expect(second.gridMode).toBe('fixed')
    expect(second.fit).toBe('contain')
    expect(second.sort).toBe('oldest')
    expect(second.perPage).toBe(90)
    expect(second.folder).toBe('downloads')
    expect(second.selectedTags).toEqual(['sunset'])
    // Transient state is NOT persisted — a reload lands on a clean grid.
    expect(second.lightboxIndex).toBeNull()
    expect(second.page).toBe(1)
    expect(second.query).toBe('')
  })

  it('falls back to defaults on an unparseable value without throwing', () => {
    localStorage.setItem(PREFS_STORAGE_KEY, '{{{not json')

    const store = useGalleryStore()

    expect(store.density).toBe('m')
    expect(store.gridMode).toBe('masonry')
    expect(store.perPage).toBe(30)
  })

  it('keeps the valid fields of a partially corrupt value', () => {
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ v: PREFS_VERSION, density: 42, gridMode: 'fixed' }),
    )

    const store = useGalleryStore()

    expect(store.gridMode).toBe('fixed')
    expect(store.density).toBe('m')
  })

  it('drops an unknown envelope version entirely', () => {
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ v: 99, density: 'l', gridMode: 'fixed', sort: 'oldest' }),
    )

    const store = useGalleryStore()

    expect(store.density).toBe('m')
    expect(store.gridMode).toBe('masonry')
    expect(store.sort).toBe('name')
  })
})

describe('gallery store — sorting', () => {
  it('leaves equal-mtime rows in their input order (no tiebreaker, mirroring the backend)', () => {
    const store = useGalleryStore()
    store.$patch({
      items: [
        item({ name: 'b.jpg', mtime: 500 }),
        item({ name: 'a.jpg', mtime: 500 }),
        item({ name: 'c.jpg', mtime: 900 }),
      ],
    })

    store.setSort('newest')

    // `c` leads on mtime; the two 500s keep the order they arrived in. Adding a
    // `path` tiebreak here would sort them `a,b` and diverge from the backend,
    // whose `_GALLERY_SORT_ORDERS` has no secondary key either.
    expect(store.sorted.map((row) => row.name)).toEqual(['c.jpg', 'b.jpg', 'a.jpg'])
    expect(store.paged.map((row) => row.name)).toEqual(['c.jpg', 'b.jpg', 'a.jpg'])
  })
})

describe('gallery store — folder and site filters', () => {
  it('classifies by PATH SHAPE, not by the first segment', () => {
    // The live measurement behind this rule is in the store header: gallery rows
    // live directly in `media_dir` and carry NO separator at all.
    const store = useGalleryStore()
    store.$patch({
      items: [
        item({ path: 'gallery/aurora.jpg', name: 'aurora.jpg' }),
        item({ path: 'Downloads/nhentai/gallery-night.jpg', name: 'gallery-night.jpg' }),
        item({ path: 'loose.jpg', name: 'loose.jpg' }),
      ],
    })

    store.setFolder('downloads')
    expect(store.filtered.map((row) => row.path)).toEqual([
      'gallery/aurora.jpg',
      'Downloads/nhentai/gallery-night.jpg',
    ])

    store.setFolder('gallery')
    // A file NAMED `gallery-night.jpg` with no separator is `gallery` by
    // POSITION — the mockup's `split('/')[0]` rule would have called it neither.
    expect(store.filtered.map((row) => row.name)).toEqual(['loose.jpg'])
  })

  it('narrows to the selected site with strict equality, excluding null-site rows', () => {
    const store = useGalleryStore()
    store.$patch({ items: corpus(9, (i) => ({ source_site: i % 3 === 0 ? 'rule34' : null })) })

    store.setSite('rule34')

    expect(store.filtered.length).toBeGreaterThan(0)
    for (const row of store.filtered) {
      expect(row.source_site).toBe('rule34')
    }
    expect(store.filtered.length).toBeLessThan(store.items.length)
  })

  it('restores the full set when the site returns to all', () => {
    const store = useGalleryStore()
    store.$patch({ items: corpus(9, (i) => ({ source_site: i % 3 === 0 ? 'rule34' : null })) })

    store.setSite('rule34')
    expect(store.filtered.length).toBeLessThan(store.items.length)

    store.setSite('all')
    expect(store.filtered).toHaveLength(store.items.length)
  })

  it('composes folder, site, query and tags as one intersection', () => {
    const store = useGalleryStore()
    store.$patch({
      items: [
        item({ path: 'Downloads/a.jpg', name: 'a.jpg', tags: 'sunset', source_site: 'rule34' }),
        item({ path: 'Downloads/b.jpg', name: 'b.jpg', tags: 'landscape', source_site: 'rule34' }),
        item({ path: 'c.jpg', name: 'c.jpg', tags: 'sunset', source_site: 'rule34' }),
        item({ path: 'Downloads/d.jpg', name: 'd.jpg', tags: 'sunset', source_site: 'nhentai' }),
      ],
    })

    store.setFolder('downloads')
    store.setSite('rule34')
    store.setQuery('a')
    store.toggleTag('sunset')

    expect(store.filtered.map((row) => row.name)).toEqual(['a.jpg'])
  })

  it('yields pageCount 1 and an empty page for an empty intersection without throwing', () => {
    const store = useGalleryStore()
    store.$patch({ items: [item({ path: 'Downloads/a.jpg', source_site: 'nhentai' })] })

    store.setFolder('gallery')
    store.setSite('rule34')

    expect(store.filtered).toHaveLength(0)
    expect(store.pageCount).toBe(1)
    expect(store.paged).toHaveLength(0)
  })

  it('resets the page to 1 on folder and site changes, from a genuinely high page', () => {
    const store = useGalleryStore()
    store.$patch({
      items: corpus(90, (i) => ({
        path: i % 2 === 0 ? `Downloads/${i}.jpg` : `${i}.jpg`,
        source_site: i % 3 === 0 ? 'rule34' : null,
      })),
    })

    store.setPage(2)
    expect(store.page).toBe(2)
    store.setFolder('downloads')
    expect(store.page).toBe(1)

    store.setFolder('all')
    store.setPage(2)
    expect(store.page).toBe(2)
    store.setSite('rule34')
    expect(store.page).toBe(1)
  })
})

describe('gallery store — server-owned facets', () => {
  it('reads folderCounts and siteCounts verbatim, including a key it cannot classify', async () => {
    // `comics` is the recorded limit in the store header: the endpoint returns the
    // key, the client has no slot for it, and the 488 rows behind it are already
    // counted as `downloads`. Asserting the store passes it through untouched is
    // the only honest thing to say about it — filtering to it is not possible.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ...EMPTY_RESPONSE,
          folder_counts: { gallery: 610, downloads: 2222, comics: 488 },
          site_counts: { rule34: 1900, nhentai: 300 },
        }),
      })),
    )
    setActivePinia(createPinia())

    const store = useGalleryStore()
    // `loadStarted` is MODULE-scoped, so the setup body's `load()` fired exactly
    // once — on the first store this module ever built. Every later test has to
    // drive it explicitly; a `waitFor` alone would wait forever.
    await store.load()

    expect(store.folderCounts).toEqual({ gallery: 610, downloads: 2222, comics: 488 })
    expect(store.siteCounts).toEqual({ rule34: 1900, nhentai: 300 })
  })

  it('keeps the categories map flat and untouched by filtering', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ ...EMPTY_RESPONSE, categories: { brawl_stars: '#4488ff', znixye: '#ff4444' } }),
      })),
    )
    setActivePinia(createPinia())

    const store = useGalleryStore()
    await store.load()

    expect(store.categories).toEqual({ brawl_stars: '#4488ff', znixye: '#ff4444' })

    store.setQuery('anything')
    expect(store.categories).toEqual({ brawl_stars: '#4488ff', znixye: '#ff4444' })
  })
})

describe('density target widths', () => {
  it('maps s/m/l to legacy\'s 160 / 220 / 300 px', () => {
    expect(DENSITY_TARGET_WIDTH).toEqual({ s: 160, m: 220, l: 300 })
  })

  it('is the SAME OBJECT the layout packs from, not a second copy', () => {
    // The store and `use-grid-layout.ts` used to hold a literal each. Identity,
    // not equality: `toEqual` would pass for two tables that happen to agree
    // today and drift tomorrow, which is exactly the failure this replaces.
    expect(DENSITY_TARGET_WIDTH).toBe(LAYOUT_DENSITY_TARGET_WIDTH)
  })
})
