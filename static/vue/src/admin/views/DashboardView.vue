<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowClockwise,
  PhWarning,
  PhFiles,
  PhBookBookmark,
  PhDatabase,
  PhTag,
  PhTagSimple,
  PhUsers,
  PhChartLine,
  PhGauge,
  PhWarningCircle,
  PhPulse,
  PhDevices,
  PhDownloadSimple,
  PhClockCounterClockwise,
  PhImage,
  PhVideo,
  PhMusicNote,
  PhFile,
} from '@phosphor-icons/vue'
import type { EChartsOption } from 'echarts'
import { useAdminStore, type MetricsHistoryPoint, type RecentActivityItem } from '../stores/useAdminStore'
import { useECharts } from '../composables/useECharts'
import { useTilt } from '../composables/fx/tilt'
import { useCountUp } from '../composables/fx/countUp'
import FileViewerModal, { type ViewerFile } from '../components/FileViewerModal.vue'
import VaultBadge from '../components/VaultBadge.vue'
import { isSfwMasked, revealFile } from '../../shared/sfw'
import SfwPlate from '../../shared/sfw/SfwPlate.vue'

const { t, locale } = useI18n()
const store = useAdminStore()

const loading = computed(() => store.loading)
const loadError = computed(() => store.error)
const recentActivity = computed(() => store.recentActivity)
const updatedAt = ref('')

/* Иконка типа файла для списка Recent activity: по расширению mime-типа
   выбирается визуальный префикс — изображение/видео/аудио/файл. */
function fileIcon(filetype: string): Component {
  const t = filetype.toLowerCase()
  if (t.startsWith('image')) return PhImage
  if (t.startsWith('video')) return PhVideo
  if (t.startsWith('audio')) return PhMusicNote
  return PhFile
}

/* URL превью. Раньше здесь читался `window.MediaVaultAPI` (легаси-глобал из
   `src/shell/mvApi.ts`); тот файл удалён 2026-11-15 вместе с `templates/base.html`,
   а `MediaVaultAPI.thumbnailUrl` давал РОВНО этот URL плюс `&cb=<cacheBuster>` из
   `window.CONFIG` — а `CONFIG` на `/admin` не существовал никогда (`base.html`
   был единственным эмиттером `#mv-boot-config`, и admin.html его не наследовал),
   так что `_cb()` всегда возвращал пустую строку. Ветка была тождественна
   фолбэку, поэтому она убрана, а не оставлена «на всякий случай». */
function thumbnailUrl(path: string): string {
  return `/api/thumbnail?path=${encodeURIComponent(path)}`
}

/* Видео: /api/thumbnail для видеофайлов отвечает 404 (`routes/media.py`
   падает в `if ext in _VIDEO_EXTS: raise HTTPException(404)` после того,
   как `get_thumbnail` вернул None), поэтому <img> для видео — это гарантированно
   битая картинка и лишний запрос. Признак берём из payload: `files.type`
   приходит как `filetype` = 'video' (живая БД), а на случай иного
   источника — по расширению, как это делает `composables/useReaderMode.ts`
   (VIDEO_EXTS = список из `src/app/config.py`). */
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.avi', '.mkv'])

function isVideoItem(item: RecentActivityItem): boolean {
  if (item.filetype.toLowerCase().startsWith('video')) return true
  const dot = item.path.lastIndexOf('.')
  return dot !== -1 && VIDEO_EXTS.has(item.path.slice(dot).toLowerCase())
}

/* ids элементов, чьё превью не загрузилось (битая миниатюра) — фолбэк на иконку. */
const thumbFailed = ref<Set<number>>(new Set())

function onThumbError(id: number): void {
  thumbFailed.value.add(id)
}

/* Вьюер (F2): клик по recent-item открывает модалку с ComicViewer
   (видео → <video controls>, картинки → lightbox-стиль), НЕ window.open.
   Хранится ИНДЕКС открытого файла против ПОЛНОГО recentActivity (не
   visibleItems — там slice(0, gridCols*3), что давало бы off-by-N для
   стрелок); null = модалка закрыта. */
