/**
 * The «tagged» filter — one BOOLEAN toggle on the gallery toolbar.
 *
 * ── WHERE THE FILTER LIVES, AND WHY IT IS NOT A REQUEST ───────────────────────
 * The backend half of this feature already exists and is not re-implemented here:
 * `/api/gallery?tagged=1` is the exact inverse of `untagged` on the same
 * `_has_non_meta_tags` predicate, and `media_gallery.py:141-142` says so in a
 * comment — "tagged — инверсия untagged на том же предикате
 * _has_non_meta_tags, **что и payload-флаг fetched**". The server puts that same
 * predicate on every row as `fetched` (`media_gallery.py:167`).
 *
 * So `row.fetched === true` IS "`tagged=1` would have returned this row", stated
 * by the code that computes it. This gallery does not filter by request: it walks
 * the WHOLE collection once, unfiltered, and filters in memory
 * (`core/data/media.ts:14-21` and `:209-248` — the reason is written down there:
 * server pagination would leave `filtered` / `pageCount` / `pageEntries` /
 * `paged` describing only the last page fetched). The control therefore sends
 * nothing, and the filter is the row's own flag.
 *
 * ── THE DEFECT THIS SUITE IS BUILT AROUND ─────────────────────────────────────
 * The parent AGENTS.md records, at `mediavault/AGENTS.md:147`, a `fetched`
 * defect: "`useGallery.ts:190` writes `fetched=1` into the URL but `fetchPage`'s
 * params never send it, so `total` / `pages` describe the UNFILTERED set and the
 * paginator misreports while it is active."
 *
 * That text describes an OLDER store — a 459-line one with a `fetchPage` and
 * server-side pagination. The store today is 553 lines, has no `fetchPage`, and
 * never puts a filter in a URL, so the recorded defect no longer has a site. What
 * DID survive is the class of bug: a filter that narrows the ROWS while the
 * COUNTS keep describing the collection, so the pager lies. In this architecture
 * that can only happen if the filter lands anywhere other than `filtered` —
 * in the wall, or in a selector of its own.
 *
 * So the rows below are the class's two real shapes:
 *   • the request stays UNFILTERED (the collection stays complete, and the
 *     endpoint's own unfiltered facets keep meaning something), and
 *   • the filter lands in `filtered`, so `pageCount` / `feed.total` /
 *     `feed.loaded` are derived from the SAME array the wall renders.
 */

import { Storage } from 'happy-dom'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { GALLERY_FEED_CHUNK, useGalleryStore } from '../mediavault/stores/useGallery'
import {
  PREFS_STORAGE_KEY,
  PREFS_VERSION,
  defaultPrefs,
  readPrefs,
} from '../mediavault/views/gallery/core/store/prefs'

/**
 * One page of the real endpoint, EMPTY — the shape `load()` runs from its setup
 * body over. `files: []` plus `per_page: GALLERY_FETCH_PER_PAGE` of 0 rows is the
 * walk's own short-page terminator, so exactly ONE request is issued.
 */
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

/**
 * A row, with the tag CSV and the `fetched` flag the SERVER would have sent for
 * it. The pairing is not decorative: `_has_non_meta_tags` (live corpus) is false
 * for `photo` alone, for `ratio:16:9` alone and for `photo,ratio:16:9`, and true
 * as soon as one human token appears. These rows say exactly that, so a filter
 * that kept the wrong ones would be caught.
 */
function row(over: Partial<GalleryFile> = {}): GalleryFile {
  return {
    path: 'a.jpg',
    name: 'a.jpg',
    tags: '',
    type: 'image',
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000,
    source_site: null,
    fetched: false,
    ...over,
  }
}

/**
 * The live corpus SHAPE, not an arbitrary one: 2728 of 2832 rows carry no real
 * tag, and the majority that do makes the control look inert at first glance. So
 * the corpus here is deliberately tagged-majority — a filter that is a no-op on
 * this shape cannot be told apart from a filter that works.
 */
