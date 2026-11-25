/**
 * The LIVE data source — the mockup's `core/data/seed.ts` replaced by a fetch.
 *
 * ── WHAT DIED AND WHY ────────────────────────────────────────────────────────
 * The mockup's `items` was `SEED.files` from `generateSeedResponse()`: 1260
 * deterministic fake rows, with `prng.ts`, `thumbs.ts` and `vocabulary.ts` all
 * existing only to manufacture them. MediaVault has 2832 real rows, so every one
 * of those generators is dead weight and importing any of them would drag a fake
 * dataset into the live gallery. What survives of `seed.ts` is exactly two
 * things, and both live here: the ROW SHAPE (`core/types.ts`, copied verbatim)
 * and the identity rule (`path` is the key — `GalleryTile.vue` keys on it and
 * `use-grid-layout`'s packer indexes `paged` by it).
 *
 * ── WHY ONE FETCH LOOP AND NOT SERVER PAGINATION ─────────────────────────────
 * The whole mockup pipeline — `filtered` → `sorted` → `paged`, plus
 * `pageCount = ceil(filtered.length / perPage)` — is CLIENT-SIDE and computed
 * over ONE in-memory collection. Stage 2's `GalleryEmptyState.vue` and
 * `GalleryPagination.vue` read `filtered`, `pageCount`, `pageEntries` and
 * `paged` as computeds over everything already loaded. Server pagination would
 * make all four describe only the last page fetched, so the entire collection
 * is pulled once, up front, and every downstream computed keeps its meaning.
 *
 * The server caps `per_page` at 200 (`media_gallery.py:65` →
 * `_GALLERY_PER_PAGE_CAP = 200` in `media_helpers.py:374`), so 2832 rows arrive
 * as 15 sequential requests. The loop is SEQUENTIAL on purpose: 15 parallel
 * requests against one SQLite read path is a worse bargain than 15 small ones,
 * and `busy_timeout` is 30s precisely so a queued reader waits instead of
 * failing.
 *
 * ── THE ROW MAPPING, FIELD BY FIELD ─────────────────────────────────────────
 * The endpoint SELECTs 8 columns (`media_gallery.py:135`, frozen in
 * `schemas.py:11-20`) plus a computed `fetched` (`:153`). `useLightboxBridge.ts`
 * already maps this exact wire shape for the lightbox, and its field semantics
 * are reused unchanged:
 *
 *   • `tags`   — a CSV STRING, never JSON (`db_index.py:106-110`). `''` when the
 *                column is NULL (`:153` `r[2] or ''`). The mockup's
 *                `tagSegments()` splits on commas and must keep receiving this.
 *   • `type`   — `GalleryFile.type` is the NARROW union `'image' | 'video'`
 *                (`core/types.ts`), while the column's domain is
 *                `image|video|audio|other` (`media_helpers.py:239-247`).
 *                Measured on the live DB: 2747 `image`, 85 `video`, zero
 *                others. `toMediaType` therefore maps `'video'` → `'video'` and
 *                everything else → `'image'` rather than widening the union the
 *                UI branches on, which would make every `type === 'video'`
 *                check in stage 2 wrong-by-construction.
 *   • `width` / `height` — `0` when unknown, and `0/0` is NORMAL, not an error:
 *                the column default is 0, all 85 videos are `0/0`, and
 *                `get_image_dimensions` returns `(0, 0)` when PIL fails
 *                (`media_helpers.py:230-236`). They are coerced from `null` to
 *                `0` here and NEVER divided by: `getThumbRatio` in
 *                `core/preview/thumb-ratio.ts` already returns `DEFAULT_RATIO`
 *                for a non-positive pair, which is the one place a ratio is
 *                computed. Nothing in this file multiplies or divides them.
 *   • `mtime`  — seconds since the epoch, `0` when NULL.
 *   • `fetched` — computed server-side by `_has_non_meta_tags` (`:153`); a
 *                boolean, defaulted to `false` when a malformed body omits it.
 *
 * ── WHAT THE LOOP RETURNS ALONGSIDE THE ROWS ────────────────────────────────
 * `folder_counts` and `site_counts` are the ENDPOINT's, i.e. computed by the
 * same SQL the mockup's `SEED.*` mirrored, and they are UNFILTERED — the sidebar
 * shows them while a filter is on. They are hoisted out of page 1 (the value is
 * identical on every page: both queries ignore `where_sql` in the count
 * (`media_gallery.py:158-191`)), so one pass over the first response is enough
 * and no extra request is issued.
 *
 * `categories` is the flat `tag -> #rrggbb` map the mockup's `categories`
 * consumed, and the endpoint already returns it verbatim as `categories` (from
 * `_get_tag_categories`, `media_helpers.py:145-146`) — the SAME source
 * `/api/categories` serves. It is lifted from the first response for the same
 * reason, which is why this module issues no second request for it.
 */

