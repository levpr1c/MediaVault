/**
 * Search v2 — the whole state model, in one composable.
 *
 * ── THE MODEL, IN ONE SENTENCE ──────────────────────────────────────────────
 * ONE chosen tag plus two controls (`period`, `ai`) and a page number produce ONE
 * request; the response is held as a page (`posts`, `total`, `page`, `pages`,
 * `watermark`, `truncated`, `sourceErrors`) that is rendered verbatim and never
 * re-derived. There is no client-side filtering and no second copy of the
 * results.
 *
 * ── WHY THERE IS NO "MARK AS SEEN" ANY MORE ─────────────────────────────────
 * The cut-off is not a client decision. The server derives it from the owner's
 * own library (`files.post_date`), so this composable has nothing to write and
 * therefore no write path: no `advance()` call, no `seenTaken` latch, no
 * "partial success" state. `watermark` is READ from every response and displayed;
 * `watermark.source` is what the view uses to say "from your library" versus
 * "last week" instead of implying a date it did not use.
 *
 * ── WHY THAT NEEDS A SEQUENCE NUMBER ────────────────────────────────────────
 * Controls change the request, and a reader can click three of them in 200ms, or
 * page twice while the first page is still in flight. Two requests then race, and
 * the loser rewriting `posts` after the winner is the classic "the grid shows the
 * old page under the new controls" defect. Every request takes `searchToken`; a
 * response whose token is no longer current is DROPPED, not applied.
 *
 * ── WHY `status` IS A UNION AND NOT A `loading` BOOLEAN ─────────────────────
 * "still loading" and "loaded, and it was empty" are different screens, and a
 * boolean collapses them into a blank wall. `'idle'` is a third one — no tag
 * chosen yet — which must not look like an empty result set either.
 *
 * ── WHAT IS DELIBERATELY *NOT* HERE ─────────────────────────────────────────
 * No persistence (no localStorage, no URL writes — the project bans address-bar
 * state), no polling, no cross-tag caching (the server caches one feed for page
 * turns; the client does not cache at all).
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue'

import { createNewSearchApi, type NewSearchApi } from './api'
import {
  PER_PAGE,
  SOURCES,
  TOP_TAGS_LIMIT,
  type AiFilter,
  type NewPost,
  type Period,
  type SourceError,
  type TagStat,
  type Watermark,
} from './types'

/** What the results area is saying. `idle` = no tag yet, not "nothing found". */
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

const EMPTY_WATERMARK: Watermark = {
  source: 'period',
  post_date: null,
  post_id: null,
  from_source: null,
  sampled: 0,
  dated: 0,
  downloaded_at: null,
}

export interface NewSearch {
  // ── inputs
  tag: Ref<string | null>
  period: Ref<Period>
  ai: Ref<AiFilter>
  page: Ref<number>
  // ── data
  topTags: Ref<TagStat[]>
  topTagsStatus: Ref<LoadStatus>
  posts: Ref<NewPost[]>
  total: Ref<number>
  perPage: Ref<number>
  pages: Ref<number>
  watermark: Ref<Watermark>
  truncated: Ref<boolean>
  sourceErrors: Ref<SourceError[]>
  status: Ref<LoadStatus>
  error: Ref<string | null>
  // ── derived
  /** True only once a response has said the cut-off came from the library. */
  periodIsUnused: ComputedRef<boolean>
  canPrev: ComputedRef<boolean>
  canNext: ComputedRef<boolean>
  // ── actions
  loadTopTags: () => Promise<void>
  pickTag: (tag: string) => Promise<void>
  setPeriod: (period: Period) => Promise<void>
  setAi: (ai: AiFilter) => Promise<void>
  setPage: (page: number) => Promise<void>
  nextPage: () => Promise<void>
  prevPage: () => Promise<void>
  runSearch: () => Promise<void>
}

