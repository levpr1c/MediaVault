<script setup lang="ts">
import { onMounted, onUnmounted, computed, ref } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePingTest } from '../composables/usePingTest'
import type { PingResult, SourceTestResult, SourceInfo } from '../composables/usePingTest'

const { t } = useI18n()

const {
  sources,
  results,
  isRunning,
  totalSources,
  completedSources,
  okCount,
  errorCount,
  loadError,
  selectedSources,
  selectedTests,
  sourceCapabilities,
  sourceTestResults,
  runningSources,
  availableTests,
  testDisabled,
  loadSources,
  runTests,
  cancelTests,
  toggleSource,
  toggleAllSources,
  toggleTest,
  toggleAllTests,
  customTag,
} = usePingTest()

let cleanup: (() => void) | null = null

onMounted(() => {
  loadSources()
})

function handleRun() {
  if (isRunning.value) return
  cleanup = runTests()
}

function handleRetry() {
  loadSources()
}

function handleCancel() {
  cancelTests()
}

const progressPercent = computed(() => {
  if (totalSources.value === 0) return 0
  return Math.round((completedSources.value / totalSources.value) * 100)
})

const segmentData = computed(() => {
  return sources.value.map((src) => {
    const result = sourceTestResults[src.id]
    let status: 'pending' | 'testing' | 'success' | 'fail' = 'pending'
    if (runningSources.value.has(src.id)) {
      status = 'testing'
    } else if (result?.status === 'ok') {
      status = 'success'
    } else if (result?.status === 'error' || result?.status === 'skipped') {
      status = 'fail'
    }
    return { id: src.id, name: src.name, status }
  })
})

const barSegments = computed(() => {
  return segmentData.value.filter(seg => selectedSources.value.has(seg.id))
})

const sourceList = computed(() => {
  // Show loaded sources; merge with results for ordered display
  const ids = sources.value.map((s) => s.id)
  // Also include any result keys not in source list (shouldn't happen but safe)
  for (const key of Object.keys(results)) {
    if (!ids.includes(key)) ids.push(key)
  }
  return ids
})

// ── Expandable rows ──
const expandedSources = ref<Set<string>>(new Set())

function toggleExpand(id: string) {
  const newSet = new Set(expandedSources.value)
  if (newSet.has(id)) newSet.delete(id)
  else newSet.add(id)
  expandedSources.value = newSet
}

function getSourceName(id: string): string {
  const found = sources.value.find((s) => s.id === id)
  return found?.name ?? id
}

function getSourceType(id: string): string {
  const found = sources.value.find((s) => s.id === id)
  return found?.type ?? 'builtin'
}

function getSourceMirror(id: string): string {
  const found = sources.value.find((s) => s.id === id)
  return (found as (SourceInfo & { mirror_url?: string }) | undefined)?.mirror_url ?? ''
}

function getStatusIcon(r: PingResult | string | undefined): string {
  const status = typeof r === 'string' ? r : r?.status
  if (!status || status === 'testing') return '\u{1F7E1}'
  if (status === 'ok') return '\u{1F7E2}'
  if (status === 'skipped') return '\u26AA'
  return '\u{1F534}'
}

function formatMs(val: number | undefined): string {
  if (val == null) return '—'
  return `${val.toLocaleString()} ms`
}

function formatSpeed(val: number | undefined): string {
  if (val == null) return '—'
  return `${val.toFixed(1)} KB/s`
}

