/**
 * Artist feeds — the page's whole state, in one composable.
 *
 * ── THE MODEL, IN ONE SENTENCE ──────────────────────────────────────────────
 * ONE list of feeds and ONE list of sources produce, per feed, ONE `FeedPage`
 * (posts + boundary + per-source outcomes + `next_cursor`), held in a per-tag slot
 * that the card renders verbatim. There is no client-side filtering, no second copy
 * of the posts, and no page number: the cursor is the paginator.
 *
 * ── WHY EACH CARD HAS ITS OWN SLOT ──────────────────────────────────────────
 * A page of ten feeds is ten independent questions, each of which fans out to up to
 * ten sites. Holding them as one `posts` array would make every card's state
 * ambiguous the moment two of them are in flight — the old defect where the grid
 * under card A shows card B's answer. So the unit of state is the TAG, and a card
 * can be loading, ready, empty, unavailable or broken while its neighbours are
 * anything else.
 *
 * ── WHY `status` IS A UNION AND NOT A `loading` BOOLEAN ─────────────────────
 * Four screens must not collapse into a blank strip: "still loading", "loaded and
 * genuinely nothing new", "this artist has no dated local file" and "the endpoint
 * does not exist yet" are four different sentences. `'unavailable'` is the one the
 * brief is emphatic about — the feed endpoints are being built on another lane, so
 * a 404 is a state to SAY, not an error to retry forever.
 *
 * ── WHY THERE IS A SEQUENCE NUMBER PER TAG ─────────────────────────────────
 * A reader can press refresh on three cards in 200ms, or press a source pill while
 * a dozen requests are in flight. Every request carries the tag's own token; a
 * response whose token is no longer current is DROPPED, not applied. Without it the
 * loser of the race overwrites the winner, and the card shows the answer to a
 * question the page no longer asks (the pre-pill source set).
 *
 * ── WHY THE CACHE IS MODULE-LEVEL ──────────────────────────────────────────
 * «кэш, чтобы не фетчить заново» is a promise about RETURNING to the page, and this
 * page is a route: the composable is created again on every visit, so an
 * instance-level cache would be dropped exactly when it is needed. The cache lives
 * beside this file (`pageCache`), keyed by tag + source set (`feed-logic.cacheKey`),
 * expires after `FEED_CACHE_TTL_MS`, and is never persisted — a reload is a fresh
 * question, which is the point of a page called "what's new".
 *
 * ── WHAT IS DELIBERATELY *NOT* HERE ────────────────────────────────────────
 * No polling, no URL/address-bar state (the project bans it), no cross-page
 * prefetch, and no persistence except the source pill row.
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue'

import { createNewFeedsApi, FeedEndpointMissing, type FeedAction, type NewFeedsApi } from './api'
import { FEED_SOURCE_IDS } from './feed-sources'
import {
  cacheKey,
  isFresh,
  mergePages,
  orderFeeds,
  readStoredSources,
  toggleSource as toggleSourceIn,
  writeStoredSources,
} from './feed-logic'
import type { Feed, FeedPage, FeedStatus, FeedsResponse, TagStat } from './types'

/** One card's slot. `at` is the stamp the cache TTL is measured from. */
export interface FeedRuntime {
  status: FeedStatus
  page: FeedPage | null
  error: string | null
  at: number
  /** A cursor request is in flight — the "more" button says so instead of moving. */
  loadingMore: boolean
}

const IDLE: FeedRuntime = { status: 'idle', page: null, error: null, at: 0, loadingMore: false }

/** The page-level slots: the LIST can be unavailable/broken while no card has been asked yet. */
export type FeedsStatus = 'loading' | 'ready' | 'unavailable' | 'error'

/**
 * Survives the route change that destroys the composable, dies with the tab.
 * Exported mutators exist for tests: a suite must be able to start clean.
 */
const pageCache = new Map<string, { page: FeedPage; at: number }>()

/** Drop every cached page. Exported for tests and for the explicit "refresh all" path. */
export function clearFeedCache(): void {
  pageCache.clear()
}

export interface UseFeeds {
  // ── inputs
  sources: Ref<string[]>
  /** Joined, sorted source set: a stable dependency for the cards' reload watcher. */
  sourcesKey: ComputedRef<string>
  // ── the list
  feeds: Ref<Feed[]>
  feedsStatus: Ref<FeedsStatus>
  feedsError: Ref<string | null>
  /** `default_count` from the server — "5 самых частых". Absent is not an error. */
  defaultCount: Ref<number>
  // ── one card
  runtimeFor: (tag: string) => FeedRuntime
  /** The feed row a card was opened from, so the full view keeps its boundary/counts. */
  feedFor: (tag: string) => Feed | null
  // ── actions
  loadFeeds: () => Promise<void>
  ensureFeed: (tag: string) => Promise<void>
  refreshFeed: (tag: string) => Promise<void>
  loadMore: (tag: string) => Promise<void>
  /** Returns true when the rows changed; false when the write failed. */
  addArtist: (tag: string) => Promise<boolean>
  removeArtist: (tag: string) => Promise<boolean>
  searchArtistTags: (query: string) => Promise<TagStat[]>
  toggleSource: (id: string) => void
  /**
   * Abort every in-flight feed request. `FeedsView` calls it in `onBeforeUnmount`:
   * one feed is ~12 s across five sources, and the cards below the fold keep
   * loading as the reader scrolls, so without this the server keeps answering long
   * after the reader has left (measured: ~60 requests over two minutes).
   */
  dispose: () => void
  /** True while a mutation (add/remove) is in flight; the picker's button reads it. */
  mutating: Ref<boolean>
}

