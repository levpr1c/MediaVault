/**
 * useTagfetchJobs — «Очередь задач»: ONE registry of every running job.
 *
 * WHY THIS EXISTS. Today each screen owns its own progress: `useAutoScan` keeps
 * the SSE state inside the view that launched it, `useUntagged` polls
 * `/api/tagfetch/retry/status` for the retry job, and a content-search download
 * keeps its own interval. Three loops is exactly why nobody can answer «что
 * сейчас происходит» in one glance — and why leaving the screen kills the
 * picture while the work keeps going. Here the dock reads ONE list, and a job
 * started from mode 03 or 04 stays visible from every other mode.
 *
 * HOW THE LIST IS COMPOSED — no new endpoint anywhere:
 *   · `scan`     — the auto-scan SSE (`POST /api/auto_scan`). Its progress lives
 *                  in the client that reads the stream, so the runner is created
 *                  ONCE by `initTagfetchJobs()` (which the portal root calls in
 *                  its setup) and not by the mode that starts it. That is what
 *                  lets the bar survive a mode switch.
 *   · `retry`    — `GET /api/tagfetch/retry/status` → `active`. Composed through
 *                  the shared `useUntagged()` singleton, so the queue, the
 *                  library strip and this dock are looking at the same object.
 *   · `iqdb`     — registered by `useTagfetchIqdb` while the one request is in
 *                  flight. IQDB answers in 2–140 s, so it MUST be here: a lookup
 *                  started in mode 02 cannot be lost by clicking a tab.
 *   · `download` — `GET /api/content-mgmt/search/task/{id}`, the status endpoint
 *                  the download endpoint has always returned.
 *
 * CANCEL IS NOT UNIFORM, AND PRETENDING OTHERWISE WOULD BE A LIE:
 *   · scan — real: `useAutoScan.cancel()` aborts the stream AND persists what
 *            was already found (the existing cancel-save).
 *   · iqdb — real: the request's AbortController.
 *   · download — no cancel endpoint exists; the × only dismisses the entry.
 *   · retry — there is NO cancel route for `/api/tagfetch/retry`. The run is a
 *            server-side task; the × dismisses the entry and the run continues
 *            (the log line says so). Inventing a cancel would need a new
 *            endpoint, which is out of scope on purpose.
 *
 * The store carries no router/i18n of its own: `initTagfetchJobs()` receives the
 * translator from the portal root, because the auto-scan and retry titles are
 * the only two that must be re-localised while the job is already running.
 */
