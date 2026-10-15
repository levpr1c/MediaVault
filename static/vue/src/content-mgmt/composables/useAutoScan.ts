import { ref, computed, onUnmounted } from 'vue'
import type { Ref } from 'vue'
import type {
  AutoResultItem,
  ScanStats,
  SseEvent,
  SseProgressEvent,
  BrowseEntry,
  BrowseResponse,
  SaveAllResponse,
  AutoScannedPathsResponse,
} from '../components/tagfetch/auto-types'

// ── Wire mapping helpers ───────────────────────────────────────────────────

/** Video extensions mirrored from static/legacy/tagfetch/auto/auto.ts. */
const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mov', 'avi', 'mkv']

function isVideoFile(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return VIDEO_EXTENSIONS.includes(ext)
}

/** Backend wire types (tagfetch_scan._R34_WIRE_TO_BUCKET) → grid buckets. */
const R34_WIRE_TO_BUCKET: Record<string, string> = {
  artist: 'artist',
  character: 'character',
  copyright: 'copyright',
  metadata: 'meta',
  tag: 'general',
}

type DanBucketKey = 'dan_artist' | 'dan_character' | 'dan_copyright' | 'dan_meta' | 'dan_general'

const DAN_BUCKETS: Array<[DanBucketKey, string]> = [
  ['dan_artist', 'artist'],
  ['dan_character', 'character'],
  ['dan_copyright', 'copyright'],
  ['dan_meta', 'meta'],
  ['dan_general', 'general'],
]

function buildTagsByCategory(event: SseProgressEvent): Record<string, string[]> {
  const grouped: Record<string, string[]> = {}
  for (const [key, bucket] of DAN_BUCKETS) {
    const tags = event[key] ?? []
    if (tags.length > 0) {
      grouped[bucket] = [...(grouped[bucket] ?? []), ...tags]
    }
  }
  const info = event.r34_tag_info ?? {}
  for (const tag of event.r34_tags ?? []) {
    const wire = info[tag]
    const bucket = wire === undefined ? 'general' : (R34_WIRE_TO_BUCKET[wire] ?? 'general')
    grouped[bucket] = [...(grouped[bucket] ?? []), tag]
  }
  return grouped
}

function mapProgressToResult(event: SseProgressEvent): AutoResultItem {
  const path = event.path ?? ''
  const name = event.name ?? path.split('/').pop() ?? path
  const tagsByCategory = buildTagsByCategory(event)
  return {
    filename: name,
    rel_path: path,
    file_path: path,
    status: 'ok',
    thumbUrl: `/api/thumbnail?path=${encodeURIComponent(path)}`,
    is_video: isVideoFile(name),
    width: event.width,
    height: event.height,
    tags: Object.values(tagsByCategory).flat().join(', '),
    tags_by_category: tagsByCategory,
  }
}

// ── State machine ────────────────────────────────────────────────────────────

export type ScanState = 'idle' | 'scanning' | 'done' | 'saving' | 'error'

/** Scan scope understood by POST /api/auto_scan (`scan_type`). */
export type ScanType = 'gallery' | 'comics'

/** Maximum retries on SSE stream errors before giving up. */
const MAX_RETRIES = 3
const RETRY_DELAY_MS = 2000

/**
 * Status tokens for the save paths. Prefixed (not bare) because AutoScanProgress
 * renders `status` by prefix match — the cancel-save and cache-save tokens must
 * be distinguishable from a plain `saved:N/total`, so the owner can tell a
 * cancel-save apart from a normal save at a glance.
 */
const CANCEL_SAVING = 'cancel_saving'
const CANCEL_SAVED_PREFIX = 'cancel_saved:'
const CANCEL_SAVE_FAILED = 'cancel_save_failed'
const CACHE_SAVED_PREFIX = 'cache_saved:'

/**
 * Auto-scan state machine.
 * Recursive dir walker, SSE stream reader, stats aggregation,
 * AbortController cancel, handleSave.
 *
 * selectedFolders (optional): checked folder rel-paths from the picker.
 * Non-empty selection (after stripping the synthetic root '') scopes the
 * scan server-side via { folders: [...] }; empty/root-only ⇒ {} walk-all.
 *
 * scanType (optional): the gallery/comics toggle. Omitting it leaves the
 * body EXACTLY as before ({ folders } or {}) — only callers that actually
 * expose the toggle (TagFetchAutoView) pay for the extra key. The backend
 * defaults to 'gallery', but omitting the field silently discarded the
 * user's comics choice, so it is now sent whenever it is known.
 */
