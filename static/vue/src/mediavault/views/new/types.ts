/**
 * «Что нового» — ONE mixed wall, and the four endpoints it speaks.
 *
 * ── WHY THE PAGE IS A WALL AND NOT A LIST OF FEEDS ─────────────────────────
 * The previous revision drew one card per ARTIST and asked the server once per
 * card. That answers «what did this one artist post», but the question the owner
 * actually asks is «what is new across the things I follow», and with several
 * artists it costs one request per card per source. So the unit is now a TAG
 * SELECTION, the server mixes the posts (OR), and the page draws them as a single
 * wall ordered by post date. There is no per-artist request left anywhere.
 *
 *   GET  /api/new/wall?tags=a,b&sources=rule34,danbooru&limit=24&cursor=…
 *        -> { tags:   [{ tag, kind, boundary: { post_date, source } }],
 *             posts: [{ id, source, post_date, thumb, file_url, page_url,
 *                       tags, already_local, date_known, matched_tags }],
 *             next_cursor: string | null,
 *             per_source: { <site>: { ok, got?, reason?, failed_tags?, undated? } } }
 *   GET  /api/new/feeds
 *        -> { feeds: [{ tag, kind, pinned, position, local_count, dated_count,
 *                       boundary }], default_count? }
 *   POST /api/new/feeds { tag, kind, action }
 *   GET  /api/categories
 *        -> { categories: [{ name, color }], members: { <cat>: string[] },
 *             cat_colors: { <cat>: hex }, cat_map: { <tag>: <cat> } }
 *   POST /api/new/download { source, file_url, page_url?, post_id?, post_date?,
 *                            tags } -> { task_id }
 *
 * ── THE TWO FACTS EVERY SCREEN HERE DEPENDS ON ─────────────────────────────
 * 1. A tag's boundary is its OWN. `boundary.source === 'library'` means
 *    «post_date is the newest post of this tag you already own», and that is the
 *    only thing a wall request is cut at. `'none'` means no downloaded file of
 *    that tag carries a post date, so the tag is NOT ASKED and contributes
 *    nothing — it is still returned, so the page can explain the silence instead
 *    of pretending the tag was never chosen.
 * 2. The order is post date across everything. The server merged already; this
 *    page never regroups by site (the owner's own example: «на данбору вышло 10,
 *    на р34 9 и 8, на яндере 6 — значит будет данбору, р34, р34, яндере»).
 */

/** Where a tag's cut-off came from. `'none'` = the tag contributes nothing. */
export interface WallBoundary {
  post_date: number | null
  source: 'library' | 'none'
}

/**
 * One selected tag, as the wall request reports it back.
 *
 * `kind` is the local category the tag belongs to (`artist` / `copyright` /
 * `character`, or anything else the server stores). It is used for colour and for
 * «why is this tag silent», never for filtering: the wall does not care which of
 * the three families a tag came from, and a tag the picker cannot classify is
 * still a legal selection.
 */
export interface WallTag {
  tag: string
  kind: string
  boundary: WallBoundary
}

/**
 * One post on the wall.
 *
 * `tags` is an ARRAY here even though the wire may send a string: the backend
 * joins a post's tags with a space (`artist_feed_posts._post`) while every other
 * endpoint in this project speaks CSV. `normaliseTags` in `wall-logic.ts` accepts
 * both, because reading only one of them silently empties every chip — which is
 * exactly what the previous revision did.
 */
export interface WallPost {
  id: string
  source: string
  /** Epoch SECONDS, or `null` when the source serves no date. Never `0`. */
  post_date: number | null
  thumb: string
  file_url: string
  /** The post on the source site. */
  page_url: string
  tags: string[]
  /** Already in the library — shown and marked, never hidden. */
  already_local: boolean
  /** `false` when the source published no date, whatever `post_date` holds. */
  date_known: boolean
  /**
   * Which of the SELECTED tags this post answered. A post that answers several
   * appears once, so this is the only record of why it is here.
   */
  matched_tags: string[]
}

/** Per-source outcome. `ok: false` carries the server's own reason, verbatim. */
export interface SourceStatus {
  ok: boolean
  /** Posts this site contributed to the page. */
  got?: number
  /** Server text. Rendered as text, never summarised. */
  reason?: string
  /** How many tag/source pairs failed while the site still answered. */
  failed_tags?: number
  /** Posts the site served with no date — they sort last, they are not dropped. */
  undated?: number
}

/** One page of the wall. `next_cursor === null` is the only "no more". */
export interface WallPage {
  tags: WallTag[]
  posts: WallPost[]
  next_cursor: string | null
  per_source: Record<string, SourceStatus>
}

/** One saved favourite row of `GET /api/new/feeds`. */
export interface SavedFeed {
  tag: string
  label: string
  kind: string
  pinned: boolean
  position: number
  local_count: number
  dated_count: number
  boundary: WallBoundary
}

export interface FeedsResponse {
  feeds: SavedFeed[]
  /** Server's suggested starting size. The strip is bounded by its own rule too. */
  default_count?: number
}

/**
 * One category of LOCAL tags — the picker's source.
 *
 * `members` are tag names in the exact form the category table stores them, which
 * is the same form the sources serve (`shaihu`, `fern_(sousou_no_frieren)`), so a
 * post's own tags can be matched against them without a normalisation pass.
 */
export interface CategoryGroup {
  name: string
  /** `tag_categories.color` (hex), or the shared fallback for that family. */
  colour: string
  members: string[]
}

export interface Categories {
  groups: CategoryGroup[]
  /** Lower-cased tag → category name. Built once; the tile chips read it per post. */
  byTag: Record<string, string>
}

/** One background download task, as `GET /api/content-mgmt/search/task/{id}` spells it. */
export interface TaskStatus {
  status: string
  message: string
  progress: number
  total: number
  result: Record<string, unknown> | null
}

/** A source that answered with a reason instead of posts. */
export interface SourceError {
  source: string
  error: string
}

/** Page-level state. `unavailable` is "the endpoint is not there", not "no posts". */
export type WallStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'
