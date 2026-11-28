// Composable to run source tests via SSE — the multi-step `/api/admin-vue/source-test` stream.

import { ref, reactive, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { requestJson } from '../../shared/api'

// ─── Legacy types (backward-compat) ──────────────────────────────────────────

export interface PingResult {
  source: string
  status: 'testing' | 'ok' | 'error' | 'skipped'
  api_latency_ms?: number
  download_time_ms?: number
  speed_kbps?: number
  tag_used?: string
  error?: string | null
}

// ─── Multi-step types ────────────────────────────────────────────────────────

export interface StepResult {
  step: string
  ok: boolean
  latency_ms?: number
  status_code?: number
  size_bytes?: number
  speed_kbps?: number
  result_count?: number
  total?: number
  tag_used?: string
  error?: string
}

export interface SourceTestResult {
  source: string
  status: 'testing' | 'ok' | 'error' | 'skipped'
  currentStep?: string
  steps: Record<string, StepResult>
  skipped?: boolean
  reason?: string
}

// ─── Source info (extended with capabilities) ────────────────────────────────

export interface SourceInfo {
  id: string
  name: string
  type: 'builtin' | 'plugin'
  capabilities: string[]
}

// ─── SSE event shapes ────────────────────────────────────────────────────────

interface SSEStartedEvent {
  status: 'started'
  sources_count?: number
  tests?: string[]
}

interface SSETestingEvent {
  status: 'testing'
  source: string
  step?: string
  step_index?: number
  total_steps?: number
}

interface SSEStepResultEvent {
  status: 'step_result'
  source: string
  step: string
  ok: boolean
  latency_ms?: number
  status_code?: number
  size_bytes?: number
  speed_kbps?: number
  result_count?: number
  total?: number
  tag_used?: string
  error?: string
}

interface SSESourceCompleteEvent {
  status: 'source_complete'
  source: string
  ok: boolean
  skipped?: boolean
  reason?: string
}

interface SSECompleteEvent {
  status: 'complete'
}

interface SSEErrorEvent {
  status: 'error'
  message?: string
}

type SSEEvent =
  | SSEStartedEvent
  | SSETestingEvent
  | SSEStepResultEvent
  | SSESourceCompleteEvent
  | SSECompleteEvent
  | SSEErrorEvent

// ─── Composable ──────────────────────────────────────────────────────────────

export function usePingTest() {
  const { t } = useI18n()

  // ── Per-source rollup of the source-test stream ──
  const sources = ref<SourceInfo[]>([])
  const results = reactive<Record<string, PingResult>>({})
  const isRunning = ref(false)
  const totalSources = ref(0)
  const completedSources = ref(0)
  const okCount = ref(0)
  const errorCount = ref(0)
  const loadError = ref<string | null>(null)

  // ── Selection state ──
  const selectedSources = ref<Set<string>>(new Set())
  const selectedTests = ref<Set<string>>(new Set(['ping']))
  const sourceCapabilities = ref<Record<string, string[]>>({})
  const customTag = ref('cat')

  // ── Multi-step results ──
  const sourceTestResults = reactive<Record<string, SourceTestResult>>({})
  const runningSources = ref<Set<string>>(new Set())

  let cleanupFn: (() => void) | null = null

  // ── Computed ───────────────────────────────────────────────────────────────

  const availableTests = computed<string[]>(() => {
    const tests = new Set<string>()
    for (const srcId of Array.from(selectedSources.value)) {
      const caps = sourceCapabilities.value[srcId] ?? []
      for (const t of caps) tests.add(t)
    }
    return Array.from(tests)
  })

  function testDisabled(test: string): { value: boolean } {
    return computed(() => {
      return selectedSources.value.size > 0 && !availableTests.value.includes(test)
    })
  }

  // ── Source loading ─────────────────────────────────────────────────────────

  async function loadSources(): Promise<void> {
    loadError.value = null
    try {
      const resp = await fetch('/api/admin-vue/sources')
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const data = await resp.json()
      sources.value = data.sources ?? data

      // Populate capabilities map
      const caps: Record<string, string[]> = {}
      for (const src of sources.value) {
        caps[src.id] = src.capabilities ?? ['ping']
      }
      sourceCapabilities.value = caps

      // Auto-select all sources on first load if none selected yet
      if (selectedSources.value.size === 0) {
        for (const src of sources.value) {
          selectedSources.value.add(src.id)
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      loadError.value = msg
    }
  }

  // ── Toggle methods ─────────────────────────────────────────────────────────

  function toggleSource(id: string): void {
    if (selectedSources.value.has(id)) {
      selectedSources.value.delete(id)
    } else {
      selectedSources.value.add(id)
    }
    // Trigger reactivity — Set is mutable, need a new ref
    selectedSources.value = new Set(selectedSources.value)
  }

  function toggleAllSources(): void {
    if (selectedSources.value.size === sources.value.length) {
      selectedSources.value = new Set()
    } else {
      selectedSources.value = new Set(sources.value.map((s) => s.id))
    }
  }

  function toggleTest(test: string): void {
    if (selectedTests.value.has(test)) {
      selectedTests.value.delete(test)
    } else {
      selectedTests.value.add(test)
    }
    selectedTests.value = new Set(selectedTests.value)
  }

  function toggleAllTests(): void {
    const allTests = new Set<string>()
    for (const caps of Object.values(sourceCapabilities.value)) {
      for (const t of caps) allTests.add(t)
    }
    if (selectedTests.value.size === allTests.size) {
      selectedTests.value = new Set()
    } else {
      selectedTests.value = new Set(allTests)
    }
  }

  // ── Multi-step source-test runner ──────────────────────────────────────────

  function runTests(): Promise<void> {
    // Validate selection
    const srcIds = Array.from(selectedSources.value)
    const testIds = Array.from(selectedTests.value)
    if (srcIds.length === 0 || testIds.length === 0) {
      return Promise.resolve()
    }

    // Reset legacy state
    for (const key of Object.keys(results)) {
      delete results[key]
    }
    isRunning.value = true
    completedSources.value = 0
    okCount.value = 0
    errorCount.value = 0
    totalSources.value = 0

    // Reset multi-step state
    for (const key of Object.keys(sourceTestResults)) {
      delete sourceTestResults[key]
    }
    runningSources.value = new Set()

    // POST first: this is where the run is authorised (CSRF-covered) and where
    // the one-time token comes from. The SSE GET refuses to start probes
    // without that token, which is what keeps a cross-site GET (EventSource can
    // only GET) from triggering outbound network work.
    return (async () => {
      let es: EventSource
      try {
        const { token } = await requestJson<{ token: string }>('/api/admin-vue/source-test/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sources: srcIds,
            tests: testIds,
            tag: customTag.value || 'cat',
          }),
        })
        es = new EventSource(`/api/admin-vue/source-test?token=${encodeURIComponent(token)}`)
      } catch (err) {
        isRunning.value = false
        loadError.value = err instanceof Error ? err.message : String(err)
        return
      }

      es.onmessage = (event: MessageEvent) => {
        const data: SSEEvent = JSON.parse(event.data)

      switch (data.status) {
        case 'started':
          totalSources.value = data.sources_count ?? 0
          break

        case 'testing': {
          const src = data.source
          runningSources.value = new Set([...Array.from(runningSources.value), src])

          // Create or update multi-step entry
          sourceTestResults[src] = {
            source: src,
            status: 'testing',
            currentStep: data.step,
            steps: sourceTestResults[src]?.steps ?? {},
          }

          // Backward-compat: also update legacy results
          results[src] = {
            source: src,
            status: 'testing',
            tag_used: data.step,
          }
          break
        }

        case 'step_result': {
          const src = data.source
          const stepName = data.step

          // Update multi-step entry
          if (sourceTestResults[src]) {
            sourceTestResults[src].steps[stepName] = {
              step: stepName,
              ok: data.ok,
              latency_ms: data.latency_ms,
              status_code: data.status_code,
              size_bytes: data.size_bytes,
              speed_kbps: data.speed_kbps,
              result_count: data.result_count,
              total: data.total,
              tag_used: data.tag_used,
              error: data.error,
            }
          }

          // Backward-compat: map first step to legacy PingResult fields
          if (stepName === 'ping') {
            results[src] = {
              source: src,
              status: data.ok ? 'ok' : 'error',
              api_latency_ms: data.latency_ms,
              speed_kbps: data.speed_kbps,
              tag_used: data.tag_used,
              error: data.error ?? null,
            }
          }
          break
        }

        case 'source_complete': {
          const src = data.source

          // Update multi-step entry
          if (sourceTestResults[src]) {
            sourceTestResults[src].status = data.skipped ? 'skipped' : data.ok ? 'ok' : 'error'
            sourceTestResults[src].skipped = data.skipped
            sourceTestResults[src].reason = data.reason
          }

          // Backward-compat: finalize legacy results
          if (!results[src] || results[src].status === 'testing') {
            results[src] = {
              source: src,
              status: data.skipped ? 'skipped' : data.ok ? 'ok' : 'error',
              error: data.reason ?? null,
            }
          }

          completedSources.value++
          if (data.ok) okCount.value++
          else errorCount.value++

          // Remove from running
          const newRunning = new Set(runningSources.value)
          newRunning.delete(src)
          runningSources.value = newRunning
          break
        }

        case 'complete':
          es.close()
          isRunning.value = false
          break

        case 'error':
          // SSE error event from server (missing params, etc.)
          loadError.value = data.message ?? t('admin.ping.serverError')
          es.close()
          isRunning.value = false
          break
      }
    }

      es.onerror = () => {
        es.close()
        isRunning.value = false
      }

      const doCleanup = () => {
        es.close()
        isRunning.value = false
      }
      cleanupFn = doCleanup
    })()
  }

  function cancelTests(): void {
    if (cleanupFn) {
      cleanupFn()
      cleanupFn = null
    }
  }

  return {
    // Legacy state (backward-compat)
    sources,
    results,
    isRunning,
    totalSources,
    completedSources,
    okCount,
    errorCount,
    loadError,

    // Selection state
    selectedSources,
    selectedTests,
    sourceCapabilities,
    customTag,

    // Multi-step results
    sourceTestResults,
    runningSources,

    // Computed
    availableTests,
    testDisabled,

    // Methods
    loadSources,
    runTests,
    cancelTests,
    toggleSource,
    toggleAllSources,
    toggleTest,
    toggleAllTests,
  }
}