function mixedCorpus(count: number): GalleryFile[] {
  return Array.from({ length: count }, (_, index) => {
    const tagged = index % 3 !== 0
    return row({
      path: `row-${index}.jpg`,
      name: `row-${index}.jpg`,
      tags: tagged ? (index % 6 === 0 ? 'photo,ratio:16:9,sunset' : 'landscape') : 'photo',
      fetched: tagged,
      mtime: 1_700_000_000 + index,
    })
  })
}

/** Every URL `fetch` was asked for, in order. `shared/api.ts:36` keeps call arity. */
function requestedUrls(mock: unknown): string[] {
  const calls = (mock as { mock: { calls: unknown[][] } }).mock.calls
  return calls.map((call) => String(call[0]))
}

let wrapper: VueWrapper | null = null
let fetchMock: ReturnType<typeof vi.fn>

/**
 * Mount FIRST, then `useGalleryStore()` — the mount creates this test's Pinia and
 * makes it active, so the store call after it is the SAME instance the component
 * reads (`GallerySortMenu.test.ts:84-90`, verbatim reason).
 */
function mountToolbar(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(SettingsToolbar, { attachTo: document.body, global: { plugins: [pinia] } })
  return wrapper
}

function toolbar(): Element {
  if (wrapper === null) throw new Error('nothing mounted')
  return wrapper.element as Element
}

function taggedGroup(): Element {
  const group = toolbar().querySelector('[data-group="tagged"]')
  if (group === null) throw new Error('no [data-group="tagged"] in the toolbar')
  // The GROUP, not the button: `data-group` rides both, and the group is the
  // element that carries `role="group"` and the `aria-label`.
  return group.closest('.gv-group') as Element
}

function taggedButton(): HTMLButtonElement {
  return taggedGroup().querySelector('button') as HTMLButtonElement
}

async function clickAndSettle(target: Element): Promise<void> {
  ;(target as HTMLElement).click()
  await wrapper!.vm.$nextTick()
}

beforeEach(() => {
  // happy-dom 16 ships no `localStorage` into vitest's global; happy-dom's own
  // `Storage` is a complete implementation, so the store's real read/write path
  // runs (`GalleryCoreStore.test.ts:101-114`, verbatim reason).
  vi.stubGlobal('localStorage', new Storage())
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ ...EMPTY_RESPONSE }) }))
  vi.stubGlobal('fetch', fetchMock)
  setActivePinia(createPinia())
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

// ── the request ──────────────────────────────────────────────────────────────

describe('tagged · the request the store actually makes', () => {
  it('carries NO filter param, with the toggle on or off — the walk stays the whole collection', async () => {
    // The one that matters. A filter in this URL would narrow `items` PERMANENTLY
    // (the walk is module-scoped, `loadStarted`, and runs once per session), which
    // is the `fetched` defect with the sign flipped: `folderCounts` / `siteCounts`
    // / `categories` are hoisted off that same first response and are documented as
    // the ENDPOINT's UNFILTERED tallies, so a narrowed walk silently rewrites three
    // other controls' numbers too.
    const view = mountToolbar()
    const store = useGalleryStore()
    await store.load()

    const before = requestedUrls(fetchMock)
    expect(before.length).toBeGreaterThan(0)

    store.setTaggedOnly(true)
    await view.vm.$nextTick()

    const after = requestedUrls(fetchMock)
    expect(after).toEqual(before) // one walk, one session: toggling issues NOTHING

    for (const url of after) {
      expect(url).not.toContain('tagged')
      expect(url).not.toContain('untagged')
      expect(url).not.toContain('fetched')
    }
    // …and the collection is still whole, so every OTHER control still has its base.
    expect(store.items).toHaveLength(0) // the stubbed walk answered with an empty gallery
    expect(store.folderCounts).toEqual({})
  })

  it('with the toggle ON, the counts describe the FILTERED set, not the collection', async () => {
    // The recorded defect, in the only shape this architecture can produce it: the
    // rows narrowed while the counts kept describing everything.
    const store = useGalleryStore()
    store.$patch({ items: mixedCorpus(90) })

    store.setPerPage(30)
    expect(store.pageCount).toBe(3)
    expect(store.paged).toHaveLength(30)

    store.setTaggedOnly(true)

    // 90 rows, every third untagged → 60 tagged.
    expect(store.filtered).toHaveLength(60)
    expect(store.pageCount).toBe(2) // 60 / 30 — NOT 3, which is what 90 would give
    expect(store.feed.total).toBe(60)
    expect(store.paged).toHaveLength(30)
    expect(store.paged.every((r) => r.fetched)).toBe(true)

    store.setPage(2)
    expect(store.paged).toHaveLength(30)
    expect(store.paged.every((r) => r.fetched)).toBe(true)
    // The last page is a FULL page of the FILTERED set, never the tail of the whole.
    expect(store.paged.map((r) => r.path)).not.toContain('row-0.jpg')
  })

  it('with the toggle OFF the request and the rows are exactly what they were before', async () => {
    const store = useGalleryStore()
    store.$patch({ items: mixedCorpus(90) })

    const unfiltered = [...store.filtered]
    const pagesBefore = store.pageCount
    const requestsBefore = requestedUrls(fetchMock)

    store.setTaggedOnly(true)
    store.setTaggedOnly(false)

    expect(store.filtered).toEqual(unfiltered)
    expect(store.pageCount).toBe(pagesBefore)
    expect(requestedUrls(fetchMock)).toEqual(requestsBefore)
  })
})

