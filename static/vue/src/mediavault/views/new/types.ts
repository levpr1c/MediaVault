/**
 * Search v2 — the shapes the backend serves, and nothing else.
 *
 * ── WHY THIS FILE IS SO LITERAL ─────────────────────────────────────────────
 * The endpoints are being written in parallel against a FIXED contract:
 *
 *   GET  /api/new/top-tags?limit=15  -> { tags: [{ tag, category, count }] }
 *   GET  /api/new/tags?q=&limit=20   -> { tags: [{ tag, category, count }] }
 *   GET  /api/new/posts              -> { posts: [{ source, id, url, preview_url,
 *                                                 file_url, tags, score,
 *                                                 created_at, is_ai }],
 *                                         since, truncated, errors: [{ source, error }] }
 *   POST /api/new/advance            <- { tag, source, last_id }
 *
 * There is no field here that the contract did not name. A card that wants to
 * show "dimensions" or "rating" would have to invent a field, and inventing one
 * is how a UI ends up rendering `undefined` on the day the endpoint lands — so
 * the card is built from exactly the nine fields above.
 *
 * `id` is typed `string | number` because the contract does not pin it: the
 * watermark body echoes it back as `last_id`, so the type must survive both a
 * numeric source id (r34) and a string one.
 */

/** Window the posts are drawn from. `since` mode ignores it. */
export type Period = 'day' | 'week' | 'month' | 'all'

/** AI-image axis. `exclude` is the default: an unfiltered feed is 90% generated on some tags. */
export type AiFilter = 'exclude' | 'include' | 'only'

/** `period` = everything in the window; `since` = only what is newer than the watermark. */
export type Mode = 'period' | 'since'

/** One row of `/api/new/top-tags` and `/api/new/tags`. */
export interface TagStat {
  tag: string
  /** `artist` | `copyright` | `character` | `general` | `meta` — the local category table's names. */
  category: string
  /** Local file count. The typeahead exists to show this next to the tag. */
  count: number
}

/** One row of `/api/new/posts`. */
export interface NewPost {
  source: string
  id: string | number
  /** The post on the source site — what a card click opens. */
  url: string
  preview_url: string
  file_url: string
  tags: string[]
  score: number
  created_at: string
  is_ai: boolean
}

/** A source that answered with an error instead of posts. Never rendered as an empty list. */
export interface SourceError {
  source: string
  error: string
}

/** The whole `/api/new/posts` body. */
export interface PostsResponse {
  posts: NewPost[]
  /** The watermark the server applied in `since` mode, echoed back for display. */
  since: string | null
  /** The source had more than it returned. */
  truncated: boolean
  errors: SourceError[]
}

/** What `/api/new/advance` accepts. One call per source. */
export interface AdvanceBody {
  tag: string
  source: string
  last_id: string | number
}

/** Everything `/api/new/posts` is asked with. */
export interface PostsQuery {
  tag: string
  sources: readonly string[]
  period: Period
  ai: AiFilter
  mode: Mode
}

/** The segmented control order, in one place so the request and the buttons cannot disagree. */
export const PERIODS: readonly Period[] = ['day', 'week', 'month', 'all']
export const AI_FILTERS: readonly AiFilter[] = ['exclude', 'include', 'only']
export const MODES: readonly Mode[] = ['period', 'since']

/**
 * The two sites this page hunts on. The owner's spec names them, the contract's
 * own example is `sources=rule34,danbooru`, and no source picker was asked for —
 * so this is a constant, and the page states it in the header rather than
 * silently narrowing the search to two of the five known sites.
 */
export const SOURCES: readonly string[] = ['rule34', 'danbooru']

/** How many popular tags the strip shows (owner: "10–15", contract default `limit=15`). */
export const TOP_TAGS_LIMIT = 15
/** Typeahead page size, from the contract. */
export const TAG_SEARCH_LIMIT = 20
