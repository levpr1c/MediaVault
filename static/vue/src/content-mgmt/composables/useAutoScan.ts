import { ref, computed, onUnmounted } from 'vue'
import type { Ref } from 'vue'
import type { ScanStats, SseEvent, BrowseEntry, BrowseResponse, SaveResult } from '../components/tagfetch/auto-types'

// ── State machine ────────────────────────────────────────────────────────────

export type ScanState = 'idle' | 'scanning' | 'done' | 'saving' | 'error'

/** Maximum retries on SSE stream errors before giving up. */
const MAX_RETRIES = 3
const RETRY_DELAY_MS = 2000

/**
 * Auto-scan state machine.
 * Recursive dir walker, SSE stream reader, stats aggregation,
 * AbortController cancel, handleSave.
 *
 * selectedFolders (optional): checked folder rel-paths from the picker.
 * Non-empty selection (after stripping the synthetic root '') scopes the
 * scan server-side via { folders: [...] }; empty/root-only ⇒ {} walk-all.
 */
export function useAutoScan(mediaDir: string, selectedFolders?: Ref<string[]>) {
  const state = ref<ScanState>('idle')
  const stats = ref<ScanStats | null>(null)
  const status = ref('')
  const results = ref<unknown[]>([])
  const tagColors = ref<Record<string, string>>({})
  const retryCount = ref(0)

  let abortController: AbortController | null = null
  let abortSaveController: AbortController | null = null

  const canStart = computed(() => state.value === 'idle' || state.value === 'done')
  const isScanning = computed(() => state.value === 'scanning')
  const isSaving = computed(() => state.value === 'saving')
  const foundCount = computed(() => (stats.value?.saved ?? 0) + (stats.value?.skipped ?? 0))

  // ── Recursive dir walker ────────────────────────────────────────────────

  async function walkDir(path: string): Promise<BrowseEntry[]> {
    const resp = await fetch(`/api/browse?path=${encodeURIComponent(path)}`)
    if (!resp.ok) throw new Error(`Browse failed: ${resp.status}`)
    const data = (await resp.json()) as BrowseResponse
    return data.entries
  }

  // ── SSE stream reader ───────────────────────────────────────────────────

  async function startScan(): Promise<void> {
    if (!canStart.value) return

    state.value = 'scanning'
    status.value = 'scanning'
    results.value = []
    stats.value = null
    retryCount.value = 0

    abortController = new AbortController()

    const folders = (selectedFolders?.value ?? []).filter(f => f !== '')
    const body = JSON.stringify(folders.length ? { folders } : {})

    await runScanWithRetry(abortController.signal, body)
  }

  async function runScanWithRetry(signal: AbortSignal, body: string): Promise<void> {
    try {
      const resp = await fetch('/api/auto_scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal,
      })

      if (!resp.ok) {
        throw new Error(`Scan failed: ${resp.status}`)
      }

      if (!resp.body) {
        throw new Error('No response body')
      }

      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const json = line.slice(6).trim()
          if (!json) continue

          try {
            const event = JSON.parse(json) as SseEvent
            handleSseEvent(event)
          } catch {
            // skip malformed events
          }
        }
      }

      // Process remaining buffer
      if (buffer.startsWith('data: ')) {
        const json = buffer.slice(6).trim()
        if (json) {
          try {
            const event = JSON.parse(json) as SseEvent
            handleSseEvent(event)
          } catch {
            // skip
          }
        }
      }

      // Stream completed successfully — if still scanning, move to done
      if (state.value === 'scanning') {
        state.value = 'done'
        status.value = 'done'
      }

      retryCount.value = 0
    } catch (err: unknown) {
      if (signal.aborted) return

      retryCount.value++

      if (retryCount.value <= MAX_RETRIES) {
        // Retry
        status.value = 'reconnecting'
        await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
        if (!signal.aborted) {
          await runScanWithRetry(signal, body)
        }
      } else {
        state.value = 'error'
        status.value = 'Scan interrupted — connection lost'
        console.error('AutoScan: exhausted retries', err)
      }
    }
  }

  function handleSseEvent(event: SseEvent): void {
    if (event.type === 'info') {
      stats.value = event.stats
    } else if (event.type === 'progress') {
      stats.value = event.stats
    } else if (event.type === 'done') {
      stats.value = event.stats
      state.value = 'done'
      status.value = 'done'
    }
  }

  // ── Cancel ──────────────────────────────────────────────────────────────

  function cancel(): void {
    abortController?.abort()
    abortController = null
    state.value = 'idle'
    status.value = ''
    stats.value = null
    retryCount.value = 0
  }

  // ── Save ────────────────────────────────────────────────────────────────

  async function handleSave(): Promise<void> {
    if (state.value === 'scanning') {
      // Cancel scan first, then save
      abortController?.abort()
      abortController = null
      retryCount.value = 0
    }

    state.value = 'saving'
    status.value = 'saving'
    abortSaveController = new AbortController()

    try {
      const resp = await fetch('/api/save_all_fetched', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: abortSaveController.signal,
      })

      if (!resp.ok) {
        throw new Error(`Save failed: ${resp.status}`)
      }

      const data = (await resp.json()) as SaveResult[]

      // Merge saved results
      for (const r of data) {
        if (r.saved) {
          // mark as saved in results
        }
      }

      state.value = 'done'
      status.value = 'saved'
    } catch (err: unknown) {
      if (abortSaveController.signal.aborted) return
      console.error('AutoScan: save failed', err)
      state.value = 'error'
      status.value = 'Save failed'
    } finally {
      abortSaveController = null
    }
  }

  // ── Rescan ──────────────────────────────────────────────────────────────

  function rescan(): void {
    results.value = []
    stats.value = null
    status.value = ''
    void startScan()
  }

  // ── Tag colors merge ────────────────────────────────────────────────────

  function mergeTagColors(colors: Record<string, string>): void {
    tagColors.value = { ...tagColors.value, ...colors }
  }

  // ── Cleanup ─────────────────────────────────────────────────────────────

  onUnmounted(() => {
    abortController?.abort()
    abortSaveController?.abort()
  })

  return {
    state,
    stats,
    status,
    results,
    tagColors,
    canStart,
    isScanning,
    isSaving,
    foundCount,
    startScan,
    cancel,
    handleSave,
    rescan,
    walkDir,
    mergeTagColors,
  }
}
