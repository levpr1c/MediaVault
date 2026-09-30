<template>
  <div
    ref="gridRef"
    class="gv4-grid"
    data-testid="gv4-grid"
    :data-density="density"
    :data-cols="columnCount"
  >
    <div v-for="(col, ci) in columns" :key="ci" class="gv4-col">
      <Gv4Tile
        v-for="it in col"
        :key="it.path"
        :item="it"
        @open="emit('open', $event)"
      />
      <div
        v-for="n in skeletonPerColumn[ci] ?? 0"
        :key="'skel-' + ci + '-' + n"
        class="gv4-skeleton"
        role="status"
        :aria-label="t('mv.galleryV4.gridLoading')"
        data-testid="gv4-skeleton"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Gv4Tile from './Gv4Tile.vue'
import type { GalleryItem } from '../../stores/useGallery'
import { DENSITY_WIDTHS } from '../../components/gallery/density'
import type { Density } from '../../components/gallery/density'

/* Masonry tracks. JS round-robin deal (legacy gallery.js:337-355): item i
 * lands in track i % cols, so a row-major walk of the tracks reproduces
 * items order whatever the card heights are — which is why the view's
 * roving focus resolves a card by its own data-path, never by index.
 * Column count follows max(1, round((w + gap) / (size + gap))) with the
 * 14px horizontal gap measured from gallery-v2 (desing-v2.md §13). */

const GV4_GAP = 14
const GV4_SKELETONS = 6

const props = withDefaults(
  defineProps<{
    items: GalleryItem[]
    density?: Density
    loading?: boolean
  }>(),
  { density: 'M', loading: false },
)

const emit = defineEmits<{ open: [item: GalleryItem] }>()

const { t } = useI18n()

const gridRef = ref<HTMLElement | null>(null)
const columnCount = ref<number>(1)
let observer: ResizeObserver | null = null

/** Width of one track in px, from the shared density contract. */
const trackSize = (): number =>
  Number.parseInt(DENSITY_WIDTHS[props.density] ?? DENSITY_WIDTHS.M, 10)

/** Recount from the grid's own clientWidth — never a viewport read. */
function recount(): void {
  const w = gridRef.value?.clientWidth ?? 0
  const size = trackSize()
  columnCount.value =
    w <= 0 ? 1 : Math.max(1, Math.round((w + GV4_GAP) / (size + GV4_GAP)))
}

const columns = computed<GalleryItem[][]>(() => {
  const cols: GalleryItem[][] = Array.from({ length: columnCount.value }, () => [])
  props.items.forEach((it, i) => {
    cols[i % columnCount.value]!.push(it)
  })
  return cols
})

/* Skeleton fan: only while the first page loads over an EMPTY set. A pulse
 * over a populated grid flickers on every page (desing-v2.md §13). */
const skeletonPerColumn = computed<number[]>(() => {
  const cols = Math.max(1, columnCount.value)
  const out: number[] = Array.from({ length: cols }, () => 0)
  if (props.loading && props.items.length === 0) {
    for (let n = 0; n < GV4_SKELETONS; n += 1) out[n % cols]! += 1
  }
  return out
})

watch(() => props.density, recount)

onMounted(() => {
  recount()
  if (typeof ResizeObserver !== 'undefined' && gridRef.value) {
    observer = new ResizeObserver(recount)
    observer.observe(gridRef.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

defineExpose({ columnCount, columns, recount })
</script>

<style scoped>
.gv4-grid { display: flex; gap: 14px; align-items: flex-start; }
.gv4-col {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
/* Nested frame inside a tile — §7 pairs --gv4-border-light with inlays, so
 * the skeleton is framed rather than a bare block of surface. */
.gv4-skeleton {
  min-height: 200px;
  border: 1px solid var(--gv4-border-light);
  border-radius: var(--gv4-card-radius);
  background: var(--gv4-surface-2);
  animation: gv4-skeleton-pulse 1.2s ease-in-out infinite;
}
@keyframes gv4-skeleton-pulse {
  0%,
  100% {
    opacity: 0.5;
  }
  50% {
    opacity: 0.8;
  }
}
@media (prefers-reduced-motion: reduce) {
  .gv4-skeleton {
    animation: none;
    transition: none;
    opacity: 0.8;
  }
}
</style>
