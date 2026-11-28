/**
 * The gallery store — filtering, sorting, pagination and view settings over the
 * whole in-memory collection. No network after the initial load, no history, no
 * `window.innerWidth`.
 *
 * ── WHAT IS PORTED ──────────────────────────────────────────────────────────
 * The endpoint's own semantics, from `media_gallery.py:query_gallery`:
 *
 *  • sort domain (`media_helpers.py:375-379`): `name` → `name COLLATE NOCASE
 *    ASC`, `newest` → `mtime DESC`, `oldest` → `mtime ASC`. `name` is the
 *    default, matching legacy `_sortMode`.
 *  • search (`:120-126`): `LOWER(name) LIKE %q%` OR
 *    `LOWER(COALESCE(tags,'')) LIKE %q%` — a case-insensitive substring over
 *    the name OR over the tags CSV.
 *  • page reset: every filter-ish setter lands on page 1, because an OFFSET
 *    computed against the previous result set is a page of nothing.
 *
 * ── WHERE THE MOCKUP IS *STRICTER*, ON PURPOSE ──────────────────────────────
 * A tag CHIP is not the search box. Production routes "search by tag" through
 * `setQuery`, so in the live app chip `art` really does also pull in `artist`.
 * Here the chip matches WHOLE CSV SEGMENTS and the search box matches
 * substrings, because a chip claims to be a filter while a query claims to be a
 * search — and a store that reproduces the looser behaviour would teach the
 * wrong expectation about both controls.
 *
 * ── THE NO-TIEBREAKER CAVEAT (do not "fix" this) ────────────────────────────
 * `_GALLERY_SORT_ORDERS` has no secondary key: two rows with equal `mtime` have
 * NO defined order, and SQLite does not promise one either. So this store adds
 * none either — not `path`, not `name`. `Array.prototype.sort` has been stable
 * since ES2019, so equal-`mtime` rows keep fetch order here while production may
 * hand them back in any order; that difference is the point. A tiebreak here
 * would make the gallery paginate MORE consistently than the endpoint and hide a
 * real defect behind a comfortable illusion.
 *
 * ── THE ONE PLACE THE PORT IS NOT VERBATIM: `inFolder` ───────────────────────
 * The mockup classifies a row by `item.path.split('/')[0] === folder`, which is
 * correct for ITS seed because the seed builds `path` as `"<folder>/<name>"`
 * with the first segment literally `gallery` or `downloads`. That assumption is
 * false for the live DB, and measured, not guessed:
 *
 *   • `SELECT COUNT(*) FROM files WHERE instr(path,'/')=0` → 610 rows, and every
 *     one of them has `folder_type='gallery'`. A gallery file sits DIRECTLY in
 *     `media_dir`, so its `path` has no directory component at all and
 *     `split('/')[0]` is the whole FILENAME — never the string `gallery`.
 *   • every path that DOES contain a separator starts with the configured
 *     downloads root (`Downloads` by default, `config.py:173`), and
 *     `folder_type='downloads'` requires additionally
 *     `path LIKE '<downloads_dir>/Rule34/%' OR '.../Danbooru/%'`
 *     (`media_helpers.py:_folder_sql_clause`). So the first segment is
 *     `Downloads`, not `downloads`.
 *
 * Kept verbatim, `setFolder('gallery')` and `setFolder('downloads')` would both
 * match ZERO rows on a 2832-row corpus — a documented public control that
 * silently empties the wall, with `folderCounts` still advertising 610 and 2222
 * right beside it. The classifier below is the same EXACT-match rule (never
 * `includes`, so a file NAMED `gallery-night.jpg` cannot be caught by it) read
 * off the live path shape.
 *
 * It reproduces the endpoint's own `folder_counts` EXACTLY on the live corpus,
 * verified rather than argued:
 *
 *   SELECT COUNT(*) FROM files WHERE (instr(path,'/')=0) != (folder_type='gallery')
 *   → 0        (610 gallery, 2222 downloads, on both sides)
 *
 * KNOWN LIMIT, recorded rather than guessed around: the endpoint's response
 * carries a THIRD key, `comics`, whose count is now taken on the SAME axis as the
 * `comics` chip (see below), so the badge and the filter cannot disagree.
 *
 * ── THE COMICS AXIS (owner, 2026-11-04) ─────────────────────────────────────
 * `All` means «everything that is NOT a comics source», which is the whole point:
 * comic frames used to appear although no comics source had been selected. A row
 * is comics when its `source_site` is in `COMICS_SOURCE_IDS`, the mirror of the
 * backend's `sources.registry.comics_source_ids()` — a NULL `source_site` is NOT
 * comics, which is 1810 of the live rows and the behaviour that must not move.
 * `gallery` and `downloads` exclude comics rows as well, so the four chips are
 * mutually exclusive and no chip overlaps another; `gallery + downloads + comics`
 * still covers the corpus.
 */

