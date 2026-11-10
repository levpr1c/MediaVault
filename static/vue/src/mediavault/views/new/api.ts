/**
 * Artist feeds — the only place that knows the endpoint paths.
 *
 * ── THE SEAM, AND WHY THERE IS NO MOCK MODULE IN `src/` ─────────────────────
 * Everything above this file talks to the `NewFeedsApi` INTERFACE. The real
 * implementation is `createNewFeedsApi()`, and it is the only thing that calls
 * `fetch`. Tests never import a mock: they stub `globalThis.fetch` and assert on
 * the URL — the same boundary the screenshots mock at (Playwright route
 * interception). So production code carries no mock flag and no
 * `import.meta.env` branch.
 *
 * ── THE ENDPOINT MAY NOT EXIST YET, AND THAT IS A NORMAL ANSWER ─────────────
 * `/api/new/feeds` and `/api/new/feed/{tag}` are being built on another lane.
 * A 404 therefore means "the server does not have this yet", which is a STATE the
 * page must render as one plain sentence — not an error, not a spinner that never
 * stops, and not something a `catch` can paper over. It is thrown as its own class
 * (`FeedEndpointMissing`) so the caller can tell it apart from a 500 or a dead
 * network, and nothing else in the stack has to sniff a status code.
 *
 * ── WHY THE BODIES ARE NORMALISED HERE ─────────────────────────────────────
 * A proxy that eats a body, a hand-rolled response, or an older server will not
 * send every key the contract lists, and an unguarded `data.posts.length` in a
 * template is a blank page rather than a notice. Every field is read through a
 * type guard, `per_source` is filtered to well-formed entries, and `next_cursor`
 * is only ever a string or `null` — the one value the paginator trusts.
 */

import { postJson, requestJson, ApiError } from '../../../shared/api'
import type {
  Feed,
  FeedBoundary,
  FeedPage,
  FeedsResponse,
  FeedPost,
  SourceStatus,
  TagStat,
} from './types'
import { TAG_SEARCH_LIMIT } from './types'
import { FEED_PAGE_LIMIT } from './feed-logic'

/** The three (plus one) calls this page makes. One method per endpoint, nothing speculative. */
export interface NewFeedsApi {
  feeds(): Promise<FeedsResponse>
  feed(query: FeedQuery, signal?: AbortSignal): Promise<FeedPage>
  searchTags(query: string, limit?: number): Promise<TagStat[]>
  mutate(tag: string, action: FeedAction): Promise<void>
}

/** `add` / `remove` are the only mutations the page has; reordering is not asked for. */
export type FeedAction = 'add' | 'remove'

export interface FeedQuery {
  tag: string
  sources: readonly string[]
  limit?: number
  cursor?: string | null
}

/**
 * The endpoint is not there. Distinct from every other failure on purpose: it is
 * the one the page renders as "not available yet" instead of "something broke".
 */
export class FeedEndpointMissing extends Error {
  constructor(message = 'feed_endpoint_missing') {
    super(message)
    this.name = 'FeedEndpointMissing'
  }
}

/** A 404 becomes `FeedEndpointMissing`; every other non-2xx stays an `ApiError`. */
function rethrowMissing(error: unknown): never {
  if (error instanceof ApiError && error.status === 404) throw new FeedEndpointMissing()
  throw error
}

/** `/api/new/feeds` — the list of artist feeds. */
export function feedsUrl(): string {
  return '/api/new/feeds'
}

/**
 * `/api/new/feed/{tag}` — one artist's posts.
 *
 * `limit` is always explicit: the number the strip draws and the number the server
 * slices by must be the same number, or a "more" button appears over a page that
 * had nothing more in it. `cursor` is omitted while it is `null` — an empty
 * parameter is not the same request as an absent one.
 */
export function feedUrl(query: FeedQuery): string {
  const params = new URLSearchParams({ limit: String(query.limit ?? FEED_PAGE_LIMIT) })
  if (query.sources.length > 0) params.set('sources', query.sources.join(','))
  if (typeof query.cursor === 'string' && query.cursor !== '') params.set('cursor', query.cursor)
  return `/api/new/feed/${encodeURIComponent(query.tag)}?${params.toString()}`
}

/** `/api/new/tags?q=` — the artist picker's typeahead. */
export function tagsSearchUrl(query: string, limit: number = TAG_SEARCH_LIMIT): string {
  const params = new URLSearchParams({ q: query, limit: String(limit) })
  return `/api/new/tags?${params.toString()}`
}

/** A boundary is `{post_date, source}` or nothing; an absent one reads as "by source", never as a date. */
function asBoundary(raw: unknown): FeedBoundary {
  const value = (raw ?? {}) as Partial<FeedBoundary>
  const date = typeof value.post_date === 'number' && value.post_date > 0 ? value.post_date : null
  return { post_date: date, source: value.source === 'library' && date !== null ? 'library' : 'none' }
}