function formatSize(bytes: number | undefined): string {
  if (bytes == null) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function getDotClass(id: string, test: string): string {
  if (!selectedTests.value.has(test)) return 'pt-dot-idle'
  const step = sourceTestResults[id]?.steps?.[test]
  if (!step) {
    if (runningSources.value.has(id) && sourceTestResults[id]?.currentStep === test)
      return 'pt-dot-running'
    return 'pt-dot-idle'
  }
  return step.ok ? 'pt-dot-ok' : 'pt-dot-error'
}

// ── Test labels (i18n) ──
const testLabelKeys: Record<string, string> = {
  ping: 'admin.ping.tests.ping',
  ping_mirror: 'admin.ping.tests.pingMirror',
  search: 'admin.ping.tests.search',
  preview: 'admin.ping.tests.preview',
  details: 'admin.ping.tests.details',
}

function testLabelKey(test: string): string {
  return testLabelKeys[test] ?? test
}

function getDotLabel(id: string, test: string): string {
  if (!selectedTests.value.has(test)) return `${t(testLabelKey(test))}: ${t('admin.ping.skipped').toLowerCase()}`
  const step = sourceTestResults[id]?.steps?.[test]
  if (!step) return `${t(testLabelKey(test))}: ${t('admin.ping.pending')}`
  return `${t(testLabelKey(test))}: ${step.ok ? t('admin.ping.dotOk') : (step.error || t('admin.ping.dotError'))}`
}

function getInlineSegStatus(id: string, test: string): string {
  if (!selectedTests.value.has(test)) return 'idle'
  const step = sourceTestResults[id]?.steps?.[test]
  if (!step) {
    if (runningSources.value.has(id) && sourceTestResults[id]?.currentStep === test)
      return 'running'
    return 'idle'
  }
  return step.ok ? 'ok' : 'error'
}

function getActiveTests(id: string): string[] {
  const tests: string[] = []
  for (const t of selectedTests.value) {
    if (t === 'ping_mirror') {
      if (getSourceMirror(id)) tests.push(t)
    } else {
      tests.push(t)
    }
  }
  return tests
}

function getProgressWidth(id: string): string {
  const tests = getActiveTests(id)
  if (tests.length === 0) return '0%'
  const result = sourceTestResults[id]
  if (!result) return '0%'
  const completed = Object.keys(result.steps).length
  return Math.min(100, Math.round((completed / tests.length) * 100)) + '%'
}

// ── SVG katana-slash progress bar geometry ──
// 84° cut from horizontal → horizontal offset D = BAR_H / tan(84°) = 2.10px
const BAR_H = 20
const SEAM_DEG = 84

interface BarPolygon {
  key: string
  points: string
  status: string
  label: string
}

interface BarSeam {
  key: string
  x1: number
  y1: number
  x2: number
  y2: number
}

interface BarGeometry {
  width: number
  polys: BarPolygon[]
  seams: BarSeam[]
}

interface BarSegment {
  key: string
  status: string
  label: string
}

const r2 = (v: number): number => Math.round(v * 100) / 100

/** Pure geometry: segment list + full-track width → polygons + internal seam lines.
 *
 *  Сегменты «открываются» слева направо по мере завершения тестов (completed).
 *  Катана-скос на границе сегментов виден только когда ОБА соседних сегмента
 *  уже открыты — поэтому правый край заполнения всегда остаётся прямым,
 *  а скосы/швы появляются ровно между открытыми сегментами. */
function buildBarGeometry(segments: BarSegment[], widthPx: number, completed = 0): BarGeometry {
  const n = segments.length
  if (widthPx <= 0 || n === 0) return { width: widthPx, polys: [], seams: [] }
  const D = r2(BAR_H / Math.tan((SEAM_DEG * Math.PI) / 180))
  const polys: BarPolygon[] = []
  const seams: BarSeam[] = []
  for (let i = 0; i < n; i++) {
    const x0 = r2((i * widthPx) / n)
    const x1 = r2(((i + 1) * widthPx) / n)
    // Скос на границе i-1/i: виден, когда сегмент i-1 И i открыты (completed >= i+1).
    const leftSlash = i > 0 && completed >= i + 1
    // Скос на границе i/i+1: виден, когда сегмент i И i+1 открыты (completed >= i+2).
    const rightSlash = i < n - 1 && completed >= i + 2
    const points =
      `${leftSlash ? r2(x0 + D) : x0},0 ` +
      `${rightSlash ? r2(x1 + D) : x1},0 ` +
      `${rightSlash ? r2(x1 - D) : x1},${BAR_H} ` +
      `${leftSlash ? r2(x0 - D) : x0},${BAR_H}`
    polys.push({ key: segments[i].key, points, status: segments[i].status, label: segments[i].label })
    if (rightSlash) {
      // Internal slash between segment i and i+1 — shared diagonal, flush with both polygons
      seams.push({ key: `seam-${i}`, x1: r2(x1 + D), y1: 0, x2: r2(x1 - D), y2: BAR_H })
    }
  }
  return { width: widthPx, polys, seams }
}

// Per-row measured pixel width of the FULL TRACK (1:1 px mapping into the SVG viewBox).
// Меряем wrap, а не растущий бар: деления остаются зафиксированы по полной ширине,
// а заполнение (клип по ширине) просто «открывает» сегменты слева направо.
const trackWidths = ref<Record<string, number>>({})
const trackObservers = new Map<string, ResizeObserver>()

function registerTrack(el: Element | ComponentPublicInstance | null, id: string): void {
  trackObservers.get(id)?.disconnect()
  trackObservers.delete(id)
  if (!el || !(el instanceof Element)) return
  const target = el as HTMLElement
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const w = entry.contentRect.width
      if (w !== trackWidths.value[id]) {
        trackWidths.value = { ...trackWidths.value, [id]: w }
      }
    }
  })
  observer.observe(target)
  trackObservers.set(id, observer)
}