// ── the predicate ────────────────────────────────────────────────────────────

describe('tagged · the predicate is the backend\'s own', () => {
  it('keeps exactly the rows the server flagged, dropping meta-only and ratio-only rows', () => {
    const store = useGalleryStore()
    store.$patch({
      items: [
        row({ path: 'meta.jpg', name: 'meta.jpg', tags: 'photo', fetched: false }),
        row({ path: 'ratio.jpg', name: 'ratio.jpg', tags: 'ratio:16:9', fetched: false }),
        row({ path: 'both.jpg', name: 'both.jpg', tags: 'photo,ratio:21:9', fetched: false }),
        row({ path: 'empty.jpg', name: 'empty.jpg', tags: '', fetched: false }),
        row({ path: 'human.jpg', name: 'human.jpg', tags: 'sunset', fetched: true }),
        row({ path: 'mixed.jpg', name: 'mixed.jpg', tags: 'photo,ratio:16:9,sunset', fetched: true }),
      ],
    })

    store.setTaggedOnly(true)

    expect(store.filtered.map((r) => r.path)).toEqual(['human.jpg', 'mixed.jpg'])
  })

  it('trusts the flag and never re-derives the predicate from the CSV', () => {
    // `META_TAGS` and `_ASPECT_RATIO_RE` live in `src/app/config.py` and
    // `src/app/database.py`; the client has no copy of either and must not grow
    // one, because two copies of a meta-tag list drift. This row is deliberately
    // IMPOSSIBLE for the server to emit — a `photo`-only CSV flagged `true` — and
    // it must be KEPT, because that is the only way to prove the filter reads
    // `fetched` and not `tags`.
    const store = useGalleryStore()
    store.$patch({ items: [row({ path: 'x.jpg', name: 'x.jpg', tags: 'photo', fetched: true })] })

    store.setTaggedOnly(true)
    expect(store.filtered).toHaveLength(1)

    store.setTaggedOnly(false)
    expect(store.filtered).toHaveLength(1)
  })

  it('composes with folder, site, query and chips as ONE intersection', () => {
    const store = useGalleryStore()
    store.$patch({
      items: [
        row({ path: 'Downloads/a.jpg', name: 'a.jpg', tags: 'sunset', source_site: 'rule34', fetched: true }),
        row({ path: 'Downloads/b.jpg', name: 'b.jpg', tags: 'landscape', source_site: 'rule34', fetched: true }),
        row({ path: 'Downloads/c.jpg', name: 'c.jpg', tags: 'sunset', source_site: 'rule34', fetched: false }),
        row({ path: 'd.jpg', name: 'd.jpg', tags: 'sunset', source_site: 'rule34', fetched: true }),
      ],
    })

    store.setTaggedOnly(true)
    expect(store.filtered.map((r) => r.name)).toEqual(['a.jpg', 'b.jpg', 'd.jpg'])

    store.setFolder('downloads')
    expect(store.filtered.map((r) => r.name)).toEqual(['a.jpg', 'b.jpg'])

    store.toggleTag('sunset')
    expect(store.filtered.map((r) => r.name)).toEqual(['a.jpg'])
  })

  it('yields an empty set, not an exception, when nothing carries a real tag', () => {
    const store = useGalleryStore()
    store.$patch({ items: mixedCorpus(3).map((r) => ({ ...r, fetched: false })) })

    store.setTaggedOnly(true)

    expect(store.filtered).toHaveLength(0)
    expect(store.pageCount).toBe(1) // never zero: `Math.max(1, …)`
    expect(store.paged).toHaveLength(0)
    expect(store.paginationVisible).toBe(false)
  })
})

