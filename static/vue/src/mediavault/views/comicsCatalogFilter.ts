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
 * ── THE DATA ─────────────────────────────────────────────────────────────────────
 * `GET /api/comics/list` (`src/app/routes/comics/crud.py`) returns EVERY comic in
 * one array, already `ORDER BY c.created_at DESC`, each row:
 *
 *   { id, title, cover, created_at, source, page_count, language }
 *
 * `language` is derived on read by the backend from the existing `comics.tags` CSV
 * and `comics.source` (`src/app/services/comic_language.py`): one of `russian`,
 * `english` or `other`. No schema migration and no paging parameters, so filtering
 * and ordering are still a client-side job over data the view already holds.
 *
 * This module mirrors the backend rule (`comicLanguage`) for rows that predate the
 * field or for fixtures without it, so old rows still land in the right bucket:
 * explicit language tags win, then HentaiChan → Russian / nhentai → English source
 * defaults, everything else → `other`.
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

/** The three language buckets every comic belongs to. */
export type ComicLanguage = 'russian' | 'english' | 'other'

/** The language filter: all three buckets, or no filtering. */
export type CatalogLanguage = 'all' | ComicLanguage

export const CATALOG_SORTS: readonly CatalogSort[] = ['newest', 'oldest', 'title-asc', 'title-desc']
export const CATALOG_LANGUAGES: readonly CatalogLanguage[] = ['all', 'russian', 'english', 'other']

/**
 * Rows one page holds. The page size is `rows × active columns` so every page
 * before the last is made of FULL rows — the owner rejected a ragged last row
 * with empty space on the right (owner: «либо она ДО КОНЦА была заполнена,
 * либо удалена вообще», chosen: same-size cards, full row).
 *
 * The old 24 was chosen for a 180px auto-fill grid and left wide monitors with a
 * half-empty screen. 10 rows keeps 60 on a 6-column wall and 70 on 16:9's 7.
 */
export const CATALOG_ROWS_PER_PAGE = 10

/** Column queries mirrored from the CSS media queries in `ComicsCatalogView.vue`. */
export const CATALOG_COLUMN_QUERIES: readonly { readonly cols: number; readonly query: string }[] = [
  { cols: 10, query: '(min-width: 1100px) and (min-aspect-ratio: 21/9)' },
  { cols: 8, query: '(min-width: 1100px) and (min-aspect-ratio: 18/9)' },
  { cols: 7, query: '(min-width: 1100px) and (min-aspect-ratio: 16/9)' },
  { cols: 6, query: '(min-width: 1100px) and (min-aspect-ratio: 16/10)' },
  { cols: 5, query: '(min-width: 1100px)' },
  { cols: 4, query: '(min-width: 768px)' },
  { cols: 3, query: '(min-width: 600px)' },
]

export const CATALOG_BASE_COLUMNS = 2

/** Target columns for the current viewport, using the CSS queries above. */
export function columnsForMedia(matches: (query: string) => boolean): number {
  for (const entry of CATALOG_COLUMN_QUERIES) {
    if (matches(entry.query)) return entry.cols
  }
  return CATALOG_BASE_COLUMNS
}

/** Covers on one full page at `columns` (always a whole number of rows). */
export function catalogPageSize(columns: number): number {
  return Math.max(1, Math.trunc(columns)) * CATALOG_ROWS_PER_PAGE
}

/**
 * Columns for a page holding `count` covers: a divisor of `count` close to the
 * target, so EVERY row is complete and all cards share one width. A full page
 * returns `targetColumns`; a short last page narrows its columns to the factor
 * that fills the width — e.g. 4 items → 4 columns, 14 items at target 7 → 7.
 * For a prime remainder with no divisor near the target (e.g. 11 at 7) one full
 * row of `count` is preferred over a mostly-empty one-card column.
 */
export function catalogGridColumnsForCount(count: number, targetColumns: number): number {
  const target = Math.max(1, Math.trunc(targetColumns))
  const n = Math.trunc(count)
  if (n <= 0) return target
  let best = 1
  for (let d = 1; d <= Math.min(n, target); d += 1) {
    if (n % d === 0) best = d
  }
  if (best === target) return target
  // A divisor in the upper half of the target already looks like the wall.
  if (best >= Math.ceil(target / 2)) return best
  // Otherwise: one full row when it is not too thin, else keep the target wall.
  if (n <= target * 4) return n
  return target
}

export function isCatalogSort(value: unknown): value is CatalogSort {
  return CATALOG_SORTS.includes(value as CatalogSort)
}

export function isCatalogLanguage(value: unknown): value is CatalogLanguage {
  return CATALOG_LANGUAGES.includes(value as CatalogLanguage)
}

/* ─── Language buckets ─────────────────────────────────────────────────────────
 * Kept in step with `src/app/services/comic_language.py`; the backend's `language`
 * field is preferred when present, these sets are the fallback for old rows and
 * fixtures. Short codes are accepted only after a namespace (`language:ru`), because
 * bare two-letter tags collide with ordinary booru tags.
 */
const SOURCE_DEFAULTS: Readonly<Record<string, ComicLanguage>> = {
  hentaichan: 'russian',
  // Plugin-era token for hentaichan.live; older rows still carry it.
  hentailive: 'russian',
  nhentai: 'english',
}

const ENGLISH_TOKENS = new Set([
  'english', 'eng', 'translated', 'translation', 'english translation', 'английский',
])

const RUSSIAN_TOKENS = new Set(['russian', 'rus', 'русский', 'рус'])

