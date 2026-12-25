<script setup lang="ts">
import { computed } from 'vue'
import type { CsResultWithSource } from '../hooks/useSearch'
import { useMasonry } from '../../composables/useMasonry'
import type { TagFrequencies } from '../views/search/accentTags'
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
  /** Desktop pins an exact column count by passing equal min/max; omitted
   *  below the breakpoint keeps MasonryWall's width-driven auto layout. */
  minColumns?: number
  maxColumns?: number
  gap: number
  rowMajor: boolean
  pageItems: CsResultWithSource[]
  pageSize: number
  currentPage: number
  /** Local library tag document frequencies; null/undefined → static fallback. */
  frequencies?: TagFrequencies | null
  /**
   * The page-flight phase, owned by `ContentSearch.vue`. One value instead of
   * three booleans because the phases are ORDERED and the blur has to start a
   * beat after the shrink — three flags can express neither.
   */
  phase?: 'idle' | 'out' | 'reshape' | 'in'
  animVariant?: string
  catColors: Record<string, string>
  sourceLabels: Record<string, string>
  loadedImages: Set<string>
}>()

const emit = defineEmits<{
  'select-card': [index: number]
  'img-load': [id: string | number]
}>()

const {
  MasonryWall,
  masonryColumnWidth,
  masonryMinColumns,
  masonryMaxColumns,
  gap: masonryGap,
  rowMajor: masonryRowMajor,
} = useMasonry({
  columnWidth: computed(() => props.columnWidth),
  minColumns: computed(() => props.minColumns),
  maxColumns: computed(() => props.maxColumns),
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
    <!--
      Keyed by PAGE SIZE only. `currentPage` used to be in this key, which
      unmounted and re-created every card on every page change: nothing could
      animate (a fresh node has no previous box) and the photograph appeared
      already swapped. The wall now survives the change, the cards keep their
      nodes and only their `item` moves.
    -->
    <MasonryWall
      :items="pageItems"
      :column-width="masonryColumnWidth"
      :min-columns="masonryMinColumns"
      :max-columns="masonryMaxColumns"
      :gap="masonryGap"
      :row-major="masonryRowMajor"
      :key="'results-' + props.pageSize"
    >
      <template #default="{ item, index }">
        <ContentSearchCard
          :item="item"
          :phase="props.phase"
          :anim-variant="props.animVariant"
          :cat-colors="props.catColors"
          :source-labels="props.sourceLabels"
          :loaded="props.loadedImages.has(String(item.id))"
          :frequencies="props.frequencies ?? null"
          @select="emit('select-card', index)"
          @img-load="onCardImgLoad"
        />
      </template>
    </MasonryWall>
  </div>
</template>
