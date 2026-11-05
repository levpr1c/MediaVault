<script lang="ts">
/** Session-cached server category list (one GET /api/categories per session). */
export interface ServerCatItem {
  name: string
  color: string
}

let _serverCats: ServerCatItem[] | null = null
let _serverCatsInflight: Promise<void> | null = null

/** Reset the session category cache (tests). */
export function resetAutoResultsCategoryCache(): void {
  _serverCats = null
  _serverCatsInflight = null
}

/** Read-through session cache: resolves with the server list (empty offline). */
export function ensureServerCats(): Promise<ServerCatItem[]> {
  if (_serverCats) return Promise.resolve(_serverCats)
  if (!_serverCatsInflight) {
    _serverCatsInflight = (async (): Promise<void> => {
      try {
        const res = await fetch('/api/categories')
        const raw: unknown = await res.json().catch(() => ({}))
        const data = (raw && typeof raw === 'object' ? raw : {}) as {
          categories?: Array<{ name?: unknown; color?: unknown }>
          cat_colors?: Record<string, unknown>
        }
        const list: ServerCatItem[] = []
        if (Array.isArray(data.categories)) {
          for (const c of data.categories) {
            if (c && typeof c.name === 'string' && typeof c.color === 'string') {
              list.push({ name: c.name, color: c.color })
            }
          }
        } else if (data.cat_colors && typeof data.cat_colors === 'object') {
          for (const name of Object.keys(data.cat_colors)) {
            const color = data.cat_colors[name]
            if (typeof color === 'string') list.push({ name, color })
          }
        }
        _serverCats = list
      } catch {
        _serverCats = []
      } finally {
        _serverCatsInflight = null
      }
    })()
  }
  return _serverCatsInflight.then(() => _serverCats ?? [])
}
</script>

<script setup lang="ts">
/**
 * AutoResultsGrid — masonry grid of auto-scan results.
 * Uses MasonryWall component (NOT CSS columns). Color-coded tag chips.
 */
import { onMounted, reactive, ref, watch, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhFileVideo, PhImages } from '@phosphor-icons/vue'
import MasonryWall from '../../../components/masonry-wall.vue'
import VideoBadge from '../common/VideoBadge.vue'
import { isSfwMasked, revealFile } from '../../../shared/sfw'
import SfwVeil from '../../../shared/sfw/SfwVeil.vue'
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

/** Server category list (reactive mirror of the session cache; empty until the GET lands). */
const serverCatList = ref<ServerCatItem[]>([])

onMounted(() => {
  void ensureServerCats().then((list) => {
    serverCatList.value = list
  })
})

/** Server-verbatim color for a category; local map is fallback only. */
function categoryColor(category: string): string {
  const found = serverCatList.value.find((c) => c.name === category)
  return found?.color ?? CATEGORY_COLORS[category] ?? CATEGORY_COLORS.uncategorized
}

