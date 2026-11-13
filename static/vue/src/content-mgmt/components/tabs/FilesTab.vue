<script setup lang="ts">
/**
 * FilesTab — main content of the tag manager FILES tab.
 *
 * Extracted from TagManagerView.vue (structural split): toolbar (file
 * search / sort cycle / thumb size / page size / untagged-only toggle /
 * file count / Find Originals stub), grid states, masonry file grid and
 * pagination. The M3 Files/Comics switcher is projected by the shell
 * into the `tabs` slot — it must stay the first child of .tm-toolbar.
 *
 * Filter/pagination state is NOT owned here: the shell holds the single
 * useFileFilters() instance and passes it as one typed prop. The
 * destructuring below keeps every member a live ref/computed/function,
 * so reactivity and behaviour are identical to the pre-split monolith.
 *
 * Drag-and-drop: tag chip → file card → POST /api/tags (add). The chip
 * drag starts in the shell-owned TagsSidebarPanel; the shell mirrors the
 * dragged tag via the `dragTag` prop (fallback when dataTransfer is
 * unavailable) and this tab emits `dragEnd` after consuming a drop so
 * the shell can reset its drag state. If the tag is already on the file
 * a warning notification is shown instead.
 * Click a card → lightbox (window.Lb) with tag panel; onSaveTags →
 * POST /api/save_file (source='tag_editor').
 */
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhMagnifyingGlass } from '@phosphor-icons/vue'
import { motion, useReducedMotion } from 'motion-v'
import MasonryWall from '../../../components/masonry-wall.vue'
import type { LightboxFile } from '../../../components/Lightbox.vue'
import { isSfwMasked, revealFile } from '../../../shared/sfw'
import SfwVeil from '../../../shared/sfw/SfwVeil.vue'
import VideoBadge from '../common/VideoBadge.vue'
import { CATEGORY_COLORS } from '../tagfetch/categoryColors'
// One chip paint for every surface that can mark a tag — see `shared/tagChipStyle`.
import { tagChipStyle } from '@/shared/tagChipStyle'
import { uiTheme } from '@/shared/themeSource'
import { isSelected, toggleTag } from '@/shared/tagSelect'
import { errorText, notify, parseTags, readApiError } from '../../utils'
import type { CategoryVm } from './tab-types'
import type { GalleryFile, UseFileFiltersReturn } from '../../composables/useFileFilters'

const props = defineProps<{
  /** Shared filter/gallery state — the shell's single useFileFilters() instance. */
  filters: UseFileFiltersReturn
  /** Sidebar categories, already filtered by the tag search box (rendered by the shell). */
  displayTags: CategoryVm[]
  /** tag → category name, for card chip coloring. */
  tagCategoryMap: Record<string, string>
  /** Count of files without tags (toolbar badge). */
  noTagsCount: number
  /** Tag currently dragged from the shell-owned sidebar (dataTransfer fallback). */
  dragTag: string
}>()

const emit = defineEmits<{
  /** A previously-untagged file received its first non-meta tag → shell decrements the badge. */
  'fileTagged': []
  /** A drop was consumed → shell resets its drag state. */
  'dragEnd': []
}>()

const { t } = useI18n()

// Reactive members of the shared composable — each binding IS the
// original ref/computed/function, destructuring preserves reactivity.
const {
  fileSearch, noTagsOnly, sortBy, page, pageSize,
  files, total, totalPages, loading, loadError,
  thumbWidth, pageNumbers,
  goToPage, changeSort, changePageSize, changeThumbSize,
} = props.filters

// ── Local state ──────────────────────────────────────────────────────────────

const selectedFile = ref<GalleryFile | null>(null)

/** Mirrors backend _has_non_meta_tags (database.py): meta + aspect-ratio tags don't count. */
const META_TAGS = new Set(['sound', 'animated', 'photo', 'video', 'gif'])
const ASPECT_RATIO_RE = /^\d+:\d+$/

function isNonMetaTag(tag: string): boolean {
  return tag !== '' && !META_TAGS.has(tag) && !ASPECT_RATIO_RE.test(tag)
}

/** Server-verbatim color for a category (shell's /api/categories list); local map is fallback only. */
function catColor(cat: string): string {
  const found = props.displayTags.find((c) => c.name === cat)
  if (found?.color) return found.color
  return CATEGORY_COLORS[cat] ?? CATEGORY_COLORS.general
}

