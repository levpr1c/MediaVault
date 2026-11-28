/**
 * useLibraryScan — «сейчас перестраивается библиотека?» для экрана тем.
 *
 * WHY THIS EXISTS. The numbers on TagFetch describe what is IN the database, and
 * a full library scan (`tasks/scan_full.py`) is what fills it. Until 2026-11-28
 * the strip printed them bare, so while the scan was on its fourth folder of
 * 1328 the page read «938 без тегов · 938 не запрашивали · 0 не найдено» as if
 * that were the library. It was a snapshot of four folders. The page now says
 * which state the numbers describe, and this hook is the only thing that knows.
 *
 * SOURCE — `GET /api/admin/scan-progress`, the readout the admin database view
 * already shows. Contract (`tasks/scan.py:31-38`, `routes/admin.py:551`):
 * `{status, type, total_folders, folders_done, current_folder, error}`, with
 * `status ∈ idle | scanning | full_scan | done | error`. `scanning` and
 * `full_scan` are the two states that mean "the counts are partial"; the other
 * three mean no scan is moving the database right now.
 *
 * POLLED, NOT STREAMED. `/api/scan-progress` is also an SSE channel
 * (`routes/realtime.py`), but that is one long-lived EventSource for a single
 * small readout, and this page already polls (`useUntagged`). An interval that
 * dies with the page is the smaller machine.
 *
 * ADMIN-ONLY ENDPOINT (`require_admin`). A refusal stops the poll instead of
 * retrying every two seconds forever; no line is drawn, which is the same fact
 * as "no scan" for a reader who is not allowed to know.
 */
import { onUnmounted, ref } from 'vue'
import type { Ref } from 'vue'

export interface LibraryScan {
  /** `true` while `scanning` or `full_scan` — the database is mid-rebuild. */
  active: boolean
  /** `folders_done` */
  done: number
  /** `total_folders`; `0` until the scan has listed them. */
  total: number
}

export interface LibraryScanProgress {
  status?: string
  type?: string
  total_folders?: number
  folders_done?: number
  current_folder?: string
  error?: string
}

const POLL_INTERVAL_MS = 2000
const ACTIVE = new Set(['scanning', 'full_scan'])

export const IDLE_SCAN: LibraryScan = { active: false, done: 0, total: 0 }

export function useLibraryScan(): { scan: Ref<LibraryScan>; refresh: () => Promise<void> } {
  const scan = ref<LibraryScan>({ ...IDLE_SCAN })
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false

  function stop(): void {
    stopped = true
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  async function refresh(): Promise<void> {
    try {
      const resp = await fetch('/api/admin/scan-progress')
      if (!resp.ok) {
        scan.value = { ...IDLE_SCAN }
        stop()
        return
      }
      const data = (await resp.json()) as LibraryScanProgress
      scan.value = {
        active: ACTIVE.has(data.status ?? ''),
        done: data.folders_done ?? 0,
        total: data.total_folders ?? 0,
      }
    } catch {
      // A poll that fails does not invent a scan, and does not cancel one: the
      // next tick asks again.
    }
  }

  function start(): void {
    if (stopped || timer !== null) return
    void refresh()
    timer = setInterval(() => {
      void refresh()
    }, POLL_INTERVAL_MS)
  }

  start()
  onUnmounted(stop)

  return { scan, refresh }
}
