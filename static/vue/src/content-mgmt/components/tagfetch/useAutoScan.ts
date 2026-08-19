import { ref, computed, type Ref } from 'vue'
import type {
  SseEvent,
  SseProgressEvent,
  BrowseResponse,
  ScanStats,
  SaveResult,
} from './auto-types'

export function useAutoScan(opts: {
  selectedDirs: Ref<string[]>
  mediaDir: Ref<string>
  scanType: Ref<'gallery' | 'comics'>
}) {
  const { selectedDirs, mediaDir, scanType } = opts

  /* ── Scan state ── */
  const scanning = ref(false)
  const done = ref(false)
  const currentIndex = ref(0)
  const totalFiles = ref(0)
  const totalAll = ref(0)
  const results = ref<SseProgressEvent[]>([])
  const stats = ref<ScanStats>({ saved: 0, errors: 0, skipped: 0, total: 0 })
  const tagColors = ref<Record<string, string>>({})
  const abortController = ref<AbortController | null>(null)

  /* ── Save state ── */
  const isSaving = ref(false)
  const savedData = ref<SaveResult[]>([])

  /* ── Computed ── */
  const foundResults = computed(() => results.value.filter((r) => r.status === 'ok'))
  const foundPaths = computed(() => foundResults.value.map((r) => r.path ?? '').filter(Boolean))

  /* ── Directory walker ── */
  async function walkDirectory(dirPath: string): Promise<string[]> {
    const res = await fetch(`/api/browse?path=${encodeURIComponent(dirPath)}`)
    if (!res.ok) return []
    const data: BrowseResponse = await res.json()
    const files: string[] = []
    const subdirs: string[] = []

    for (const entry of data.entries) {
      if (entry.is_dir) {
        subdirs.push(entry.path)
      } else if (entry.rel_path) {
        files.push(entry.rel_path)
      }
    }

    const subResults = await Promise.all(subdirs.map((d) => walkDirectory(d)))
    return files.concat(subResults.flat())
  }

  /* ── Start scan ── */
  async function startScan() {
    if (scanning.value) return

    // Reset state
    results.value = []
    stats.value = { saved: 0, errors: 0, skipped: 0, total: 0 }
    currentIndex.value = 0
    totalFiles.value = 0
    totalAll.value = 0
    done.value = false
    savedData.value = []

    // Walk selected directories to collect file paths
    const allFiles: string[] = []
    for (const dirPath of selectedDirs.value) {
      const absPath = mediaDir.value.replace(/\/$/, '') + '/' + dirPath
      const files = await walkDirectory(absPath)
      allFiles.push(...files)
    }

    if (allFiles.length === 0) return

    scanning.value = true
    abortController.value = new AbortController()

    try {
      const response = await fetch('/api/auto_scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: allFiles, scan_type: scanType.value }),
        signal: abortController.value.signal,
      })

      if (!response.ok) {
        scanning.value = false
        return
      }

      const reader = response.body?.getReader()
      if (!reader) {
        scanning.value = false
        return
      }

      const decoder = new TextDecoder()
      let buf = ''

      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { done: streamDone, value } = await reader.read()
        if (streamDone) break

        buf += decoder.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''

        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed || !trimmed.startsWith('data:')) continue
          const jsonStr = trimmed.slice(5).trim()
          if (!jsonStr) continue

          try {
            const event: SseEvent = JSON.parse(jsonStr)
            handleSseEvent(event)
          } catch {
            /* malformed SSE line — skip */
          }
        }
      }
    } catch {
      /* stream error — silent */
    } finally {
      scanning.value = false
      done.value = true
      abortController.value = null
    }
  }

  /* ── SSE event handler ── */
  function handleSseEvent(event: SseEvent) {
    if (event.type === 'info') {
      totalFiles.value = event.total_filtered
      totalAll.value = event.total_all
    } else if (event.type === 'progress') {
      currentIndex.value = event.index
      totalFiles.value = event.total
      stats.value.total = event.total

      if (event.status === 'ok') {
        stats.value.saved++
        if (event.tag_colors) {
          tagColors.value = { ...tagColors.value, ...event.tag_colors }
        }
      } else if (event.status === 'skip' || event.status === 'no_tags') {
        stats.value.skipped++
      }
      results.value.push(event)
    } else if (event.type === 'done') {
      stats.value.saved = event.saved
      stats.value.errors = event.errors
      stats.value.skipped = event.skipped
      stats.value.total = event.total
    }
  }

  /* ── Cancel ── */
  function cancelScan() {
    abortController.value?.abort()
    abortController.value = null
  }

  /* ── Save ── */
  async function handleSave() {
    if (isSaving.value || foundPaths.value.length === 0) return

    // If scanning, cancel first
    if (scanning.value) {
      cancelScan()
      // Wait a tick for the finally block to run
      await new Promise((r) => setTimeout(r, 50))
    }

    isSaving.value = true
    try {
      const res = await fetch('/api/save_all_fetched', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: foundPaths.value }),
      })
      if (res.ok) {
        const data = await res.json()
        savedData.value = data.results ?? []
      }
    } catch {
      /* save error — silent */
    } finally {
      isSaving.value = false
    }
  }

  return {
    scanning,
    done,
    currentIndex,
    totalFiles,
    totalAll,
    results,
    stats,
    tagColors,
    isSaving,
    savedData,
    startScan,
    cancelScan,
    handleSave,
    walkDirectory,
    foundResults,
    foundPaths,
  }
}
