<script setup lang="ts">
/**
 * SourceTestBar — SVG progress bar with katana-slash segment geometry.
 * Extracted from admin/views/PingTest.vue verbatim (geometry + template).
 */
import { computed, onUnmounted, ref, type ComponentPublicInstance } from 'vue'

export interface BarSegment {
  key: string
  status: string
  label: string
}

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

const props = defineProps<{
  segments: BarSegment[]
  revealed: number
  running: boolean
  done: boolean
  fillWidth: string
}>()

const BAR_H = 20
const SEAM_DEG = 84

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

// Measured pixel width of the FULL TRACK (1:1 px mapping into the SVG viewBox).
// Меряем wrap, а не растущий бар: деления остаются зафиксированы по полной ширине,
// а заполнение (клип по ширине) просто «открывает» сегменты слева направо.
const trackWidth = ref(0)
let trackObserver: ResizeObserver | null = null

function registerTrack(el: Element | ComponentPublicInstance | null): void {
  trackObserver?.disconnect()
  trackObserver = null
  if (!el || !(el instanceof Element)) return
  const target = el as HTMLElement
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const w = entry.contentRect.width
      if (w !== trackWidth.value) trackWidth.value = w
    }
  })
  observer.observe(target)
  trackObserver = observer
}

onUnmounted(() => {
  trackObserver?.disconnect()
  trackObserver = null
})

const geometry = computed<BarGeometry>(() =>
  buildBarGeometry(props.segments, trackWidth.value, props.revealed),
)
</script>

<template>
  <div class="pt-progress-bar-wrap" :ref="registerTrack">
    <div class="pt-progress-bar"
         :class="{ 'pt-progress-bar--running': running, 'pt-progress-bar--done': done }"
         :style="{ width: fillWidth }">
      <svg v-if="geometry.width > 0 && geometry.polys.length > 0"
           class="pt-progress-svg"
           :viewBox="`0 0 ${geometry.width} ${BAR_H}`"
           :style="{ width: geometry.width + 'px' }"
           shape-rendering="geometricPrecision">
        <g v-for="poly in geometry.polys"
           :key="poly.key"
           :class="'pt-progress-seg--' + poly.status">
          <title>{{ poly.label }}</title>
          <polygon :points="poly.points" shape-rendering="geometricPrecision" />
        </g>
        <line v-for="seam in geometry.seams"
              :key="seam.key"
              class="pt-progress-seam"
              :x1="seam.x1" :y1="seam.y1" :x2="seam.x2" :y2="seam.y2" />
      </svg>
    </div>
  </div>
</template>

<style scoped>
/* Single-use: прогресс-бар только здесь (из PingTest удалён). */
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

@media (prefers-reduced-motion: reduce) {
  .pt-progress-bar--running,
  .pt-progress-seg--running {
    animation: none !important;
  }
}
</style>
