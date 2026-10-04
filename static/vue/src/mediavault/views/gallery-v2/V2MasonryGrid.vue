<template>
  <div
    ref="gridRef"
    class="gv2-grid-masonry"
    data-testid="gv2-grid-masonry"
    :data-density="density"
  >
    <div v-if="error" class="gv2-error" role="alert" data-testid="gv2-error">
      <span class="gv2-error-dot" aria-hidden="true" />
      <span class="gv2-error-text">{{ error }}</span>
      <button class="gv2-retry" type="button" data-testid="gv2-retry" @click="emit('retry')">
        {{ t('mv.gallery.gridRetry') }}
      </button>
    </div>
    <template v-else>
    <div v-for="(col, ci) in masonryColumns" :key="ci" class="gv2-masonry-col">
      <V2Card
        v-for="it in col"
        :key="it.path"
        :item="it"
        :index="items.indexOf(it)"
        @open="onCardOpen"
      />
      <div
        v-for="n in skeletonPerColumn[ci] ?? 0"
        :key="'skel-' + ci + '-' + n"
        class="gv2-skeleton"
        role="status"
        :aria-label="t('mv.gallery.gridLoading')"
        data-testid="gv2-skeleton"
      />
    </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import V2Card from './V2Card.vue'
import type { GalleryItem } from '../../stores/useGallery'
import { DENSITY_WIDTHS } from '../../components/gallery/density'
import type { Density } from '../../components/gallery/density'

/* V2MasonryGrid — gallery-v2 masonry tracks (T4). JS round-robin deal
 * (legacy static/legacy/shared/gallery/gallery.js:337-355 pattern):
 * item i lands in track i % cols, so a row-by-row walk of the tracks
 * reproduces items order (row-major) regardless of card heights.
 * Track count follows the legacy formula max(1, round((w+gap)/(size+gap)))
 * with the density.ts contract widths S160/M220/L300 and gap 14. Recount
 * runs on mount, on ResizeObserver callbacks, and on density change. */

const GV2_MASONRY_GAP = 14

const props = withDefaults(
  defineProps<{
    items: GalleryItem[]
    density: Density
    /* W2-4 states (v1 FlowGrid.vue:199-206,280-303 logic, v2 tokens):
     * grids stay pure props — the view feeds store loading/error down and
     * re-fetches on retry. Defaults keep standalone mounts quiet. */
    loading?: boolean
    error?: string | null
  }>(),
  {
    density: 'M',
    loading: false,
    error: null,
  },
)

const emit = defineEmits<{
  open: [item: GalleryItem]
  /* Retry re-requests the same page (view calls fetchPage, no page bump —
   * v1 FlowGrid.vue:101-104 onRetry idiom). */
  retry: []
}>()

const { t } = useI18n()

const gridRef = ref<HTMLElement | null>(null)
const columnCount = ref<number>(1)
let columnObserver: ResizeObserver | null = null

function trackSize(): number {
  return Number.parseInt(DENSITY_WIDTHS[props.density] ?? DENSITY_WIDTHS['M'], 10)
}

function applyTrackWidth(): void {
  gridRef.value?.style.setProperty('--gv2-col-width', `${trackSize()}px`)
}

/* Test seam (T13 precedent): jsdom has no layout, so tests stub
 * clientWidth and call this directly; browsers also get the observer. */
function updateColumnCount(): void {
  const w = gridRef.value?.clientWidth ?? 0
  const size = trackSize()
  columnCount.value =
    w <= 0 ? 1 : Math.max(1, Math.round((w + GV2_MASONRY_GAP) / (size + GV2_MASONRY_GAP)))
  applyTrackWidth()
}

const masonryColumns = computed<GalleryItem[][]>(() => {
  const cols: GalleryItem[][] = Array.from({ length: columnCount.value }, () => [])
  props.items.forEach((it, i) => {
    cols[i % columnCount.value]!.push(it)
  })
  return cols
})

/* W2-4 skeletons (v1 FlowGrid.vue:170-171 MASONRY_SKELETONS + :199-204
 * fan-out): 6 pulsing cards spread n % cols, only while the first page
 * loads (loading + empty). Kept beside masonryColumns (not inside) so the
 * round-robin contract shape stays untouched. */
const GV2_SKELETONS = 6

const skeletonPerColumn = computed<number[]>(() => {
  const cols = Math.max(1, columnCount.value)
  const out: number[] = Array.from({ length: cols }, () => 0)
  if (props.loading && props.items.length === 0) {
    for (let n = 0; n < GV2_SKELETONS; n++) {
      out[n % cols]! += 1
    }
  }
  return out
})

function onCardOpen(item: GalleryItem): void {
  emit('open', item)
}

watch(
  () => props.density,
  () => {
    updateColumnCount()
  },
)

onMounted(() => {
  updateColumnCount()
  if (typeof ResizeObserver !== 'undefined' && gridRef.value) {
    columnObserver = new ResizeObserver(() => {
      updateColumnCount()
    })
    columnObserver.observe(gridRef.value)
  }
})

onBeforeUnmount(() => {
  columnObserver?.disconnect()
  columnObserver = null
})

defineExpose({ columnCount, masonryColumns, updateColumnCount })
</script>

<style scoped>
.gv2-grid-masonry {
  display: flex;
  gap: 14px;
  align-items: flex-start;
}
.gv2-masonry-col {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
/* W2-4 error banner (v1 FlowGrid.vue:280-286 amber recipe, v2 tokens):
 * message + Retry, static dot (no pulse — skeletons own the motion). */
.gv2-error {
  flex: 1 1 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 16px;
  border-radius: 16px;
  font-size: 13px;
  font-weight: 500;
  background: rgba(245, 158, 11, 0.14);
  border: 1px solid rgba(245, 158, 11, 0.45);
  color: var(--v2c-on-surface-variant);
}
.gv2-error-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #fbbf24;
  box-shadow: 0 0 0 4px rgba(251, 191, 36, 0.22);
}
.gv2-error-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv2-retry {
  flex: none;
  padding: 5px 12px;
  border-radius: 9999px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.gv2-retry:hover {
  background: rgba(245, 158, 11, 0.2);
}
.gv2-retry:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
/* W2-4 skeleton (v1 .flow-skeleton pulse idiom, radius on the D-B09
 * token): opaque surface, one pulse keyframes, reduce-gated below. */
.gv2-skeleton {
  min-height: 180px;
  border-radius: var(--gv2-card-radius, 10px);
  background: var(--v2c-surface-container-high);
  animation: gv2-skeleton-pulse 1.4s ease-in-out infinite;
}
@keyframes gv2-skeleton-pulse {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .gv2-skeleton {
    animation: none;
    opacity: 1;
  }
}</style>
