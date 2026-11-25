/**
 * WHERE THE ROWS GO — the accounting, on a fixture pinned to the live corpus.
 *
 * ── THE REPORT THIS FILE EXISTS FOR (2026-11-25, against :5050) ──────────────
 * `GET /api/gallery?page=N&per_page=200` walks cleanly: **16 requests, 3017 rows,
 * `total: 3017`**, and the browser really issues all 16 (counted in the page). Yet
 * the wall's pager tops out at **45 pages at 30/page** and **15 at 90/page**.
 * 45 × 30 = 1350 and 15 × 90 = 1350, so `filtered.length` was pinned between
 * 1260 and 1350 — and the suspicion was that `toGalleryFile` rejections, a dedupe,
 * or a stuck `perPage` was eating roughly half the library.
 *
 * Every one of those is innocent, and this file records the measurement instead
 * of the guess:
 *
 *   • the walk is LOSSLESS — 3017 rows, 3017 unique `path`s, 0 duplicates,
 *     0 rejected (asserted below off a wire payload, not argued);
 *   • `filtered.length` is **1329**, exactly `ceil`-ing to 45 pages at 30 and 15
 *     at 90;
 *   • 1329 is not a loss: the resting `folder` axis is `all`, which by the owner's
 *     rule (2026-11-04) means «everything that is NOT comics», and 1688 of the
 *     3017 rows are `hentaichan` (1200) + `nhentai` (488). 1329 + 1688 = 3017, and
 *     the backend agrees to the row: `/api/gallery?folder=all` → `total: 1329`,
 *     `?folder=comics` → `total: 1688`.
 *
 * ── WHAT THEREFORE HAD TO CHANGE ─────────────────────────────────────────────
 * Nothing in the pipeline — the count was right, and widening `all` to include
 * comics would make the client disagree with the endpoint and with the owner. What
 * was missing was the READOUT: `All` carries no badge (it is the one `folder`
 * value whose count is suppressed), and the pager's `Page 7 of 42 · 1260 items`
 * sentence was deleted at the owner's request, so a 3017-row library behind a
 * 45-page pager read as half of it having vanished.
 *
 * So the store now publishes `coverage { loaded, matching, hidden }`, read off the
 * lengths of the two arrays the pipeline already holds, plus `dropped` — the count
 * of rows the mapper refused, which used to be swallowed inside the walk.
 *
 * ── THE FIXTURE IS THE LIVE SHAPE, ON PURPOSE ────────────────────────────────
 * 3020 WIRE rows: 3017 usable ones in the measured site mix plus 3 with no `path`,
 * which is what makes the rejection branch observable at all. The counts asserted
 * below are the production numbers, so a future change that "fixes" the pager by
 * widening `all` has to fail here on purpose rather than silently.
 */

import { Storage } from 'happy-dom'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchGalleryCollection, GALLERY_FETCH_PER_PAGE } from '../mediavault/views/gallery/core/data/media'
import { PREFS_STORAGE_KEY, PREFS_VERSION } from '../mediavault/views/gallery/core/store/prefs'
import { useGalleryStore } from '../mediavault/stores/useGallery'

/** Measured live 2026-11-25: `total: 3017`, 16 pages at the 200 cap. */
const LIVE_TOTAL = 3017
/** `hentaichan` 1200 + `nhentai` 488 — the set `folder=all` excludes by rule. */
const LIVE_COMICS = 1688
/** 3017 − 1688; equals the endpoint's own `folder=all` total. */
const LIVE_NON_COMICS = 1329
/** Rows the wire can carry but no tile can key on. */
const PATHLESS = 3

interface WireRow {
  path: string
  name: string
  tags: string
  type: string
  width: number
  height: number
  mtime: number
  source_site: string | null
  fetched: boolean
}

function row(index: number, site: string | null, path: string): WireRow {
  return {
    path,
    name: `row-${String(index).padStart(5, '0')}.jpg`,
    tags: 'landscape',
    type: 'image',
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + index,
    source_site: site,
    fetched: true,
  }
}

/**
 * The measured corpus, in segments: comics (hentaichan, nhentai) then the four
 * non-comics populations. Gallery rows have NO separator (they sit directly in
 * `media_dir`); downloads rows do — that is the `inFolder` rule the store ports.
 */
function liveWireCorpus(): WireRow[] {
  const rows: WireRow[] = []
  let index = 0

  for (let i = 0; i < 1200; i += 1) rows.push(row(index++, 'hentaichan', `Downloads/hentaichan/${i}.jpg`))
  for (let i = 0; i < 488; i += 1) rows.push(row(index++, 'nhentai', `Downloads/nhentai/${i}.jpg`))
  for (let i = 0; i < 585; i += 1) rows.push(row(index++, 'rule34', `Downloads/Rule34/${i}.jpg`))
  for (let i = 0; i < 82; i += 1) rows.push(row(index++, 'danbooru', `Downloads/Danbooru/${i}.jpg`))
  for (let i = 0; i < 52; i += 1) rows.push(row(index++, 'joyreactor', `Downloads/joyreactor/${i}.jpg`))
  // The 610 gallery rows: a path with no directory component at all.
  for (let i = 0; i < 610; i += 1) rows.push(row(index++, null, `gallery-image-${i}.jpg`))

  // Unusable rows the wire can still hand over: no identity, so no tile.
  for (let i = 0; i < PATHLESS; i += 1) {
    rows.push({ ...row(index++, null, ''), path: '' })
  }
  return rows
}

