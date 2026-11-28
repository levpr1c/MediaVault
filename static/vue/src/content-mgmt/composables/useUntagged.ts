/**
 * useUntagged — the «Без тегов» section: listing + retry job polling.
 *
 * Two endpoints, both new and both owned by `routes/tagfetch.py`:
 *
 *   GET  /api/tagfetch/untagged   paginated list, two states + counts + folders
 *   POST /api/tagfetch/retry      dispatch a job, answer { task_id, total }
 *   GET  /api/tagfetch/retry/status → { active: job|null, jobs: [...] }
 *
 * WHY THE COUNTS COME FROM THE SERVER AND NOT FROM `items.length`: the list is
 * paginated, so the page is never the set. `counts` is computed in the same pass
 * as `items` (services/tagfetch_ops.list_untagged), which is why the two numbers
 * in the section headline cannot contradict the rows underneath them.
 *
 * COMIC PAGES ARE OUT BY DEFAULT, AND THE PAGE'S SCOPE SAYS SO (owner's call,
 * 2026-11-25: «тут не должны быть страницы комиксов»). 1251 rows in the live
 * corpus are pages inside a comic archive, and only the `comic_pages` table
 * tells them apart — 1200 of them sit under `Downloads/HentaiChan/…` with
 * `source_site` NULL. A page is tagged by its archive, not as a standalone file,
 * so `include_comics` defaults to FALSE.
 *
 * IT IS STILL A SCOPE, NOT A LAW (2026-11-28). The backend has always taken the
 * flag (`routes/tagfetch.py:418`, `:454`), and the counts, the folder totals and
 * the retry derivation all follow it — «so the toggle cannot lie» in the route's
 * own words. What was missing was the switch: the strip therefore read
 * «1238 без тегов · из 3054 в базе» with no hint that 1688 comic pages sat
 * outside the numerator. `includeComics` is that scope, it is stated on BOTH
 * wires (the listing and the retry body), and the strip labels it. Widening it
 * never hides a fact: the count grows, it does not change subject.
 *
 * WHY POLLING AND NOT SSE: the retry can accept thousands of paths and the
 * backend answers immediately with a task id, because a POST that streams would
 * hold the request open for hours. `/api/tagfetch/retry/status` is the readout;
 * the interval lives here and nowhere else, and it is torn down with the view.
 *
 * WHY THIS IS A SINGLETON (2026-11-09, tagfetch portal). The queue is now read
 * from three places at once — the landing's «Библиотека» strip, mode 03's list and
 * the job dock — and two instances would mean two `GET /api/tagfetch/untagged`
 * calls plus two poll loops on `/retry/status`, i.e. two answers to «what is
 * running» that can disagree. One instance, created by whichever consumer mounts
 * first, is the whole point of «a mode is a lens, the queue is the truth». The
 * portal root touches this composable in its own setup, so `onUnmounted` below
 * binds to the portal and the poll stops when the owner leaves tagfetch — not
 * when a strip or a mode happens to unmount.
 */
import { computed, onUnmounted, ref } from 'vue'
import type { Ref } from 'vue'

export type UntaggedState = 'never_fetched' | 'no_match'
export type UntaggedFilter = 'all' | UntaggedState

export interface UntaggedItem {
  path: string
  name: string
  type: string
  width: number
  height: number
  mtime: number | null
  tags: string
  state: UntaggedState
  /** `scan_results.found_at`: null when no lookup ever ran. */
  found_at: number | null
  folder: string
}

export interface UntaggedCounts {
  all: number
  never_fetched: number
  no_match: number
}

export interface UntaggedFolderTotal {
  folder: string
  count: number
  never_fetched: number
  no_match: number
}

export interface UntaggedPayload {
  items: UntaggedItem[]
  page: number
  per_page: number
  pages: number
  total: number
  state: UntaggedFilter
  folder: string
  counts: UntaggedCounts
  folders: UntaggedFolderTotal[]
}

export interface RetryJob {
  task_id: string
  scope: string
  status: 'queued' | 'running' | 'done' | 'failed'
  total: number
  done: number
  matched: number
  still_untagged: number
  withheld: number
  skipped: number
  missing: number
  errors: number
  current: string
  error: string
}

const POLL_INTERVAL_MS = 1500
const PER_PAGE = 24
const ACTIVE = new Set(['queued', 'running'])

function emptyPayload(filter: UntaggedFilter, folder: string): UntaggedPayload {
  return {
    items: [],
    page: 1,
    per_page: PER_PAGE,
    pages: 1,
    total: 0,
    state: filter,
    folder,
    counts: { all: 0, never_fetched: 0, no_match: 0 },
    folders: [],
  }
}

export function useUntagged() {
  if (sharedUntagged === null) sharedUntagged = createUntagged()
  return sharedUntagged
}

/** The single live instance, or null before the first consumer mounted. */
let sharedUntagged: ReturnType<typeof createUntagged> | null = null

/** Suite hook: module state outlives a wrapper, so tests must reset it. */
export function resetUntaggedForTests(): void {
  sharedUntagged?.stopPolling()
  sharedUntagged = null
}

