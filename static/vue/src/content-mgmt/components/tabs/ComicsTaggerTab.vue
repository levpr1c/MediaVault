<script setup lang="ts">
/**
 * ComicsTaggerTab — main content of the tag manager COMICS tab.
 *
 * Extracted from TagManagerView.vue (structural split): masonry grid of
 * comics (GET /api/comics/list) + per-page tag viewer overlay.
 *
 * Dragging a tag chip onto a comic card tags EVERY page sequentially via
 * POST /api/comics/pages/tag. The chip drag starts in the shell-owned
 * TagsSidebarPanel; the shell mirrors the dragged tag via the `dragTag`
 * prop (fallback when dataTransfer is unavailable) and this tab emits
 * `dragEnd` after consuming a drop so the shell can reset its drag state.
 *
 * The component only mounts while the comics tab is active, so its
 * onMounted load replaces the old shell watch(activeTab) lazy-load.
 *
 * Data/logic lives in useComicsTagging composable; this file owns only
 * presentation + event wiring.
 */
import { onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { PhPlusCircle } from '@phosphor-icons/vue'
import MasonryWall from '../../../components/masonry-wall.vue'
import ComicPageViewer from '../ComicPageViewer.vue'
import { isSfwMasked, revealFile } from '../../../shared/sfw'
import SfwVeil from '../../../shared/sfw/SfwVeil.vue'
import { CATEGORY_COLORS } from '../tagfetch/categoryColors'
import { useComicsTagging } from '../../composables/useComicsTagging'
import type { ComicListItem } from '../../composables/useComicsTagging'
import type { CategoryVm } from './tab-types'

const props = defineProps<{
  /** Full category list (unfiltered) — add-tag suggestion source. */
  categories: CategoryVm[]
  /** Sidebar categories, already filtered by the tag search box (rendered by the shell). */
  displayTags: CategoryVm[]
  /** tag → category name, for page-tag chip coloring. */
  tagCategoryMap: Record<string, string>
  /** Tag currently dragged from the shell-owned sidebar (dataTransfer fallback). */
  dragTag: string
}>()

const emit = defineEmits<{
  /** A drop was consumed → shell resets its drag state. */
  'dragEnd': []
}>()

const { t } = useI18n()

const {
  comics, comicsLoading, comicsError, loadComics,
  selectedComic, comicPages, currentPageIndex, viewerVisible,
  openComic, navigatePage, closeViewer,
  currentPageTags, saving,
  addPageTag, removePageTag,
  tagSearch, filteredSuggestions,
  dropTagOnComic,
} = useComicsTagging({
  categories: () => props.categories,
  dragTag: () => props.dragTag,
})

// ── Presentation helpers ─────────────────────────────────────────────────────

/** Thumbnail URL for a cover or page path ('' when missing). */
function comicThumb(path: string | null | undefined): string {
  if (!path) return ''
  return `/api/thumbnail?path=${encodeURIComponent(path)}`
}

// Source badge colors fixed by spec: R34=#4488ff, Dan=#44cc44, NH=#ff8800.
type ComicsSourceKind = 'r34' | 'dan' | 'nh'

const COMICS_SOURCE_COLORS: Record<ComicsSourceKind, string> = {
  r34: '#4488ff',
  dan: '#44cc44',
  nh: '#ff8800',
}

/** Badge color for a comic source; '' hides the badge. */
function comicSourceColor(source: string): string {
  const s = source.trim().toLowerCase()
  if (s === 'r34' || s === 'rule34') return COMICS_SOURCE_COLORS.r34
  if (s === 'dan' || s === 'danbooru') return COMICS_SOURCE_COLORS.dan
  if (s === 'nh' || s === 'nhentai') return COMICS_SOURCE_COLORS.nh
  return ''
}

/** Color for a tag chip from its category: server-verbatim first (full list), local map is fallback only. */
function tagColor(tag: string): string {
  const cat = props.tagCategoryMap[tag]
  if (cat) {
    const found = props.categories.find((c) => c.name === cat)
    if (found?.color) return found.color
  }
  return CATEGORY_COLORS[cat ?? ''] ?? CATEGORY_COLORS.general
}

// ── Drop tagging (whole comic → every page) ─────────────────────────────────

function onComicsDragOver(event: DragEvent): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

async function onComicsDrop(event: DragEvent, comic: { id: number; title: string; cover: string | null; source: string; page_count: number }): Promise<void> {
  event.preventDefault()
  const tag = (event.dataTransfer?.getData('text/plain') || props.dragTag).trim()
  emit('dragEnd')
  if (!tag) return
  await dropTagOnComic(tag, comic)
}

// ── Tag search handler ───────────────────────────────────────────────────────

function onTagSearchUpdate(value: string): void {
  tagSearch.value = value
}

/**
 * ── SFW: cover first, viewer second ─────────────────────────────────────────
 * A masked cover reveals on this card's own activation and the page viewer does
 * NOT open; the next activation (click or Enter on the card's `role="button"`)
 * behaves exactly as before. The veil is `pointer-events: none`, so no second
 * activation target is layered onto the card and its hover toolbar / merge
 * control keep their own clicks. Identity is the cover path, because that is
 * the only path this row carries.
 */
function onComicActivate(comic: ComicListItem): void {
  if (isSfwMasked(comic.cover)) {
    revealFile(comic.cover ?? '')
    return
  }
  openComic(comic)
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

// Component mounts only while the comics tab is active → lazy-load here
// (replaces the old shell watch(activeTab) trigger).
onMounted(() => {
  void loadComics()
})
</script>

<template>
  <!-- ── RIGHT PANEL: comics masonry grid (drop target) ── -->
  <div class="tm-comics-panel">
    <!-- M3 segmented switch, projected by the shell -->
    <slot name="tabs"></slot>

    <!-- Nav entry point: creation lives in the wizard SPA route -->
    <div class="tm-comics-actions">
      <RouterLink to="/comics/wizard" class="action-btn action-btn-primary">
        <PhPlusCircle :size="14" :aria-hidden="true" />
        {{ t('cm.comics.create') }}
      </RouterLink>
    </div>

    <div v-if="comicsError" class="tm-state tm-state--error">{{ comicsError }}</div>
    <div v-else-if="comicsLoading" class="tm-state">{{ t('cm.common.loading') }}</div>
    <div v-else-if="comics.length === 0" class="tm-state">{{ t('cm.tags.comicsEmpty') }}</div>

    <div v-else class="tm-wall-wrap">
      <MasonryWall :items="comics" :column-width="230" :gap="12" :key-mapper="(item) => item.id">
        <template #default="{ item: comic }">
          <div
            class="tm-comic-card fx-corner"
            role="button"
            tabindex="0"
            :aria-label="comic.title"
            :data-sfw-mask="isSfwMasked(comic.cover) ? 'true' : 'false'"
            @click="onComicActivate(comic)"
            @keydown.enter.prevent="onComicActivate(comic)"
            @dragover.prevent="onComicsDragOver"
            @drop="onComicsDrop($event, comic)"
          >
            <div class="tm-comic-cover">
              <img
                v-if="comicThumb(comic.cover)"
                :src="comicThumb(comic.cover)"
                :alt="comic.title"
                class="tm-comic-cover-img"
                loading="lazy"
                draggable="false"
              >
              <div v-else class="tm-comic-cover-fallback"></div>
              <span
                v-if="comic.source && comicSourceColor(comic.source)"
                class="tm-comic-source"
                :style="{ background: comicSourceColor(comic.source) }"
              >
                {{ comic.source }}
              </span>
              <SfwVeil v-if="isSfwMasked(comic.cover)" />
            </div>

            <div class="tm-comic-info">
              <div class="tm-comic-title" :title="comic.title">{{ comic.title }}</div>
              <div class="tm-comic-meta">
                <span>{{ comic.page_count }} {{ t('cm.tags.page') }}</span>
              </div>
            </div>
          </div>
        </template>
      </MasonryWall>
    </div>

    <!-- ── Page viewer overlay (merged ComicPageViewer) ── -->
    <ComicPageViewer
      :show="viewerVisible"
      :title="selectedComic?.title ?? ''"
      tagger-mode
      :pages="comicPages"
      :current-page-index="currentPageIndex"
      :current-page-tags="currentPageTags"
      :saving="saving"
      :tag-search="tagSearch"
      :suggestions="filteredSuggestions"
      :thumbnail-url="comicThumb"
      :tag-color="tagColor"
      @close="closeViewer"
      @navigate="(d: -1 | 1) => void navigatePage(d)"
      @add-tag="addPageTag"
      @remove-tag="removePageTag"
      @update:tag-search="onTagSearchUpdate"
    />
  </div>
</template>

<style scoped>
/* ── Wizard entry row ── */
.tm-comics-actions {
  display: flex;
  justify-content: flex-end;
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

/* Right panel: switch row + grid states + scrollable masonry wall
   (same flex-column treatment as .tm-files-panel) */
.tm-comics-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 0;
}

/* ── Comic card ── */
/* fx-corner host: position:relative + border + radius required (see FilesTab). */
.tm-comic-card {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  cursor: pointer;
  transition: border-color var(--transition), box-shadow var(--transition), transform var(--transition);
}

.tm-comic-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 14px var(--shadow);
  transform: translateY(-1px);
}

.tm-comic-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-comic-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 3 / 4;
  background: var(--surface2);
  overflow: hidden;
}

.tm-comic-cover-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tm-comic-cover-fallback {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(240px 160px at 50% 30%, var(--accent-glow), transparent 70%),
    var(--surface2);
}

/* Source badge (top-left corner) */
.tm-comic-source {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 8px;
  border-radius: 6px;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

.tm-comic-info {
  padding: 8px 10px 10px;
}

.tm-comic-title {
  margin-bottom: 6px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tm-comic-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
}
</style>
