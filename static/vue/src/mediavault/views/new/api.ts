/**
 * Search v2 — the only place that knows the endpoint paths.
 *
 * ── THE SEAM, AND WHY THERE IS NO MOCK MODULE IN `src/` ─────────────────────
 * Everything above this file talks to the `NewSearchApi` INTERFACE. The real
 * implementation is `createNewSearchApi()`, and it is the only thing that calls
 * `fetch`. Tests never import a mock: they stub `globalThis.fetch` and assert on
 * the URL, which is the same boundary the screenshots mock at (Playwright route
 * interception). So production code carries **no** mock flag, no
 * `import.meta.env` branch and no injected-fixtures path.
 *
 * There is no `advance()` any more: the watermark is derived on the server from
 * `files.post_date`, so this module is read-only.
 */

import { requestJson } from '../../../shared/api'
import type { NewPost, PostsQuery, PostsResponse, SourceError, TagStat, Watermark } from './types'
import { PER_PAGE, TAG_SEARCH_LIMIT, TOP_TAGS_LIMIT } from './types'

/** The three calls this page makes. One method per endpoint, nothing speculative. */
export interface NewSearchApi {
  topTags(limit?: number): Promise<TagStat[]>
  searchTags(query: string, limit?: number): Promise<TagStat[]>
  posts(query: PostsQuery): Promise<PostsResponse>
}

/** Envelopes are `{ tags }` / `{ posts, … }`; a body missing a key must not crash a render. */
interface TagsEnvelope {
  tags?: TagStat[]
}

function asTags(body: TagsEnvelope | null | undefined): TagStat[] {
  return Array.isArray(body?.tags) ? body.tags : []
}

/**
 * `/api/new/posts` — every parameter the contract names, spelled out.
 *
 * `sources` is comma-joined, exactly as the contract's example shows. The
 * ordering is the caller's (`SOURCES`), never re-sorted here: an id list that
 * shuffles between requests makes a request log unreadable.
 *
 * `per_page` is sent explicitly rather than left to the server default, so the
 * number the paginator draws and the number the server slices by are the same
 * number and cannot drift apart.
 */
export function postsUrl(query: PostsQuery): string {
  const params = new URLSearchParams({
    tag: query.tag,
    sources: query.sources.join(','),
    period: query.period,
    ai: query.ai,
    page: String(query.page),
    per_page: String(PER_PAGE),
  })
  return `/api/new/posts?${params.toString()}`
}

export function tagsSearchUrl(query: string, limit: number = TAG_SEARCH_LIMIT): string {
  const params = new URLSearchParams({ q: query, limit: String(limit) })
  return `/api/new/tags?${params.toString()}`
}

export function topTagsUrl(limit: number = TOP_TAGS_LIMIT): string {
  return `/api/new/top-tags?${new URLSearchParams({ limit: String(limit) }).toString()}`
}

/** An absent watermark must read as "a window was used", never as "no cut-off". */
function asWatermark(raw: unknown): Watermark {
  const value = (raw ?? {}) as Partial<Watermark>
  const source = value.source === 'library' ? 'library' : 'period'
  return {
    source,
    post_date: typeof value.post_date === 'number' && value.post_date > 0 ? value.post_date : null,
    post_id: typeof value.post_id === 'string' && value.post_id !== '' ? value.post_id : null,
    from_source: typeof value.from_source === 'string' ? value.from_source : null,
    sampled: typeof value.sampled === 'number' ? value.sampled : 0,
    dated: typeof value.dated === 'number' ? value.dated : 0,
    downloaded_at: typeof value.downloaded_at === 'string' ? value.downloaded_at : null,
  }
}

/**
 * Normalise the posts body once, here, so no view has to ask whether `errors`
 * might be `undefined`. The endpoint always sends all keys; a proxy that eats a
 * body would not, and an unguarded `data.posts.length` in a template is a blank
 * page rather than a notice.
 */
function asPostsResponse(body: unknown, requestedPage: number): PostsResponse {
  const raw = (body ?? {}) as Partial<PostsResponse>
  const posts: NewPost[] = Array.isArray(raw.posts) ? raw.posts : []
  const errors: SourceError[] = Array.isArray(raw.errors)
    ? raw.errors.filter(
        (entry): entry is SourceError =>
          typeof entry === 'object' && entry !== null && typeof (entry as SourceError).source === 'string',
      )
    : []
  return {
    posts,
    total: typeof raw.total === 'number' ? raw.total : posts.length,
    page: typeof raw.page === 'number' ? raw.page : requestedPage,
    per_page: typeof raw.per_page === 'number' ? raw.per_page : PER_PAGE,
    pages: typeof raw.pages === 'number' ? raw.pages : posts.length > 0 ? 1 : 0,
    watermark: asWatermark(raw.watermark),
    truncated: raw.truncated === true,
    errors,
  }
}

/** The live implementation. Nothing else in this directory may call `fetch` directly. */
export function createNewSearchApi(): NewSearchApi {
  return {
    async topTags(limit = TOP_TAGS_LIMIT) {
      return asTags(await requestJson<TagsEnvelope>(topTagsUrl(limit)))
    },
    async searchTags(query, limit = TAG_SEARCH_LIMIT) {
      return asTags(await requestJson<TagsEnvelope>(tagsSearchUrl(query, limit)))
    },
    async posts(query: PostsQuery) {
      const body = await requestJson<unknown>(postsUrl(query))
      // The page the SERVER answered is the page the paginator must show: a
      // clamped request (page 99 of a 3-page feed) answers page 3, and a
      // client-side assumption of 99 would render an empty wall.
      return asPostsResponse(body, query.page)
    },
  }
}
