/**
 * comicsCatalogFilter.ts — the catalogue's pure half.
 *
 * WHY THIS FILE EXISTS: `ComicsCatalogView.vue` kept its page arithmetic inline and the
 * only way to prove any of it worked was to mount the view in happy-dom and count DOM
 * nodes. Filtering, ordering and the pager's window are arithmetic over an array — they
 * have no DOM, no Vue and no timers — so they live here, the same split the gallery
 * already makes between `views/gallery/core/` and `views/gallery/ui/`. The suite can
 * then assert the numbers directly, and the view keeps only the wiring.
 *
 * ── THE DATA (measured, not assumed) ─────────────────────────────────────────────
 * `GET /api/comics/list` (`src/app/routes/comics/crud.py:28-48`) returns EVERY comic in
 * one array, already `ORDER BY c.created_at DESC`, each row:
 *
 *   { id, title, cover, created_at, source, page_count }
 *
 * There is no `tags` field and no paging parameters, so filtering and ordering the
 * catalogue is a client-side job over data the view already holds. No API change.
 *
 * ── `created_at` IS A SQLITE TIMESTAMP, NOT ISO ──────────────────────────────────
 * SQLite's `CURRENT_TIMESTAMP` writes `YYYY-MM-DD HH:MM:SS` with a SPACE. Engines
 * mostly accept it, but that spelling is non-standard (the spec asks for `T`), so
 * `parseCreatedAt` normalises it before parsing. A row whose timestamp is null or
 * unparseable gets `NaN` and is sorted LAST in both directions: "newest" and "oldest"
 * are claims about a date, and a row with no date can honour neither.
 */
import type { Comic } from '../stores/useMediaVaultStore'

/** The four states of ONE ordering control (owner: «фильтр по дате, по названию»). */
export type CatalogSort = 'newest' | 'oldest' | 'title-asc' | 'title-desc'

/** The date axis, as presets rather than a calendar: a phone has no room for two pickers. */
export type CatalogRange = 'all' | 'week' | 'month' | 'year'

export const CATALOG_SORTS: readonly CatalogSort[] = ['newest', 'oldest', 'title-asc', 'title-desc']
export const CATALOG_RANGES: readonly CatalogRange[] = ['all', 'week', 'month', 'year']

/** The offered window of each preset, in milliseconds. `all` is the absence of one. */
const RANGE_MS: Record<Exclude<CatalogRange, 'all'>, number> = {
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
  year: 365 * 24 * 60 * 60 * 1000,
}

export function isCatalogSort(value: unknown): value is CatalogSort {
  return CATALOG_SORTS.includes(value as CatalogSort)
}

export function isCatalogRange(value: unknown): value is CatalogRange {
  return CATALOG_RANGES.includes(value as CatalogRange)
}

/** A timestamp in ms, or `NaN` when the row has no usable date. */
export function parseCreatedAt(value: string | null): number {
  if (!value) return NaN
  const normalized = value.includes('T') ? value : value.replace(' ', 'T')
  const ms = Date.parse(normalized)
  return Number.isNaN(ms) ? NaN : ms
}

/**
 * Case-insensitive SUBSTRING over `title`, which is the reader's own expectation of a
 * search box: «ван» finds «Иван» and «Ванпанчмен». The needle arrives already trimmed
 * and lowercased by the caller, so case folding happens once per keystroke rather than
 * once per row.
 */
export function matchesTitle(comic: Comic, needle: string): boolean {
  if (needle === '') return true
  return comic.title.toLowerCase().includes(needle)
}

/** Is the row inside the preset window? An undated row is inside none of them but `all`. */
export function withinRange(comic: Comic, range: CatalogRange, now: number): boolean {
  if (range === 'all') return true
  const created = parseCreatedAt(comic.created_at)
  if (Number.isNaN(created)) return false
  return now - created <= RANGE_MS[range]
}

/**
 * The ordering, as one total order. `id` is the tiebreaker in every branch, so two rows
 * with the same date (or the same title) cannot swap places between two renders — a
 * collection that reorders itself while the reader looks at it is the one thing an
 * ordering control must never do.
 */