const viewerIndex = ref<number | null>(null)

/* Файлы для модалки: полный recent-список, пока модалка открыта. */
const viewerFiles = computed<ViewerFile[]>(() => (viewerIndex.value === null ? [] : recentActivity.value))

function openActivityFile(item: RecentActivityItem): void {
  if (!item.path) return
  const idx = recentActivity.value.indexOf(item)
  if (idx === -1) return
  viewerIndex.value = idx
}

/* ── SFW mode ──────────────────────────────────────────────────────────────
   The card is the SAME control in both states (the gallery tile's rule): while
   masked, activating it reveals THIS thumbnail and stops — it must not open the
   full-size viewer, because that would hand the photo over in one click. The
   second activation opens the viewer exactly as before.

   ── MASKED UNLESS REVEALED: the mask follows the FILE, never the paint ──────
   `item.path` is the reveal key the gallery and the lightbox both use, and the
   mask is keyed on it alone. It deliberately does NOT ask whether this row's box
   happens to paint a picture:

     · a video draws a play icon (no `/api/thumbnail` request at all), and
     · a thumbnail that errored draws a file icon,

   and both used to escape the mask entirely. That is the defect the owner found:
   the four videos in this corpus sit at the START of `recent_activity`, so one of
   them WAS the top-right tile of the first row — the single legible box on an
   otherwise veiled board. "Masked if the picture happened to load" is not a rule
   a privacy switch can keep: the moment a preview 404s, times out or is offscreen
   and lazy, the row announces itself. So the row is masked on identity, the plate
   is drawn on identity, and the icon placeholder is blurred by the same CSS rule
   as the `<img>` (see the stylesheet) — no row is ever the exception. */
function isMasked(item: RecentActivityItem): boolean {
  return !!item.path && isSfwMasked(item.path)
}

function activateRecent(item: RecentActivityItem): void {
  if (!item.path) return
  if (isMasked(item)) {
    revealFile(item.path)
    return
  }
  openActivityFile(item)
}

// ── Recent files grid ──
// 3 ряда × N колонок: число колонок = сколько карточек влезает в контейнер
// грида (auto-fill с minmax(160px,1fr) и gap 12px). GridCols определяется
// ResizeObserver'ом на контейнере, visibleItems — первые cols*3 записей.
// Формула колонок повторяет расчёт CSS auto-fill: (W + gap) / (min + gap).
const GRID_MIN = 160
const GRID_GAP = 12

const recentGridEl = ref<HTMLElement | null>(null)
const gridCols = ref(4)
let recentGridRo: ResizeObserver | null = null

function updateGridCols(): void {
  const el = recentGridEl.value
  if (!el) return
  gridCols.value = Math.max(1, Math.floor((el.clientWidth + GRID_GAP) / (GRID_MIN + GRID_GAP)))
}

function setRecentGridEl(el: unknown): void {
  const node = el as HTMLElement | null
  if (!node || node === recentGridEl.value) return
  recentGridEl.value = node
  if (!recentGridRo && typeof ResizeObserver !== 'undefined') {
    recentGridRo = new ResizeObserver(updateGridCols)
    recentGridRo.observe(node)
  }
  updateGridCols()
}

const visibleItems = computed(() => recentActivity.value.slice(0, gridCols.value * 3))

// ── Chart refs + composables ──
const requestsEl = ref<HTMLElement | null>(null)
const latencyEl = ref<HTMLElement | null>(null)
const errorsEl = ref<HTMLElement | null>(null)
const sourcesEl = ref<HTMLElement | null>(null)
const devicesEl = ref<HTMLElement | null>(null)
const downloadsEl = ref<HTMLElement | null>(null)

/* Chart-карточки: очень лёгкий tilt (магнитинг к курсору, ≤1°) — иначе
   дашборд выглядит мёртвым. Точка покоя стандартная (центр), свечения нет. */
const chartCardEls = ref<(HTMLElement | null)[]>([])