// ── page and feed ────────────────────────────────────────────────────────────

describe('tagged · it resets page and feed like every other filter', () => {
  it('lands on page 1 in BOTH directions, from a genuinely high page', () => {
    const store = useGalleryStore()
    store.$patch({ items: mixedCorpus(300) })

    store.setPage(4)
    expect(store.page).toBe(4)
    store.setTaggedOnly(true)
    expect(store.page).toBe(1)

    // 300 → 200 tagged still leaves 7 pages at perPage 30, so the clamp cannot
    // mask a missing reset below.
    store.setPage(4)
    expect(store.page).toBe(4)
    store.setTaggedOnly(false)
    expect(store.page).toBe(1)
  })

  it('discards an appended tail, so the All feed never mixes two result sets', () => {
    const store = useGalleryStore()
    store.$patch({ items: mixedCorpus(300) })

    store.setPerPage('all')
    store.appendFeed()
    store.appendFeed()
    expect(store.paged).toHaveLength(GALLERY_FEED_CHUNK * 3)
    expect(store.feed.complete).toBe(false)

    store.setTaggedOnly(true)

    // Back to one chunk — not 60 + 120 tagged rows appended onto untagged ones.
    expect(store.paged).toHaveLength(GALLERY_FEED_CHUNK)
    expect(store.feed.loaded).toBe(GALLERY_FEED_CHUNK)
    expect(store.feed.total).toBe(200)
    expect(store.paged.every((r) => r.fetched)).toBe(true)

    store.appendFeed()
    expect(store.paged).toHaveLength(GALLERY_FEED_CHUNK * 2)
    expect(store.paged.every((r) => r.fetched)).toBe(true)
  })

  it('suppresses the pager in feed mode exactly as before', () => {
    const store = useGalleryStore()
    store.$patch({ items: mixedCorpus(90) })

    store.setTaggedOnly(true)
    store.setPerPage('all')

    expect(store.feedActive).toBe(true)
    expect(store.paginationVisible).toBe(false)
  })
})

// ── persistence ──────────────────────────────────────────────────────────────

describe('tagged · it persists like the other prefs', () => {
  it('defaults to OFF', () => {
    expect(defaultPrefs().taggedOnly).toBe(false)
    expect(readPrefs().taggedOnly).toBe(false)
    expect(useGalleryStore().taggedOnly).toBe(false)
  })

  it('survives a reload into a freshly created store', () => {
    const first = useGalleryStore()
    first.setTaggedOnly(true)

    setActivePinia(createPinia())
    expect(useGalleryStore().taggedOnly).toBe(true)

    useGalleryStore().setTaggedOnly(false)
    setActivePinia(createPinia())
    expect(useGalleryStore().taggedOnly).toBe(false)
  })

  it('writes through the shared `{ v, … }` envelope', () => {
    useGalleryStore().setTaggedOnly(true)

    const stored = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) as string)
    expect(stored.v).toBe(PREFS_VERSION)
    expect(stored.taggedOnly).toBe(true)
  })

  it('a stored value of the WRONG TYPE keeps the default and costs nothing else', () => {
    // The shape guard is field-by-field on purpose (`prefs.ts:12-19`): a hand-edited
    // or older-build value must not also throw away `density` sitting next to it.
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ v: PREFS_VERSION, taggedOnly: 'yes', density: 'l' }),
    )

    const store = useGalleryStore()

    expect(store.taggedOnly).toBe(false)
    expect(store.density).toBe('l')
  })

  it('is a setting, not a position: `page` is never in the envelope', () => {
    const store = useGalleryStore()
    store.setTaggedOnly(true) // the one call that persists
    store.setPage(3)

    const stored = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) as string)
    expect(stored.taggedOnly).toBe(true)
    expect(stored.page).toBeUndefined()
  })
})

