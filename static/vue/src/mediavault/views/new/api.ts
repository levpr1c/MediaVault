/**
 * Search v2 — the only place that knows the endpoint paths.
 *
 * ── THE SEAM, AND WHY THERE IS NO MOCK MODULE IN `src/` ─────────────────────
 * Everything above this file talks to the `NewSearchApi` INTERFACE. The real
 * implementation is `createNewSearchApi()`, and it is the only thing that calls
 * `fetch`. Tests never import a mock: they stub `globalThis.fetch` and assert on
 * the URL and body, which is the same boundary the screenshots mock at
 * (Playwright route interception). So production code carries **no** mock flag,
 * no `import.meta.env` branch and no injected-fixtures path — a mock that ships
 * is a mock that can lie in production.
 *
 * The one thing the interface buys beyond testability: the state composable
 * (`use-new-search.ts`) can be given any implementation, which is how the
 * debounce/watermark logic is exercised without a DOM or a network.
 */

import { mutateJson, requestJson } from '../../../shared/api'
import type {
  AdvanceBody,
  NewPost,
  PostsQuery,
  PostsResponse,
  SourceError,
  TagStat,
} from './types'
import { TAG_SEARCH_LIMIT, TOP_TAGS_LIMIT } from './types'

/** The four calls this page makes. One method per endpoint, nothing speculative. */
export interface NewSearchApi {
  topTags(limit?: number): Promise<TagStat[]>
  searchTags(query: string, limit?: number): Promise<TagStat[]>
  posts(query: PostsQuery): Promise<PostsResponse>
  advance(body: AdvanceBody): Promise<void>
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
 */
export function postsUrl(query: PostsQuery): string {
  const params = new URLSearchParams({
    tag: query.tag,
    sources: query.sources.join(','),
    period: query.period,
    ai: query.ai,
    mode: query.mode,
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

/**
 * Normalise the posts body once, here, so no view has to ask whether
 * `errors` might be `undefined`. The endpoint always sends all four keys; a
 * proxy that eats a body would not, and an unguarded `data.posts.length` in a
 * template is a blank page rather than a notice.
 */
function asPostsResponse(body: unknown): PostsResponse {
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
    since: typeof raw.since === 'string' ? raw.since : null,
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
      return asPostsResponse(await requestJson<unknown>(postsUrl(query)))
    },
    async advance(body: AdvanceBody) {
      // `mutateJson`, not `postJson`: the contract does not promise a JSON body
      // back, and parsing one that is not there would fail a write that succeeded.
      await mutateJson('/api/new/advance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
  }
}