function setChartCardEl(el: unknown): void {
  const node = el as HTMLElement | null
  if (!node) return
  const index = Number(node.dataset.chartIndex)
  if (Number.isInteger(index) && index >= 0) chartCardEls.value[index] = node
}

for (let i = 0; i < 6; i++) {
  useTilt(computed(() => chartCardEls.value[i] ?? null), { maxDeg: 1 })
}

const requests = useECharts(requestsEl)
const latency = useECharts(latencyEl)
const errors = useECharts(errorsEl)
const sources = useECharts(sourcesEl)
const devices = useECharts(devicesEl)
const downloads = useECharts(downloadsEl)

// ── Данные из снапшота ──
function num(key: string): number {
  const v = store.metrics[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

interface Kpi {
  label: string
  raw: number
  unit?: string
  icon: Component
}

function formatBytes(n: number): { value: number; unit: string } {
  if (n <= 0) return { value: 0, unit: 'MB' }
  const mb = n / 1024 / 1024
  if (mb >= 1024) return { value: Math.round((mb / 1024) * 10) / 10, unit: 'GB' }
  return { value: Math.round(mb * 10) / 10, unit: 'MB' }
}

const kpis = computed<Kpi[]>(() => {
  const db = formatBytes(num('db_size_bytes'))
  return [
    { label: t('admin.dashboard.kpiFiles'), raw: Math.round(num('files_total')), icon: PhFiles },
    { label: t('admin.dashboard.kpiComics'), raw: Math.round(num('comics_total')), icon: PhBookBookmark },
    { label: t('admin.dashboard.kpiDbSize'), raw: db.value, unit: db.unit, icon: PhDatabase },
    {
      label: t('admin.dashboard.kpiTagged'),
      raw: Math.round(Math.max(0, num('files_total') - num('untagged_files_total'))),
      icon: PhTag,
    },
    { label: t('admin.dashboard.kpiUntagged'), raw: Math.round(num('untagged_files_total')), icon: PhTagSimple },
    { label: t('admin.dashboard.kpiUsers'), raw: Math.round(num('users_total')), icon: PhUsers },
  ]
})

/* KPI-карточки: tilt (≤5°) + spotlight (--mx/--my) + count-up (активная локаль).
   Рефы через стабильные функции с data-kpi-index — инлайн-функции в v-for
   пересоздавались бы каждый рендер и рестартовали бы count-up с нуля. */
const kpiCardEls = ref<(HTMLElement | null)[]>([])
const kpiValueEls = ref<(HTMLElement | null)[]>([])

function setKpiCardEl(el: unknown): void {
  const node = el as HTMLElement | null
  if (!node) return
  const index = Number(node.dataset.kpiIndex)
  if (Number.isInteger(index) && index >= 0) kpiCardEls.value[index] = node
}

function setKpiValueEl(el: unknown): void {
  const node = el as HTMLElement | null
  if (!node) return
  const index = Number(node.dataset.kpiIndex)
  if (Number.isInteger(index) && index >= 0) kpiValueEls.value[index] = node
}

for (let i = 0; i < kpis.value.length; i++) {
  useTilt(computed(() => kpiCardEls.value[i] ?? null), { maxDeg: 5, restX: 25, restY: 45 })
  useCountUp(computed(() => kpiValueEls.value[i] ?? null), computed(() => kpis.value[i]?.raw ?? 0), {
    locale: locale.value,
  })
}

// ── Производные серии для графиков ──
function historyByName(name: string): MetricsHistoryPoint[] {
  return store.history.filter((p) => p.name === name).sort((a, b) => a.ts - b.ts)
}

const requestsData = computed(() => {
  const rows = historyByName('http_requests_total')
  const out: { ts: number; rate: number }[] = []
  for (let i = 1; i < rows.length; i++) {
    const dt = rows[i].ts - rows[i - 1].ts
    if (dt <= 0) continue
    const dv = Math.max(0, rows[i].value - rows[i - 1].value)
    out.push({ ts: rows[i].ts, rate: (dv / dt) * 60 })
  }
  return out
})

const errorsData = computed(() => historyByName('http_errors_total'))

const latencyData = computed(() => {
  const buckets = store.metrics.latency_buckets
  if (!Array.isArray(buckets)) return []
  const rows = buckets as { le: string; count: number }[]
  const out: { le: string; count: number }[] = []
  let prev = 0
  for (const b of rows) {
    out.push({ le: b.le, count: Math.max(0, b.count - prev) })
    prev = b.count
  }
  return out
})

const sourcesData = computed(() => {
  const status = store.metrics.source_status
  if (typeof status !== 'object' || status === null) return []
  return Object.entries(status as Record<string, number>).map(([site, v]) => ({ site, up: v > 0 }))
})

const devicesData = computed(() => {
  const d = store.metrics.logins_by_device
  if (typeof d !== 'object' || d === null) return []
  return Object.entries(d as Record<string, number>).map(([device, count]) => ({ device, count }))
})

const downloadsData = computed(() => {
  const d = store.metrics.downloads_by_site
  if (typeof d !== 'object' || d === null) return []
  return Object.entries(d as Record<string, number>).map(([site, count]) => ({ site, count }))
})

// ── Тема: цвета из CSS-переменных base.css (data-theme на <html>) ──
interface ThemeColors {
  text: string
  text2: string
  border: string
  accent: string
  success: string
  danger: string
}

function cssColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function theme(): ThemeColors {
  return {
    text: cssColor('--text', '#e0e0e0'),
    text2: cssColor('--text2', '#999'),
    border: cssColor('--border', '#333'),
    accent: cssColor('--accent', '#64b5f6'),
    success: cssColor('--success', '#66bb6a'),
    danger: cssColor('--danger', '#ef5350'),
  }
}

// ── Опции ECharts ──
function timeLineOption(data: [number, number][], color: string): EChartsOption {
  const th = theme()
  return {
    tooltip: { trigger: 'axis', appendToBody: true },
    grid: { left: 48, right: 16, top: 16, bottom: 32 },
    xAxis: { type: 'time', axisLabel: { color: th.text2 }, axisLine: { lineStyle: { color: th.border } } },
    yAxis: { type: 'value', axisLabel: { color: th.text2 }, splitLine: { lineStyle: { color: th.border } } },
    series: [
      {
        type: 'line',
        symbol: 'none',
        smooth: true,
        lineStyle: { color, width: 2 },
        areaStyle: { opacity: 0.15, color },
        data,
      },
    ],
  }
}

function barOption(categories: string[], values: number[], color: string): EChartsOption {
  const th = theme()
  return {
    tooltip: { trigger: 'axis', appendToBody: true },
    grid: { left: 48, right: 16, top: 16, bottom: 32 },
    xAxis: {
      type: 'category',
      data: categories,
      axisLabel: { color: th.text2, interval: 0, rotate: categories.length > 4 ? 20 : 0 },
      axisLine: { lineStyle: { color: th.border } },
    },
    yAxis: { type: 'value', axisLabel: { color: th.text2 }, splitLine: { lineStyle: { color: th.border } } },
    series: [{ type: 'bar', barWidth: '46%', data: values, itemStyle: { color } }],
  }
}

function requestsOption(): EChartsOption {
  return timeLineOption(
    requestsData.value.map((p) => [p.ts * 1000, +p.rate.toFixed(2)]),
    theme().accent,
  )
}

function errorsOption(): EChartsOption {
  return timeLineOption(errorsData.value.map((p) => [p.ts * 1000, p.value]), theme().danger)
}

function latencyOption(): EChartsOption {
  return barOption(
    latencyData.value.map((b) => b.le),
    latencyData.value.map((b) => b.count),
    theme().accent,
  )
}

function sourcesOption(): EChartsOption {
  const th = theme()
  return {
    tooltip: { trigger: 'axis', appendToBody: true },
    grid: { left: 48, right: 16, top: 16, bottom: 40 },
    xAxis: {
      type: 'category',
      data: sourcesData.value.map((s) => s.site),
      axisLabel: { color: th.text2, interval: 0, rotate: 20 },
      axisLine: { lineStyle: { color: th.border } },
    },
    yAxis: { type: 'value', min: 0, max: 1, axisLabel: { color: th.text2 }, splitLine: { lineStyle: { color: th.border } } },
    series: [
      {
        type: 'bar',
        barWidth: '46%',
        data: sourcesData.value.map((s) => ({
          value: s.up ? 1 : 0,
          itemStyle: { color: s.up ? th.success : th.danger },
        })),
      },
    ],
  }
}

function devicesOption(): EChartsOption {
  const th = theme()
  return {
    tooltip: { trigger: 'item', appendToBody: true },
    series: [
      {
        type: 'pie',
        radius: ['42%', '68%'],
        label: { color: th.text2 },
        data: devicesData.value.map((d) => ({ name: d.device, value: d.count })),
      },
    ],
  }
}

function downloadsOption(): EChartsOption {
  const th = theme()
  return {
    tooltip: { trigger: 'item', appendToBody: true },
    series: [
      {
        type: 'pie',
        radius: ['42%', '68%'],
        label: { color: th.text2 },
        data: downloadsData.value.map((d) => ({ name: d.site, value: d.count })),
      },
    ],
  }
}

// ── Рендер ──
function renderRequests(): void {
  if (requestsData.value.length === 0) {
    requests.dispose()
    return
  }
  requests.init()
  requests.setOption(requestsOption())
}

function renderLatency(): void {
  if (latencyData.value.length === 0) {
    latency.dispose()
    return
  }
  latency.init()
  latency.setOption(latencyOption())
}

function renderErrors(): void {
  if (errorsData.value.length === 0) {
    errors.dispose()
    return
  }
  errors.init()
  errors.setOption(errorsOption())
}

function renderSources(): void {
  if (sourcesData.value.length === 0) {
    sources.dispose()
    return
  }
  sources.init()
  sources.setOption(sourcesOption())
}

function renderDevices(): void {
  if (devicesData.value.length === 0) {
    devices.dispose()
    return
  }
  devices.init()
  devices.setOption(devicesOption())
}

function renderDownloads(): void {
  if (downloadsData.value.length === 0) {
    downloads.dispose()
    return
  }
  downloads.init()
  downloads.setOption(downloadsOption())
}

function renderCharts(): void {
  renderRequests()
  renderLatency()
  renderErrors()
  renderSources()
  renderDevices()
  renderDownloads()
}

async function refresh(): Promise<void> {
  await store.loadDashboard()
  updatedAt.value = new Date().toLocaleTimeString()
  await nextTick()
  renderCharts()
}

/* Ре-рендер ECharts при смене темы (волна в AdminApp диспатчит событие). */
function onThemeChanged(): void {
  renderCharts()
}

onMounted(() => {
  window.addEventListener('admin-theme-changed', onThemeChanged)
  void refresh()
})

onUnmounted(() => {
  window.removeEventListener('admin-theme-changed', onThemeChanged)
  recentGridRo?.disconnect()
  recentGridRo = null
})
</script>

<template>
  <div class="dash-page fx-stagger">
    <div class="dash-header">
      <h1 class="dash-title">{{ t('admin.title.dashboard') }}</h1>
      <div class="dash-header-right">
        <VaultBadge />
        <span v-if="updatedAt" class="dash-updated">{{ t('admin.dashboard.updated') }}: {{ updatedAt }}</span>
        <button class="dash-btn" :disabled="loading" data-ripple @click="refresh">
          <PhArrowClockwise class="dash-btn-icon" :class="{ 'dash-spin': loading }" />
          {{ t('admin.dashboard.refresh') }}
        </button>
      </div>
    </div>

    <div v-if="loadError" class="dash-banner dash-banner-error">
      <PhWarning class="dash-banner-icon" />
      <span>{{ loadError }}</span>
    </div>

    <div class="dash-kpis fx-stagger">
      <div
        v-for="(k, i) in kpis"
        :key="k.label"
        class="dash-kpi"
        :data-kpi-index="i"
        :ref="setKpiCardEl"
        data-ripple
      >
        <span class="dash-kpi-label">
          <component :is="k.icon" class="dash-kpi-label-icon" />
          {{ k.label }}
        </span>
        <span class="dash-kpi-value">
          <span :data-kpi-index="i" :ref="setKpiValueEl">0</span> <span v-if="k.unit" class="dash-kpi-unit">{{ k.unit }}</span>
        </span>
      </div>
    </div>

    <div class="dash-charts fx-stagger">
      <div class="dash-chart-card" data-chart-index="0" :ref="setChartCardEl" data-ripple>
        <h3 class="dash-chart-title"><PhChartLine class="dash-chart-title-icon" />{{ t('admin.dashboard.chartRequests') }}</h3>
        <div v-if="requestsData.length === 0" class="dash-chart-empty">{{ t('admin.dashboard.noData') }}</div>
        <div v-else ref="requestsEl" class="dash-chart"></div>
      </div>

      <div class="dash-chart-card" data-chart-index="1" :ref="setChartCardEl" data-ripple>
        <h3 class="dash-chart-title"><PhGauge class="dash-chart-title-icon" />{{ t('admin.dashboard.chartLatency') }}</h3>
        <div v-if="latencyData.length === 0" class="dash-chart-empty">{{ t('admin.dashboard.noData') }}</div>
        <div v-else ref="latencyEl" class="dash-chart"></div>
      </div>

      <div class="dash-chart-card" data-chart-index="2" :ref="setChartCardEl" data-ripple>
        <h3 class="dash-chart-title"><PhWarningCircle class="dash-chart-title-icon" />{{ t('admin.dashboard.chartErrors') }}</h3>
        <div v-if="errorsData.length === 0" class="dash-chart-empty">{{ t('admin.dashboard.noData') }}</div>
        <div v-else ref="errorsEl" class="dash-chart"></div>
      </div>

      <div class="dash-chart-card" data-chart-index="3" :ref="setChartCardEl" data-ripple>
        <h3 class="dash-chart-title"><PhPulse class="dash-chart-title-icon" />{{ t('admin.dashboard.chartSources') }}</h3>
        <div v-if="sourcesData.length === 0" class="dash-chart-empty">{{ t('admin.dashboard.noData') }}</div>
        <div v-else ref="sourcesEl" class="dash-chart"></div>
      </div>

      <div class="dash-chart-card" data-chart-index="4" :ref="setChartCardEl" data-ripple>
        <h3 class="dash-chart-title"><PhDevices class="dash-chart-title-icon" />{{ t('admin.dashboard.chartDevices') }}</h3>
        <div v-if="devicesData.length === 0" class="dash-chart-empty">{{ t('admin.dashboard.noData') }}</div>
        <div v-else ref="devicesEl" class="dash-chart"></div>
      </div>

      <div class="dash-chart-card" data-chart-index="5" :ref="setChartCardEl" data-ripple>
        <h3 class="dash-chart-title"><PhDownloadSimple class="dash-chart-title-icon" />{{ t('admin.dashboard.chartDownloads') }}</h3>
        <div v-if="downloadsData.length === 0" class="dash-chart-empty">{{ t('admin.dashboard.noData') }}</div>
        <div v-else ref="downloadsEl" class="dash-chart"></div>
      </div>
    </div>

    <div class="dash-activity">
      <h3 class="dash-activity-title"><PhClockCounterClockwise class="dash-activity-title-icon" />{{ t('admin.dashboard.recentActivity') }}</h3>
      <div v-if="recentActivity.length === 0" class="dash-chart-empty">{{ t('admin.dashboard.emptyActivity') }}</div>
      <div v-else class="dash-recent-grid" :ref="setRecentGridEl">
        <div
          v-for="item in visibleItems"
          :key="item.id"
          class="dash-recent-item"
          :class="{ 'dash-recent-item--link': item.path }"
          :data-path="item.path"
          :data-sfw-mask="isMasked(item) ? 'true' : 'false'"
          :role="item.path ? 'button' : undefined"
          :tabindex="item.path ? 0 : undefined"
          @click="activateRecent(item)"
          @keydown.enter.prevent="activateRecent(item)"
          @keydown.space.prevent="activateRecent(item)"
        >
          <div class="dash-recent-thumb">
            <img
              v-if="item.path && !isVideoItem(item) && !thumbFailed.has(item.id)"
              :src="thumbnailUrl(item.path)"
              :alt="item.filename"
              loading="lazy"
              @error="onThumbError(item.id)"
            />
            <PhVideo v-else-if="isVideoItem(item)" class="dash-recent-video-icon" aria-hidden="true" />
            <component :is="fileIcon(item.filetype)" v-else class="dash-recent-file-icon" />
            <span v-if="isMasked(item)" class="dash-recent-sfw">
              <SfwPlate :interactive="false" />
            </span>
          </div>
          <span class="dash-recent-filename" :title="item.filename">{{ item.filename }}</span>
          <span class="dash-recent-meta">{{ t('admin.dashboard.addedAt') }}: {{ item.added_at }}</span>
        </div>
      </div>
    </div>

    <FileViewerModal :files="viewerFiles" :initial-index="viewerIndex ?? 0" @close="viewerIndex = null" />
  </div>
</template>

<style scoped>
.dash-page {
  padding: 28px 32px;
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  height: 100%;
  overflow-y: auto;
}

/* ─── Header ─── */
.dash-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 20px;
}

.dash-title {
  font-size: 22px;
  font-weight: 700;
  margin: 0;
}

.dash-header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.dash-updated {
  font-size: 12px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.dash-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: var(--font);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all var(--transition);
  white-space: nowrap;
}

.dash-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.dash-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.dash-btn-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.dash-spin {
  animation: dash-rotate 0.8s linear infinite;
}

@keyframes dash-rotate {
  to {
    transform: rotate(360deg);
  }
}

/* ─── Banner ─── */
.dash-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: var(--radius);
  margin-bottom: 16px;
  font-size: 13px;
}