export function useNewSearch(api: NewSearchApi = createNewSearchApi()): NewSearch {
  const tag = ref<string | null>(null)
  const period = ref<Period>('week')
  const ai = ref<AiFilter>('exclude')
  const page = ref<number>(1)

  const topTags = ref<TagStat[]>([])
  const topTagsStatus = ref<LoadStatus>('idle')

  const posts = ref<NewPost[]>([])
  const total = ref(0)
  const perPage = ref(PER_PAGE)
  const pages = ref(0)
  const watermark = ref<Watermark>(EMPTY_WATERMARK)
  const truncated = ref(false)
  const sourceErrors = ref<SourceError[]>([])
  const status = ref<LoadStatus>('idle')
  const error = ref<string | null>(null)

  let searchToken = 0
  let topTagsToken = 0

  const periodIsUnused = computed<boolean>(() => watermark.value.source === 'library')
  const canPrev = computed<boolean>(() => status.value !== 'loading' && page.value > 1)
  const canNext = computed<boolean>(() => status.value !== 'loading' && page.value < pages.value)

  function clearFeed(): void {
    posts.value = []
    total.value = 0
    pages.value = 0
    watermark.value = EMPTY_WATERMARK
    truncated.value = false
    sourceErrors.value = []
    error.value = null
  }

  async function loadTopTags(): Promise<void> {
    const token = (topTagsToken += 1)
    topTagsStatus.value = 'loading'
    try {
      const rows = await api.topTags(TOP_TAGS_LIMIT)
      if (token !== topTagsToken) return
      topTags.value = rows
      topTagsStatus.value = 'ready'
    } catch {
      if (token !== topTagsToken) return
      // The strip is an entry point, not the page: a failure here degrades to an
      // empty strip with a hint, never to a page-level error the reader cannot use.
      topTags.value = []
      topTagsStatus.value = 'error'
    }
  }

  async function runSearch(): Promise<void> {
    const currentTag = tag.value
    const token = (searchToken += 1)
    if (currentTag === null || currentTag === '') {
      clearFeed()
      status.value = 'idle'
      return
    }

    status.value = 'loading'
    error.value = null
    try {
      const body = await api.posts({
        tag: currentTag,
        sources: SOURCES,
        period: period.value,
        ai: ai.value,
        page: page.value,
      })
      if (token !== searchToken) return
      posts.value = body.posts
      total.value = body.total
      perPage.value = body.per_page
      pages.value = body.pages
      // The SERVER decides which page it answered (a clamped request answers the
      // last page); adopt it so the paginator cannot point at a page that is not
      // on screen.
      page.value = body.page
      watermark.value = body.watermark
      truncated.value = body.truncated
      sourceErrors.value = body.errors
      status.value = 'ready'
    } catch (err) {
      if (token !== searchToken) return
      clearFeed()
      error.value = err instanceof Error ? err.message : String(err)
      status.value = 'error'
    }
  }

  async function pickTag(next: string): Promise<void> {
    const chosen = next.trim()
    if (chosen === '') return
    tag.value = chosen
    page.value = 1
    // The previous tag's cards go IMMEDIATELY, before the new request settles.
    // Leaving them under the new tag's heading is the one state where the screen
    // asserts a fact that is false.
    clearFeed()
    status.value = 'loading'
    await runSearch()
  }

  async function setPeriod(next: Period): Promise<void> {
    if (period.value === next) return
    period.value = next
    // A window change describes a DIFFERENT feed, so page 1 is the only honest page.
    page.value = 1
    if (tag.value !== null) await runSearch()
  }

  async function setAi(next: AiFilter): Promise<void> {
    if (ai.value === next) return
    ai.value = next
    page.value = 1
    if (tag.value !== null) await runSearch()
  }

  async function setPage(next: number): Promise<void> {
    if (!Number.isFinite(next)) return
    const bounded = Math.max(1, Math.min(pages.value || 1, Math.trunc(next)))
    if (bounded === page.value) return
    page.value = bounded
    if (tag.value !== null) await runSearch()
  }

  async function nextPage(): Promise<void> {
    if (!canNext.value) return
    await setPage(page.value + 1)
  }

  async function prevPage(): Promise<void> {
    if (!canPrev.value) return
    await setPage(page.value - 1)
  }

  return {
    tag,
    period,
    ai,
    page,
    topTags,
    topTagsStatus,
    posts,
    total,
    perPage,
    pages,
    watermark,
    truncated,
    sourceErrors,
    status,
    error,
    periodIsUnused,
    canPrev,
    canNext,
    loadTopTags,
    pickTag,
    setPeriod,
    setAi,
    setPage,
    nextPage,
    prevPage,
    runSearch,
  }
}