onUnmounted(() => {
  for (const observer of trackObservers.values()) observer.disconnect()
  trackObservers.clear()
})

const barGeometries = computed<Record<string, BarGeometry>>(() => {
  const out: Record<string, BarGeometry> = {}
  for (const id of sourceList.value) {
    const segments: BarSegment[] = getActiveTests(id).map((test) => ({
      key: test,
      status: getInlineSegStatus(id, test),
      label: getDotLabel(id, test),
    }))
    const revealed = Object.keys(sourceTestResults[id]?.steps ?? {}).length
    out[id] = buildBarGeometry(segments, trackWidths.value[id] ?? 0, revealed)
  }
  return out
})
</script>

<template>
  <div class="ping-test-page fx-stagger">
    <!-- Header -->
    <div class="pt-header">
      <h1 class="pt-title">
        <svg class="pt-title-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10" />
          <line x1="2" y1="12" x2="22" y2="12" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
        {{ t('admin.ping.title') }}
      </h1>
      <div class="pt-summary">
        <span class="pt-summary-item">
          {{ t('admin.ping.total') }}: <strong>{{ sources.length }}</strong>
        </span>
        <span v-if="okCount > 0" class="pt-summary-item pt-summary-ok">
          {{ t('admin.ping.ok') }}: <strong>{{ okCount }}</strong>
        </span>
        <span v-if="errorCount > 0" class="pt-summary-item pt-summary-error">
          {{ t('admin.ping.errors') }}: <strong>{{ errorCount }}</strong>
        </span>
        <span v-if="completedSources > 0 && totalSources > 0" class="pt-summary-item pt-summary-dim">
          {{ completedSources }}/{{ totalSources }}
        </span>
      </div>
    </div>


    <!-- Source selection -->
    <div class="pt-section">
      <div class="pt-section-header">
        <h3>{{ t('admin.ping.sources') }}</h3>
        <button class="pt-btn pt-btn-sm" @click="toggleAllSources">
          {{ selectedSources.size === sources.length ? t('admin.ping.deselectAll') : t('admin.ping.selectAll') }}
        </button>
      </div>
      <div class="pt-source-grid">
        <label v-for="src in sources" :key="src.id" class="pt-checkbox-label">
          <input type="checkbox" :checked="selectedSources.has(src.id)" @change="toggleSource(src.id)" />
          <span class="pt-source-name">{{ src.name }}</span>
          <span class="pt-type-badge" :class="src.type === 'plugin' ? 'pt-type-plugin' : 'pt-type-builtin'">{{ src.type }}</span>
        </label>
      </div>
    </div>

    <!-- Test type selection -->
    <div class="pt-section">
      <div class="pt-section-header">
        <h3>{{ t('admin.ping.testTypes') }}</h3>
        <button class="pt-btn pt-btn-sm" @click="toggleAllTests">
          {{ t('admin.ping.toggleAll') }}
        </button>
      </div>
      <div class="pt-test-grid">
        <label v-for="test in ['ping', 'ping_mirror', 'search', 'preview', 'details']" :key="test"
               :class="['pt-checkbox-label', { 'pt-checkbox-disabled': testDisabled(test).value && selectedSources.size > 0 }]">
          <input type="checkbox" :checked="selectedTests.has(test)"
                 :disabled="testDisabled(test).value" @change="toggleTest(test)" />
          <span>{{ t(testLabelKey(test)) }}</span>
          <span v-if="testDisabled(test).value && selectedSources.size > 0" class="pt-disabled-note">{{ t('admin.ping.noSourcesSupport') }}</span>
        </label>
      </div>
    </div>

    <!-- Action bar -->
    <div class="pt-actions">
      <button class="pt-btn" :disabled="isRunning" @click="handleRun">
        <svg v-if="isRunning" class="pt-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
        </svg>
        <svg v-else class="pt-btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="5 3 19 12 5 21 5 3" />
        </svg>
        {{ isRunning ? t('admin.ping.testing') : t('admin.ping.runTest') }}
      </button>
      <button v-if="isRunning" class="pt-btn pt-btn-cancel" @click="handleCancel">
        {{ t('common.cancel') }}
      </button>
      <input
        v-model="customTag"
        class="pt-tag-input"
        :placeholder="t('admin.ping.tagPlaceholder')"
        :disabled="isRunning"
        @keyup.enter="handleRun"
      />
    </div>

    <!-- Error state -->
    <div v-if="loadError" class="pt-error">
      <svg class="pt-error-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10" />
        <line x1="15" y1="9" x2="9" y2="15" />
        <line x1="9" y1="9" x2="15" y2="15" />
      </svg>
      <span class="pt-error-text">{{ t('admin.ping.loadFailed', { error: loadError }) }}</span>
      <button class="pt-btn pt-btn-sm" @click="handleRetry">{{ t('admin.ping.retry') }}</button>
    </div>

    <!-- Results table -->
    <div class="pt-table-wrap">
      <table class="pt-table">
        <thead>
          <tr>
            <th class="pt-th-source">{{ t('admin.ping.colSource') }}</th>
            <th class="pt-th-status">{{ t('admin.ping.colTests') }}</th>
            <th>{{ t('admin.ping.colApiLatency') }}</th>
            <th>{{ t('admin.ping.colDownloadTime') }}</th>
            <th>{{ t('admin.ping.colSpeed') }}</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="(id, idx) in sourceList" :key="id">
            <tr
              :class="['pt-row', { 'pt-row-stripe': idx % 2 === 1, 'pt-row-expandable': true }]"
              @click="toggleExpand(id)"
              style="cursor: pointer"
            >
              <td class="pt-cell-source">
                <span class="pt-expand-icon">{{ expandedSources.has(id) ? '▾' : '▸' }}</span>
                <span class="pt-source-name">{{ getSourceName(id) }}</span>
                <span
                  class="pt-type-badge"
                  :class="getSourceType(id) === 'plugin' ? 'pt-type-plugin' : 'pt-type-builtin'"
                >
                  {{ getSourceType(id) }}
                </span>
                <span v-if="runningSources.has(id) && sourceTestResults[id]" class="pt-step-progress">
                  {{ t('admin.ping.stepProgress', {
                    n: Object.keys(sourceTestResults[id].steps).length + 1,
                    total: selectedTests.size,
                    name: sourceTestResults[id].currentStep || '...',
                  }) }}
                </span>
              </td>
              <td class="pt-cell-status">
                <div class="pt-progress-bar-wrap" :ref="(el) => registerTrack(el, id)">
                  <div class="pt-progress-bar"
                       :class="{ 'pt-progress-bar--running': runningSources.has(id), 'pt-progress-bar--done': !runningSources.has(id) && sourceTestResults[id]?.status !== 'testing' }"
                       :style="{ width: getProgressWidth(id) }">
                    <svg v-if="barGeometries[id] && barGeometries[id].width > 0 && barGeometries[id].polys.length > 0"
                         class="pt-progress-svg"
                         :viewBox="`0 0 ${barGeometries[id].width} ${BAR_H}`"
                         :style="{ width: barGeometries[id].width + 'px' }"
                         shape-rendering="geometricPrecision">
                      <g v-for="poly in barGeometries[id].polys"
                         :key="poly.key"
                         :class="'pt-progress-seg--' + poly.status">
                        <title>{{ poly.label }}</title>
                        <polygon :points="poly.points" shape-rendering="geometricPrecision" />
                      </g>
                      <line v-for="seam in barGeometries[id].seams"
                            :key="seam.key"
                            class="pt-progress-seam"
                            :x1="seam.x1" :y1="seam.y1" :x2="seam.x2" :y2="seam.y2" />
                    </svg>
                  </div>
                </div>
              </td>
              <td class="pt-cell-num">{{ formatMs(sourceTestResults[id]?.steps?.['ping']?.latency_ms ?? results[id]?.api_latency_ms) }}</td>
              <td class="pt-cell-num">{{ formatMs(sourceTestResults[id]?.steps?.['preview']?.latency_ms ?? results[id]?.download_time_ms) }}</td>
              <td class="pt-cell-num">{{ formatSpeed(sourceTestResults[id]?.steps?.['preview']?.speed_kbps ?? results[id]?.speed_kbps) }}</td>
            </tr>
            <tr v-if="expandedSources.has(id)" class="pt-expanded-row">
              <td colspan="5">
                <div class="pt-step-details">
                  <div v-if="sourceTestResults[id]" class="pt-steps">
                    <div v-for="(step, stepName) in sourceTestResults[id].steps" :key="stepName" class="pt-step-item">
                      <span class="pt-step-dot" :class="step.ok ? 'pt-dot-ok' : 'pt-dot-error'"></span>
                      <span class="pt-step-name">{{ stepName }}</span>
                      <span v-if="step.latency_ms != null" class="pt-step-latency">{{ step.latency_ms }} ms</span>
                      <span v-if="step.status_code" class="pt-step-code">HTTP {{ step.status_code }}</span>
                      <span v-if="step.size_bytes != null" class="pt-step-size">{{ formatSize(step.size_bytes) }}</span>
                      <span v-if="step.speed_kbps != null" class="pt-step-speed">{{ step.speed_kbps.toFixed(1) }} KB/s</span>
                      <span v-if="step.result_count != null" class="pt-step-count">{{ t('admin.ping.results', { count: step.result_count }) }}</span>
                      <span v-if="step.tag_used" class="pt-step-tag">{{ t('admin.ping.tagLabel', { tag: step.tag_used }) }}</span>
                      <span v-if="step.error" class="pt-step-error-text">{{ step.error }}</span>
                    </div>
                  </div>
                  <div v-else class="pt-empty-steps">{{ t('admin.ping.noResults') }}</div>
                </div>
              </td>
            </tr>
          </template>
          <tr v-if="sourceList.length === 0 && !loadError" class="pt-row-empty">
            <td colspan="5" class="pt-empty">{{ t('admin.ping.noSources') }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
/* ─── Design tokens (matches base.css / admin.css) ─── */
.ping-test-page {
  padding: 28px 32px;
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  height: 100%;
  overflow-y: auto;
}

/* ─── Header ─── */
.pt-header {
  margin-bottom: 20px;
}

.pt-title {
  font-family: var(--font);
  font-size: 22px;
  font-weight: 700;
  color: var(--text);
  margin: 0 0 12px;
  display: flex;
  align-items: center;
  gap: 10px;
}

.pt-title-icon {
  width: 24px;
  height: 24px;
  color: var(--accent);
  flex-shrink: 0;
}

.pt-summary {
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 13px;
  color: var(--text2);
}

.pt-summary-ok {
  color: var(--success);
}

.pt-summary-error {
  color: var(--danger);
}

.pt-summary-dim {
  opacity: 0.6;
}


/* ─── Progress bar (single, per-row) ─── */
.pt-progress-bar-wrap {
  width: 100%;
  height: 20px;
  background: var(--pt-track);
  border-radius: 4px;
  overflow: hidden;
  position: relative;
}

.pt-progress-bar {
  height: 100%;
  transition: width 0.3s ease;
  /* Клип по ширине заполнения: SVG отрисован на всю ширину трека (деления
     зафиксированы), а растущий бар просто «открывает» сегменты слева направо. */
  overflow: hidden;
}

.pt-progress-bar--running {
  background: linear-gradient(90deg, var(--surface2) 25%, var(--surface3) 50%, var(--surface2) 75%);
  background-size: 200% 100%;
  animation: lbShimmer 1.5s infinite;
}

.pt-progress-bar--done {
  background: transparent;
}

.pt-progress-svg {
  display: block;
  height: 100%;
  shape-rendering: geometricPrecision;
}

.pt-progress-svg polygon {
  shape-rendering: geometricPrecision;
}

.pt-progress-seg--ok {
  fill: var(--pt-ok);
}

.pt-progress-seg--error {
  fill: var(--pt-err);
}

.pt-progress-seg--running {
  fill: var(--pt-run);
  animation: seg-pulse 1.2s ease-in-out infinite;
}

.pt-progress-seg--idle {
  fill: var(--pt-idle);
}

.pt-progress-seam {
  stroke: rgba(0, 0, 0, 0.55);
  stroke-width: 1;
}

@keyframes lbShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

@keyframes seg-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

/* ─── Actions ─── */
.pt-actions {
  margin-bottom: 20px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.pt-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: all var(--transition);
}

.pt-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.pt-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.pt-btn-sm {
  padding: 6px 14px;
  font-size: 13px;
}

.pt-btn-icon {
  width: 16px;
  height: 16px;
}

/* ─── Spinner ─── */
.pt-spinner {
  width: 16px;
  height: 16px;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* ─── Error ─── */
.pt-error {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger) 30%, transparent);
  border-radius: var(--radius);
  margin-bottom: 20px;
  font-size: 13px;
  color: var(--danger);
}

