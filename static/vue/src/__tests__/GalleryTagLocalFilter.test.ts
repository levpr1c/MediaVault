/**
 * ── TAG SELECTION FILTERS THE WALL IN PLACE (2026-11-10) ────────────────────
 * The owner: «ПРИ ВЫБОРЕ ТЕГОВ, ПОИСК ДОЛЖЕН ПО ЛОКАЛЬНОЙ ГАЛЕРЕЕ ДЕЛАТЬСЯ, А НЕ
 * ЧЕРЕЗ SEARCH».
 *
 * The two holders stay two — `shared/tagSelect.ts` (module state, cross-build)
 * and `stores/useGallery.ts` `selectedTags` (persisted, the only tag input to
 * `filtered`) — and `views/gallery/ui/use-gallery-tag-selection.ts` mirrors them
 * while the wall is mounted. This suite drives the MIRROR, not a component: the
 * hook is the whole of the new behaviour, and mounting the wall would test
 * happy-dom's layout engine rather than the predicate.
 *
 * What is asserted, in the order the owner asked for it:
 *   1. a TILE chip click (i.e. a write to the shared selection alone) narrows
 *      `filtered` immediately, with no request and no navigation;
 *   2. the predicate composes — tags AND query AND folder, sorted, paged;
 *   3. `feed.total` IS `filtered.length` while the filter is active, which is the
 *      "total/pages must describe the filtered set" property;
 *   4. deselect puts the list back EXACTLY, page position included;
 *   5. the reverse direction too, so a sidebar chip or a lightbox clear cannot
 *      leave the two holders describing different sets.
 *
 * The store loads on construction (`loadStarted` is module-scoped), so `fetch` is
 * stubbed with one honest empty response — the same harness `GalleryCoreStore`
 * uses, for the same reason.
 */
import { Storage } from 'happy-dom'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { useGalleryTagSelection } from '../mediavault/views/gallery/ui/use-gallery-tag-selection'
import {
  clearSelection,
  selectedTags as sharedSelection,
  setSelection,
  toggleTag as toggleSharedTag,
} from '../shared/tagSelect'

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
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000,
    source_site: null,
    fetched: true,
    ...overrides,
  }
}

/**
 * 180 gallery rows (`path` with no separator → `folder_type: 'gallery'`), every
 * third carrying `sunset, wallpaper, photo`, the rest `night, wallpaper, photo`
 * (`wallpaper` is a REAL tag every row carries; `photo` is the META tag the live
 * corpus really does stamp on rows, kept here so the fixtures stay honest about
 * it), plus one downloads row
 * so the folder clause has something to exclude. At the default page size of 30
 * that is six unfiltered pages — enough for a page-position assertion to mean
 * something.
 */
function corpus(): GalleryFile[] {
  const rows = Array.from({ length: 180 }, (_, index) =>
    item({
      path: `row-${index}.jpg`,
      name: `row-${index}.jpg`,
      tags: index % 3 === 0 ? 'sunset,wallpaper,photo' : 'night,wallpaper,photo',
      mtime: 1_700_000_000 + index,
    }),
  )
  rows.push(
    item({
      path: 'downloads/deep/one.jpg',
      name: 'downloads-one.jpg',
      tags: 'sunset,wallpaper,photo',
      source_site: 'rule34',
    }),
  )
  return rows
}

/** The wall as the reader sees it: the current page's names. */
function pageNames(store: ReturnType<typeof useGalleryStore>): string[] {
  return store.paged.map((row) => row.name)
}

const Host = defineComponent({
  name: 'TagSelectionHost',
  setup() {
    useGalleryTagSelection()
    return () => h('div')
  },
})

/** Mount the mirror and hand back the store it mirrors. */
async function mountFilteredWall(): Promise<ReturnType<typeof useGalleryStore>> {
  mount(Host)
  const store = useGalleryStore()
  // The store loads on construction (`loadStarted`), and its stub response lands
  // in `items` a microtask or two later — AFTER a `$patch` made in the same tick.
  // Settle it first, then hand the wall the corpus it should be filtering.
  await flushPromises()
  store.$patch({ items: corpus() })
  await nextTick()
  return store
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage())
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ ...EMPTY_RESPONSE }) })),
  )
  setActivePinia(createPinia())
  clearSelection()
})