import { computed, reactive, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { useAutoScan } from './useAutoScan'
import type { ScanType } from './useAutoScan'
import { useUntagged } from './useUntagged'
import type { RetryJob } from './useUntagged'

/** Which of the five intents started the work — the dock prints it as a tag. */
export type TagfetchJobMode = '01' | '02' | '03' | '04'

export type TagfetchJobKind = 'retry' | 'scan' | 'iqdb' | 'download'

export type TagfetchJobStatus = 'running' | 'done' | 'failed'

export interface TagfetchJob {
  id: string
  mode: TagfetchJobMode
  kind: TagfetchJobKind
  /** Already-localised headline, e.g. «Автоскан · Downloads/Rule34». */
  title: string
  /** Already-localised one-liner under the bar — the run's own words. */
  log: string
  done: number
  total: number
  /** `null` = no measurable progress (IQDB wait, one-file download). */
  percent: number | null
  status: TagfetchJobStatus
  /**
   * `false` means the × dismisses the ENTRY, not the work — there is no backend
   * cancel for this kind. The dock states that instead of hiding it.
   */
  cancellable: boolean
}

export type JobPatch = Partial<Omit<TagfetchJob, 'id' | 'kind' | 'mode'>>

type Translate = (key: string, params?: Record<string, number | string>) => string

/** Every job currently known to the dock, newest last. */
const jobs = reactive<TagfetchJob[]>([])

/** Ids the owner dismissed; the retry watcher must not resurrect them. */
const dismissed = new Set<string>()

// ── Registry primitives (used by the modes' own composables too) ─────────────

let seq = 0

/** Register a job; the returned id is the handle for `patchJob`/`finishJob`. */
export function addJob(input: Omit<TagfetchJob, 'id'>): string {
  seq += 1
  const id = `${input.kind}:${seq}`
  jobs.push({ ...input, id })
  return id
}

export function patchJob(id: string, patch: JobPatch): void {
  const job = jobs.find((j) => j.id === id)
  if (job) Object.assign(job, patch)
}

/** Mark a job finished and keep it on screen until the owner dismisses it. */
export function finishJob(id: string, status: TagfetchJobStatus, log?: string): void {
  const job = jobs.find((j) => j.id === id)
  if (!job) return
  job.status = status
  if (status === 'done') job.percent = 100
  if (log !== undefined) job.log = log
}

/** Drop a finished entry, or hide a job that has no backend cancel. */
export function dismissJob(id: string): void {
  dismissed.add(id)
  const at = jobs.findIndex((j) => j.id === id)
  if (at >= 0) jobs.splice(at, 1)
}

export function clearFinished(): void {
  for (let i = jobs.length - 1; i >= 0; i -= 1) {
    if (jobs[i].status !== 'running') jobs.splice(i, 1)
  }
}

// ── The auto-scan runner (created once, by the portal root) ──────────────────

let scanRunner: ReturnType<typeof useAutoScan> | null = null
let stopWatchers: Array<() => void> = []
let translator: Translate | null = null
let scanJobId = ''

/** Folder scope + scan type live here so the mode can bind and the dock survive. */
export const scanFolders = ref<string[]>([])
export const scanType = ref<ScanType>('gallery')

/**
 * `true` once the runner exists. Mode 04's computeds read the runner's own refs,
 * so they need ONE reactive bit that flips when the runner appears — otherwise a
 * mode mounted before `/api/settings` answered would cache `null` forever.
 */
export const scanReady = ref(false)

interface InitOptions {
  mediaDir: Ref<string>
  t: Translate
}

function scanTitle(t: Translate): string {
  const folders = scanFolders.value.filter((f) => f !== '')
  const scope = folders.length > 0 ? folders.join(', ') : t('cm.tagfetch.portal.dock.wholeLibrary')
  return t('cm.tagfetch.portal.dock.scanTitle', { scope })
}

function scanLog(t: Translate): string {
  const s = scanRunner?.stats.value
  if (!s) return t('cm.tagfetch.portal.dock.scanLogWaiting')
  if (scanRunner?.status.value === 'saving' || scanRunner?.status.value === 'cancel_saving') {
    return t('cm.tagfetch.portal.dock.scanLogSaving')
  }
  return t('cm.tagfetch.portal.dock.scanLog', {
    saved: s.saved,
    skipped: s.skipped,
    errors: s.errors,
  })
}

function syncScanJob(): void {
  const runner = scanRunner
  const t = translator
  if (!runner || !t || !scanJobId) return
  const s = runner.stats.value
  const done = s ? Math.min(s.index, s.total) : 0
  const total = s?.total ?? 0
  patchJob(scanJobId, {
    title: scanTitle(t),
    log: scanLog(t),
    done,
    total,
    percent: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null,
  })
}

function retryStatus(t: RetryJob): TagfetchJobStatus {
  if (t.status === 'done') return 'done'
  if (t.status === 'failed') return 'failed'
  return 'running'
}

function syncRetryJob(t: Translate): void {
  const { job } = useUntagged()
  const raw = job.value
  if (!raw) return
  const id = `retry:${raw.task_id}`
  if (dismissed.has(id)) return
  const status = retryStatus(raw)
  const log = status === 'done'
    ? t('cm.tagfetch.portal.dock.retryLogDone', {
        matched: raw.matched,
        untagged: raw.still_untagged,
        withheld: raw.withheld,
      })
    : t('cm.tagfetch.portal.dock.retryLog', {
        matched: raw.matched,
        // `withheld` is the number this whole screen is about: the source was
        // asked and did not answer. It is not a "no", and the dock says so.
        withheld: raw.withheld,
        errors: raw.errors,
      })
  const next: TagfetchJob = {
    id,
    mode: '03',
    kind: 'retry',
    title: t('cm.tagfetch.portal.dock.retryTitle', { total: raw.total }),
    log,
    done: raw.done,
    total: raw.total,
    percent: raw.total > 0 ? Math.min(100, Math.round((raw.done / raw.total) * 100)) : null,
    status,
    // No cancel route exists for /api/tagfetch/retry — see the header.
    cancellable: false,
  }
  const at = jobs.findIndex((j) => j.id === id)
  if (at >= 0) Object.assign(jobs[at], next)
  else jobs.push(next)
}

/**
 * Create the store's long-lived pieces. Called ONCE from the portal root, so the
 * auto-scan stream is owned by the portal and not by mode 04: switching tabs must
 * not abort a running scan.
 */
export function initTagfetchJobs(options: InitOptions): void {
  translator = options.t
  if (scanRunner) {
    syncScanJob()
    syncRetryJob(options.t)
    return
  }

  scanRunner = useAutoScan(options.mediaDir.value, scanFolders, scanType)
  scanReady.value = true
  stopWatchers = [
    watch(() => scanRunner?.stats.value, () => syncScanJob()),
    watch(() => scanRunner?.status.value, () => syncScanJob()),
    watch(
      () => scanRunner?.state.value,
      (state) => {
        const t = translator
        if (!t || !scanJobId) return
        if (state === 'done') {
          finishJob(scanJobId, 'done', scanLog(t))
        } else if (state === 'error') {
          finishJob(scanJobId, 'failed', t('cm.tagfetch.portal.dock.scanFailed'))
        }
        syncScanJob()
      },
    ),
    watch(() => useUntagged().job.value, () => syncRetryJob(options.t)),
  ]
  // A retry that was already running when the page loaded is picked up here.
  syncRetryJob(options.t)
}

/** The auto-scan runner, or null when the store was never initialised. */
export function getScanRunner(): ReturnType<typeof useAutoScan> | null {
  return scanRunner
}

/** Start a scan and put it in the dock. Returns false when it cannot start. */
export function startScanJob(): boolean {
  const runner = scanRunner
  const t = translator
  if (!runner || !t || !runner.canStart.value) return false
  scanJobId = addJob({
    mode: '04',
    kind: 'scan',
    title: scanTitle(t),
    log: t('cm.tagfetch.portal.dock.scanLogWaiting'),
    done: 0,
    total: 0,
    percent: null,
    status: 'running',
    cancellable: true,
  })
  void runner.startScan()
  return true
}

/**
 * Cancel a job. Real for scan and iqdb (both own an abort), a dismissal for the
 * two kinds the backend cannot stop.
 */
export function cancelJob(id: string): void {
  if (!id.startsWith('scan:') || !scanRunner) {
    dismissJob(id)
    return
  }
  const t = translator ?? ((key: string) => key)
  dismissJob(id)
  scanJobId = ''
  void scanRunner.cancel().then((saved) => {
    if (saved > 0) {
      addJob({
        mode: '04',
        kind: 'scan',
        title: t('cm.tagfetch.portal.dock.scanCancelledTitle'),
        log: t('cm.tagfetch.portal.dock.scanCancelledLog', { saved }),
        done: 0,
        total: 0,
        percent: null,
        status: 'done',
        cancellable: false,
      })
    }
  })
}

export function useTagfetchJobs() {
  const running = computed(() => jobs.filter((job) => job.status === 'running').length)
  return {
    jobs,
    running,
    addJob,
    patchJob,
    finishJob,
    dismissJob,
    clearFinished,
  }
}

/** Suite hook: module state outlives a wrapper, so tests must reset it. */
export function resetTagfetchJobsForTests(): void {
  stopWatchers.forEach((stop) => stop())
  stopWatchers = []
  scanRunner = null
  scanReady.value = false
  translator = null
  scanJobId = ''
  scanFolders.value = []
  scanType.value = 'gallery'
  jobs.splice(0, jobs.length)
  dismissed.clear()
  seq = 0
}
