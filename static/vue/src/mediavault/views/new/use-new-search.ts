/**
 * Search v2 — the whole state model, in one composable.
 *
 * ── THE MODEL, IN ONE SENTENCE ──────────────────────────────────────────────
 * ONE chosen tag (or none) plus three persisted-nowhere controls
 * (`period`, `ai`, `mode`) produce ONE request; the response is held as a feed
 * (`posts`, `since`, `truncated`, `sourceErrors`) that is rendered verbatim and
 * never re-derived. There is no client-side filtering, no second copy of the
 * results, and no "optimistic" post list — every card on screen came from the
 * last completed request whose parameters are still the current ones.
 *
 * ── WHY THAT LAST CLAUSE NEEDS A SEQUENCE NUMBER ────────────────────────────
 * Controls change the request, and a reader can click three of them in 200ms.
 * Two requests then race, and the loser rewriting `posts` after the winner is
 * the classic "the grid shows the old window under the new controls" defect —
 * the controls and the results disagree with no visible cause. Every request
 * takes `searchToken`; a response whose token is no longer current is DROPPED,
 * not applied. The same guard covers `markSeen`'s slow POST.
 *
 * ── WHY `status` IS A UNION AND NOT A `loading` BOOLEAN ─────────────────────
 * "still loading" and "loaded, and it was empty" are different screens, and a
 * boolean collapses them into a blank wall. `'idle'` is a third one — no tag
 * chosen yet — which must not look like an empty result set either.
 *
 * ── WHAT IS DELIBERATELY *NOT* HERE ─────────────────────────────────────────
 * No persistence (no localStorage, no URL writes — the project bans address-bar
 * state), no polling, no caching of a previous tag's feed, and no auto-refresh
 * after `markSeen()`. The last one is a decision, not an omission: silently
 * emptying the grid the reader is looking at is how they lose a post they meant
 * to open.
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue'

import { advanceTargets } from './advance'
import { createNewSearchApi, type NewSearchApi } from './api'
import {
  SOURCES,
  TOP_TAGS_LIMIT,
  type AiFilter,
  type Mode,
  type NewPost,
  type Period,
  type SourceError,
  type TagStat,
} from './types'

/** What the results area is saying. `idle` = no tag yet, not "nothing found". */
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

/** The one-shot outcome line under the watermark button. */
export type SeenNotice = 'none' | 'done' | 'failed' | 'empty'

export interface NewSearch {
  // ── inputs
  tag: Ref<string | null>
  period: Ref<Period>
  ai: Ref<AiFilter>
  mode: Ref<Mode>
  // ── data
  topTags: Ref<TagStat[]>
  topTagsStatus: Ref<LoadStatus>
  posts: Ref<NewPost[]>
  since: Ref<string | null>
  truncated: Ref<boolean>
  sourceErrors: Ref<SourceError[]>
  status: Ref<LoadStatus>
  error: Ref<string | null>
  // ── watermark
  advancing: Ref<boolean>
  seenNotice: Ref<SeenNotice>
  seenSources: Ref<number>
  canMarkSeen: ComputedRef<boolean>
  seenTaken: Ref<boolean>
  // ── actions
  loadTopTags: () => Promise<void>
  pickTag: (tag: string) => Promise<void>
  setPeriod: (period: Period) => Promise<void>
  setAi: (ai: AiFilter) => Promise<void>
  setMode: (mode: Mode) => Promise<void>
  runSearch: () => Promise<void>
  markSeen: () => Promise<void>
}

export function useNewSearch(api: NewSearchApi = createNewSearchApi()): NewSearch {
  const tag = ref<string | null>(null)
  const period = ref<Period>('week')
  const ai = ref<AiFilter>('exclude')
  const mode = ref<Mode>('period')

  const topTags = ref<TagStat[]>([])
  const topTagsStatus = ref<LoadStatus>('idle')

  const posts = ref<NewPost[]>([])
  const since = ref<string | null>(null)
  const truncated = ref(false)
  const sourceErrors = ref<SourceError[]>([])
  const status = ref<LoadStatus>('idle')
  const error = ref<string | null>(null)

  const advancing = ref<boolean>(false)
  const seenNotice = ref<SeenNotice>('none')
  const seenSources = ref<number>(0)
  /** The watermark may only move once per feed: a second click would re-post the same rows. */
  const seenTaken = ref<boolean>(false)

  let searchToken = 0
  let topTagsToken = 0

  const canMarkSeen = computed<boolean>(
    () => tag.value !== null && posts.value.length > 0 && !advancing.value && !seenTaken.value,
  )

  function clearFeed(): void {
    posts.value = []
    since.value = null
    truncated.value = false
    sourceErrors.value = []
    error.value = null
    seenTaken.value = false
    seenNotice.value = 'none'
    seenSources.value = 0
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
        mode: mode.value,
      })
      if (token !== searchToken) return
      posts.value = body.posts
      since.value = body.since
      truncated.value = body.truncated
      sourceErrors.value = body.errors
      // A NEW feed is a NEW watermark opportunity: the old "already marked" flag
      // described posts that are no longer on screen.
      seenTaken.value = false
      seenNotice.value = 'none'
      status.value = 'ready'
    } catch (err) {
      if (token !== searchToken) return
      posts.value = []
      since.value = null
      truncated.value = false
      sourceErrors.value = []
      error.value = err instanceof Error ? err.message : String(err)
      status.value = 'error'
    }
  }

  async function pickTag(next: string): Promise<void> {
    const chosen = next.trim()
    if (chosen === '') return
    tag.value = chosen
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
    if (tag.value !== null) await runSearch()
  }

  async function setAi(next: AiFilter): Promise<void> {
    if (ai.value === next) return
    ai.value = next
    if (tag.value !== null) await runSearch()
  }

  async function setMode(next: Mode): Promise<void> {
    if (mode.value === next) return
    mode.value = next
    if (tag.value !== null) await runSearch()
  }

  async function markSeen(): Promise<void> {
    const currentTag = tag.value
    if (currentTag === null || advancing.value || seenTaken.value) return
    const targets = advanceTargets(posts.value, currentTag)
    if (targets.length === 0) {
      seenNotice.value = 'empty'
      return
    }

    const token = searchToken
    advancing.value = true
    seenNotice.value = 'none'
    const results = await Promise.allSettled(targets.map((body) => api.advance(body)))
    advancing.value = false
    // A response that arrived after the feed changed describes posts that are no
    // longer on screen, so it may not claim they were marked.
    if (token !== searchToken) return

    const done = results.filter((result) => result.status === 'fulfilled').length
    seenSources.value = done
    if (done === targets.length) {
      seenTaken.value = true
      seenNotice.value = 'done'
    } else {
      // Partial success is NOT reported as success: the sources that failed still
      // have their old watermark, and the next `since` search will show them again.
      seenNotice.value = 'failed'
    }
  }

  return {
    tag,
    period,
    ai,
    mode,
    topTags,
    topTagsStatus,
    posts,
    since,
    truncated,
    sourceErrors,
    status,
    error,
    advancing,
    seenNotice,
    seenSources,
    canMarkSeen,
    seenTaken,
    loadTopTags,
    pickTag,
    setPeriod,
    setAi,
    setMode,
    runSearch,
    markSeen,
  }
}
