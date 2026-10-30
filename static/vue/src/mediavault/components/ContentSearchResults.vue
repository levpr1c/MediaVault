<script setup lang="ts">
import { computed } from 'vue'
import type { CsResultWithSource } from '../hooks/useSearch'
import { useMasonry } from '../../composables/useMasonry'
import ContentSearchCard from './ContentSearchCard.vue'

/* ───────── Props / Emits ─────────
 * Renders the result-card grid. Masonry config (column width / gap /
 * row-major) comes down as plain values; the wall component itself is created
 * here via useMasonry so the orchestrator never touches MasonryWall internals.
 * `loadedImages` mirrors the monolith's reactive Set — the card re-emits
 * img-load so the orchestrator can mutate it.
 *
 * There is NO bulk skeleton grid here anymore: each card owns its own
 * skeleton (ContentSearchCard) and fades to the real photo/tags as soon as
 * its image loads, cached or fetched.
 */
const props = defineProps<{
  loading: boolean
  columnWidth: number
  gap: number
  rowMajor: boolean
  pageItems: CsResultWithSource[]
  pageSize: number
  currentPage: number
  leaving?: boolean
  entering?: boolean
  blurring?: boolean
  animVariant?: string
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
  <!-- Result cards. Navigation is pagination-driven only — there is no
       infinite-scroll sentinel, so nothing fetches in the background. -->
  <div v-if="pageItems.length > 0" class="cs-results">
    <MasonryWall
      :items="pageItems"
      :column-width="masonryColumnWidth"
      :gap="masonryGap"
      :row-major="masonryRowMajor"
      :key="'results-' + props.pageSize + '-' + props.currentPage"
    >
      <template #default="{ item, index }">
        <ContentSearchCard
          :item="item"
          :leaving="props.leaving"
          :entering="props.entering"
          :blurring="props.blurring"
          :anim-variant="props.animVariant"
          :cat-colors="props.catColors"
          :source-labels="props.sourceLabels"
          :plugin-source-types="props.pluginSourceTypes"
          :loaded="props.loadedImages.has(String(item.id))"
          @select="emit('select-card', index)"
          @img-load="onCardImgLoad"
        />
      </template>
    </MasonryWall>
  </div>
</template>
