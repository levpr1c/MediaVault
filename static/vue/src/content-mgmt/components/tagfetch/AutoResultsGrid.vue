<script setup lang="ts">
/**
 * AutoResultsGrid — masonry grid of auto-scan results.
 * Uses MasonryWall component (NOT CSS columns). Color-coded tag chips.
 */
import { computed, reactive, ref, watch, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhFileVideo, PhX } from '@phosphor-icons/vue'
import MasonryWall from '../../../components/masonry-wall.vue'
import VideoBadge from '../common/VideoBadge.vue'
import { CATEGORY_COLORS, chipBg } from './categoryColors'
import type { AutoResultItem } from './auto-types'

const props = defineProps<{
  results: AutoResultItem[]
  autoScroll?: boolean
}>()

const { t } = useI18n()

const gridRef = ref<HTMLElement | null>(null)

/** Thumb load bookkeeping: skeleton pulses until the img fires @load (or @error). */
const loadedThumbs = reactive(new Set<string>())

function markThumbLoaded(relPath: string): void {
  loadedThumbs.add(relPath)
}

function isThumbLoaded(relPath: string): boolean {
  return loadedThumbs.has(relPath)
}

/** Maximum tag chips to display before "+N" overflow. */
const MAX_CHIPS = 10

/** Status badge styling. */
function statusClass(item: AutoResultItem): string {
  switch (item.status) {
    case 'ok': return 'arg-badge--ok'
    case 'no_tags': return 'arg-badge--gray'
    case 'skip': return 'arg-badge--skip'
    case 'not_found': return 'arg-badge--err'
    case 'db': return 'arg-badge--db'
    default: return 'arg-badge--gray'
  }
}

function statusLabel(item: AutoResultItem): string {
  switch (item.status) {
    case 'ok': return t('cm.tagfetch.saved')
    case 'no_tags': return t('cm.tagfetch.notFetched')
    case 'skip': return item.statusReason ?? t('cm.tagfetch.skipped')
    case 'not_found': return t('cm.tagfetch.filterNotFound')
    case 'db': return t('cm.tagfetch.filterInDb')
    default: return item.status
  }
}

/** Build tag chips from tags_by_category, limited to MAX_CHIPS. */
function buildChips(item: AutoResultItem): { label: string; color: string; bg: string }[] {
  const result: { label: string; color: string; bg: string }[] = []
  if (!item.tags_by_category) return result

  for (const [category, tags] of Object.entries(item.tags_by_category)) {
    const color = CATEGORY_COLORS[category] ?? CATEGORY_COLORS.uncategorized
    for (const tag of tags) {
      result.push({ label: tag, color, bg: chipBg(color, 0.15) })
      if (result.length >= MAX_CHIPS) return result
    }
  }
  return result
}

function overflowCount(item: AutoResultItem): number {
  let total = 0
  if (item.tags_by_category) {
    for (const tags of Object.values(item.tags_by_category)) {
      total += tags.length
    }
  }
  return Math.max(0, total - MAX_CHIPS)
}

/** Open lightbox on card click. */
function openLightbox(item: AutoResultItem): void {
  const file = { path: item.thumbUrl ?? item.file_path, name: item.filename }
  const items = props.results.map(r => ({ path: r.thumbUrl ?? r.file_path, name: r.filename }))
  const idx = props.results.findIndex(r => r.rel_path === item.rel_path)
  try {
    window.Lb?.open(idx >= 0 ? idx : 0, items)
  } catch {
    // lightbox not available
  }
}

/** Auto-scroll to bottom when enabled. */
watch(() => props.results.length, () => {
  if (!props.autoScroll) return
  nextTick(() => {
    if (gridRef.value) {
      gridRef.value.scrollTop = gridRef.value.scrollHeight
    }
  })
})
</script>