.pt-error-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.pt-error-text {
  flex: 1;
}

/* ─── Table ─── */
.pt-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
}

.pt-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 14px;
  table-layout: fixed;
}

.pt-table thead tr {
  background: var(--surface);
}

.pt-table th {
  text-align: left;
  padding: 12px 16px;
  font-weight: 600;
  font-size: 11px;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}

.pt-table td {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  vertical-align: middle;
  overflow-wrap: break-word;
  word-wrap: break-word;
}

.pt-table tr:last-child td {
  border-bottom: none;
}

/* Column widths */
.pt-th-source,
.pt-cell-source {
  width: 35%;
}

.pt-th-status,
.pt-cell-status {
  width: 18%;
}

/* ─── Row stripes ─── */
.pt-row-stripe td {
  background: var(--surface2);
}

.pt-row:hover td {
  background: var(--accent-glow);
}

.pt-row-empty td {
  border-bottom: none;
}

.pt-empty {
  text-align: center;
  padding: 32px 16px !important;
  color: var(--text2);
  font-style: italic;
}

/* ─── Source cell ─── */
.pt-cell-source {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pt-source-name {
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
}

/* Fix: table cells are not flex containers — use inner span */
.pt-table td.pt-cell-source {
  display: table-cell;
}

.pt-table td.pt-cell-source .pt-source-name,
.pt-table td.pt-cell-source .pt-type-badge {
  display: inline;
}

/* ─── Type badge ─── */
.pt-type-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 20px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.3px;
}