const OTHER_LANGUAGE_TOKENS = new Set([
  'japanese', 'jpn', '日本語', 'японский',
  'chinese', '中文', 'китайский',
  'korean', '한국어', 'корейский',
  'spanish', 'español', 'испанский',
  'french', 'français', 'французский',
  'german', 'deutsch', 'немецкий',
  'italian', 'итальянский',
  'portuguese', 'português', 'португальский',
  'polish', 'polski', 'польский',
  'vietnamese', 'вьетнамский',
  'thai', 'тайский',
  'indonesian', 'индонезийский',
  'ukrainian', 'украинский',
  'arabic', 'turkish', 'dutch', 'swedish', 'czech', 'hungarian', 'romanian',
  'other',
])

const SHORT_CODES: Readonly<Record<string, ComicLanguage>> = {
  en: 'english', ru: 'russian',
  ja: 'other', jp: 'other', zh: 'other', ko: 'other', es: 'other', fr: 'other',
  de: 'other', it: 'other', pt: 'other', pl: 'other', vi: 'other', th: 'other',
  id: 'other', uk: 'other', ar: 'other', tr: 'other', nl: 'other', sv: 'other',
  cs: 'other', hu: 'other', ro: 'other',
}

const LANGUAGE_PREFIXES = new Set(['language', 'lang', 'язык'])

function normaliseTag(raw: string): string {
  return raw.trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
}

function bucketForToken(raw: string): ComicLanguage | null {
  const token = normaliseTag(raw)
  if (!token) return null

  for (const sep of [':', '/']) {
    const at = token.indexOf(sep)
    if (at > 0) {
      const prefix = token.slice(0, at).trim()
      if (LANGUAGE_PREFIXES.has(prefix)) {
        const suffix = normaliseTag(token.slice(at + 1))
        if (!suffix) return null
        if (ENGLISH_TOKENS.has(suffix)) return 'english'
        if (RUSSIAN_TOKENS.has(suffix)) return 'russian'
        if (OTHER_LANGUAGE_TOKENS.has(suffix)) return 'other'
        return SHORT_CODES[suffix] ?? null
      }
    }
  }

  if (ENGLISH_TOKENS.has(token)) return 'english'
  if (RUSSIAN_TOKENS.has(token)) return 'russian'
  if (OTHER_LANGUAGE_TOKENS.has(token)) return 'other'
  return null
}

function splitTags(tags: Comic['tags']): string[] {
  if (!tags) return []
  if (typeof tags === 'string') {
    return tags.split(',').map((part) => part.trim()).filter(Boolean)
  }
  return tags.map((part) => String(part).trim()).filter(Boolean)
}

/** Normalise a backend-supplied language value into one of the three buckets. */
function bucketFromValue(value: unknown): ComicLanguage | null {
  if (typeof value !== 'string') return null
  const normalised = normaliseTag(value)
  if (!normalised) return null
  if (normalised === 'russian' || normalised === 'ru' || normalised === 'русский') return 'russian'
  if (
    normalised === 'english' || normalised === 'en'
    || normalised === 'english translation' || normalised === 'английский'
  ) {
    return 'english'
  }
  // A non-empty value the frontend does not know (e.g. `japanese`) is still an
  // explicit answer: it belongs to the "other" bucket rather than to the default.
  return 'other'
}

/** The bucket of a row without a backend `language`: tags first, then the source. */
export function languageFromTags(
  tags: Comic['tags'],
  source: string | null | undefined,
): ComicLanguage {
  const found = new Set<ComicLanguage>()
  for (const tag of splitTags(tags)) {
    const bucket = bucketForToken(tag)
    if (bucket !== null) found.add(bucket)
  }
  if (found.has('russian')) return 'russian'
  if (found.has('english')) return 'english'
  if (found.has('other')) return 'other'
  const normalisedSource = (source ?? '').trim().toLowerCase()
  return SOURCE_DEFAULTS[normalisedSource] ?? 'other'
}

/** The one language rule the filter and the card both read. */
export function comicLanguage(comic: Comic): ComicLanguage {
  const explicit = bucketFromValue(comic.language)
  if (explicit !== null) return explicit
  return languageFromTags(comic.tags, comic.source)
}

export function matchesLanguage(comic: Comic, language: CatalogLanguage): boolean {
  if (language === 'all') return true
  return comicLanguage(comic) === language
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
  language: CatalogLanguage = 'all',
): Comic[] {
  const needle = query.trim().toLowerCase()
  return comics.filter((comic) => matchesTitle(comic, needle) && matchesLanguage(comic, language))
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

/* ─── Persistence: the ordering and the language survive a reload ────────────────
 * The gallery's envelope (`views/gallery/core/store/prefs.ts`), at the catalogue's own
 * scale: `{ v: 1, ...prefs }`, the version guard drops a whole unknown shape, and each
 * field falls back on its own so one corrupted key cannot cost the other. The query
 * and the page are deliberately NOT stored — a reader who reloads wants the catalogue,
 * not the half-typed search that narrowed it to nothing. The pre-2026-12-25 `range`
 * field is ignored field-wise, so an existing stored `sort` survives the change.
 */
export const CATALOG_PREFS_KEY = 'mv-comics-catalog-prefs'
export const CATALOG_PREFS_VERSION = 1

export interface CatalogPrefs {
  sort: CatalogSort
  language: CatalogLanguage
}

export function defaultCatalogPrefs(): CatalogPrefs {
  return { sort: 'newest', language: 'all' }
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
      language: isCatalogLanguage(record['language']) ? record['language'] : fallback.language,
    }
  } catch {
    return fallback
  }
}