/** Build tag chips from tags_by_category, limited to MAX_CHIPS. */
function buildChips(item: AutoResultItem): { label: string; color: string; bg: string }[] {
  const result: { label: string; color: string; bg: string }[] = []
  if (!item.tags_by_category) return result

  for (const [category, tags] of Object.entries(item.tags_by_category)) {
    const color = categoryColor(category)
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

/** CSV tags for the lightbox (flat field first, grouped payload as fallback). */
function lightboxTags(item: AutoResultItem): string {
  if (item.tags) return item.tags
  if (item.tags_by_category) return Object.values(item.tags_by_category).flat().join(', ')
  return ''
}

/** Open lightbox on card click (tags + grouped categories travel with each row). */
function openLightbox(item: AutoResultItem): void {
  const items = props.results.map(r => ({
    // Must be the media path, not thumbUrl: Lb resolves it via /api/media?path=.
    path: r.file_path,
    name: r.filename,
    width: r.width,
    height: r.height,
    tags: lightboxTags(r),
    ...(r.tags_by_category ? { _tagsByCategory: r.tags_by_category } : {}),
  }))
  const idx = props.results.findIndex(r => r.rel_path === item.rel_path)
  try {
    // tagPanel defaults to false in mount.ts, so tags stay invisible without it.
    window.Lb?.open(idx >= 0 ? idx : 0, items, { prefix: 'auto', tagPanel: true })
  } catch {
    // lightbox not available
  }
}

/**
 * ── SFW: the scan card reveals before it opens ──────────────────────────────
 * Same answer as the gallery tile and the files grid: while the shared switch is
 * on and this file has not been opened yet, an activation lifts the mask and
 * opens nothing. The card is a plain `<div>` (not a button), so there is no
 * nested-control trap; the plate is the passive `SfwVeil`, which never takes the
 * pointer. Identity is `file_path` — the same path the lightbox is opened with.
 */
function activateCard(item: AutoResultItem): void {
  if (isSfwMasked(item.file_path)) {
    revealFile(item.file_path)
    return
  }
  openLightbox(item)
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
      row-major
      append
    >
      <template #default="{ item }">
        <div
          class="arg-card file-card fx-corner"
          :data-sfw-mask="isSfwMasked(item.file_path) ? 'true' : 'false'"
          @click="activateCard(item)"
        >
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

            <SfwVeil v-if="isSfwMasked(item.file_path)" />
          </div>

          <!-- Info -->
          <div class="arg-info">
            <div class="arg-filename" :title="item.filename">{{ item.filename }}</div>

            <!-- Dimensions -->
            <div v-if="item.width && item.height" class="arg-dims">{{ item.width }}x{{ item.height }}</div>

            <!-- Tag preview chips -->
            <div v-if="item.tags_by_category" class="arg-chips cm-chips cm-chips--dense">
              <span
                v-for="(chip, ci) in buildChips(item)"
                :key="ci"
                class="cm-chip cm-chip--dense"
                :style="{ color: chip.color, background: chip.bg }"
              >
                {{ chip.label }}
              </span>
              <span v-if="overflowCount(item) > 0" class="cm-chip cm-chip--dense cm-chip--overflow">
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
      <PhImages :size="22" :aria-hidden="true" />
      <span>{{ t('cm.tagfetch.resultsHint') }}</span>
    </div>
  </div>
</template>

<style scoped>
.arg-wrap {
  flex: 1;
  overflow-y: auto;
  min-height: 200px;
}

/* NO backdrop-filter here, ever. This grid renders a MasonryWall of 220px
   cards that grows without bound during a scan; static/vue/AGENTS.md:81
   bans backdrop-filter on grid/tile surfaces because 30-90 blurred tiles
   over the animated .tm-blob is guaranteed jank. Cards stay flat
   --surface + hairline from .file-card; glass belongs on chrome only.
   Guarded by __tests__/AutoResultsGridNoGlass.test.ts. */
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
  border-radius: var(--radius-chip);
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
  padding: 10px 12px;
  /* Hairline between the photo and its metadata strip — the glass panels
     carry a divider everywhere, and without it the photo bleeds into the
     text. Border-only: no fill, no blur (see the .glass-panel ban). */
  border-top: 1px solid var(--border);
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

/* Тег-чипы: рецепт — глобальные `.cm-chip` / `.cm-chip--dense` в
   `content-mgmt/style.css`. Здесь остаётся только то, что относится к этому
   залу: отступ строки чипов и жёсткий потолок ширины плитки 220px. */
.arg-chips {
  margin-top: 6px;
}

.arg-chips .cm-chip {
  max-width: 120px;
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

/* The wall's own empty slot: a dashed-hairline plate filling the space the
   results will take, so an idle scan reads as a reserved area instead of a
   void under the picker. Dashed = the empty-state affordance; the wall itself
   never gets a panel (see the no-glass ban on .arg-card). */
.arg-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 100%;
  min-height: 240px;
  padding: 40px 16px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-panel);
  text-align: center;
  color: var(--text2);
  font-size: 13px;
}
</style>