export function compareComics(a: Comic, b: Comic, sort: CatalogSort): number {
  if (sort === 'title-asc' || sort === 'title-desc') {
    const byTitle = a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true })
    if (byTitle !== 0) return sort === 'title-asc' ? byTitle : -byTitle
    return a.id - b.id
  }
  const aTime = parseCreatedAt(a.created_at)
  const bTime = parseCreatedAt(b.created_at)
  if (Number.isNaN(aTime) || Number.isNaN(bTime)) {
    if (Number.isNaN(aTime) && Number.isNaN(bTime)) return a.id - b.id
    return Number.isNaN(aTime) ? 1 : -1
  }
  if (aTime !== bTime) return sort === 'newest' ? bTime - aTime : aTime - bTime
  return a.id - b.id
}

/** Filter first, order second — the only order in which the page count can be honest. */
export function filterComics(
  comics: readonly Comic[],
  query: string,
  range: CatalogRange,
  now: number = Date.now(),
): Comic[] {
  const needle = query.trim().toLowerCase()
  return comics.filter((comic) => matchesTitle(comic, needle) && withinRange(comic, range, now))
}

/** A sorted COPY; the store's array is never reordered in place. */
export function sortComics(comics: readonly Comic[], sort: CatalogSort): Comic[] {
  return [...comics].sort((a, b) => compareComics(a, b, sort))
}

/**
 * The window of page numbers, with `'gap'` standing in for a run that is not shown.
 *
 * Up to nine pages every number is listed; past that the strip is the two ends, the
 * current page and its two neighbours — the shape `GalleryPagination` wears at 42
 * pages. It is a pure function of `(page, total)` so the suite can assert the window
 * without a DOM.
 */
export function pageWindow(page: number, total: number): readonly (number | 'gap')[] {
  const pages = Math.max(1, Math.floor(total))
  if (pages <= 9) return Array.from({ length: pages }, (_, i) => i + 1)
  const current = Math.min(Math.max(Math.round(page), 1), pages)
  const wanted = new Set<number>(
    [1, current - 1, current, current + 1, pages].filter((n) => n >= 1 && n <= pages),
  )
  const numbers = [...wanted].sort((a, b) => a - b)
  const out: (number | 'gap')[] = []
  let previous = 0
  for (const n of numbers) {
    if (previous !== 0 && n - previous > 1) out.push('gap')
    out.push(n)
    previous = n
  }
  return out
}

/* ─── Persistence: the ordering and the period survive a reload ──────────────────
 * The gallery's envelope (`views/gallery/core/store/prefs.ts`), at the catalogue's own
 * scale: `{ v: 1, ...prefs }`, the version guard drops a whole unknown shape, and each
 * field falls back on its own so one corrupted key cannot cost the other. The query
 * and the page are deliberately NOT stored — a reader who reloads wants the catalogue,
 * not the half-typed search that narrowed it to nothing.
 */
export const CATALOG_PREFS_KEY = 'mv-comics-catalog-prefs'
export const CATALOG_PREFS_VERSION = 1

export interface CatalogPrefs {
  sort: CatalogSort
  range: CatalogRange
}

export function defaultCatalogPrefs(): CatalogPrefs {
  return { sort: 'newest', range: 'all' }
}

export function writeCatalogPrefs(prefs: CatalogPrefs): void {
  try {
    localStorage.setItem(
      CATALOG_PREFS_KEY,
      JSON.stringify({ v: CATALOG_PREFS_VERSION, ...prefs }),
    )
  } catch {
    /* private mode / quota — the ordering simply does not survive this session */
  }
}

export function readCatalogPrefs(): CatalogPrefs {
  const fallback = defaultCatalogPrefs()
  try {
    const stored = localStorage.getItem(CATALOG_PREFS_KEY)
    if (stored === null) return fallback
    const parsed: unknown = JSON.parse(stored)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return fallback
    const record = parsed as Record<string, unknown>
    if (record['v'] !== CATALOG_PREFS_VERSION) return fallback
    return {
      sort: isCatalogSort(record['sort']) ? record['sort'] : fallback.sort,
      range: isCatalogRange(record['range']) ? record['range'] : fallback.range,
    }
  } catch {
    return fallback
  }
}
