/**
 * The wall's whole state, in one composable: one page, one cursor, one selection.
 *
 * ── THE MODEL IN ONE SENTENCE ───────────────────────────────────────────────
 * The selected tags and the source row produce ONE request and ONE page; the
 * server mixes the tags (OR) and orders the result by post date; «ещё» asks the
 * same question with the page's own `next_cursor`. There is no per-tag state, no
 * per-card slot and no client-side merge of per-tag answers — that shape is what
 * the previous revision had, and it cost one request per card per source.
 *
 * ── WHY EVERY REQUEST HAS A TOKEN AND AN OWNER ──────────────────────────────
 * A reader can press a pill, click a chip and remove a tag inside 200ms; three
 * questions then overlap, and the loser must not overwrite the winner. So a
 * selection change bumps a token, the previous request is ABORTED (not merely
 * ignored), and an answer whose token is stale is dropped. Leaving the page
 * aborts too: a wall request expires of `tags × sources` calls on the server, and
 * nothing should keep draining into a page nobody is looking at.
 *
 * ── `unavailable` IS A STATE, NOT AN ERROR ─────────────────────────────────
 * A 404 means «this server does not serve the wall», which is a sentence, not a
 * spinner and not a retry loop. It cannot be confused with «nothing new»: the
 * empty wall is `ready` with zero posts and its own sentence.
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue'

import { createNewWallApi, EndpointMissing, type NewWallApi } from './api'
import type { SourceStatus, WallPage, WallPost, WallStatus, WallTag } from './types'
import { mergeWallPages, WALL_PAGE_LIMIT } from './wall-logic'

export interface UseWall {
  posts: Ref<WallPost[]>
  /** The selected tags, as the SERVER reported them — including the silent ones. */
  tags: Ref<WallTag[]>
  perSource: Ref<Record<string, SourceStatus>>
  nextCursor: Ref<string | null>
  status: Ref<WallStatus>
  error: Ref<string | null>
  loadingMore: Ref<boolean>
  hasMore: ComputedRef<boolean>
  /**
   * Ask for one page. An empty selection clears the wall and does NOT fetch: there
   * is no such thing as "every tag", and a request without `tags` is a 400.
   */
  load: (selection: readonly string[], sources: readonly string[]) => Promise<void>
  loadMore: () => Promise<void>
  /** Drop everything — used when the selection is emptied, and on unmount. */
  reset: () => void
  dispose: () => void
}

export function useWall(api: NewWallApi = createNewWallApi()): UseWall {
  const posts = ref<WallPost[]>([])
  const tags = ref<WallTag[]>([])
  const perSource = ref<Record<string, SourceStatus>>({})
  const nextCursor = ref<string | null>(null)
  const status = ref<WallStatus>('idle')
  const error = ref<string | null>(null)
  const loadingMore = ref(false)

  let token = 0
  let controller: AbortController | null = null
  let disposed = false
  /** The source row of the last request — a continuation must ask the SAME sites. */
  let lastSources: readonly string[] = []

  const hasMore = computed<boolean>(() => nextCursor.value !== null && status.value === 'ready')

  /** One page on the screen at a time; the previous request is cancelled, not awaited. */
  function reset(): void {
    controller?.abort()
    controller = null
    token += 1
    posts.value = []
    tags.value = []
    perSource.value = {}
    nextCursor.value = null
    loadingMore.value = false
    status.value = 'idle'
    error.value = null
  }

  function dispose(): void {
    disposed = true
    reset()
  }

  async function fetchFirstPage(selection: readonly string[], sources: readonly string[]): Promise<void> {
    if (disposed) return
    if (selection.length === 0) {
      reset()
      return
    }
    lastSources = sources
    controller?.abort()
    controller = new AbortController()
    const current = (token += 1)

    // The old posts are cleared immediately: leaving them under a new selection is
    // the one state where the screen asserts something false.
    posts.value = []
    tags.value = []
    perSource.value = {}
    nextCursor.value = null
    loadingMore.value = false
    error.value = null
    status.value = 'loading'

    try {
      const page = await api.wall(
        { tags: selection, sources, limit: WALL_PAGE_LIMIT },
        controller.signal,
      )
      if (current !== token || disposed) return
      apply(page)
    } catch (failure) {
      if (current !== token || disposed || isAbort(failure)) return
      if (failure instanceof EndpointMissing) {
        status.value = 'unavailable'
        return
      }
      status.value = 'error'
      error.value = textOf(failure)
    }
  }

  /**
   * The next page, by the cursor the current page carried.
   *
   * A second request while one is in flight is refused here rather than queued:
   * the button is disabled by `loadingMore`, and a queue would spend the same
   * cursor twice if two events landed in the same tick.
   */
  async function loadMore(): Promise<void> {
    const cursor = nextCursor.value
    if (disposed || cursor === null || loadingMore.value || status.value !== 'ready') return
    loadingMore.value = true
    const current = token
    controller = new AbortController()
    try {
      const selection = tags.value.map((entry) => entry.tag)
      if (selection.length === 0) return
      const page = await api.wall(
        { tags: selection, sources: lastSources, limit: WALL_PAGE_LIMIT, cursor },
        controller.signal,
      )
      if (current !== token || disposed) return
      apply(mergeWallPages(
        { tags: tags.value, posts: posts.value, next_cursor: cursor, per_source: perSource.value },
        page,
      ))
    } catch (failure) {
      if (current !== token || disposed || isAbort(failure)) return
      if (failure instanceof EndpointMissing) {
        status.value = 'unavailable'
        return
      }
      // A failed continuation keeps the posts already on screen and says why.
      error.value = textOf(failure)
    } finally {
      if (current === token) loadingMore.value = false
    }
  }

  /** The source row of the last request — a continuation must ask the SAME sites. */
  function apply(page: WallPage): void {
    posts.value = page.posts
    tags.value = page.tags
    perSource.value = page.per_source
    nextCursor.value = page.next_cursor
    error.value = null
    status.value = 'ready'
  }

  return {
    posts,
    tags,
    perSource,
    nextCursor,
    status,
    error,
    loadingMore,
    hasMore,
    load: fetchFirstPage,
    loadMore,
    reset,
    dispose,
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError'
}

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