import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'

import { fetchGalleryCollection } from '../views/gallery/core/data/media'
import { matchesMetaTag, metaTagKeyOf } from '../views/gallery/core/meta-tags'
import {
  canNext as canNextPage,
  canPrev as canPrevPage,
  isVisible,
  paginationWindow,
  type PaginationEntry,
} from '../views/gallery/core/pagination/window'
import type { Density, Fit, GalleryFile, GridMode, SortKey } from '../views/gallery/core/types'
import {
  COMICS_SOURCE_IDS,
  type FolderFilter,
  type KindFilter,
  type PerPage,
  PER_PAGE_ALL,
  type PerPageSetting,
  PER_PAGE_OPTIONS,
  type SiteFilter,
  readPrefs,
  writePrefs,
} from '../views/gallery/core/store/prefs'

export {
  COMICS_SOURCE_IDS,
  DENSITIES,
  FITS,
  FOLDER_FILTERS,
  GRID_MODES,
  KIND_FILTERS,
  PER_PAGE_ALL,
  PER_PAGE_OPTIONS,
  PER_PAGE_SETTINGS,
  SORT_KEYS,
  type GalleryPrefs,
  type PerPageSetting,
} from '../views/gallery/core/store/prefs'

/**
 * How many rows ONE append of the "All" feed adds.
 *
 * Fixed, and independent of the stored `perPage`, because in feed mode there is
 * no page size to remember — the reader asked for all of it and the only question
 * is how much to mount at a time. 60 is two screens at density `s` on a 1440
 * column and a little over one at `l`, which is what makes an append feel
 * continuous rather than staggered, while still keeping a single append's
 * `extraHeights` recomputation to ONE repack of the wall.
 */
export const GALLERY_FEED_CHUNK = 60

/**
 * The feed's own honest counts.
 *
 * `loaded` is EXACTLY `paged.length` and `total` is EXACTLY `filtered.length` —
 * the whole point of the interface. The recorded `fetched` defect is a count that
 * describes a different set than the rows on screen, and the only defence is a
 * readout that cannot diverge from the array it summarises. `pageCount` cannot
 * serve here: in feed mode there are no pages to count.
 */
export interface GalleryFeed {
  /** Whether `perPage` is the `all` sentinel. */
  readonly active: boolean
  /** Rows currently handed to the wall — never a projection, never a round number. */
  readonly loaded: number
  /** Rows that match the active filters. */
  readonly total: number
  /** `loaded >= total`: there is nothing left to append. */
  readonly complete: boolean
}

/**
 * How much of the fetched library the PAGER is currently describing.
 *
 * ── THE DEFECT THIS EXISTS FOR (measured 2026-11-25 against :5050) ───────────
 * The walk is lossless — 16 requests, 3017 rows, 3017 unique paths, 0 rejected —
 * and yet the pager tops out at **45 pages at 30/page** (15 at 90). That is
 * `ceil(1329 / 30)`, and 1329 is `filtered.length`, because the resting folder
 * axis is `all`, which by the owner's own rule (2026-11-04) means «everything
 * that is NOT comics» — 1688 of those 3017 rows are `hentaichan` (1200) and
 * `nhentai` (488), and the backend agrees to the row:
 * `/api/gallery?folder=all` → `total: 1329`. 1329 + 1688 = 3017.
 *
 * So no row is unreachable — the comics set is one chip press away — but the
 * COUNT that would say so did not exist anywhere on screen. `All` renders with no
 * badge (it is the one `folder` value whose badge is suppressed), and the pager's
 * `Page 7 of 42 · 1260 items` sentence was deleted at the owner's request. The
 * only honest conclusion a reader could draw from "45 pages" beside a
 * 3017-row library was that a quarter to a half of it had been lost.
 *
 * `loaded`, `matching` and `hidden` are read off the arrays themselves, so the
 * readout cannot drift from them the way a second counter would — the same rule
 * `GalleryFeed` follows. `hidden` is deliberately general (it is whatever the
 * ACTIVE filters exclude, not "comics"): with default prefs it is exactly the
 * comics population, and with a tag chip on it is that population plus the tags.
 *
 * Rendering it is the chrome's job, not this store's; this is the number it needs
 * so that `All` can stop reading as «the library» when it has never meant that.
 */