.pt-type-builtin {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--accent);
}

.pt-type-plugin {
  background: color-mix(in srgb, var(--warning) 18%, transparent);
  color: var(--warning);
}

/* ─── Status badge ─── */
.pt-status-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: 20px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.pt-status-icon {
  font-size: 10px;
  line-height: 1;
}

.pt-status-ok {
  background: color-mix(in srgb, var(--success) 18%, transparent);
  color: var(--success);
}

.pt-status-error {
  background: color-mix(in srgb, var(--danger) 18%, transparent);
  color: var(--danger);
}

.pt-status-testing {
  background: color-mix(in srgb, var(--warning) 18%, transparent);
  color: var(--warning);
  animation: pulse-badge 1.2s ease-in-out infinite;
}

.pt-status-skipped {
  background: color-mix(in srgb, var(--text2) 12%, transparent);
  color: var(--text2);
}

@keyframes pulse-badge {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.6; }
}

/* ─── Numeric cells ─── */
.pt-cell-num {
  font-variant-numeric: tabular-nums;
  color: var(--text);
  text-align: right;
  white-space: nowrap;
}

/* ─── Tag cell ─── */
.pt-cell-tag {
  white-space: nowrap;
}

.pt-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--surface3);
  color: var(--accent);
  font-family: 'IBM Plex Sans', monospace;
  font-size: 12px;
  font-weight: 500;
}