/** Color for a tag chip from its category (fallback: general). */
function tagColor(tag: string): string {
  const cat = props.tagCategoryMap[tag]
  return catColor(cat ?? '')
}

/**
 * The chip's inline paint in its CURRENT state: muted at rest, the category
 * colour once marked. One helper for the whole app, so this row cannot drift from
 * the gallery, the lightbox or the search cards.
 *
 * The theme rides along because the paint is INLINE: `[data-theme="light"]` in
 * `content-mgmt/style.css` cannot reach an inline `color`, and this table's ground
 * is `--surface` — white in the light theme. Left at the helper's `'dark'` default
 * the ink was measured against the dark ground and the light table painted a
 * ~2.8:1 label.
 */
function tagChipPaint(tag: string): Record<string, string> {
  return tagChipStyle(tagColor(tag), isSelected(tag), { theme: uiTheme.value })
}

// ── File helpers / computed views ────────────────────────────────────────────

const VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.avi', '.mkv']

function isVideo(file: GalleryFile): boolean {
  const dot = file.name.lastIndexOf('.')
  return dot !== -1 && VIDEO_EXTS.includes(file.name.slice(dot).toLowerCase())
}

function thumbUrl(file: GalleryFile): string {
  return `/api/thumbnail?path=${encodeURIComponent(file.path)}`
}

/** Thumb load bookkeeping: skeleton pulses until the img fires @load (or @error). */
const loadedThumbs = reactive(new Set<string>())

function markThumbLoaded(path: string): void {
  loadedThumbs.add(path)
}

function isThumbLoaded(path: string): boolean {
  return loadedThumbs.has(path)
}

/* ── Decode reveal (motion shortlist #5) ──
   The card used to get there by CSS: `.tm-thumb-img { opacity: 0 }` plus a
   0.3 s opacity transition, flipped by a `--loaded` class. That transition was
   ungated, and because both ends were class-driven it also fired on the very
   first paint of every card in the wall. Motion takes the opacity over (inline
   style wins over the class) and a reduced-motion reader gets the finished
   frame from `initial: false` instead of a 180 ms fade per thumbnail. */
const reduceMotion = useReducedMotion()

const thumbInitial = computed(() =>
  reduceMotion.value ? false : { opacity: 0, scale: 1.02 },
)
const thumbTransition = computed(() =>
  reduceMotion.value
    ? { duration: 0 }
    : { duration: 0.18, ease: 'easeOut' as const },
)
function thumbAnimate(path: string): Record<string, number> {
  return isThumbLoaded(path) ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 1.02 }
}

/** First 4 tags of a file for the card chips row. */
function fileTagChips(file: GalleryFile): string[] {
  return parseTags(file.tags).slice(0, 4)
}

// ── Sort / page size labels ──────────────────────────────────────────────────

const sortLabel = computed<string>(() => {
  if (sortBy.value === 'newest') return t('cm.tags.sortByNewest')
  if (sortBy.value === 'oldest') return t('cm.tags.sortByOldest')
  return t('cm.tags.sortByName')
})

const pageSizeLabel = computed<string>(() =>
  pageSize.value <= 0 ? t('cm.tags.all') : String(pageSize.value),
)

// ── Drop tagging ─────────────────────────────────────────────────────────────

function onDragOver(event: DragEvent): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

/**
 * Drop a tag on a file card → POST /api/tags {path, tags:[tag], action:'add'}
 * (contract of routes/tags.py api_tags). If the tag is already on the file,
 * show a warning instead of duplicating.
 */