export interface GalleryCoverage {
  /** Every row the walk produced — `items.length`. */
  readonly loaded: number
  /** Rows the ACTIVE filters keep — `filtered.length`, the set the pager divides. */
  readonly matching: number
  /** `loaded - matching`: rows behind a chip the reader has not pressed. */
  readonly hidden: number
}

/**
 * Column TARGET width per density, in px. Legacy's ladder — 160 / 220 / 300,
 * sourced and justified in `core/layout/density.ts`.
 *
 * Re-exported rather than declared because this used to be a literal here AND
 * a second literal in `use-grid-layout.ts`; the two could disagree and nothing
 * would notice. The layout owns the number now, and `resolveTargetWidth`
 * defaults to this same object — see `density.ts` for the identity assertion
 * that keeps them from diverging again.
 */
export { DENSITY_TARGET_WIDTH } from '../views/gallery/core/layout/density'

/**
 * One load per session, not one per store instance.
 *
 * The collection is 2832 rows across 15 sequential requests, and a remount —
 * route away and back, a hot reload, a second component calling
 * `useGalleryStore()` — must not pay that again. The flag is MODULE-scoped for
 * exactly that reason: a `ref` inside the setup would reset with the instance
 * and refetch on every mount.
 */
let loadStarted = false

/** `tags` is a CSV column, never JSON — see `db_index.py:106-110`. Split, trim, lowercase. */
function tagSegments(tags: string): string[] {
  return tags
    .split(',')
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag !== '')
}

function matchesQuery(item: GalleryFile, needle: string): boolean {
  if (needle === '') return true
  if (item.name.toLowerCase().includes(needle)) return true
  return tagSegments(item.tags).some((segment) => segment.includes(needle))
}

/**
 * One selected key, against one row.
 *
 * TWO KINDS OF KEY, ONE PREDICATE — and that is the whole design of the META
 * search (owner, 2026-11-29). `META_TAGS` names five words (`video`, `photo`,
 * `gif`, `animated`, `sound`) that a reader types into the same field as a tag,
 * so they travel through `selectedTags`
 * like any other key: they become a chip, they survive the persisted settings
 * round-trip exactly as a tag does, they clear with «Clear all», and they AND
 * with real tags. Teaching THIS
 * function about them is what makes all of that true without a second filter
 * anywhere — `filtered`, the pager and the empty state keep describing the set
 * they actually divide, because they were never told a pseudo-tag exists.
 *
 * The row answers each word from its own fields — `type`, `fetched`, the path's
 * extension, the `tags` CSV (`core/meta-tags.ts`) — never from a copy of the
 * backend's meta-tag list.
 *
 * The row answers them from its own `type` / `fetched` (`core/meta-tags.ts`),
 * never from a copy of the backend's meta-tag list.
 */
function carriesTag(item: GalleryFile, segments: ReadonlySet<string>, needle: string): boolean {
  const meta = metaTagKeyOf(needle)
  if (meta !== null) return matchesMetaTag(meta, item)
  return segments.has(needle)
}

/** Every selected key must survive — whole CSV segment for a tag, row field for a META word. */
function carriesAllTags(item: GalleryFile, needles: readonly string[]): boolean {
  if (needles.length === 0) return true
  const segments = new Set(tagSegments(item.tags))
  return needles.every((needle) => carriesTag(item, segments, needle))
}

