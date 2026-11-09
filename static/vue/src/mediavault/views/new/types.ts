/**
 * Search v2 — the shapes the backend serves, and nothing else.
 *
 * ── WHAT CHANGED, AND WHY THE CONTRACT GREW ─────────────────────────────────
 * The page used to ask the reader to press "mark as seen" so the next visit
 * could cut at that point. It no longer does. The cut-off is derived from the
 * owner's own library: the server reads the newest local files carrying the tag,
 * takes the newest `files.post_date` among them, and asks the sites for what came
 * after it. That is a fact the client cannot compute, so the response carries it
 * as `watermark` — and `watermark.source` is the field that keeps the page
 * honest, because `'period'` means "no dated local file, so a window was used
 * instead" and the page must SAY that rather than print a date it did not use.
 *
 *   GET  /api/new/top-tags?limit=15   -> { tags: [{ tag, category, count }] }
 *   GET  /api/new/tags?q=&limit=20    -> { tags: [{ tag, category, count }] }
 *   GET  /api/new/posts?tag=&sources=&period=&ai=&page=&per_page=
 *        -> { posts: [...], total, page, per_page, pages,
 *             watermark: { source, post_date, post_id, from_source,
 *                          sampled, dated, downloaded_at },
 *             truncated, errors: [{ source, error }] }
 *
 * `POST /api/new/advance` is GONE with the button: there is nothing left for the
 * client to write, and a UI that could still move a watermark would be a second,
 * contradictory answer to "what is new".
 */

/** Window used ONLY when the library has no dated file for the tag. */
export type Period = 'day' | 'week' | 'month' | 'all'

/** AI-image axis. `exclude` is the default: an unfiltered feed is 90% generated on some tags. */
export type AiFilter = 'exclude' | 'include' | 'only'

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
  /** The post on the source site. */
  url: string
  preview_url: string
  file_url: string
  tags: string[]
  score: number
  /** Epoch SECONDS (the server normalises it), `0` when the source serves none. */
  created_at: number
  /** Intrinsic size, `0` when unknown — the wall then uses its neutral ratio. */
  width: number
  height: number
  is_ai: boolean
}

/** A source that answered with an error instead of posts. Never rendered as an empty list. */
export interface SourceError {
  source: string
  error: string
}

/**
 * Where the cut-off came from — the one field that decides the honesty of the
 * page's own sentence.
 *
 * `'library'` — `post_date` is the newest POST the owner already owns, read from
 *   `files.post_date`. `dated` says how many of the `sampled` local files could
 *   contribute (1 of 10 is a visibly thinner claim than 10 of 10).
 * `'period'`  — no local file for this tag carries a post date, so a plain
 *   window was used. `post_date` is `null` and the page says "за неделю".
 */
export interface Watermark {
  source: 'library' | 'period'
  /** Epoch SECONDS of the newest owned post, or `null`. Never a download time. */
  post_date: number | null
  /** The source's own post id for that file, when it is numeric-comparable. */
  post_id: string | null
  /** Which site that post came from — an id from another site is a different sequence. */
  from_source: string | null
  /** How many local files were examined (at most `WATERMARK_SAMPLE`). */
  sampled: number
  /** How many of them carried a post date. */
  dated: number
  /** Newest local file's mtime, ISO. A download time, labelled as such — it is NOT the post date. */
  downloaded_at: string | null
}

/** The whole `/api/new/posts` body. */
export interface PostsResponse {
  /** ONE page — at most `PER_PAGE` cards. */
  posts: NewPost[]
  /** Size of the whole feed, before this page was sliced off it. */
  total: number
  page: number
  per_page: number
  pages: number
  watermark: Watermark
  /** A budget — not the data — ended the walk: the site had more than was fetched. */
  truncated: boolean
  errors: SourceError[]
}

/** Everything `/api/new/posts` is asked with. */
export interface PostsQuery {
  tag: string
  sources: readonly string[]
  period: Period
  ai: AiFilter
  page: number
}

/** The segmented control order, in one place so the request and the buttons cannot disagree. */
export const PERIODS: readonly Period[] = ['day', 'week', 'month', 'all']
export const AI_FILTERS: readonly AiFilter[] = ['exclude', 'include', 'only']

/**
 * The two sites this page hunts on. The owner's spec names them, the contract's
 * own example is `sources=rule34,danbooru`, and no source picker was asked for —
 * so this is a constant, and the page states it in the header rather than
 * silently narrowing the search to two of the five known sites.
 */
export const SOURCES: readonly string[] = ['rule34', 'danbooru']

/** Cards per page — the owner's "ограничить на 50". The server clamps to the same number. */
export const PER_PAGE = 50

/** How many popular tags the strip shows (owner: "10–15", contract default `limit=15`). */
export const TOP_TAGS_LIMIT = 15
/** Typeahead page size, from the contract. */
export const TAG_SEARCH_LIMIT = 20

/** What the server reads for a watermark. Mirrors `search_v2.WATERMARK_SAMPLE`. */
export const WATERMARK_SAMPLE = 10