async function onDrop(event: DragEvent, filePath: string): Promise<void> {
  event.preventDefault()
  const tag = (event.dataTransfer?.getData('text/plain') || props.dragTag).trim()
  emit('dragEnd')
  if (!tag) return
  const file = files.value.find(f => f.path === filePath)
  const currentTags = parseTags(file?.tags ?? '')
  if (currentTags.includes(tag)) {
    notify(`${tag} already exists`, 'warning')
    return
  }
  try {
    const resp = await fetch('/api/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, tags: [tag], action: 'add' }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
    if (file) {
      file.tags = currentTags.length > 0 ? `${file.tags},${tag}` : tag
      if (isNonMetaTag(tag) && !file.fetched) {
        file.fetched = true
        emit('fileTagged')
      }
    }
    notify(t('cm.tagfetch.saved'), 'success')
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

// ── Save / lightbox ──────────────────────────────────────────────────────────

/** POST /api/save_file with source='tag_editor' → backend saves the tags string. */
async function saveFile(path: string, tags: string): Promise<{ ok?: boolean }> {
  const resp = await fetch('/api/save_file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, tags, source: 'tag_editor' }),
  })
  if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
  const data = await resp.json() as { ok?: boolean; tags?: string }
  const file = files.value.find(f => f.path === path)
  if (file) {
    if (typeof data.tags === 'string') file.tags = data.tags
    file.fetched = parseTags(file.tags).some(isNonMetaTag)
  }
  return data
}

/** Group a CSV tag string by the shell's cached tag → category map (server order; rest → uncategorized). */
function buildFileTagsByCategory(tagsCsv: string): Record<string, string[]> | undefined {
  const tags = parseTags(tagsCsv)
  if (tags.length === 0) return undefined
  const buckets = new Map<string, string[]>()
  for (const t of tags) {
    const cat = props.tagCategoryMap[t] ?? 'uncategorized'
    const list = buckets.get(cat)
    if (list) list.push(t)
    else buckets.set(cat, [t])
  }
  const out: Record<string, string[]> = {}
  const seen = new Set<string>()
  const order = [...props.displayTags.map((c) => c.name), ...[...buckets.keys()].sort()]
  for (const name of order) {
    if (seen.has(name)) continue
    seen.add(name)
    const list = buckets.get(name)
    if (list && list.length > 0) out[name] = list
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Open the lightbox singleton on this file's page with the tag panel enabled. */
function openLightbox(file: GalleryFile): void {
  selectedFile.value = file
  const data: LightboxFile[] = files.value.map(f => {
    const item: LightboxFile = {
      path: f.path,
      name: f.name,
      tags: f.tags,
      width: f.width,
      height: f.height,
    }
    const tbc = buildFileTagsByCategory(f.tags ?? '')
    if (tbc) item._tagsByCategory = tbc
    return item
  })
  const idx = Math.max(0, data.findIndex(d => d.path === file.path))
  try {
    window.Lb?.open(idx, data, {
      tagPanel: true,
      mediaUrlFn: (p: string) => `/api/media?path=${encodeURIComponent(p)}`,
      nameFn: f => f.name ?? '',
      getCatListFn: () => props.displayTags.map((c) => ({ name: c.name, color: c.color })),
      getTagCategoryNameFn: (tag: string) => props.tagCategoryMap[tag] ?? '',
      onSaveTags: async (path, tags) => {
        try {
          return await saveFile(path, tags)
        } catch (err) {
          notify(errorText(err), 'error')
          return {}
        }
      },
    })
  } catch {
    // lightbox not available on this page
  }
}

/**
 * ── SFW: THE CARD IS ITS OWN REVEAL ──────────────────────────────────────────
 * While the shared switch is on and this path has not been opened yet, a click
 * LIFTS THE MASK and opens nothing — the second click opens the lightbox exactly
 * as it always did. The card is an `<article>` with no nested button, so unlike
 * the gallery tile there is no "button in a button" trap to dodge; the veil
 * (`SfwVeil`) is `pointer-events: none` and this handler is the only activation.
 *
 * Drop-to-tag still works while masked: dragging a chip onto a card writes tags
 * through `/api/tags` and is not a reveal, so it is left untouched.
 */
function activateCard(file: GalleryFile): void {
  if (isSfwMasked(file.path)) {
    revealFile(file.path)
    return
  }
  openLightbox(file)
}
</script>

<template>
  <!-- ── RIGHT PANEL: file grid ── -->
  <div class="tm-files-panel">
    <!-- Toolbar: tab switch / search / sort / thumb size / page size / untagged / originals -->
    <div class="tm-toolbar">
      <!-- M3 segmented switch, projected by the shell -->
      <slot name="tabs"></slot>

      <div class="tm-search tm-search--file">
        <PhMagnifyingGlass :size="15" class="tm-search-icon" aria-hidden="true" />
        <input
          v-model="fileSearch"
          type="search"
          class="tm-search-input"
          :placeholder="t('cm.tags.searchFiles')"
        >
      </div>

      <button
        type="button"
        class="tm-tool-btn"
        :title="t('cm.tags.sort')"
        @click="changeSort"
      >
        {{ sortLabel }}
      </button>

      <button
        type="button"
        class="tm-tool-btn tm-tool-btn--narrow"
        title="S / M / L"
        @click="changeThumbSize"
      >
        {{ thumbWidth }}px
      </button>

      <button
        type="button"
        class="tm-tool-btn tm-tool-btn--narrow"
        :title="t('cm.tags.all')"
        @click="changePageSize"
      >
        {{ pageSizeLabel }}
      </button>

      <label class="tm-toggle">
        <input v-model="noTagsOnly" type="checkbox" class="tm-toggle-box">
        <span class="tm-toggle-label">{{ t('cm.tags.filesWithoutTags') }}</span>
        <span class="tm-count">{{ noTagsCount }}</span>
      </label>

      <span class="tm-count">{{ t('cm.tags.fileCount', { n: total }) }}</span>
    </div>

    <!-- Grid states -->
    <div v-if="loadError" class="tm-state tm-state--error">{{ loadError }}</div>
    <div v-else-if="loading" class="tm-state">{{ t('cm.common.loading') }}</div>
    <div v-else-if="files.length === 0" class="tm-state">{{ t('cm.tags.mediaDirEmpty') }}</div>

    <!-- Masonry grid -->
    <div v-else class="tm-wall-wrap">
      <MasonryWall :items="files" :column-width="thumbWidth" :gap="12">
        <template #default="{ item }">
          <article
            class="tm-card fx-corner"
            :data-sfw-mask="isSfwMasked(item.path) ? 'true' : 'false'"
            @click="activateCard(item)"
            @dragover.prevent="onDragOver"
            @drop="onDrop($event, item.path)"
          >
            <div class="tm-thumb">
              <div v-show="!isThumbLoaded(item.path)" class="tm-thumb-skeleton"></div>
              <motion.img
                :src="thumbUrl(item)"
                :alt="item.name"
                class="tm-thumb-img"
                loading="lazy"
                draggable="false"
                :initial="thumbInitial"
                :animate="thumbAnimate(item.path)"
                :transition="thumbTransition"
                @load="markThumbLoaded(item.path)"
                @error="markThumbLoaded(item.path)"
              />
              <VideoBadge v-if="isVideo(item)" />
              <SfwVeil v-if="isSfwMasked(item.path)" />
            </div>

            <div class="tm-card-info">
              <div class="tm-card-name" :title="item.name">{{ item.name }}</div>

              <div v-if="fileTagChips(item).length > 0" class="tm-card-chips">
                <!-- A real control since 2026-11-09: the click MARKS the tag for the
                     shared search selection instead of doing nothing. `@click.stop`
                     keeps the card's own selection gesture out of it. -->
                <button
                  v-for="tag in fileTagChips(item)"
                  :key="tag"
                  type="button"
                  class="cm-chip cm-chip--static cm-chip--tag"
                  :data-tag="tag"
                  :aria-pressed="isSelected(tag)"
                  :aria-label="t('cm.tags.markForSearch', { tag })"
                  :style="tagChipPaint(tag)"
                  @click.stop="toggleTag(tag)"
                >
                  {{ tag }}
                </button>
              </div>
              <div v-else class="tm-card-notags">{{ t('cm.tags.noPageTags') }}</div>
            </div>
          </article>
        </template>
      </MasonryWall>
    </div>

    <!-- Pagination -->
    <nav
      v-if="!loading && !loadError && files.length > 0 && pageSize > 0"
      class="tm-pagination"
      :aria-label="t('cm.tags.page')"
    >
      <button
        type="button"
        class="tm-page-btn"
        :disabled="page <= 1"
        @click="goToPage(page - 1)"
      >
        {{ t('cm.tags.prevPage') }}
      </button>

      <template v-for="(p, idx) in pageNumbers" :key="idx">
        <span v-if="p.type === 'ellipsis'" class="tm-page-ellipsis">…</span>
        <button
          v-else
          type="button"
          class="tm-page-btn"
          :class="{ 'tm-page-btn--active': p.value === page }"
          @click="goToPage(p.value)"
        >
          {{ p.value }}
        </button>
      </template>

      <button
        type="button"
        class="tm-page-btn"
        :disabled="page >= totalPages"
        @click="goToPage(page + 1)"
      >
        {{ t('cm.tags.nextPage') }}
      </button>
    </nav>
  </div>
</template>

<style scoped>
/* ── Search boxes (toolbar file search) ── */
.tm-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  transition: border-color var(--transition), box-shadow var(--transition);
}

.tm-search--file {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  flex: 1;
  min-width: 160px;
}

.tm-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.tm-search-icon {
  width: 15px;
  height: 15px;
  color: var(--text2);
  flex-shrink: 0;
}

.tm-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
}

.tm-search-input::placeholder {
  color: var(--text2);
}

/* ── Static (read-only) chips on file cards ──
   Recipe: global `.cm-chip` / `.cm-chip--static` in `content-mgmt/style.css`.
   This block used to be a scoped COPY of the tags panel's rules ("parent-scoped
   CSS does not reach into child internals") and had already drifted from it
   (6px literal, no hairline transition). One global class reaches both. */

/* ═══ RIGHT PANEL: files ═══ */
.tm-files-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 0;
}

/* ── Toolbar ── */
.tm-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.tm-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.tm-tool-btn:hover {
  background: var(--surface2);
  color: var(--text);
  border-color: var(--border-light);
}

.tm-tool-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-tool-btn--narrow {
  min-width: 64px;
  justify-content: center;
}

/* ── Untagged-only toggle ── */
.tm-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  cursor: pointer;
  user-select: none;
  transition: background var(--transition), border-color var(--transition);
}

