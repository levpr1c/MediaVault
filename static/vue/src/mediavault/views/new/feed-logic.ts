/**
 * The feed page's rules, pure and testable without a DOM.
 *
 * ── WHAT LIVES HERE, AND WHY IT IS NOT IN THE COMPOSABLE ────────────────────
 * Six decisions the page makes that have nothing to do with Vue: what a cache
 * entry is keyed on and when it expires; which order the cards go in; what
 * happens when the last source pill is un-pressed; how a `per_source` map turns
 * back into notice lines; and how a second cursor page merges into the first. Each
 * one is a rule a reader could disagree with, so each one is a pure function with
 * a suite behind it (`__tests__/NewFeedsLogic.test.ts`).
 *
 * ── THE CACHE IS A PROMISE ABOUT TRAFFIC ────────────────────────────────────
 * Every card costs up to one request per source to fill. The owner's «кэш, чтобы
 * не фетчить заново» means: coming back to this page inside `FEED_CACHE_TTL_MS`
 * must not re-ask. Four minutes, not an hour — this page exists to show what is
 * new, so a stale answer is the one failure that defeats it. The cache lives in
 * module scope (`use-feeds.ts`), so it survives a route change but not a reload,
 * and there is no `localStorage`: a reload is a fresh question.
 */

import type { Feed, FeedPage, FeedPost, SourceError, SourceStatus } from './types'

/** How long a fetched page may answer before it has to be asked again. */
export const FEED_CACHE_TTL_MS = 4 * 60 * 1000

/** The first N cards load without being scrolled to; the rest wait for the observer. */
export const EAGER_FEED_CARDS = 5

/**
 * How many cards the list shows before «показать все».
 *
 * The server's `default_count` names the same number («5 самых частых»), and this is
 * the fallback for a response that does not send it. Five is also the eager count, so
 * the head of the list is fully drawn without a single scroll.
 */
export const HEAD_FEEDS = 5

/** Posts asked for per request. Enough for a 5–8 thumb strip plus the overlay's first screen. */
export const FEED_PAGE_LIMIT = 24

/** The strip shows at most this many thumbs, whatever the response carried. */
export const STRIP_LIMIT = 8

/** One `localStorage` key for the pill row — the only thing this page persists. */
export const SOURCE_STORAGE_KEY = 'mediavault_feed_sources'

/**
 * The sources the row starts on: the two the owner's own example names
 * («на данбору вышло 10, на р34 9 и 8»), in the order the canonical list puts
 * them. Every other site is one press away; starting on all ten would fan every
 * feed out to sites that have no support for it and fill the cards with reasons.
 */
export const DEFAULT_SOURCE_IDS: readonly string[] = ['rule34', 'danbooru']

/**
 * Cache identity: the tag PLUS the source set.
 *
 * The source list applies to every feed, so switching it invalidates every entry
 * — and it must, because the same tag asked of `rule34` and of `rule34,yandere`
 * are different answers. Sorted, so a row re-ordered by a future toggle does not
 * silently miss its own cache.
 */
export function cacheKey(tag: string, sources: readonly string[]): string {
  return `${tag.trim().toLowerCase()}|${[...sources].sort().join(',')}`
}

/** Is a cache entry stamped `at` still allowed to answer at `now`? */
export function isFresh(at: number, now: number): boolean {
  if (!Number.isFinite(at) || !Number.isFinite(now)) return false
  const age = now - at
  return age >= 0 && age < FEED_CACHE_TTL_MS
}

/**
 * Pinned rows first, then computed ones — each block in its own `position` order.
 *
 * The server already answers in this order, and this is not a second opinion: it
 * is the guarantee that survives a response assembled by a future revision, and it
 * keeps the FIRST N (the eagerly loaded cards) stable, which is what makes the
 * lazy loading predictable rather than whichever five happened to arrive first.
 * `Array#sort` is stable, so ties keep the server's order.
 */
export function orderFeeds(feeds: readonly Feed[]): Feed[] {
  return [...feeds].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.position !== b.position) return a.position - b.position
    return a.tag.localeCompare(b.tag)
  })
}

/**
 * Press a pill. **The last remaining source cannot be switched off**: an empty
 * set is not "all sources", it is a request the endpoint would reject, and a page
 * that silently means two different things by an empty array is worse than one
 * that refuses the press.
 */
