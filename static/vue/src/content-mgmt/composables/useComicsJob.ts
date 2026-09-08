import { ref } from 'vue'

export type JobKind = 'autoFetch' | 'enrich'

const JOB_ENDPOINTS: Record<JobKind, string> = {
  autoFetch: '/api/comics/auto-fetch',
  enrich: '/api/comics/enrich-metadata',
}

const POLL_INTERVAL_MS = 2000
/** Hard cap: ~30 minutes of polling before giving up. */
const MAX_POLLS = 900

/**
 * Background jobs: auto-fetch / enrich for ComicsEditorView.
 * Extracted from content-mgmt/views/ComicsEditorView.vue verbatim.
 */
export function useComicsJob(deps: {
  t: (key: string) => string
  notify: (msg: string, type?: 'success' | 'error' | 'info' | 'warning') => void
  errorText: (err: unknown) => string
  readApiError: (resp: Response, fallback: string) => Promise<string>
  reloadStore: () => void
}) {
  const { t, notify, errorText, readApiError, reloadStore } = deps
  const jobRunning = ref(false)
  const jobProgress = ref({ done: 0, total: 0, current: '' })

  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let pollCount = 0

  async function startJob(kind: JobKind): Promise<void> {
    if (jobRunning.value) return
    try {
      const resp = await fetch(JOB_ENDPOINTS[kind], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
      const data = (await resp.json()) as { ok?: boolean; skipped?: string }
      if (data.skipped) return // another scan owns the lock — nothing to poll
      jobRunning.value = true
      jobProgress.value = { done: 0, total: 0, current: '' }
      pollCount = 0
      schedulePoll()
    } catch (err) {
      notify(errorText(err), 'error')
    }
  }

  function schedulePoll(): void {
    clearTimeout(pollTimer)
    pollTimer = setTimeout(() => { void pollJob() }, POLL_INTERVAL_MS)
  }

  async function pollJob(): Promise<void> {
    if (!jobRunning.value) return
    pollCount++
    if (pollCount > MAX_POLLS) {
      stopJob()
      return
    }
    try {
      const resp = await fetch('/api/admin/scan-progress')
      if (!resp.ok) throw new Error(String(resp.status))
      const data = (await resp.json()) as {
        status?: string
        folders_done?: number
        total_folders?: number
        current_folder?: string
      }
      jobProgress.value = {
        done: data.folders_done ?? 0,
        total: data.total_folders ?? 0,
        current: data.current_folder ?? '',
      }
      if (data.status && data.status !== 'scanning') {
        stopJob()
        return
      }
    } catch {
      // transient network hiccup — keep polling until the cap
    }
    schedulePoll()
  }

  function stopJob(): void {
    clearTimeout(pollTimer)
    pollTimer = undefined
    jobRunning.value = false
    reloadStore()
  }

  return { jobRunning, jobProgress, startJob, pollJob, stopJob, schedulePoll }
}