.pt-dim {
  color: var(--text2);
}

/* ─── Sections (source & test checkboxes) ─── */
.pt-section {
  margin-bottom: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  padding: 16px;
}

.pt-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.pt-section-header h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.pt-source-grid,
.pt-test-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 8px;
}

.pt-checkbox-label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background var(--transition);
  font-size: 13px;
}

.pt-checkbox-label:hover {
  background: var(--accent-glow);
}

.pt-checkbox-label input[type='checkbox'] {
  accent-color: var(--accent);
  width: 16px;
  height: 16px;
  cursor: pointer;
}

.pt-checkbox-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.pt-checkbox-disabled:hover {
  background: transparent;
}

.pt-disabled-note {
  font-size: 11px;
  color: var(--text2);
  font-style: italic;
}

/* ─── Expandable rows ─── */
.pt-row-expandable td {
  cursor: pointer;
}

.pt-expand-icon {
  display: inline-block;
  width: 16px;
  text-align: center;
  color: var(--text2);
  font-size: 12px;
  flex-shrink: 0;
}

.pt-expanded-row td {
  padding: 0 !important;
  border-bottom: 1px solid var(--border);
}

.pt-step-details {
  padding: 12px 16px 12px 40px;
  background: var(--surface2);
}

.pt-steps {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pt-step-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}