import { requestJson } from '@/shared/api'

import type { ContentKind, GalleryFile, GalleryResponse, MediaType } from '../types'

/** Server-side cap (`media_gallery.py:65` → `media_helpers.py:374`). */
export const GALLERY_FETCH_PER_PAGE = 200

/**
 * Unfiltered page and site tallies, plus the flat tag→colour map — all three are
 * identical on every page of an unfiltered walk, so they are hoisted from the
 * first response rather than re-collected per page.
 */
export interface GalleryFacets {
  /** The endpoint's UNFILTERED counts (`media_gallery.py:174-180`). */
  readonly folderCounts: Readonly<Record<string, number>>
  /** Counts per `source_site`, NULL rows excluded (`:184-191`). */
  readonly siteCounts: Readonly<Record<string, number>>
  /** Flat `tag -> #rrggbb` (from `_get_tag_categories`, `:145-146`). */
  readonly categories: Readonly<Record<string, string>>
}

/** Everything one load produces: the whole collection, plus its facets. */
export interface GalleryCollection extends GalleryFacets {
  readonly items: readonly GalleryFile[]
  /**
   * Rows the walk RECEIVED and refused, i.e. every `toGalleryFile` → `null`.
   *
   * Counted rather than swallowed. A row with no `path` is unusable (see that
   * function's doc), but a walk that drops rows silently turns a malformed
   * payload into a slightly smaller gallery that nothing can notice — and the
   * reader cannot tell that apart from "the server has fewer files". Measured
   * live: 0 of 3017. This field is what makes a non-zero one visible.
   */
  readonly dropped: number
}

/** One row as the wire delivers it: every field optional, everything nullable. */
interface WireFile {
  path?: unknown
  name?: unknown
  tags?: unknown
  type?: unknown
  width?: unknown
  height?: unknown
  mtime?: unknown
  source_site?: unknown
  fetched?: unknown
  rating?: unknown
  content_kind?: unknown
}

/**
 * `number | null` → a finite number. `null` is the schema's declared default
 * (`schemas.py:13-14`), so it is an expected value on the wire and not an error
 * to be thrown over; anything non-finite or absent becomes `0`, which is the
 * column's own default (`media_helpers.py:230-236` returns `(0, 0)`).
 */
function toNumber(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number.NaN
  return Number.isFinite(value) ? value : 0
}

/**
 * The wire's four-value domain → `GalleryFile.type`'s two-value union.
 *
 * `MediaType` is deliberately narrower than the column (`core/types.ts` header)
 * because the UI branches on exactly `image` and `video`. Measured live: 2747
 * `image`, 85 `video`, zero of the others. An unrecognised value degrades to
 * `'image'` — the safe direction, because every video affordance in stage 2 is
 * behind `type === 'video'` and must never fire on a value we failed to parse.
 */
function toMediaType(raw: unknown): MediaType {
  return typeof raw === 'string' && raw.toLowerCase() === 'video' ? 'video' : 'image'
}

/**
 * `files.content_kind` as the classifier wrote it, or `null` for a row nobody
 * has classified.
 *
 * The vocabulary is COPIED (four values, `content_kind_job.py` / migration
 * `a83f5d1c9e70`) and deliberately CLOSED: an unrecognised string becomes
 * `null` ("never classified") rather than being passed through as a truthy
 * kind. Passing it through would let a future server value decide the client's
 * filter behaviour, and a wrong-but-present kind is worse than an absent one —
 * `Real` is a claim about a file's provenance.
 */
function toContentKind(raw: unknown): ContentKind | null {
  return raw === 'art' || raw === 'real' || raw === 'comic' || raw === 'unknown' ? raw : null
}