.dash-banner-error {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger) 30%, transparent);
  color: var(--danger);
}

.dash-banner-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

/* ─── KPI ─── */
.dash-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}

/* tilt (transform через useTilt) + spotlight-пятно за курсором (--mx/--my).
   Пятно прямо на фоне карточки (без бокса/рамок). Точка покоя (restX/restY,
   задаётся в useTilt) смещена влево — под label+value; при наведении пятно
   следует за курсором, на pointerleave возвращается под текст. */
.dash-kpi {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 14px;
  position: relative;
  overflow: hidden;
  will-change: transform;
  background:
    radial-gradient(600px circle at var(--mx, 25%) var(--my, 50%), var(--accent-glow), transparent 65%),
    var(--surface);
}

.dash-kpi-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.dash-kpi-label-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--accent);
  opacity: 0.85;
}

.dash-kpi-value {
  font-size: 24px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.dash-kpi-unit {
  font-size: 13px;
  font-weight: 600;
  color: var(--text2);
  margin-left: 2px;
}

/* ─── Charts ─── */
.dash-charts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}

/* position/overflow — контейнер для ripple-инка (волна по клику, как на KPI).
   Тултипы ECharts вынесены в body через appendToBody в опциях — иначе их
   обрезал бы overflow:hidden. */