export function useFeeds(api: NewFeedsApi = createNewFeedsApi()): UseFeeds {
  const sources = ref<string[]>(readStoredSources(FEED_SOURCE_IDS))
  const feeds = ref<Feed[]>([])
  const feedsStatus = ref<FeedsStatus>('loading')
  const feedsError = ref<string | null>(null)
  const defaultCount = ref(0)
  const runtimes = ref<Record<string, FeedRuntime>>({})
  const mutating = ref(false)

  let feedsToken = 0
  const tokens = new Map<string, number>()

  /**
   * One abort handle per in-flight feed request, plus a hard cap on how many run
   * at once.
   *
   * Both exist because of ONE measured report: the owner scrolled the list, left
   * for `/mediavault/gallery`, and the server kept answering `GET /api/new/feed/…`
   * for another two minutes — ~60 requests, each ~12 s (five sources apiece),
   * roughly six of them overlapping. A 12-second request is not something a
   * `disconnect()`ed `IntersectionObserver` can stop: the fetch was already in
   * flight and nothing owned it. So every request now has an owner, and leaving
   * the page aborts the lot instead of letting the queue drain into a page nobody
   * is looking at.
   */
  const inflight = new Map<string, AbortController>()
  const MAX_PARALLEL = 3
  let running = 0
  const waiting: Array<() => void> = []
  let disposed = false

  async function acquireSlot(): Promise<void> {
    if (running < MAX_PARALLEL) {
      running += 1
      return
    }
    await new Promise<void>((resolve) => waiting.push(resolve))
    running += 1
  }

  function releaseSlot(): void {
    running = Math.max(0, running - 1)
    const next = waiting.shift()
    if (next) next()
  }

  /** Abort every in-flight feed request and refuse new ones. Called on unmount. */
  function dispose(): void {
    disposed = true
    for (const controller of inflight.values()) controller.abort()
    inflight.clear()
    waiting.splice(0)
  }

  const sourcesKey = computed<string>(() => [...sources.value].sort().join(','))

  function runtimeFor(tag: string): FeedRuntime {
    return runtimes.value[tag] ?? IDLE
  }

  function feedFor(tag: string): Feed | null {
    return feeds.value.find((feed) => feed.tag === tag) ?? null
  }

  function putRuntime(tag: string, next: FeedRuntime): void {
    runtimes.value = { ...runtimes.value, [tag]: next }
  }

  function nextToken(tag: string): number {
    const token = (tokens.get(tag) ?? 0) + 1
    tokens.set(tag, token)
    return token
  }

  function currentToken(tag: string): number {
    return tokens.get(tag) ?? 0
  }

  async function loadFeeds(): Promise<void> {
    const token = (feedsToken += 1)
    feedsStatus.value = 'loading'
    feedsError.value = null
    try {
      const body: FeedsResponse = await api.feeds()
      if (token !== feedsToken) return
      feeds.value = orderFeeds(body.feeds)
      defaultCount.value = body.default_count ?? 0
      feedsStatus.value = 'ready'
    } catch (error) {
      if (token !== feedsToken) return
      feeds.value = []
      if (error instanceof FeedEndpointMissing) {
        // Not a failure: the server simply does not serve feeds yet.
        feedsStatus.value = 'unavailable'
        feedsError.value = null
        return
      }
      feedsStatus.value = 'error'
      feedsError.value = errorText(error)
    }
  }

  /**
   * Fill one card, from the cache when it is still fresh.
   *
   * The cache is consulted BEFORE the status check that would say "loading", so a
   * re-entering page paints from memory instead of flashing a skeleton over data it
   * already has.
   */
  async function ensureFeed(tag: string): Promise<void> {
    if (disposed) return
    const runtime = runtimeFor(tag)
    if (runtime.status === 'loading' || runtime.loadingMore) return
    const key = cacheKey(tag, sources.value)
    const cached = pageCache.get(key)
    if (cached !== undefined && isFresh(cached.at, Date.now())) {
      if (runtime.status === 'ready' && runtime.at === cached.at) return
      putRuntime(tag, { status: 'ready', page: cached.page, error: null, at: cached.at, loadingMore: false })
      return
    }
    if (runtime.status === 'ready' && isFresh(runtime.at, Date.now())) return
    await fetchFeed(tag, null)
  }

  /** One request. `cursor === null` is the first page of a feed. */
  async function fetchFeed(tag: string, cursor: string | null): Promise<void> {
    const token = nextToken(tag)
    const previous = runtimeFor(tag)
    const more = cursor !== null
    putRuntime(tag, {
      status: more ? previous.status : 'loading',
      // The first page clears the old posts immediately: leaving them under a new
      // source set is the one state where the screen asserts something false.
      page: more ? previous.page : null,
      error: null,
      at: previous.at,
      loadingMore: more,
    })

    await acquireSlot()
    const controller = new AbortController()
    // One owner per tag: a second request for the same feed supersedes the first
    // instead of racing it, which is what the token guard only fixed AFTER the
    // bytes had arrived.
    inflight.get(tag)?.abort()
    inflight.set(tag, controller)
    try {
      const page = await api.feed({ tag, sources: sources.value, cursor }, controller.signal)
      // A stale answer is dropped, not applied: the source row may have moved on.
      if (token !== currentToken(tag)) return
      const merged = more ? mergePages(runtimeFor(tag).page, page) : page
      const at = Date.now()
      putRuntime(tag, { status: 'ready', page: merged, error: null, at, loadingMore: false })
      // Only a FIRST page is cacheable: a cached half-feed would make "more" resume
      // from a cursor the reader has already spent.
      if (!more) pageCache.set(cacheKey(tag, sources.value), { page, at })
    } catch (error) {
      // An abort is not a failure: the reader left, or a newer request for this
      // feed replaced this one. Painting an error here would blame the server for
      // a decision the client made.
      if (controller.signal.aborted || isAbortError(error)) return
      if (token !== currentToken(tag)) return
      if (error instanceof FeedEndpointMissing) {
        putRuntime(tag, { status: 'unavailable', page: null, error: null, at: 0, loadingMore: false })
        return
      }
      putRuntime(tag, {
        status: 'error',
        page: more ? runtimeFor(tag).page : null,
        error: errorText(error),
        at: previous.at,
        loadingMore: false,
      })
    } finally {
      if (inflight.get(tag) === controller) inflight.delete(tag)
      releaseSlot()
    }
  }

  /** An explicit refresh is "ask again", so the cache entry is dropped first. */
  async function refreshFeed(tag: string): Promise<void> {
    pageCache.delete(cacheKey(tag, sources.value))
    await fetchFeed(tag, null)
  }

  async function loadMore(tag: string): Promise<void> {
    const runtime = runtimeFor(tag)
    if (runtime.status !== 'ready' || runtime.loadingMore) return
    const cursor = runtime.page?.next_cursor ?? null
    if (cursor === null) return
    await fetchFeed(tag, cursor)
  }

  async function mutate(tag: string, action: FeedAction): Promise<boolean> {
    const chosen = tag.trim().toLowerCase()
    if (chosen === '' || mutating.value) return false
    mutating.value = true
    try {
      await api.mutate(chosen, action)
      // The list is the server's: re-ask instead of splicing, so `pinned` and
      // `position` come back as the backend actually stored them.
      pageCache.delete(cacheKey(chosen, sources.value))
      await loadFeeds()
      if (action === 'add') putRuntime(chosen, IDLE)
      return true
    } catch {
      return false
    } finally {
      mutating.value = false
    }
  }

  async function addArtist(tag: string): Promise<boolean> {
    return mutate(tag, 'add')
  }

  async function removeArtist(tag: string): Promise<boolean> {
    return mutate(tag, 'remove')
  }

  /**
   * The picker's typeahead: `/api/new/tags`, narrowed to ARTISTS when the server
   * can tell us the category.
   *
   * `category === 'artist'` is the same rule the backend's feed assembly uses
   * (`services/artist_feeds.ARTIST_CATEGORY`), so the picker cannot offer a tag
   * that would not behave like one. When NO row carries a category at all — an
   * older server, a stripped response — the filter is skipped rather than emptying
   * the menu: a typeahead that silently matches nothing is worse than one that
   * offers a general tag.
   */
  async function searchArtistTags(query: string): Promise<TagStat[]> {
    const rows = await api.searchTags(query)
    const named = rows.filter((row) => typeof row.category === 'string' && row.category.trim() !== '')
    if (named.length === 0) return rows
    return named.filter((row) => row.category.trim().toLowerCase() === 'artist')
  }

  function toggleSource(id: string): void {
    const next = toggleSourceIn(sources.value, id)
    if (next.length === sources.value.length && next.every((entry, index) => entry === sources.value[index])) {
      return
    }
    sources.value = next
    writeStoredSources(next)
    // The pill row applies to EVERY feed, so every slot describes a question that
    // no longer exists. Reset rather than refetch: the cards re-ask when their
    // `sourcesKey` watcher fires, so only the cards on screen pay for the change.
    runtimes.value = {}
    tokens.clear()
  }

  return {
    sources,
    sourcesKey,
    feeds,
    feedsStatus,
    feedsError,
    defaultCount,
    runtimeFor,
    feedFor,
    loadFeeds,
    ensureFeed,
    refreshFeed,
    loadMore,
    addArtist,
    removeArtist,
    searchArtistTags,
    toggleSource,
    mutating,
    dispose,
  }
}

/** `AbortController.abort()` surfaces as a DOMException in every browser we ship to. */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