.tm-toggle:hover {
  background: var(--surface2);
  border-color: var(--border-light);
}

.tm-toggle:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-toggle-box {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
  flex-shrink: 0;
}

.tm-toggle-label {
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  transition: color var(--transition);
}

.tm-toggle:hover .tm-toggle-label {
  color: var(--text);
}

.tm-count {
  padding: 0 7px;
  border-radius: 999px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
  line-height: 17px;
}

/* ── Grid states ── */
.tm-state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  color: var(--text2);
  font-size: 14px;
}

.tm-state--error {
  border-color: var(--danger);
  color: var(--danger);
}

/* ── Masonry wall wrapper ── */
.tm-wall-wrap {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px;
}

/* ── File card ── */
/* fx-corner host: needs position:relative + border + radius (utility ::before
   is inset:0 absolute). Scoped hover rules out-specify .fx-corner:hover, so
   the accent border stays ours and the utility contributes corner glow only. */
.tm-card {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  cursor: pointer;
  transition: border-color var(--transition), box-shadow var(--transition), transform var(--transition);
}

.tm-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 14px var(--shadow);
  transform: translateY(-1px);
}

.tm-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* Photo-first thumb (recipe: ContentSearchCard .cs-card-thumb) — natural aspect,
   masonry absorbs varying card heights. Skeleton pulses underneath until @load. */