.dash-chart-card {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  padding: 14px 16px;
  position: relative;
  overflow: hidden;
}

.dash-chart-title {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0 0 10px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.dash-chart-title-icon {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: var(--accent);
  opacity: 0.85;
}

.dash-chart {
  height: 220px;
  width: 100%;
}

.dash-chart-empty {
  height: 220px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text2);
  font-size: 13px;
  font-style: italic;
}

/* ─── Recent activity ─── */
.dash-activity {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  padding: 16px;
}

.dash-activity-title {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0 0 10px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.dash-activity-title-icon {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: var(--accent);
  opacity: 0.85;
}

.dash-recent-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 12px;
}

.dash-recent-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: var(--radius);
  background: var(--surface2);
  transition: background var(--transition);
  min-width: 0;
  overflow: hidden;
}

.dash-recent-item--link {
  cursor: pointer;
}

.dash-recent-item--link:hover {
  background: color-mix(in srgb, var(--accent-glow) 60%, var(--surface2));
}

/* Превью: ФИКСИРОВАННЫЙ бокс 4:3 — НЕ зависит от width/height из БД.
   Почему так: серверный /api/thumbnail центр-кропит всё, что вне AR
   [0.4286, 2.3333], до 21:9 (`services/thumbnail.py`), поэтому реальные
   пропорции отданных байтов не равны item.width/height — бокс по БД
   («пропорциональный») и картинка в нём расходились, а на 16 живых строках
   и на видео расхождение было видно как «кривой» леттербокс.
   Почему 4:3, а не 1:1: карточка грида шире, чем выше (minmax(160px,1fr)),
   и 4:3 держит ряд компактным (три ряда recent-активности в одном экране),
   а `contain` вписывает в него и портрет, и квадрат, и 21:9-кроп целиком.
   Высота карточек при этом одинаковая — грид не «прыгает» при догрузке. */