<template>
  <div class="arg-wrap" ref="gridRef">
    <MasonryWall
      v-if="results.length > 0"
      :items="results"
      :column-width="220"
      :gap="10"
    >
      <template #default="{ item }">
        <div class="arg-card file-card fx-corner" @click="openLightbox(item)">
          <!-- Thumbnail / video badge -->
          <div class="arg-thumb">
            <div v-show="item.thumbUrl && !isThumbLoaded(item.rel_path)" class="arg-thumb-skeleton"></div>
            <img
              v-if="item.thumbUrl"
              :src="item.thumbUrl"
              :alt="item.filename"
              class="arg-thumb-img"
              :class="{ 'arg-thumb-img--loaded': isThumbLoaded(item.rel_path) }"
              loading="lazy"
              @load="markThumbLoaded(item.rel_path)"
              @error="markThumbLoaded(item.rel_path)"
            />
            <div v-if="!item.thumbUrl" class="arg-thumb-placeholder">
              <PhFileVideo :size="32" class="arg-thumb-icon" />
            </div>

            <!-- Video indicator: play-triangle badge top-right (shared cs-vid-badge pattern) -->
            <VideoBadge v-if="item.is_video" />

            <!-- Status badge -->
            <span class="arg-badge" :class="statusClass(item)">{{ statusLabel(item) }}</span>
          </div>

          <!-- Info -->
          <div class="arg-info">
            <div class="arg-filename" :title="item.filename">{{ item.filename }}</div>

            <!-- Dimensions -->
            <div v-if="item.width && item.height" class="arg-dims">{{ item.width }}x{{ item.height }}</div>

            <!-- Tag preview chips -->
            <div v-if="item.tags_by_category" class="arg-chips">
              <span
                v-for="(chip, ci) in buildChips(item)"
                :key="ci"
                class="arg-chip"
                :style="{ color: chip.color, background: chip.bg }"
              >
                {{ chip.label }}
              </span>
              <span v-if="overflowCount(item) > 0" class="arg-chip arg-chip--overflow">
                +{{ overflowCount(item) }}
              </span>
            </div>

            <!-- Source line -->
            <div v-if="item.artist || item.series" class="arg-source">
              <span v-if="item.artist" class="arg-source-text">{{ item.artist }}</span>
              <span v-if="item.series" class="arg-source-text">{{ item.series }}</span>
            </div>
          </div>
        </div>
      </template>
    </MasonryWall>

    <!-- Empty state -->
    <div v-else class="arg-empty">
      {{ t('cm.tagfetch.resultsHint') }}
    </div>
  </div>
</template>

<style scoped>
.arg-wrap {
  flex: 1;
  overflow-y: auto;
  min-height: 200px;
}

.arg-card {
  cursor: pointer;
}

.arg-thumb {
  position: relative;
  width: 100%;
  min-height: 120px;
  background: var(--surface2);
  overflow: hidden;
}

/* Photo-first: natural aspect ratio, masonry absorbs differing card heights. */
.arg-thumb-img {
  display: block;
  width: 100%;
  height: auto;
  opacity: 0;
  transition: opacity 0.3s ease;
}

.arg-thumb-img--loaded {
  opacity: 1;
}

.arg-thumb-skeleton {
  position: absolute;
  inset: 0;
  background: var(--surface3);
  animation: arg-thumb-pulse 1.6s ease-in-out infinite;
}

@keyframes arg-thumb-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

@media (prefers-reduced-motion: reduce) {
  .arg-thumb-skeleton {
    animation: none;
  }
}

.arg-thumb-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.arg-thumb-icon {
  color: var(--text2);
}

.arg-badge {
  position: absolute;
  top: 6px;
  left: 6px;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
}

.arg-badge--ok {
  background: color-mix(in srgb, var(--success) 20%, transparent);
  color: var(--success);
}

.arg-badge--gray {
  background: color-mix(in srgb, var(--text2) 20%, transparent);
  color: var(--text2);
}

.arg-badge--skip {
  background: color-mix(in srgb, var(--warning) 20%, transparent);
  color: var(--warning);
}

.arg-badge--err {
  background: color-mix(in srgb, var(--danger) 20%, transparent);
  color: var(--danger);
}

.arg-badge--db {
  background: color-mix(in srgb, var(--success) 20%, transparent);
  color: var(--success);
}

.arg-info {
  padding: 8px 10px;
}

.arg-filename {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.arg-dims {
  font-size: 11px;
  color: var(--text2);
  margin-top: 2px;
}

.arg-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}

.arg-chip {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 6px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 120px;
}

.arg-chip--overflow {
  background: var(--surface3);
  color: var(--text2);
}

.arg-source {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.arg-source-text {
  font-size: 11px;
  color: var(--text2);
  font-style: italic;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100px;
}

.arg-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 200px;
  color: var(--text2);
  font-size: 14px;
}
</style>