/**
 * Exact folder classification off the live path shape — see the header's
 * `inFolder` section for the measurement that forced this.
 *
 * A gallery file sits directly in `media_dir` and therefore has NO path
 * separator at all; anything under the downloads root has one. The comparison
 * stays exact in the mockup's sense: a file NAMED `gallery-night.jpg` has no
 * separator either, so it classifies as `gallery` by POSITION, never by a
 * substring match against its name.
 *
 * ── `all` IS «EVERYTHING THAT IS NOT COMICS», NOT «EVERYTHING» ──────────────
 * The owner's complaint (2026-11-04): comic frames appeared in the gallery
 * although no comics source had been chosen. So a COMICS row is now excluded
 * from `all` and from both path chips, and appears only when `comics` is one of
 * the selected values. `comics` itself is decided by `source_site`, the backend's
 * own definition (`sources.registry.comics_source_ids()`, mirrored in
 * `COMICS_SOURCE_IDS`), and a NULL `source_site` is NOT comics — 1810 of 2832
 * live rows, and they must keep behaving exactly as they did before.
 *
 * The union is unchanged in coverage: `gallery + downloads + comics` still
 * partitions the corpus, and now the three sets are DISJOINT, which is what makes
 * multi-select (`toggleFolder`) compose honestly instead of double-counting the
 * 488 nhentai rows under `Downloads/`.
 */
function inFolder(item: GalleryFile, folder: FolderFilter): boolean {
  if (!folder || folder === 'all') return !isComicsRow(item)
  const parts = folder.split(',').map((part) => part.trim()).filter(Boolean)
  if (parts.length === 0) return !isComicsRow(item)
  const hasDirectory = item.path.includes('/')
  return parts.some((part) => {
    if (part === 'comics') return isComicsRow(item)
    // Every other value is a NON-comics set by definition, so a comics row can
    // never be reached without the `comics` chip being on.
    if (isComicsRow(item)) return false
    if (part === 'gallery') return !hasDirectory
    if (part === 'downloads') return hasDirectory
    // A named pack (rule34, danbooru …) — matched as a path segment.
    return item.path.toLowerCase().includes('/' + part.toLowerCase() + '/')
  })
}

/**
 * «Is this row a comic?» — `source_site` membership, never the path.
 *
 * The list itself lives in `core/store/prefs.ts` with a parity guard against the
 * backend registry; this function is the one place the build asks the question,
 * so `folder=comics`, `folder=all` and the three path chips cannot answer it
 * differently.
 */
function isComicsRow(item: GalleryFile): boolean {
  const site = item.source_site
  if (site === null) return false
  return COMICS_SOURCE_IDS.includes(site.toLowerCase())
}


/**
 * Strict equality, mirroring the backend: the site filter lives in the SQL
 * WHERE (`media_gallery.py:184-191`), and a NULL `source_site` never matches
 * it — so `null`-site rows are excluded here too. That is correct, not a bug.
 */
function onSite(item: GalleryFile, site: SiteFilter): boolean {
  if (!site || site === 'all') return true
  const parts = site.split(',').map((part) => part.trim()).filter(Boolean)
  if (parts.length === 0) return true
  return item.source_site !== null && parts.includes(item.source_site)
}

/**
 * «Photograph or drawing?» — the art/real pills, answered from the row's own
 * `content_kind` (`files.content_kind`, `a83f5d1c9e70`).
 *
 * `all` passes everything, including `comic` and `unknown`. The other two are
 * STRICT EQUALITY on purpose:
 *
 *   • `real` asks «this is a photograph», so a `null` / `unknown` / `comic` row
 *     must not appear. The wrong version of this predicate (`!== 'art'`) would
 *     show every unclassified row as a photo — 2891 rows on the first day
 *     before the classifier has run at all.
 *   • `art` is equally strict: `unknown` means the model looked and could not
 *     tell, which is not a drawing, and `comic` is a separate population that
 *     this pill was never asked about.
 *
 * An unknown FUTURE value cannot reach here: the wire mapper
 * (`core/data/media.ts::toContentKind`) narrows to the four known strings and
 * degrades anything else to `null`.
 */