describe('tag selection narrows the loaded wall', () => {
  it('a TILE chip click (shared selection only) filters `filtered` with no request', async () => {
    const store = await mountFilteredWall()
    const callsBefore = (globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length

    toggleSharedTag('sunset')
    await nextTick()

    expect(store.selectedTags).toEqual(['sunset'])
    // 61 rows carry the tag: every third of the 180 gallery rows, plus the one
    // downloads row the corpus adds.
    expect(store.filtered).toHaveLength(61)
    for (const row of store.filtered) {
      expect(row.tags.split(',').map((tag) => tag.trim())).toContain('sunset')
    }
    // In place means NO load: the collection was fetched once, before the click.
    expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(
      callsBefore,
    )
  })

  it('ANDs the tags and composes with the query, the folder and the sort', async () => {
    const store = await mountFilteredWall()

    setSelection(['sunset', 'wallpaper'])
    await nextTick()
    expect(store.selectedTags).toEqual(['sunset', 'wallpaper'])

    // 60 gallery rows + the one downloads row carry `sunset`.
    expect(store.filtered).toHaveLength(61)

    store.setFolder('downloads')
    expect(store.filtered).toHaveLength(1)
    expect(store.filtered[0]?.name).toBe('downloads-one.jpg')

    store.setFolder('all')
    store.setQuery('row-78')
    // `row-78` is the only name containing that needle, and 78 % 3 === 0, so the
    // tag filter keeps it: the query is a substring over the NAME while the tags
    // stay WHOLE-SEGMENT matches, and both clauses apply at once.
    const names = store.filtered.map((row) => row.name)
    expect(names).toEqual(['row-78.jpg'])

    store.setQuery('')
    store.setSort('newest')
    expect(store.sorted[0]?.mtime).toBe(Math.max(...store.filtered.map((row) => row.mtime)))
  })

  it('is a whole-segment match, case-insensitively, never a substring', async () => {
    const store = await mountFilteredWall()

    setSelection(['NIGHT'])
    await nextTick()

    expect(store.selectedTags).toEqual(['NIGHT'])
    expect(store.filtered).toHaveLength(120)
    // `wallpaper` is a REAL tag every row carries; it must not behave like a
    // wildcard even though it is present everywhere. (`photo` — the META tag the
    // same rows also carry — is no longer the example here: since 2026-11-29 it
    // is a pseudo-tag of the gallery's own search and answers «an image with no
    // real tag», which is the `GalleryUiSidebarMetaSearch` suite's subject.)
    setSelection(['night', 'wallpaper'])
    await nextTick()
    expect(store.filtered).toHaveLength(120)
    // `igh` is a substring of `night` and matches nothing as a tag.
    setSelection(['igh'])
    await nextTick()
    expect(store.filtered).toHaveLength(0)
  })

  it('keeps `feed.total` equal to `filtered.length` while the filter is active', async () => {
    const store = await mountFilteredWall()

    setSelection(['sunset'])
    await nextTick()

    expect(store.feed.total).toBe(store.filtered.length)
    expect(store.feed.total).toBe(61)
    // The pager describes the filtered set too: 61 rows over 30 per page.
    expect(store.pageCount).toBe(3)

    toggleSharedTag('sunset')
    await nextTick()
    expect(store.feed.total).toBe(181)
  })
})

describe('deselect restores the list exactly', () => {
  it('puts the reader back on the page they were reading, with the same rows', async () => {
    const store = await mountFilteredWall()

    store.setPage(4)
    expect(store.page).toBe(4)
    const before = pageNames(store)
    const beforeAll = store.filtered.map((row) => row.path)
    expect(before).toHaveLength(30)

    // Narrow so hard that page 4 cannot exist, which is the state that loses a
    // reader's place for good if nothing remembers it.
    setSelection(['sunset'])
    await nextTick()
    expect(store.page).toBe(1)
    expect(store.pageCount).toBe(3)

    // Deselect: the whole collection comes back, on page 4, with page 4's rows.
    clearSelection()
    await nextTick()

    expect(store.selectedTags).toEqual([])
    expect(store.page).toBe(4)
    expect(pageNames(store)).toEqual(before)
    expect(store.filtered.map((row) => row.path)).toEqual(beforeAll)
  })

  it('clamps to the last existing page when the remembered page has gone', async () => {
    const store = await mountFilteredWall()

    store.setPage(6)
    expect(store.page).toBe(6)

    setSelection(['sunset'])
    await nextTick()
    expect(store.page).toBe(1)

    // While the filter is up the reader may move around; that must not rewrite the
    // remembered position, which is still 6.
    store.setPage(2)
    expect(store.page).toBe(2)

    // The collection shrank under them (40 rows left), so page 6 is gone by the
    // time the filter empties: `setPage` clamps to the last page that exists
    // instead of showing nothing.
    store.$patch({ items: corpus().slice(0, 40) })
    clearSelection()
    await nextTick()

    expect(store.page).toBe(2)
    expect(store.filtered).toHaveLength(40)
  })

  it('restores the list when the last tag is removed one at a time', async () => {
    const store = await mountFilteredWall()
    const before = store.filtered.map((row) => row.path)

    setSelection(['sunset', 'wallpaper'])
    await nextTick()
    expect(store.filtered).toHaveLength(61)

    toggleSharedTag('wallpaper')
    await nextTick()
    expect(store.filtered).toHaveLength(61)

    toggleSharedTag('sunset')
    await nextTick()
    expect(store.filtered.map((row) => row.path)).toEqual(before)
  })
})

describe('the mirror runs both ways', () => {
  it('carries a store-written filter into the shared selection', async () => {
    const store = await mountFilteredWall()

    store.toggleTag('night')
    await nextTick()

    expect(sharedSelection.value).toEqual(['night'])
  })

  it('carries an external clear into the filter, so no chip stays pressed over an open wall', async () => {
    const store = await mountFilteredWall()

    setSelection(['sunset'])
    await nextTick()
    expect(store.filtered).toHaveLength(61)

    clearSelection()
    await nextTick()

    expect(store.selectedTags).toEqual([])
    expect(store.filtered).toHaveLength(181)
  })

  it('adopts a selection made before the wall mounted instead of wiping it', async () => {
    setSelection(['sunset'])
    const store = useGalleryStore()
    store.$patch({ items: corpus() })
    mount(Host)
    await nextTick()

    expect(store.selectedTags).toEqual(['sunset'])
    expect(store.filtered).toHaveLength(61)
  })

  it('is idempotent — mirroring cannot toggle a tag off or loop', async () => {
    const store = await mountFilteredWall()

    setSelection(['sunset'])
    await nextTick()
    await nextTick()
    await nextTick()

    expect(store.selectedTags).toEqual(['sunset'])
    expect(sharedSelection.value).toEqual(['sunset'])
    // A second mount of the same hook (the sidebar remounting) is a no-op too.
    mount(Host)
    await nextTick()
    expect(store.selectedTags).toEqual(['sunset'])
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * INSIDE THE VIEWER A CLICK IS A MARK, NOT A FILTER (2026-11-22)
 *
 * Owner: «Я бы не добавил Shift+click. Сделал бы две кнопки: поиск по галерее и
 * поиск по тегам, и кнопку снятия.» The wall used to narrow behind the open
 * viewer because the lightbox's tag panel writes the same shared selection this
 * hook mirrors. While `window.__lbState.isOpen` is true the mirror now declines,
 * so the narrowing waits for the viewer's own «Поиск по галерее» (which writes
 * `store.setTags` through `core/lightbox/bridge.ts`). The wall's OWN chips are
 * unaffected — no viewer is open when you press them.
 * ═══════════════════════════════════════════════════════════════════ */

describe('the viewer is open: marks wait, the wall does not move', () => {
  function fakeViewer(open: boolean): void {
    ;(globalThis as unknown as { __lbState?: { isOpen: boolean } }).__lbState = { isOpen: open }
  }

  afterEach(() => {
    delete (globalThis as unknown as { __lbState?: unknown }).__lbState
  })

  it('marking inside the lightbox does not filter the wall', async () => {
    const store = await mountFilteredWall()
    fakeViewer(true)

    toggleSharedTag('sunset')
    await nextTick()

    // The mark exists — the panel's «Снять · 1» says so — but the wall is whole.
    expect(sharedSelection.value).toEqual(['sunset'])
    expect(store.selectedTags).toEqual([])
    expect(store.filtered).toHaveLength(181)
  })

  it('the viewer’s own action applies them, and the filter then behaves as before', async () => {
    const store = await mountFilteredWall()
    fakeViewer(true)

    toggleSharedTag('sunset')
    await nextTick()
    // This is what «Поиск по галерее» runs (the bridge owns the close()).
    store.setTags(sharedSelection.value)
    await nextTick()

    expect(store.filtered).toHaveLength(61)
    // …and closing the viewer does not re-apply anything twice.
    fakeViewer(false)
    await nextTick()
    expect(store.selectedTags).toEqual(['sunset'])
    expect(store.filtered).toHaveLength(61)
  })

  it('with the viewer closed the wall still follows its own chips', async () => {
    const store = await mountFilteredWall()
    fakeViewer(false)

    toggleSharedTag('sunset')
    await nextTick()

    expect(store.selectedTags).toEqual(['sunset'])
    expect(store.filtered).toHaveLength(61)
  })
})