.pt-step-item:last-child {
  border-bottom: none;
}

.pt-step-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
}

.pt-step-ok {
  background: color-mix(in srgb, var(--success) 18%, transparent);
  color: var(--success);
}

.pt-step-error {
  background: color-mix(in srgb, var(--danger) 18%, transparent);
  color: var(--danger);
}

.pt-step-name {
  font-weight: 600;
  color: var(--text);
  min-width: 60px;
}

.pt-step-latency,
.pt-step-code,
.pt-step-size,
.pt-step-speed,
.pt-step-count {
  color: var(--text2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.pt-step-tag {
  color: var(--accent);
  font-family: 'IBM Plex Sans', monospace;
  font-size: 12px;
}

.pt-step-error-text {
  color: var(--danger);
  font-size: 12px;
  font-style: italic;
}

.pt-empty-steps {
  color: var(--text2);
  font-style: italic;
  font-size: 13px;
  padding: 4px 0;
}

/* ─── Step progress (inline in source cell) ─── */
.pt-step-progress {
  font-size: 11px;
  color: var(--warning);
  margin-left: 4px;
  white-space: nowrap;
}

/* ─── Tag input ─── */
.pt-tag-input {
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  width: 160px;
  transition: border-color var(--transition);
  margin-left: auto;
}

.pt-tag-input:focus {
  outline: none;
  border-color: var(--accent);
}

.pt-tag-input:disabled {
  opacity: 0.5;
}

/* ─── Cancel button ─── */
.pt-btn-cancel {
  border-color: var(--danger);
  color: var(--danger);
}

.pt-btn-cancel:hover {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-color: var(--danger);
}

/* ─── Step dot in expanded rows ─── */
.pt-step-dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
}

/* ─── prefers-reduced-motion: бесконечные анимации отключены ─── */
@media (prefers-reduced-motion: reduce) {
  .pt-progress-bar--running,
  .pt-progress-seg--running,
  .pt-spinner,
  .pt-status-testing {
    animation: none !important;
  }
}

/* ─── Responsive ─── */
@media (max-width: 768px) {
  .ping-test-page {
    padding: 16px;
  }

  .pt-title {
    font-size: 18px;
  }

  .pt-summary {
    flex-wrap: wrap;
    gap: 8px;
  }
}
</style>