.dash-recent-thumb {
  width: 100%;
  aspect-ratio: 4 / 3;
  border-radius: 6px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--surface3);
  position: relative;
}

.dash-recent-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  transition: filter 160ms ease;
}

/* SFW: the PICTURE is blurred, not the 4:3 box. `filter` keeps the element's
   layout box, so `contain` still letterboxes exactly as before and the grid does
   not reflow when the mask lifts. */
.dash-recent-item[data-sfw-mask='true'] .dash-recent-thumb img {
  filter: blur(18px) saturate(0.75);
}

/* A masked row with NO picture — a video (it draws an icon instead of asking for
   a thumbnail) or a preview that failed to arrive — is masked too. Skipping these
   is what left the top-right tile of the first row legible on a veiled board; the
   plate alone already names the state, and the placeholder is smudged for the same
   reason the photo is. 6px, not 18px: these glyphs are 28-32px wide, and 18px
   would erase them rather than mask them. Same declarations, same ramp.
   Written as two rules, not a group: `cssBlock()` matches ONE selector. */
.dash-recent-item[data-sfw-mask='true'] .dash-recent-video-icon {
  filter: blur(6px) saturate(0.75);
}

.dash-recent-item[data-sfw-mask='true'] .dash-recent-file-icon {
  filter: blur(6px) saturate(0.75);
}

/* The plate is a HINT on a control that already exists (the card itself), so it
   must not swallow the click that reveals. */
.dash-recent-sfw {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px;
  pointer-events: none;
}

.dash-recent-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Видео: плейсхолдер вместо 404-запроса превью. */
.dash-recent-video-icon {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  color: var(--text2);
  opacity: 0.9;
  transition: filter 160ms ease;
}

.dash-recent-file-icon {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  color: var(--text2);
  margin: 8px 0;
  transition: filter 160ms ease;
}

.dash-recent-filename {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-recent-meta {
  font-size: 13px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

/* ─── prefers-reduced-motion: бесконечные анимации отключены ─── */
@media (prefers-reduced-motion: reduce) {
  .dash-spin {
    animation: none !important;
  }

  /* The blur itself stays — it is the mask, not decoration — but it arrives
     without the ramp, exactly as the plate does (`shared/sfw/SfwPlate.vue`). */
  .dash-recent-thumb img,
  .dash-recent-video-icon,
  .dash-recent-file-icon {
    transition: none;
  }
}

/* ─── Responsive ─── */
@media (max-width: 768px) {
  .dash-page {
    padding: 16px;
  }

  .dash-title {
    font-size: 18px;
  }

  .dash-header {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