.tm-thumb {
  position: relative;
  width: 100%;
  min-height: 120px;
  background: var(--surface2);
  overflow: hidden;
}

.tm-thumb-skeleton {
  position: absolute;
  inset: 0;
  background: var(--surface3);
  animation: tm-thumb-pulse 1.6s ease-in-out infinite;
}

/* Opacity is motion's now (`thumbAnimate`): no class-driven transition here, or
   the CSS 0.3s would race the 180 ms motion tween on the same property. */
.tm-thumb-img {
  display: block;
  width: 100%;
  height: auto;
}

@keyframes tm-thumb-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tm-thumb-skeleton {
    animation: none;
  }
}

.tm-card-info {
  padding: 8px 10px 10px;
}

.tm-card-name {
  margin-bottom: 6px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tm-card-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.tm-card-notags {
  color: var(--text2);
  font-size: 11px;
  font-style: italic;
}

/* ═══ Pagination ═══ */
.tm-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 5px;
  flex-shrink: 0;
  padding-top: 2px;
}

.tm-page-btn {
  min-width: 30px;
  padding: 5px 9px;
  border: 1px solid var(--border);
  border-radius: calc(var(--radius) - 2px);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.tm-page-btn:hover:not(:disabled):not(.tm-page-btn--active) {
  background: var(--surface2);
  color: var(--text);
  border-color: var(--border-light);
}

.tm-page-btn--active,
.tm-page-btn--active:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.tm-page-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.tm-page-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-page-ellipsis {
  padding: 0 3px;
  color: var(--text2);
  font-size: 12px;
  user-select: none;
}

/* ═══ Responsive ═══ */

/* Very narrow: toolbar wraps tighter, file search takes full row */
@media (max-width: 560px) {
  .tm-search--file {
    min-width: 100%;
  }
}
</style>