export function toggleSource(selected: readonly string[], id: string): string[] {
  if (id === '') return [...selected]
  const has = selected.includes(id)
  if (has) {
    if (selected.length <= 1) return [...selected]
    return selected.filter((entry) => entry !== id)
  }
  return [...selected, id]
}

/**
 * A stored selection, validated against the ids this build knows.
 *
 * Anything unreadable, empty, or naming a site this page does not have falls back
 * to the defaults rather than to an empty row — a corrupt key must not make the
 * page look like it has no sources at all. Unknown ids are DROPPED, not kept: a
 * requested source id the endpoint does not recognise comes back as a failure
 * reason on every card, which reads as a broken page.
 */
export function normaliseSources(raw: unknown, known: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SOURCE_IDS]
  const seen = new Set<string>()
  const picked: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const id = entry.trim().toLowerCase()
    if (id === '' || seen.has(id) || !known.includes(id)) continue
    seen.add(id)
    picked.push(id)
  }
  return picked.length > 0 ? picked : [...DEFAULT_SOURCE_IDS]
}

/** Read the persisted row. Every storage touch is guarded — private mode throws on ACCESS. */
export function readStoredSources(known: readonly string[], storage?: Storage | null): string[] {
  const store = storage ?? safeStorage()
  if (store === null) return [...DEFAULT_SOURCE_IDS]
  try {
    return normaliseSources(JSON.parse(store.getItem(SOURCE_STORAGE_KEY) ?? 'null'), known)
  } catch {
    return [...DEFAULT_SOURCE_IDS]
  }
}

/** Persist the row. A failure is not worth a notice: the page still works this session. */
export function writeStoredSources(sources: readonly string[], storage?: Storage | null): void {
  const store = storage ?? safeStorage()
  if (store === null) return
  try {
    store.setItem(SOURCE_STORAGE_KEY, JSON.stringify(sources))
  } catch {
    /* quota or private mode — the selection simply does not survive the reload */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage
  } catch {
    return null
  }
}

/**
 * `per_source` → the notice component's list, in the order the server named them.
 *
 * Only failures become lines. A source that answered is not news, and a card that
 * announced its successes would drown the reasons in noise — which is exactly the
 * "toast storm" the brief forbids. `reason` is server text and is rendered as
 * text: it is never summarised into "some sources failed".
 */
export function toSourceErrors(perSource: Record<string, SourceStatus> | undefined): SourceError[] {
  if (perSource === undefined || perSource === null) return []
  const lines: SourceError[] = []
  for (const [source, status] of Object.entries(perSource)) {
    if (status === null || typeof status !== 'object') continue
    if (status.ok === true) continue
    const reason = typeof status.reason === 'string' ? status.reason.trim() : ''
    lines.push({ source, error: reason === '' ? 'failed' : reason })
  }
  return lines
}

/**
 * Merge a cursor page into the one already on screen.
 *
 * A feed can hand the same post back twice when a source shifts under the cursor
 * (a post bumped, a page boundary moving), and a duplicated key in a `v-for` is a
 * patch bug rather than a visual one — so identity is `source:id` and the FIRST
 * copy wins. `next_cursor` is taken from the NEW page only: the old value was
 * spent by the request that produced this one.
 */
export function mergePages(previous: FeedPage | null, next: FeedPage): FeedPage {
  if (previous === null) return next
  const seen = new Set<string>(previous.posts.map(postKey))
  const posts: FeedPost[] = [...previous.posts]
  for (const post of next.posts) {
    const key = postKey(post)
    if (seen.has(key)) continue
    seen.add(key)
    posts.push(post)
  }
  return {
    tag: next.tag,
    // The boundary is the library's, not the page's: a later page may not repeat it.
    boundary: next.boundary ?? previous.boundary,
    posts,
    next_cursor: next.next_cursor,
    // Later pages can carry reasons for sources that were fine on page one.
    per_source: { ...previous.per_source, ...next.per_source },
  }
}

/** Stable identity for one feed post — the same pair the lightbox keys a file on. */
export function postKey(post: FeedPost): string {
  return `${post.source}:${String(post.id)}`
}

/** The strip's slice: the first `limit` posts, order untouched. */
export function stripPosts(posts: readonly FeedPost[], limit: number = STRIP_LIMIT): FeedPost[] {
  if (limit <= 0) return []
  return posts.slice(0, limit)
}