export function useAutoScan(
  mediaDir: string,
  selectedFolders?: Ref<string[]>,
  scanType?: Ref<ScanType>,
) {
  const state = ref<ScanState>('idle')
  const stats = ref<ScanStats | null>(null)
  const status = ref('')
  const results = ref<AutoResultItem[]>([])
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
    const payload: { folders?: string[]; scan_type?: ScanType } = {}
    if (folders.length) payload.folders = folders
    if (scanType) payload.scan_type = scanType.value
    const body = JSON.stringify(payload)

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
      stats.value = {
        total: event.total_filtered,
        saved: 0,
        skipped: 0,
        errors: 0,
        totalAll: event.total_all,
        index: 0,
      }
    } else if (event.type === 'progress') {
      if (event.tag_colors) {
        mergeTagColors(event.tag_colors)
      }
      const prev = stats.value
      const base = {
        total: event.total,
        saved: prev?.saved ?? 0,
        skipped: prev?.skipped ?? 0,
        errors: prev?.errors ?? 0,
        totalAll: prev?.totalAll ?? event.total,
        index: event.index,
      }
      if (event.status === 'ok') {
        stats.value = { ...base, saved: base.saved + 1 }
        results.value.push(mapProgressToResult(event))
      } else if (event.status === 'no_tags') {
        stats.value = { ...base, skipped: base.skipped + 1 }
      } else {
        stats.value = { ...base, skipped: base.skipped + 1 }
      }
    } else if (event.type === 'done') {
      stats.value = {
        total: event.total,
        saved: event.saved,
        skipped: event.skipped,
        errors: event.errors,
        totalAll: stats.value?.totalAll ?? event.total,
        index: stats.value?.index ?? event.total,
      }
      state.value = 'done'
      status.value = 'done'
    } else if (event.type === 'file_error') {
      const prev = stats.value
      stats.value = {
        total: event.total,
        saved: prev?.saved ?? 0,
        skipped: prev?.skipped ?? 0,
        errors: (prev?.errors ?? 0) + 1,
        totalAll: prev?.totalAll ?? event.total,
        index: event.index,
      }
    }
  }

  // ── Cancel ──────────────────────────────────────────────────────────────

  /**
   * Cancel the stream AND persist whatever was already found.
   *
   * The save deliberately runs on its own AbortController (never the scan's
   * signal) and is awaited to completion: aborting the SSE reader first, then
   * posting, is what keeps a mid-flight cancel-save from being killed by the
   * very abort it survived. Returns the number persisted so the view can
   * notify; 0 means there was nothing to save.
   *
   * NOTE: the view calls a dedicated `teardown()` on unmount, NOT this — a
   * cancel-save must not fire on route change.
   */
  async function cancel(): Promise<number> {
    const accumulated = results.value.map(r => r.rel_path)

    abortController?.abort()
    abortController = null
    state.value = 'idle'
    status.value = ''
    stats.value = null
    retryCount.value = 0

    if (accumulated.length === 0) return 0

    state.value = 'saving'
    status.value = CANCEL_SAVING
    abortSaveController = new AbortController()
    try {
      const saved = await postSaveAll(accumulated, abortSaveController.signal)
      status.value = `${CANCEL_SAVED_PREFIX}${saved.saved}/${saved.total}`
      state.value = 'done'
      return saved.saved
    } catch (err: unknown) {
      console.error('AutoScan: cancel-save failed', err)
      status.value = CANCEL_SAVE_FAILED
      state.value = 'error'
      return 0
    } finally {
      abortSaveController = null
    }
  }

  /** Stop the stream without saving — for unmount / teardown only. */
  function teardown(): void {
    abortController?.abort()
    abortController = null
    retryCount.value = 0
  }

  // ── Save ────────────────────────────────────────────────────────────────

  /**
   * POST /api/save_all_fetched and return the persisted count.
   * Shared by handleSave, cancel and saveAllFromCache — the endpoint reads
   * only api_cache, skips paths with no entry, and 400s on an empty list, so
   * callers must never pass an empty array.
   */
  async function postSaveAll(
    paths: string[],
    signal: AbortSignal,
  ): Promise<{ saved: number; total: number }> {
    const resp = await fetch('/api/save_all_fetched', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths }),
      signal,
    })
    if (!resp.ok) {
      throw new Error(`Save failed: ${resp.status}`)
    }
    const data = (await resp.json()) as SaveAllResponse
    return { saved: data.saved, total: data.total }
  }

  async function handleSave(): Promise<void> {
    if (state.value === 'scanning') {
      // Cancel scan first, then save
      abortController?.abort()
      abortController = null
      retryCount.value = 0
    }

    const paths = results.value.map(r => r.rel_path)
    if (paths.length === 0) {
      state.value = 'error'
      status.value = 'nothing_to_save'
      return
    }

    state.value = 'saving'
    status.value = 'saving'
    abortSaveController = new AbortController()

    try {
      const { saved, total } = await postSaveAll(paths, abortSaveController.signal)
      if (stats.value) {
        stats.value = { ...stats.value, saved }
      }
      status.value = `saved:${saved}/${total}`

      state.value = 'done'
    } catch (err: unknown) {
      if (abortSaveController.signal.aborted) return
      console.error('AutoScan: save failed', err)
      state.value = 'error'
      status.value = 'Save failed'
    } finally {
      abortSaveController = null
    }
  }

  // ── Save all from cache (auto scope) ────────────────────────────────────

  /**
   * Persist cached tags for every file the auto scanner has EVER marked —
   * GET /api/auto_scanned_paths, not this run's `results`, so files scanned in
   * earlier sessions are covered too.
   *
   * The scope can be long while api_cache stays short: the cache lives in
   * backend process memory (src/app/state.py), so after a restart these paths
   * resolve but carry no tags and are silently skipped server-side. The button
   * is labelled with that caveat rather than reporting a bare 0/total.
   */
  async function saveAllFromCache(): Promise<void> {
    if (isSaving.value) return
    state.value = 'saving'
    status.value = 'saving'
    abortSaveController = new AbortController()
    try {
      const resp = await fetch('/api/auto_scanned_paths', { signal: abortSaveController.signal })
      if (!resp.ok) {
        throw new Error(`auto_scanned_paths failed: ${resp.status}`)
      }
      const data = (await resp.json()) as AutoScannedPathsResponse
      if (data.paths.length === 0) {
        state.value = 'done'
        status.value = 'no_scanned_paths'
        return
      }
      const saved = await postSaveAll(data.paths, abortSaveController.signal)
      status.value = `${CACHE_SAVED_PREFIX}${saved.saved}/${saved.total}`
      state.value = 'done'
    } catch (err: unknown) {
      if (abortSaveController?.signal.aborted) return
      console.error('AutoScan: save-all-from-cache failed', err)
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
    teardown,
    handleSave,
    saveAllFromCache,
    rescan,
    walkDir,
    mergeTagColors,
  }
}
