/**
 * Persisted gallery settings — the storage half of the Pinia store.
 *
 * WHY THIS IS NOT INSIDE THE STORE: `readPrefs` runs at store-construction time,
 * and the spec has to be able to corrupt `localStorage` and observe the
 * fallback WITHOUT booting an app. Keeping the helpers here makes that a pure
 * `import { readPrefs } from './prefs'` — no `createPinia`, no `#app`, no
 * `setActivePinia` in the way.
 *
 * The envelope is `{ v: 1, ...settings }`. Two guards, deliberately of
 * DIFFERENT blast radius:
 *
 * 1. **Version guard — wholesale.** `v !== 1` means the stored shape may have
 *    fields this build does not know and defaults for fields it does, so the
 *    whole value is dropped. Half-applying a v2 blob into a v1 reader is how
 *    you get a store that is confidently wrong.
 * 2. **Shape guard — field by field.** A single field of the wrong primitive
 *    type costs that field its stored value and nothing else. `density: 42`
 *    (hand-edited, or written by an older build) must not also throw away the
 *    `gridMode` sitting next to it.
 *
 * Every `localStorage` touch is inside a `try`/`catch`, mirroring
 * `theme.ts:16-31`: private mode and storage-disabled browsers throw on ACCESS,
 * not just on write, so the read is guarded too.
 */

import type { Density, Fit, FolderKey, GridMode, SortKey } from '../types'

/** Page-size options — the mockup's fixed ladder, not a free-form number. */
export const PER_PAGE_OPTIONS = [30, 60, 90] as const

export type PerPage = (typeof PER_PAGE_OPTIONS)[number]

/**
 * The "All" affordance (owner, 2026-10-14). A SENTINEL, not a size: it is the
 * one value that is not a number, and the store branches on it rather than
 * arithmetic on it.
 *
 * It is NOT fetch-all. `core/data/media.ts` already holds the whole collection in
 * memory — the client's `filtered → sorted → paged` pipeline is over data it
 * fetched once — so "All" means the RENDERED PREFIX grows in chunks as the reader
 * approaches the bottom, and never that 2832 tiles are in the DOM at once. The
 * owner's words: pages are appended as you scroll, and the whole corpus rendered
 * at the same time was explicitly not what was asked for.
 *
 * The server's own `per_page=0` fetch-all sentinel stays dead and unnamed here:
 * reviving it would turn one request into a 2832-row body, which is the thing the
 * incremental feed exists to avoid.
 */
export const PER_PAGE_ALL = 'all' as const

export type PerPageSetting = PerPage | typeof PER_PAGE_ALL

/** The complete offered vocabulary, in the order the control renders it. */
export const PER_PAGE_SETTINGS: readonly PerPageSetting[] = [...PER_PAGE_OPTIONS, PER_PAGE_ALL]

/** `FolderKey` plus the backend's "no folder filter" sentinel (`current_folder`). */
export type FolderFilter = 'all' | FolderKey | (string & {})

/**
 * `source_site` filter. The real endpoint has NO allowlist here — an unknown
 * site is a valid filter that yields an empty list (`media_gallery.py:105-118`),
 * so this is an open string with `'all'` highlighted, not a union of seeds.
 */
export type SiteFilter = 'all' | (string & {})

/**
 * The art/real pills: `All / Art / Real` (owner's third classifier).
 *
 * Only two of the column's four values are OFFERED. `comic` and `unknown` are
 * not kinds a reader asks for — one is "these are comic pages, never asked", the
 * other is "the model could not tell" — and a pill is a claim, so neither gets
 * one. They stay visible under `All` and are excluded by BOTH other pills: the
 * `Real` pill tests `=== 'real'`, never `!== 'art'`, so an unclassified row can
 * never be presented as a photograph.
 */
export type KindFilter = 'all' | 'art' | 'real'

/**
 * The offered values of a BOOLEAN preference, so `mergeStored` can narrow through
 * the same `oneOf` helper every enumerated field uses instead of carrying a second
 * spelling of "is this a boolean".
 *
 * `sidebarOpen` still reads as `typeof … === 'boolean'`. It is LEFT that way on
 * purpose: the two produce the same result, so rewriting it would be churn on a
 * field this work does not own.
 */
const BOOLEAN_VALUES = [false, true] as const

/** Everything the store keeps across reloads. `query`, `page`, `items` and `lightboxIndex` are deliberately absent. */
export interface GalleryPrefs {
  sort: SortKey
  readonly selectedTags: readonly string[]
  folder: FolderFilter
  site: SiteFilter
  kind: KindFilter
  perPage: PerPageSetting
  gridMode: GridMode
  density: Density
  fit: Fit
  sidebarOpen: boolean
  /**
   * «Show only files that carry real tags» — the client's half of the backend's
   * `?tagged=1` (`media_gallery.py:141`). A BOOLEAN, so it is stored as one and
   * rendered as ONE toggle: a second button labelled "All" would be a value this
   * setting does not have, and two buttons for a flag is the one shape a toggle
   * button cannot honestly have.
   */
  taggedOnly: boolean
}