/**
 * One wire row → one `GalleryFile`.
 *
 * `path` is the identity: `GalleryTile` keys on it, the lightbox resolves by it,
 * and the packer indexes `paged` by position. A row without one is unusable, so
 * it is dropped rather than given a synthetic key that could collide with a
 * real path.
 */
function toGalleryFile(raw: WireFile): GalleryFile | null {
  if (typeof raw.path !== 'string' || raw.path === '') return null
  return {
    path: raw.path,
    name: typeof raw.name === 'string' ? raw.name : '',
    // CSV, never JSON. `''` for NULL (`media_gallery.py:153` `r[2] or ''`).
    tags: typeof raw.tags === 'string' ? raw.tags : '',
    type: toMediaType(raw.type),
    // 0/0 is NORMAL — 85 videos and every PIL failure. Never divided by.
    width: toNumber(raw.width),
    height: toNumber(raw.height),
    mtime: toNumber(raw.mtime),
    source_site: typeof raw.source_site === 'string' ? raw.source_site : null,
    fetched: raw.fetched === true,
    // `files.content_rating` as the classifier wrote it (`schemas.py:20`), or
    // `null` for a row nobody has rated. It is the ONLY input the SFW plate
    // reads that is not a guess: `isSfwMasked` unplates `general`, `sensitive`
    // and `questionable` (owner, 2026-11-10) and fails closed on `null`. Dropping
    // the field here is what made every tile look NSFW — measured live: 30 of 30
    // visible tiles plated while the payload carried 15 `questionable`, 13
    // `explicit` and 2 `sensitive`.
    rating: typeof raw.rating === 'string' && raw.rating !== '' ? raw.rating : null,
    // `files.content_kind` — the art/real classifier's verdict (`:20` serialises
    // the column, `media_gallery.py` maps it to `content_kind`). Dropping it here
    // would be the exact bug `rating` had: a field the server sends and the type
    // drops is a field nothing can read, filters included.
    content_kind: toContentKind(raw.content_kind),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Defensive read of a `Record<string, number>` the response may omit entirely. */
function countsOf(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) return {}
  const out: Record<string, number> = {}
  for (const key of Object.keys(raw)) {
    const value = toNumber(raw[key])
    if (value > 0) out[key] = value
  }
  return out
}

/** Defensive read of the flat `tag -> #rrggbb` map. */
function coloursOf(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {}
  const out: Record<string, string> = {}
  for (const tag of Object.keys(raw)) {
    const colour = raw[tag]
    if (typeof colour === 'string' && colour !== '') out[tag] = colour
  }
  return out
}

/**
 * Fetch the WHOLE collection, page by page, accumulating into a plain array.
 *
 * The loop terminates on three independent conditions because the endpoint can
 * answer with any of them and a wrong guess would spin: the server's own `pages`
 * count, a SHORT page (fewer rows than asked for), and an EMPTY page. The last
 * is the belt-and-braces one — it is what stops the walk if `pages` is ever
 * wrong, and it costs nothing because an empty page is also the last page of a
 * correct count.
 *
 * Rows are accumulated into a plain array rather than `ref([])`, and the caller
 * assigns that array to a `shallowRef` in one shot. 2832 objects pushed one at a
 * time into a reactive array would allocate thousands of proxies on a path that
 * runs once per session; the `shallowRef` choice in the store is the reason this
 * is affordable at all.
 *
 * A failure PART-WAY through the walk keeps what was already fetched and does not
 * throw: a truncated gallery is a better state than an empty one, and the
 * failure is observable in the row count. A failure on the FIRST page leaves an
 * empty collection, which is exactly the store's pre-load state.
 *
 * ── WHAT THIS FUNCTION DOES *NOT* DROP, AND WHAT THAT MEANS FOR THE PAGER ────
 * Measured live 2026-11-25 against :5050: 16 requests return 3017 rows with
 * **3017 unique `path`s, 0 duplicates and 0 rejected by `toGalleryFile`**. So a
 * pager that covers fewer than 3017 rows is NOT losing them here, and there is
 * no dedupe in this module to blame — the gap is `filtered`, downstream, and it
 * is a FILTER (the store's `coverage` readout names it). This note exists because
 * the opposite was assumed once and the walk was innocent.
 */
export async function fetchGalleryCollection(): Promise<GalleryCollection> {
  const items: GalleryFile[] = []
  let dropped = 0
  let facets: GalleryFacets = { folderCounts: {}, siteCounts: {}, categories: {} }

  for (let page = 1; ; page += 1) {
    const url = `/api/gallery?page=${page}&per_page=${GALLERY_FETCH_PER_PAGE}`
    let data: GalleryResponse
    try {
      data = await requestJson<GalleryResponse>(url)
    } catch {
      // 401 before a session exists, 500 from the service, offline: keep what
      // the walk already has. Never rejects — the store has no error channel.
      break
    }

    // Facets are hoisted from the FIRST response only: they describe the whole
    // unfiltered base, so page 7 would return the same numbers.
    if (page === 1) {
      const envelope = data as unknown as Record<string, unknown>
      facets = {
        folderCounts: countsOf(envelope['folder_counts']),
        siteCounts: countsOf(envelope['site_counts']),
        categories: coloursOf(envelope['categories']),
      }
    }

    const rows = Array.isArray(data.files) ? (data.files as WireFile[]) : []
    for (const row of rows) {
      const file = toGalleryFile(row)
      if (file !== null) items.push(file)
      else dropped += 1
    }

    const pageCount = toNumber(data.pages)
    if (rows.length < GALLERY_FETCH_PER_PAGE) break
    if (pageCount > 0 && page >= pageCount) break
    if (rows.length === 0) break
  }

  return { items, dropped, ...facets }
}

/**
 * The whole collection as a flat array — the shape the store's `shallowRef`
 * holds. The facets are discarded here; callers that want them use
 * {@link fetchGalleryCollection}.
 */
export async function fetchAllGalleryItems(): Promise<readonly GalleryFile[]> {
  return (await fetchGalleryCollection()).items
}

/**
 * Small preview URL — `/api/thumbnail?path=`.
 *
 * Built here rather than imported from `components/gallery/useLightboxBridge.ts`
 * because that module's `mediaUrlFor` returns the ORIGINAL file, and a card
 * wants the thumbnail. The two are different URLs on purpose and confusing them
 * is what makes a 2832-tile wall download 2832 originals.
 */
export function previewUrl(item: GalleryFile): string {
  return '/api/thumbnail?path=' + encodeURIComponent(item.path)
}

/**
 * The radius of the PRE-BAKED defocus, in pixels of the served file.
 *
 * One number for the whole wall, and it must be one of the three the endpoint
 * accepts (`config._THUMB_BLUR_RADII` = 8 / 16 / 24; anything else is
 * `400 invalid_blur`). 16 is the radius the retired Gaussian used — the depth the
 * owner's own description of the beat («блюр») was written against — so the flight
 * is meant to LOOK like the version that was too expensive, at the price of a
 * decoded bitmap.
 */
export const BLUR_RADIUS = 16

/**
 * The defocused twin of {@link previewUrl} — a real, small AVIF out of the same
 * endpoint, not a CSS filter.
 *
 * WHY IT IS A URL AT ALL. `filter: blur()` on the media box is a filter layer
 * inside a box that animates, and this engine re-rasterises such a layer every
 * frame: at thirty tiles it cost the flight 2-4x its budget, and every cheaper
 * substitution that was measured failed for the same reason (the price is the
 * number of filtered SURFACES, not the radius). An `<img>` whose bitmap is already
 * decoded costs nothing to composite, so the page-change flight can ramp `opacity`
 * between the sharp picture and this one and stay inside a frame.
 *
 * The radius is part of the URL and therefore part of the cache identity: the
 * endpoint keys its cache row on `path#blur<radius>`, so this never aliases the
 * sharp thumbnail.
 */
export function blurUrl(item: GalleryFile): string {
  return `${previewUrl(item)}&blur=${BLUR_RADIUS}`
}

/**
 * Full-size ORIGINAL for the hover crossfade — `/api/media?path=`.
 *
 * This is the function `use-hover-preview.ts` decodes through its concurrency
 * cap, and it must be the original: the whole point of the dwell is to swap a
 * cropped thumbnail for the uncropped source. Same URL builder
 * `useLightboxBridge.mediaUrlFor` uses, kept here so the preview layer does not
 * depend on the lightbox layer.
 */
export function originalUrl(item: GalleryFile): string {
  return '/api/media?path=' + encodeURIComponent(item.path)
}