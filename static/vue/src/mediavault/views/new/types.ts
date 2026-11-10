/**
 * «Что нового» — the shapes the artist-feed endpoints serve, and nothing else.
 *
 * ── THE PAGE IS A LIST OF FEEDS, NOT A SEARCH ───────────────────────────────
 * Each row of `GET /api/new/feeds` is ONE ARTIST. "Artist" is not a new entity:
 * it is a tag whose local category is `artist`, so a feed exists the moment a
 * downloaded work carries that artist's tag. A feed answers a narrower question
 * than the old search page did — *what did this artist post AFTER the newest work
 * of his I already own* — and that cut-off is `boundary`, computed on the server
 * from `files.post_date`.
 *
 *   GET  /api/new/feeds
 *        -> { feeds: [{ tag, label, pinned, position, local_count,
 *                       dated_count, boundary: { post_date, source } }] }
 *   GET  /api/new/feed/{tag}?sources=&limit=&cursor=
 *        -> { tag, boundary,
 *             posts: [{ id, source, post_date, thumb, file_url, page_url,
 *                       tags, already_local, date_known }],
 *             next_cursor, per_source: { <site>: { ok, reason? } } }
 *   POST /api/new/feeds { tag, action: 'add' | 'remove' }
 *
 * There is no period and no page number anywhere in this contract: the window is
 * the boundary, and the cursor is the paginator. That is the owner's «период я бы
 * убрал — по дням из наших скачанных».
 */

/** One row of `/api/new/tags` — the typeahead's payload, kept for the artist picker. */
export interface TagStat {
  tag: string
  /** `artist` | `copyright` | `character` | `general` | `meta` — the local category table's names. */
  category: string
  /** Local file count, shown where the choice is made. */
  count: number
}

/** A source that answered with a reason instead of posts. Never rendered as "nothing new". */
export interface SourceError {
  source: string
  error: string
}

/**
 * Where the cut-off came from.
 *
 * `'library'` — `post_date` is the newest POST of this artist the owner already
 *   owns (`MAX(files.post_date)`); the page prints that date.
 * `'none'`    — no downloaded file of this artist carries a post date, so there
 *   is nothing to cut at. The page says «граница по источнику» and the network
 *   layer uses the newest post it finds as the reference point. Printing a date
 *   here would be a date the server never used.
 */
export interface FeedBoundary {
  post_date: number | null
  source: 'library' | 'none'
}

/** One row of `/api/new/feeds`. */
export interface Feed {
  /** The tag, verbatim: the feed's identity and its API key. */
  tag: string
  /** Display form — underscores become spaces (`fern_(frieren)` → `fern (frieren)`). */
  label: string
  /** A hand-added row. Only these can be removed or reordered. */
  pinned: boolean
  position: number
  /** How many of this artist's works are on disk. */
  local_count: number
  /** How many of those carry a post date — the evidence behind `boundary`. */
  dated_count: number
  boundary: FeedBoundary
}

/** The whole `/api/new/feeds` body. */
export interface FeedsResponse {
  feeds: Feed[]
  /** Size of the starting set the server suggests ("5 самых частых"). Absent is fine. */
  default_count?: number
}

/** One post inside a feed. Not a `NewPost`: no score, no dimensions, and it already knows if it is yours. */
export interface FeedPost {
  id: string | number
  source: string
  /** Epoch SECONDS, or `null` when the source serves no date for this post. */
  post_date: number | null
  /** The preview the strip draws. May need the CDN proxy (see `proxiedCdnUrl`). */
  thumb: string
  file_url: string
  /** The post on the source site. */
  page_url: string
  tags: string[]
  /** Already in the library — shown, never hidden (owner: «скачанное не исчезает»). */
  already_local: boolean
  /** `false` when the source published no date, whatever `post_date` holds. */
  date_known: boolean
}

/** Per-source outcome. `ok: false` carries the server's own reason, rendered verbatim. */
export interface SourceStatus {
  ok: boolean
  reason?: string
}

/** The whole `/api/new/feed/{tag}` body. */
export interface FeedPage {
  tag: string
  boundary: FeedBoundary
  posts: FeedPost[]
  /** Opaque. `null` means the feed is exhausted — the only "no more" the page trusts. */
  next_cursor: string | null
  per_source: Record<string, SourceStatus>
}

/** What one card's slot is saying. `unavailable` is "the endpoint is not there yet", not "no posts". */
export type FeedStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'

/**
 * The shape the SHARED LIGHTBOX and the full-feed card speak.
 *
 * It outlives `/api/new/posts` on purpose. `openPostLightbox()` maps a post to one
 * `LightboxFile`, and `components/PostCard.vue` is the card that walks that
 * contract; a `FeedPost` is adapted into this at the boundary
 * (`lightbox.ts:feedPostToNewPost`) instead of teaching the viewer a second
 * payload. Fields the feed does not carry arrive as `0` / `''`, which is exactly
 * how those components already express "the source did not say".
 */
export interface NewPost {
  source: string
  id: string | number
  /** The post on the source site. */
  url: string
  preview_url: string
  file_url: string
  tags: string[]
  score: number
  /** Epoch SECONDS, `0` when the source serves none. */
  created_at: number
  /** Intrinsic size, `0` when unknown — the wall then uses its neutral ratio. */
  height: number
  width: number
  is_ai: boolean
}

/** Typeahead page size, from the contract (`/api/new/tags?limit=`). */
export const TAG_SEARCH_LIMIT = 20