function asFeed(raw: unknown): Feed | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Partial<Feed>
  const tag = typeof value.tag === 'string' ? value.tag.trim() : ''
  if (tag === '') return null
  return {
    tag,
    // A server that sends no label is not a reason to print the raw tag twice.
    label: typeof value.label === 'string' && value.label.trim() !== '' ? value.label : tag,
    pinned: value.pinned === true,
    position: typeof value.position === 'number' && Number.isFinite(value.position) ? value.position : 0,
    local_count: typeof value.local_count === 'number' ? value.local_count : 0,
    dated_count: typeof value.dated_count === 'number' ? value.dated_count : 0,
    boundary: asBoundary(value.boundary),
  }
}

function asFeeds(body: unknown): FeedsResponse {
  const raw = (body ?? {}) as Partial<FeedsResponse>
  const feeds = Array.isArray(raw.feeds)
    ? raw.feeds.map(asFeed).filter((feed): feed is Feed => feed !== null)
    : []
  return {
    feeds,
    default_count: typeof raw.default_count === 'number' ? raw.default_count : undefined,
  }
}

function asTags(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function asPost(raw: unknown): FeedPost | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Partial<FeedPost>
  const id = typeof value.id === 'string' || typeof value.id === 'number' ? value.id : null
  const source = typeof value.source === 'string' ? value.source.trim() : ''
  if (id === null || source === '') return null
  const date = typeof value.post_date === 'number' && value.post_date > 0 ? value.post_date : null
  return {
    id,
    source,
    post_date: date,
    thumb: typeof value.thumb === 'string' ? value.thumb : '',
    file_url: typeof value.file_url === 'string' ? value.file_url : '',
    page_url: typeof value.page_url === 'string' ? value.page_url : '',
    tags: asTags(value.tags),
    already_local: value.already_local === true,
    // A date the server did not confirm is not shown, even if a number slipped in.
    date_known: value.date_known === true && date !== null,
  }
}

function asPerSource(raw: unknown): Record<string, SourceStatus> {
  if (typeof raw !== 'object' || raw === null) return {}
  const out: Record<string, SourceStatus> = {}
  for (const [source, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) continue
    const status = value as Partial<SourceStatus>
    out[source] = {
      ok: status.ok === true,
      reason: typeof status.reason === 'string' ? status.reason : undefined,
    }
  }
  return out
}

/**
 * The page body, normalised once, so no view has to ask whether `posts` might be
 * `undefined`. `next_cursor` is the only pagination fact: a missing one means the
 * feed is exhausted, and the "more" button is absent rather than disabled forever.
 */
function asFeedPage(body: unknown, tag: string): FeedPage {
  const raw = (body ?? {}) as Partial<FeedPage>
  const posts = Array.isArray(raw.posts)
    ? raw.posts.map(asPost).filter((post): post is FeedPost => post !== null)
    : []
  return {
    tag: typeof raw.tag === 'string' && raw.tag !== '' ? raw.tag : tag,
    boundary: asBoundary(raw.boundary),
    posts,
    next_cursor: typeof raw.next_cursor === 'string' && raw.next_cursor !== '' ? raw.next_cursor : null,
    per_source: asPerSource(raw.per_source),
  }
}

interface TagsEnvelope {
  tags?: TagStat[]
}

/** The live implementation. Nothing else in this directory may call `fetch` directly. */
export function createNewFeedsApi(): NewFeedsApi {
  return {
    async feeds() {
      try {
        return asFeeds(await requestJson<unknown>(feedsUrl()))
      } catch (error) {
        rethrowMissing(error)
      }
    },
    async feed(query, signal) {
      try {
        // The signal is the page's, not the API's: leaving the view aborts every
        // feed request instead of letting a 12-second queue drain into a page
        // nobody is looking at (measured: ~60 requests kept arriving after the
        // reader had already navigated to the gallery).
        const init = signal ? { signal } : undefined
        return asFeedPage(await requestJson<unknown>(feedUrl(query), init), query.tag)
      } catch (error) {
        rethrowMissing(error)
      }
    },
    async searchTags(query, limit = TAG_SEARCH_LIMIT) {
      const body = await requestJson<TagsEnvelope>(tagsSearchUrl(query, limit))
      return Array.isArray(body?.tags) ? body.tags : []
    },
    async mutate(tag, action) {
      // The CSRF header comes from `shared/api`'s `withCsrf` — a hand-rolled
      // `fetch` here would 403 with `csrf_failed`.
      await postJson<unknown>(feedsUrl(), { tag, action })
    },
  }
}