function createUntagged() {
  const payload = ref<UntaggedPayload>(emptyPayload('all', '')) as Ref<UntaggedPayload>
  const filter = ref<UntaggedFilter>('all')
  const folder = ref<string>('')
  const page = ref<number>(1)
  const loading = ref<boolean>(false)
  const error = ref<string>('')
  const job = ref<RetryJob | null>(null)
  const retryError = ref<string>('')
  const retryPending = ref<boolean>(false)
  /** The comics scope of the set: `false` hides comic pages (the default). */
  const includeComics = ref<boolean>(false)

  let pollTimer: ReturnType<typeof setInterval> | null = null
  /** Guards against a slow answer for an older scope landing over a newer one. */
  let loadSeq = 0

  const items = computed<UntaggedItem[]>(() => payload.value.items)
  const counts = computed<UntaggedCounts>(() => payload.value.counts)
  const folders = computed<UntaggedFolderTotal[]>(() => payload.value.folders)
  const total = computed<number>(() => payload.value.total)
  const pages = computed<number>(() => payload.value.pages)
  const jobActive = computed<boolean>(() => job.value !== null && ACTIVE.has(job.value.status))
  const jobProgress = computed<number>(() => {
    const j = job.value
    if (!j || j.total <= 0) return 0
    return Math.min(100, Math.round((j.done / j.total) * 100))
  })

  async function readError(resp: Response): Promise<string> {
    try {
      const data = (await resp.json()) as { error?: string }
      return data.error || `HTTP ${resp.status}`
    } catch {
      return `HTTP ${resp.status}`
    }
  }

  async function load(): Promise<void> {
    const seq = ++loadSeq
    loading.value = true
    error.value = ''
    const params = new URLSearchParams({
      page: String(page.value),
      per_page: String(PER_PAGE),
      // Explicit in both directions: the backend default is `false`, and the
      // request must state the same scope the strip is labelling.
      include_comics: includeComics.value ? 'true' : 'false',
    })
    if (filter.value !== 'all') params.set('state', filter.value)
    if (folder.value) params.set('folder', folder.value)
    try {
      const resp = await fetch(`/api/tagfetch/untagged?${params.toString()}`)
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as UntaggedPayload
      // A newer scope/filter already answered: this snapshot describes a set the
      // screen no longer shows.
      if (seq !== loadSeq) return
      payload.value = data
    } catch (err) {
      if (seq !== loadSeq) return
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      if (seq === loadSeq) loading.value = false
    }
  }

  /**
   * Widen or narrow the set to comic pages. Both wires follow: `load()` states
   * the scope on the listing, `retry()` states it on the derived body, so a
   * «перезапустить все N» can never target the set the listing hides.
   */
  function setIncludeComics(next: boolean): void {
    if (includeComics.value === next) return
    includeComics.value = next
    page.value = 1
    void load()
  }

  function setFilter(next: UntaggedFilter): void {
    if (filter.value === next) return
    filter.value = next
    page.value = 1
    void load()
  }

  function setFolder(next: string): void {
    if (folder.value === next) return
    folder.value = next
    page.value = 1
    void load()
  }

  function setPage(next: number): void {
    const clamped = Math.min(Math.max(1, next), Math.max(1, pages.value))
    if (clamped === page.value) return
    page.value = clamped
    void load()
  }

  function stopPolling(): void {
    if (pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  async function pollOnce(): Promise<void> {
    try {
      const resp = await fetch('/api/tagfetch/retry/status')
      if (!resp.ok) return
      const data = (await resp.json()) as { active: RetryJob | null }
      job.value = data.active
      if (!data.active || !ACTIVE.has(data.active.status)) {
        stopPolling()
        // The list is the answer to the job: re-read it once the run is over,
        // so a matched row leaves and a fresh `no_match` keeps its place.
        await load()
      }
    } catch {
      // A poll that fails does not cancel the run — the next tick retries.
    }
  }

  function startPolling(): void {
    stopPolling()
    pollTimer = setInterval(() => {
      void pollOnce()
    }, POLL_INTERVAL_MS)
  }

  /**
   * Dispatch a retry, then follow it.
   *
   * `paths` = explicit rows (per-row retry); otherwise `state` + `folder` pick
   * the set the button stands for — the same filter the list is showing, so
   * «перезапустить все N» retries the N rows on screen. Never both: the backend
   * treats `paths` as the authority and ignores `state` when it is non-empty.
   *
   * `include_comics` is on both shapes and follows the strip's scope: the list
   * cannot show a set the retry would not target, and a widened scope must not
   * silently shrink back to the default on the one action that writes. (The
   * backend treats an explicit `paths` list as given and ignores the flag there;
   * sending it on both keeps the body uniform.)
   */
  async function retry(scope: { paths?: string[]; state?: UntaggedFilter; folder?: string } = {}): Promise<void> {
    if (retryPending.value || jobActive.value) return
    const paths = scope.paths && scope.paths.length > 0 ? scope.paths : null
    const state = scope.state ?? filter.value
    retryPending.value = true
    retryError.value = ''
    try {
      const body = paths
        ? { paths, include_comics: includeComics.value }
        : { state, folder: scope.folder ?? folder.value, include_comics: includeComics.value }
      const resp = await fetch('/api/tagfetch/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as { task_id: string; total: number }
      job.value = {
        task_id: data.task_id,
        scope: paths ? 'paths' : state,
        status: 'queued',
        total: data.total,
        done: 0,
        matched: 0,
        still_untagged: 0,
        withheld: 0,
        skipped: 0,
        missing: 0,
        errors: 0,
        current: '',
        error: '',
      }
      startPolling()
      void pollOnce()
    } catch (err) {
      retryError.value = err instanceof Error ? err.message : String(err)
    } finally {
      retryPending.value = false
    }
  }

  onUnmounted(stopPolling)

  return {
    items,
    counts,
    folders,
    total,
    pages,
    page,
    filter,
    folder,
    loading,
    error,
    includeComics,
    job,
    jobActive,
    jobProgress,
    retryError,
    retryPending,
    load,
    setFilter,
    setFolder,
    setPage,
    setIncludeComics,
    retry,
    stopPolling,
  }
}
