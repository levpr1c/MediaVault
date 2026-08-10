<script setup lang="ts">
import { computed } from 'vue'
import type { CsResultWithSource } from '../hooks/useSearch'
import { useMasonry } from '../../composables/useMasonry'
import ContentSearchCard from './ContentSearchCard.vue'

/* ───────── Props / Emits ─────────
 * Renders the two MasonryWall states: skeleton placeholder grid (loading)
 * and the result-card grid. Masonry config (column width / gap / row-major)
 * comes down as plain values; the wall component itself is created here via
 * useMasonry so the orchestrator never touches MasonryWall internals.
 * `loadedImages` mirrors the monolith's reactive Set — the card re-emits
 * img-load so the orchestrator can mutate it (keeps the .loaded skeleton
 * toggle behavior identical).
 */
const props = defineProps<{
  loading: boolean
  skeletonItems: number[]
  columnWidth: number
  gap: number
  rowMajor: boolean
  pageItems: CsResultWithSource[]
  pageSize: number
  catColors: Record<string, string>
  sourceLabels: Record<string, string>
  pluginSourceTypes: Record<string, string>
  loadedImages: Set<string>
}>()

const emit = defineEmits<{
  'select-card': [index: number]
  'img-load': [id: string | number]
}>()

const { MasonryWall, masonryColumnWidth, gap: masonryGap, rowMajor: masonryRowMajor } = useMasonry({
  columnWidth: computed(() => props.columnWidth),
  gap: props.gap,
  rowMajor: props.rowMajor,
})

function onCardImgLoad(id: string | number): void {
  emit('img-load', id)
}
</script>

<template>
  <!-- Loading skeleton -->
  <MasonryWall
    v-if="loading"
    :items="skeletonItems"
    :column-width="masonryColumnWidth"
    :gap="masonryGap"
    :row-major="masonryRowMajor"
  >
    <template #default>
      <div class="cs-skeleton">
        <div class="cs-skeleton-thumb"></div>
        <div class="cs-skeleton-body">
          <div class="cs-skeleton-line"></div>
          <div class="cs-skeleton-line"></div>
        </div>
      </div>
    </template>
  </MasonryWall>

  <!-- Result cards (row-major masonry) -->
  <MasonryWall
    v-if="!loading && pageItems.length > 0"
    :items="pageItems"
    :column-width="masonryColumnWidth"
    :gap="masonryGap"
    :row-major="masonryRowMajor"
    :key="'results-' + pageSize"
  >
    <template #default="{ item, index }">
      <ContentSearchCard
        :item="item"
        :cat-colors="catColors"
        :source-labels="sourceLabels"
        :plugin-source-types="pluginSourceTypes"
        :loaded="loadedImages.has(String(item.id))"
        @select="emit('select-card', index)"
        @img-load="onCardImgLoad"
      />
    </template>
  </MasonryWall>
</template>

<style scoped>
/* ── Skeleton ── */
.cs-skeleton {
  break-inside: avoid;
  margin-bottom: 12px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface, #1a1a1a);
  border: 1px solid var(--border, #333);
}

.cs-skeleton-thumb {
  width: 100%;
  height: 200px;
  background: linear-gradient(
    90deg,
    rgba(255, 107, 107, 0.4),
    rgba(255, 217, 61, 0.4),
    rgba(107, 203, 119, 0.4),
    rgba(77, 150, 255, 0.4),
    rgba(155, 89, 182, 0.4),
    rgba(255, 107, 107, 0.4)
  );
  background-size: 200% 100%;
  animation: cs-rainbow-shimmer 2s linear infinite;
}

.cs-skeleton-body {
  padding: 10px;
}

.cs-skeleton-line {
  height: 10px;
  border-radius: 4px;
  margin-bottom: 6px;
  background: linear-gradient(
    90deg,
    rgba(255, 107, 107, 0.4),
    rgba(255, 217, 61, 0.4),
    rgba(107, 203, 119, 0.4),
    rgba(77, 150, 255, 0.4),
    rgba(155, 89, 182, 0.4),
    rgba(255, 107, 107, 0.4)
  );
  background-size: 200% 100%;
  animation: cs-rainbow-shimmer 2s linear infinite;
}

.cs-skeleton-line:last-child {
  width: 60%;
}

@keyframes cs-rainbow-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
</style>