// ── the control ──────────────────────────────────────────────────────────────

describe('tagged · the control in the toolbar', () => {
  it('is one group holding exactly ONE button — a boolean, not a two-value select', () => {
    mountToolbar()

    const group = taggedGroup()
    expect(group.getAttribute('role')).toBe('group')
    expect(group.getAttribute('aria-label')).toBeTruthy()
    expect(group.querySelectorAll('button')).toHaveLength(1)
    expect((taggedButton().textContent ?? '').trim()).toBe('Tagged')
    expect(taggedGroup().closest('[data-slot="toolbar"]')).not.toBeNull()
  })

  it('reports its state with `aria-pressed`, the convention every sibling group uses', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()

    expect(taggedButton().getAttribute('aria-pressed')).toBe('false')
    expect(store.taggedOnly).toBe(false)

    await clickAndSettle(taggedButton())
    expect(taggedButton().getAttribute('aria-pressed')).toBe('true')
    expect(store.taggedOnly).toBe(true)

    await clickAndSettle(taggedButton())
    expect(taggedButton().getAttribute('aria-pressed')).toBe('false')
    expect(store.taggedOnly).toBe(false)

    view.unmount()
    wrapper = null
  })

  it('is keyboard-operable by construction: a native button, in the tab order', () => {
    mountToolbar()
    const button = taggedButton()

    // Not `aria-pressed`-only: the ACTIVATION has to be native too, because a
    // `div` with a click handler would report a state a keyboard can never change.
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('type')).toBe('button')
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(button.hasAttribute('tabindex')).toBe(false) // 0 by default, in the order
    // Never `display: none` / `visibility: hidden` — an invisible toggle cannot be
    // reached by anyone, and `aria-pressed` would still be announcing itself.
    expect(button.hasAttribute('hidden')).toBe(false)
    expect(button.getAttribute('aria-hidden')).not.toBe('true')
  })

  it('writes one store value from that one control, and resets the page with it', async () => {
    // Mount BEFORE the store call: the mount creates this test's Pinia, so a
    // `useGalleryStore()` taken first would hand back the PREVIOUS test's instance
    // and the click would write to a store this component never reads.
    const view = mountToolbar()
    const store = useGalleryStore()
    store.$patch({ items: mixedCorpus(300) })

    store.setPage(4)
    await clickAndSettle(taggedButton())

    expect(store.taggedOnly).toBe(true)
    expect(store.page).toBe(1)
    expect(localStorage.getItem(PREFS_STORAGE_KEY)).toContain('"taggedOnly":true')

    view.unmount()
    wrapper = null
  })

  it('is the LAST content filter: the four content groups lead, the view controls follow', () => {
    // `GallerySortMenu` pins `per-page` as the strip's last group; the page size is
    // a VIEW setting, so a content filter must not be appended after it. This is
    // the assertion that keeps that decision honest from the other side.
    mountToolbar()

    const order = [
      ...new Set(
        [...toolbar().querySelectorAll('[data-slot="toolbar"] [data-group]')].map((g) =>
          g.getAttribute('data-group'),
        ),
      ),
    ]

    // REORDERED 2026-11-14 (owner: «Densité, Per page, Sort, Grid я бы в самый
    // конец убрал… поставил Folder по центру, Kind как сейчас»): the four content
    // filters now LEAD — folder, kind, site, tagged — and the view controls follow.
    // `kind` still sits before `site` for the 2026-11-10 reason (a reader must be
    // able to reach `Real` without scrolling), and `tagged` is still the LAST
    // content filter, which is the whole claim of this test. Both halves are
    // asserted, because "tagged is last of the filters" is only meaningful if the
    // filters are a contiguous run.
    expect(order).toEqual(['folder', 'kind', 'site', 'tagged', 'sort', 'grid', 'density', 'per-page'])
    expect(order.indexOf('tagged')).toBe(3)
    expect(order[order.length - 1]).toBe('per-page')
  })
})