/**
 * `source_site` values whose downloads are the COMICS surface.
 *
 * A mirrored constant, and the only one of its kind in this build — with a
 * parity guard rather than a promise: `tests/test_gallery_comics_folder.py`
 * reads this array out of the file and asserts it equals
 * `sources.registry.comics_source_ids()`, so a new comics source on the backend
 * that is not added here fails a test instead of silently leaking comic frames
 * into `All`.
 *
 * WHY IT CANNOT COME FROM THE PAYLOAD: `site_counts` carries only the sites that
 * actually occur, so a freshly installed app with zero comics rows would have no
 * way to learn which ids are comics — and the vocabulary has to be known BEFORE
 * the first comic is downloaded, because that is exactly when it matters.
 */
export const COMICS_SOURCE_IDS: readonly string[] = ['hentaichan', 'nhentai']

/** Option vocabularies, exported so the toolbar renders from one source of truth. */
export const SORT_KEYS: readonly SortKey[] = ['name', 'newest', 'oldest']
export const FOLDER_FILTERS: readonly FolderFilter[] = ['all', 'gallery', 'downloads', 'comics']

/** `All` first: it is the resting value, and the row renders in this order. */
export const KIND_FILTERS: readonly KindFilter[] = ['all', 'art', 'real']

export const GRID_MODES: readonly GridMode[] = ['masonry', 'fixed']
export const DENSITIES: readonly Density[] = ['s', 'm', 'l']
export const FITS: readonly Fit[] = ['cover', 'contain']

export const PREFS_STORAGE_KEY = 'mv-mockup-settings'
export const PREFS_VERSION = 1

/**
 * A FRESH default object every call — `selectedTags` in particular must never
 * be a shared array two stores can push into.
 */
export function defaultPrefs(): GalleryPrefs {
  return {
    sort: 'name',
    selectedTags: [],
    folder: 'all',
    site: 'all',
    kind: 'all',
    perPage: 30,
    gridMode: 'masonry',
    density: 'm',
    fit: 'cover',
    sidebarOpen: true,
    taggedOnly: false,
  }
}

/**
 * The device-local storage key for the CURRENT account.
 *
 * The gallery's search/filter tags are a per-reader, per-device preference — not
 * server state and not something two accounts sharing a browser should inherit.
 * The shell renders `data-username` on `#app` (templates/mediavault.html), so a
 * named session gets its own `mv-mockup-settings:<username>` bucket. Without a
 * shell/user (bare test mount, legacy page) the base key stays in use.
 */
export function prefsStorageKey(): string {
  try {
    if (typeof document === 'undefined') return PREFS_STORAGE_KEY
    const el = document.getElementById('app') ?? document.getElementById('mv-home')
    const username = (el?.getAttribute('data-username') ?? '').trim()
    return username === ''
      ? PREFS_STORAGE_KEY
      : `${PREFS_STORAGE_KEY}:${encodeURIComponent(username)}`
  } catch {
    return PREFS_STORAGE_KEY
  }
}

/** The one stored object, for a direct unit test of the envelope. */
export function writePrefs(prefs: GalleryPrefs): void {
  try {
    const envelope = { v: PREFS_VERSION, ...prefs }
    localStorage.setItem(prefsStorageKey(), JSON.stringify(envelope))
  } catch {
    /* private mode / quota — settings simply do not survive this session */
  }
}

/**
 * Read the persisted settings, falling back to defaults as described in the
 * header. Never throws: a corrupt value is an absent value.
 */
export function readPrefs(): GalleryPrefs {
  try {
    const stored = localStorage.getItem(prefsStorageKey())
    if (stored === null) return defaultPrefs()
    const parsed: unknown = JSON.parse(stored)
    if (!isRecord(parsed)) return defaultPrefs()
    if (parsed['v'] !== PREFS_VERSION) return defaultPrefs()
    return mergeStored(parsed)
  } catch {
    /* unparseable JSON, or storage access denied outright */
    return defaultPrefs()
  }
}

/** Field-by-field fallback: an unusable field keeps its default, the rest are kept. */
function mergeStored(stored: Record<string, unknown>): GalleryPrefs {
  const fallback = defaultPrefs()
  return {
    sort: oneOf(stored['sort'], SORT_KEYS) ?? fallback.sort,
    selectedTags: stringArrayOf(stored['selectedTags']) ?? [...fallback.selectedTags],
    folder: oneOf(stored['folder'], FOLDER_FILTERS) ?? fallback.folder,
    site: typeof stored['site'] === 'string' ? stored['site'] : fallback.site,
    kind: oneOf(stored['kind'], KIND_FILTERS) ?? fallback.kind,
    perPage: oneOf(stored['perPage'], PER_PAGE_SETTINGS) ?? fallback.perPage,
    gridMode: oneOf(stored['gridMode'], GRID_MODES) ?? fallback.gridMode,
    density: oneOf(stored['density'], DENSITIES) ?? fallback.density,
    fit: oneOf(stored['fit'], FITS) ?? fallback.fit,
    sidebarOpen:
      typeof stored['sidebarOpen'] === 'boolean' ? stored['sidebarOpen'] : fallback.sidebarOpen,
    taggedOnly: oneOf(stored['taggedOnly'], BOOLEAN_VALUES) ?? fallback.taggedOnly,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Narrow `unknown` to a member of `allowed`, or `undefined` when it is not one. */
function oneOf<T>(raw: unknown, allowed: readonly T[]): T | undefined {
  for (const option of allowed) {
    if (option === raw) return option
  }
  return undefined
}

function stringArrayOf(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const values: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') return undefined
    values.push(entry)
  }
  return values
}