/**
 * One page of the real endpoint, sliced out of the fixture. The store's walk is
 * driven entirely by `files.length` and `pages`, so both must be honest here.
 */
function pageBody(corpus: WireRow[], page: number): Record<string, unknown> {
  const start = (page - 1) * GALLERY_FETCH_PER_PAGE
  return {
    files: corpus.slice(start, start + GALLERY_FETCH_PER_PAGE),
    total: corpus.length,
    pages: Math.max(1, Math.ceil(corpus.length / GALLERY_FETCH_PER_PAGE)),
    page,
    per_page: GALLERY_FETCH_PER_PAGE,
    categories: {},
    // The endpoint's own UNFILTERED tallies — the numbers the chips print.
    folder_counts: { gallery: 610, downloads: 719, comics: LIVE_COMICS },
    site_counts: { hentaichan: 1200, nhentai: 488, rule34: 585, danbooru: 82, joyreactor: 52 },
    media_dir_set: true,
    current_folder: 'all',
    current_site: 'all',
  }
}

/** Serve the fixture over a stubbed `fetch`, one page at a time, like the server. */
function stubWalk(corpus: WireRow[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = new URL(String(input), 'http://localhost')
      const page = Number(url.searchParams.get('page') ?? '1')
      return { ok: true, json: async () => pageBody(corpus, page) }
    }),
  )
}

/** The store auto-loads from its setup body; `load()` is awaited for determinism. */
async function loadedStore() {
  const store = useGalleryStore()
  await store.load()
  return store
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage())
  stubWalk(liveWireCorpus())
  setActivePinia(createPinia())
})

describe('gallery coverage — the walk LOSES nothing', () => {
  it('keeps every usable row and COUNTS the ones it refuses', async () => {
    const store = await loadedStore()

    // The walk is lossless on usable rows: 3020 wire rows − 3 pathless.
    expect(store.items).toHaveLength(LIVE_TOTAL)
    // …and the refusals are published instead of swallowed inside the loop.
    expect(store.dropped).toBe(PATHLESS)
    // No dropped row reached the collection, and none was given a synthetic key.
    expect(store.items.every((item) => item.path !== '')).toBe(true)
  })

  it('reports the same counts from the fetch itself — no dedupe, no second opinion', async () => {
    const collection = await fetchGalleryCollection()

    expect(collection.items).toHaveLength(LIVE_TOTAL)
    expect(new Set(collection.items.map((item) => item.path)).size).toBe(LIVE_TOTAL)
    expect(collection.dropped).toBe(PATHLESS)
  })
})

describe('gallery coverage — the pager divides `filtered`, and `All` is a FILTER', () => {
  it('is 45 pages at 30/page and 15 at 90 — the reported numbers, from 1329 rows', async () => {
    const store = await loadedStore()

    expect(store.filtered).toHaveLength(LIVE_NON_COMICS)
    expect(store.pageCount).toBe(45)

    store.setPerPage(90)
    expect(store.perPage).toBe(90)
    expect(store.pageCount).toBe(15)

    // The count is right: every row the pager divides is reachable through it.
    expect(store.pageCount * (store.perPage as number)).toBeGreaterThanOrEqual(store.filtered.length)
  })

  it('cannot cover the library under `All`, because `All` has never meant «everything»', async () => {
    const store = await loadedStore()

    // 45 × 30 = 1350 < 3017 — this is the arithmetic the reader saw, and it is
    // CORRECT for the filtered set. Asserted so that widening `all` is a decision
    // somebody has to make in this file, in front of the owner's 2026-11-04 rule.
    expect(store.pageCount * (store.perPage as number)).toBeLessThan(store.items.length)
    expect(store.filtered.length + LIVE_COMICS).toBe(store.items.length)
  })

  it('publishes the gap: loaded / matching / hidden, read off the arrays', async () => {
    const store = await loadedStore()

    expect(store.coverage).toEqual({
      loaded: LIVE_TOTAL,
      matching: LIVE_NON_COMICS,
      hidden: LIVE_COMICS,
    })
    // The readout cannot diverge from what it summarises.
    expect(store.coverage.loaded).toBe(store.items.length)
    expect(store.coverage.matching).toBe(store.filtered.length)
    expect(store.coverage.matching + store.coverage.hidden).toBe(store.coverage.loaded)
  })

  it('the hidden rows are REACHABLE — the `comics` chip puts all 1688 behind the pager', async () => {
    const store = await loadedStore()

    store.setFolder('comics')

    expect(store.filtered).toHaveLength(LIVE_COMICS)
    expect(store.coverage).toEqual({ loaded: LIVE_TOTAL, matching: LIVE_COMICS, hidden: LIVE_NON_COMICS })
    // 57 pages at 30 (ceil(1688 / 30)) ≥ 1688: the second axis covers what the
    // first one hid, so the two chips together reach all 3017 and nothing is
    // unreachable at all.
    expect(store.pageCount).toBe(57)
    expect(store.pageCount * (store.perPage as number)).toBeGreaterThanOrEqual(LIVE_COMICS)
  })
})

describe('gallery coverage — the control label is the divisor', () => {
  it('a persisted 90 is what the pager divides by, not a stale 30', async () => {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ v: PREFS_VERSION, perPage: 90 }))

    const store = await loadedStore()

    expect(store.perPage).toBe(90)
    expect(store.pageCount).toBe(15)
    expect(store.paged).toHaveLength(90)
  })
})