function onKind(item: GalleryFile, kind: KindFilter): boolean {
  if (!kind || kind === 'all') return true
  return item.content_kind === kind
}

/**
 * «Show only files that carry real tags» — the backend's `?tagged=1`, read off
 * the row instead of re-derived from it.
 *
 * `/api/gallery?tagged=1` is the exact inverse of `untagged` on the predicate
 * `_has_non_meta_tags`, and the backend says so itself: the `tagged` branch is
 * commented as "инверсия untagged на том же предикате _has_non_meta_tags, **что и
 * payload-флаг fetched**" (`media_gallery.py:137-140`), and that flag is computed
 * for every row at `:167`. So `fetched` IS "`tagged=1` would have returned this
 * row" — the meta tags and the `N:N` aspect tags are already excluded from it.
 *
 * It is the flag and NOT a client-side re-derivation because `META_TAGS` and the
 * aspect regex live in `src/app/config.py` and `src/app/database.py`. A second
 * copy of a meta-tag list in the frontend is a list that will drift, and it would
 * have to be kept in step by hand forever.
 *
 * There is NO `tagged` request parameter here, and that is deliberate rather than
 * an omission: this gallery walks the whole collection ONCE, unfiltered
 * (`core/data/media.ts:14-21`), and every filter is a predicate over that array.
 * Narrowing the walk instead would permanently restrict `items` and would rewrite
 * `folderCounts` / `siteCounts` / `categories` — the endpoint's UNFILTERED tallies
 * hoisted off the first response of that same walk — for every other control too.
 */
function isTagged(item: GalleryFile): boolean {
  return item.fetched === true
}

/**
 * `name COLLATE NOCASE ASC`, expressed with plain `<`/`>` on lowercased strings
 * rather than `localeCompare`: the backend compares code points, and ICU
 * collation would order punctuation and accents differently from SQLite.
 * Returning `0` on a tie is deliberate — see the no-tiebreaker note in the header.
 */
function byNameAscending(a: GalleryFile, b: GalleryFile): number {
  const left = a.name.toLowerCase()
  const right = b.name.toLowerCase()
  if (left < right) return -1
  return left > right ? 1 : 0
}

function byMtimeDescending(a: GalleryFile, b: GalleryFile): number {
  return b.mtime - a.mtime
}

function byMtimeAscending(a: GalleryFile, b: GalleryFile): number {
  return a.mtime - b.mtime
}

/**
 * Order-sensitive equality for the tag filter — the one comparison that lets a
 * mirror write only when it would change something. Order matters because
 * `selectedTags` IS the query text the shared selection prints back.
 */
function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index])
}

function comparatorFor(key: SortKey): (a: GalleryFile, b: GalleryFile) => number {
  switch (key) {
    case 'name':
      return byNameAscending
    case 'newest':
      return byMtimeDescending
    case 'oldest':
      return byMtimeAscending
  }
}

export const useGalleryStore = defineStore('gallery', () => {
  const prefs = readPrefs()

  // `shallowRef`: the rows are FROZEN data — 2832 deep-reactive objects would be
  // thousands of proxies re-created on every hot path for no benefit. Nothing in
  // this store mutates a row; the load replaces the array wholesale.
  const items = shallowRef<readonly GalleryFile[]>([])
  const query = ref('')
  const selectedTags = ref<string[]>([...prefs.selectedTags])
  const sort = ref<SortKey>(prefs.sort)
  const folder = ref<FolderFilter>(prefs.folder)
  const site = ref<SiteFilter>(prefs.site)
  const kind = ref<KindFilter>(prefs.kind)
  const page = ref(1)
  const perPage = ref<PerPageSetting>(prefs.perPage)
  const gridMode = ref<GridMode>(prefs.gridMode)
  const density = ref<Density>(prefs.density)
  const fit = ref<Fit>(prefs.fit)
  const sidebarOpen = ref(prefs.sidebarOpen)
  const taggedOnly = ref(prefs.taggedOnly)
  const lightboxIndex = ref<number | null>(null)

  // The endpoint's UNFILTERED tallies, hoisted from the first response of the
  // load (see `core/data/media.ts`). Empty until the load resolves, which is
  // the same honest empty the mockup's store had before its first paint.
  const categories = shallowRef<Readonly<Record<string, string>>>({})
  const folderCounts = shallowRef<Readonly<Record<string, number>>>({})
  const siteCounts = shallowRef<Readonly<Record<string, number>>>({})

  function persist(): void {
    writePrefs({
      sort: sort.value,
      selectedTags: selectedTags.value,
      folder: folder.value,
      site: site.value,
      kind: kind.value,
      perPage: perPage.value,
      gridMode: gridMode.value,
      density: density.value,
      fit: fit.value,
      sidebarOpen: sidebarOpen.value,
      taggedOnly: taggedOnly.value,
    })
  }

  const filtered = computed<readonly GalleryFile[]>(() => {
    const needle = query.value.trim().toLowerCase()
    const tags = selectedTags.value.map((tag) => tag.trim().toLowerCase()).filter(Boolean)
    return items.value.filter(
      (item) =>
        matchesQuery(item, needle) &&
        carriesAllTags(item, tags) &&
        inFolder(item, folder.value) &&
        onSite(item, site.value) &&
        onKind(item, kind.value) &&
        (!taggedOnly.value || isTagged(item)),
    )
  })

  /** A fresh array every time — `filtered` (and the collection behind it) is never sorted in place. */
  const sorted = computed<readonly GalleryFile[]>(() =>
    filtered.value.slice().sort(comparatorFor(sort.value)),
  )

  // ── THE INCREMENTAL FEED ("All") ───────────────────────────────────────────
  // `feedCount` is a COUNT OF ALLOWED ROWS, not a cursor: `paged` slices
  // `sorted` from the top, so every append EXTENDS the prefix and every row
  // already on screen keeps its identity in the array, its node in the DOM and its
  // slot in the `v-for` key. That is what makes scrolling back up find no hole.
  const feedCount = ref(GALLERY_FEED_CHUNK)
  const feedActive = computed(() => perPage.value === PER_PAGE_ALL)

  /** Back to the first page, discarding whatever the reader had appended. */
  function resetFeed(): void {
    feedCount.value = GALLERY_FEED_CHUNK
  }

  /**
   * `pageCount` is a PAGER concept, so in feed mode it is 1 and the pager is
   * SUPPRESSED (`paginationVisible` below). It is not "there is one page of
   * results" — it is "there is no page control to drive". The number a reader is
   * shown while the feed is running is `feed.loaded` / `feed.total`, which is
   * derived from `paged` and `filtered` directly and therefore cannot drift from
   * the rows the way a page count does.
   */
  const pageCount = computed(() =>
    feedActive.value ? 1 : Math.max(1, Math.ceil(filtered.value.length / (perPage.value as PerPage))),
  )

  const paged = computed<readonly GalleryFile[]>(() => {
    if (feedActive.value) return sorted.value.slice(0, feedCount.value)
    const start = (page.value - 1) * (perPage.value as PerPage)
    return sorted.value.slice(start, start + (perPage.value as PerPage))
  })

  const feed = computed<GalleryFeed>(() => {
    const rows = paged.value
    const total = filtered.value.length
    return {
      active: feedActive.value,
      loaded: rows.length,
      total,
      complete: rows.length >= total,
    }
  })

  /**
   * The pager's own honesty check, in one object — see `GalleryCoverage`.
   *
   * `loaded` / `matching` are the lengths of the two arrays the pipeline already
   * holds, so this can be neither stale nor wrong: `hidden` is by construction the
   * rest of the collection. It is 0 only when every fetched row survives the
   * filters, which is the one case where "the pager's last page × page size" is
   * allowed to equal the library.
   */
  const coverage = computed<GalleryCoverage>(() => {
    const loaded = items.value.length
    const matching = filtered.value.length
    return { loaded, matching, hidden: loaded - matching }
  })

  /**
   * Rows the walk received and `toGalleryFile` refused (no usable `path`) — see
   * `GalleryCollection.dropped`. Non-zero means a malformed payload, and it is
   * published rather than left inside `load()`: a silent drop is indistinguishable
   * from a server that has fewer files. Measured live: 0 of 3017.
   */
  const dropped = ref(0)

  /** Whether an append would add anything. The single guard `appendFeed` needs. */
  const canAppend = computed(() => feedActive.value && !feed.value.complete)

  function appendFeed(): void {
    if (!canAppend.value) return
    feedCount.value += GALLERY_FEED_CHUNK
  }

  // ── Pagination controls, straight from the arithmetic half ──
  const pageEntries = computed<PaginationEntry[]>(() =>
    paginationWindow(page.value, pageCount.value),
  )
  const canPrev = computed(() => canPrevPage(page.value))
  const canNext = computed(() => canNextPage(page.value, pageCount.value))
  // A feed has no pages, so the pager is not rendered at all. Offering "page 7 of
  // 20" over a growing prefix is the recorded `fetched` defect in a new costume:
  // a control that describes a set the reader cannot reach by pressing it.
  const paginationVisible = computed(() => !feedActive.value && isVisible(pageCount.value))

  /**
   * The live load. Exported so the view can drive it explicitly; the setup body
   * below also fires it once, guarded by `loadStarted`.
   *
   * Never rejects and never throws into a render path: the store has no error
   * channel, so a failed load leaves whatever was already in `items` and the
   * gallery renders whatever it has. Assigning the array in ONE `shallowRef`
   * write is what makes 2832 rows affordable — see the note on `items`.
   */
  async function load(): Promise<void> {
    const collection = await fetchGalleryCollection()
    items.value = collection.items
    dropped.value = collection.dropped
    categories.value = collection.categories
    folderCounts.value = collection.folderCounts
    siteCounts.value = collection.siteCounts
    // A stored page from a previous session can exceed the new page count when a
    // filter narrows the set; clamping here is the same correction `setPage`
    // performs, applied to the one value the store itself cannot intercept.
    if (page.value > pageCount.value) page.value = pageCount.value
  }

  // ── Actions ──
  //
  // EVERY filter-ish setter lands on page 1 AND resets the feed. The two are the
  // same correction: an OFFSET or a PREFIX computed against the previous result
  // set is a page of nothing. Leaving an appended tail in place would be worse —
  // "All" would then be showing rows from two different result sets in one list,
  // with a count describing neither.

  function setQuery(next: string): void {
    query.value = next
    page.value = 1
    resetFeed()
  }

  function toggleTag(tag: string): void {
    selectedTags.value = selectedTags.value.includes(tag)
      ? selectedTags.value.filter((current) => current !== tag)
      : [...selectedTags.value, tag]
    page.value = 1
    resetFeed()
    persist()
  }

  function clearTags(): void {
    selectedTags.value = []
    page.value = 1
    resetFeed()
    persist()
  }

  /**
   * ── THE SET FORM OF THE FILTER (2026-11-10) ─────────────────────────────────
   * `toggleTag` is the CLICK's action: it decides the direction from the current
   * state. This one is a WRITE OF THE WHOLE SET, for the wall that is mirroring a
   * holder which already decided — the shared tag selection
   * (`views/gallery/ui/use-gallery-tag-selection.ts`). Applying it twice is a
   * no-op, which is what keeps a two-way mirror from toggling a tag off the moment
   * it mirrors it back.
   *
   * Same page/feed correction every filter write performs: a page or an appended
   * prefix computed against the previous result set is a page of nothing. The
   * view's hook is what puts the reader back on the page they were reading when
   * the filter empties again — that is a reading-position concern, not a filter
   * one, and it belongs where the reader's transition is observable.
   */
  function setTags(next: readonly string[]): void {
    const normalized: string[] = []
    for (const tag of next) {
      const trimmed = tag.trim()
      if (trimmed === '' || normalized.includes(trimmed)) continue
      normalized.push(trimmed)
    }
    if (sameTags(normalized, selectedTags.value)) return
    selectedTags.value = normalized
    page.value = 1
    resetFeed()
    persist()
  }

  function setSort(next: SortKey): void {
    sort.value = next
    page.value = 1
    resetFeed()
    persist()
  }

  function setFolder(next: FolderFilter): void {
    folder.value = next
    page.value = 1
    resetFeed()
    persist()
  }

  function setSite(next: SiteFilter): void {
    site.value = next
    page.value = 1
    resetFeed()
    persist()
  }

  function setKind(next: KindFilter): void {
    kind.value = next
    page.value = 1
    resetFeed()
    persist()
  }

  function toggleFolder(next: FolderFilter): void {
    if (next === 'all') { setFolder('all'); return }
    const current = folder.value === 'all' ? [] : folder.value.split(',').filter(Boolean)
    const without = current.filter((part) => part !== next)
    const parts = without.length === current.length ? [...current, next] : without
    setFolder((parts.length ? parts.join(',') : 'all') as FolderFilter)
  }

  function toggleSite(next: SiteFilter): void {
    if (next === 'all') { setSite('all'); return }
    const current = site.value === 'all' ? [] : site.value.split(',').filter(Boolean)
    const without = current.filter((part) => part !== next)
    const parts = without.length === current.length ? [...current, next] : without
    setSite((parts.length ? parts.join(',') : 'all') as SiteFilter)
  }

  /** A boolean, so the setter takes the value and never toggles: the control owns
   * the "which way" decision and the store owns nothing it cannot store. */
  function setTaggedOnly(next: boolean): void {
    taggedOnly.value = next
    page.value = 1
    resetFeed()
    persist()
  }

  /** Clamps both ends: `0`/negatives/`NaN` → 1, `999` → the last page that exists. */
  function setPage(next: number): void {
    const requested = Number.isFinite(next) ? Math.floor(next) : 1
    page.value = Math.min(Math.max(1, requested), pageCount.value)
  }

  /**
   * A number snaps to the nearest rung (a `<select>` hands over `string`/`number`);
   * the `all` sentinel passes through untouched. Accepts any `number` — not just
   * the offered rungs — because the contract is "nearest offered, never reject".
   */
  function setPerPage(next: PerPageSetting | number): void {
    perPage.value = typeof next === 'number' ? nearestPerPage(next) : next
    page.value = 1
    resetFeed()
    persist()
  }

  function setGridMode(next: GridMode): void {
    gridMode.value = next
    persist()
  }

  function setDensity(next: Density): void {
    // Only a REAL change discards the feed. A no-op write from a re-render must
    // not throw away where the reader had scrolled to.
    if (density.value === next) return
    density.value = next
    resetFeed()
    persist()
  }

  function setFit(next: Fit): void {
    fit.value = next
    persist()
  }

  function toggleSidebar(): void {
    sidebarOpen.value = !sidebarOpen.value
    persist()
  }

  function setLightboxIndex(next: number | null): void {
    lightboxIndex.value = next
  }

  // The store renders INSTANTLY with an empty array — `filtered` is `[]`,
  // `pageCount` is 1, `paginationVisible` is false — and fills in when the fetch
  // resolves. A remount does not refetch: `loadStarted` is module-scoped.
  if (!loadStarted) {
    loadStarted = true
    void load()
  }

  return {
    items,
    query,
    selectedTags,
    sort,
    folder,
    site,
    kind,
    setKind,
    toggleFolder,
    toggleSite,
    page,
    perPage,
    gridMode,
    density,
    fit,
    sidebarOpen,
    taggedOnly,
    lightboxIndex,
    filtered,
    sorted,
    pageCount,
    paged,
    feed,
    coverage,
    dropped,
    feedActive,
    canAppend,
    appendFeed,
    resetFeed,
    categories,
    folderCounts,
    siteCounts,
    pageEntries,
    canPrev,
    canNext,
    paginationVisible,
    persist,
    load,
    setQuery,
    toggleTag,
    clearTags,
    setTags,
    setSort,
    setFolder,
setSite,
setTaggedOnly,
setPage,
    setPerPage,
    setGridMode,
    setDensity,
    setFit,
    toggleSidebar,
    setLightboxIndex,
  }
})

/** Nearest offered page size; anything unusable falls back to the 30 default. */
function nearestPerPage(requested: number): PerPage {
  let best: PerPage = 30
  let bestDistance = Number.POSITIVE_INFINITY
  for (const option of PER_PAGE_OPTIONS) {
    const distance = Math.abs(option - requested)
    if (distance < bestDistance) {
      best = option
      bestDistance = distance
    }
  }
  return best
}