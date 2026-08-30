<script setup lang="ts">
/**
 * TagFetchManualView — manual tag fetching page (two-column layout).
 *
 * LEFT  (~280px)  : FolderPicker (root dropdown + breadcrumb) + FileBrowser
 *                   (dirs, media files with status dots, filters, sort).
 *                   Full-height panel; hover preview popup overlays right.
 * CENTER          : selected file card (thumb + meta + action buttons row
 *                   inside), Rule34/Danbooru site previews (2-col grid),
 *                   Database Tags panel directly under the previews.
 * HEADER          : Save All button.
 *
 * API: GET /api/settings, GET /api/fetch_file?path=, POST /api/save_file,
 *      POST /api/clear_cache, POST /api/save_all_fetched
 *      (GET /api/browse + POST /api/check_status live inside FileBrowser).
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AnimatePresence, motion, useReducedMotion } from 'motion-v'
import {
  PhCaretDown,
  PhCloudArrowDown,
  PhDatabase,
  PhDownloadSimple,
  PhFileVideo,
  PhImage,
  PhMagnifyingGlass,
  PhSlidersHorizontal,
  PhTag,
  PhTrash,
} from '@phosphor-icons/vue'
import FolderPicker from '../components/tagfetch/FolderPicker.vue'
import FileBrowser, { type FilterMode, type SortMode } from '../components/tagfetch/FileBrowser.vue'
import { CATEGORY_COLORS, CATEGORY_LABELS, chipBg } from '../components/tagfetch/categoryColors'
import type { BrowseEntry } from '../components/tagfetch/auto-types'
import { esc, notify, errorText, readApiError } from '../utils'

const { t } = useI18n()

// ── Types ────────────────────────────────────────────────────────────────────

/** Response of GET /api/fetch_file (see routes/media.py api_fetch_file). */
interface FetchFileResponse {
  r34: string[]
  r34_image: string
  r34_preview: string
  dan: string[]
  dan_general: string[]
  dan_artist: string[]
  dan_character: string[]
  dan_copyright: string[]
  dan_meta: string[]
  dan_image: string
  dan_preview: string
  db_tags: string
  tag_categories: Record<string, string>
  md5: string
}

type SaveSource = 'r34' | 'dan' | 'both'

interface DanGroup {
  category: string
  label: string
  tags: string[]
}

interface TagChip {
  tag: string
  color: string
}

// ── Header sort/filter controls (lifted from FileBrowser, B1) ───────────────

const SORT_CYCLE: SortMode[] = ['name', 'newest', 'oldest']
const FILTER_CYCLE: FilterMode[] = ['all', 'no_tags', 'not_found', 'found', 'db']

const sortMode = ref<SortMode>('name')
const filterMode = ref<FilterMode>('all')
/** Expandable "settings before content" row (filter chips + sort dropdown). */
const showSettings = ref(false)

function filterLabel(mode: FilterMode): string {
  switch (mode) {
    case 'all': return t('cm.tagfetch.filterAll')
    case 'no_tags': return t('cm.tagfetch.filterNoTags')
    case 'not_found': return t('cm.tagfetch.filterNotFound')
    case 'found': return t('cm.tagfetch.filterFound')
    case 'db': return t('cm.tagfetch.filterInDb')
  }
}

function sortLabel(mode: SortMode): string {
  switch (mode) {
    case 'name': return t('cm.tagfetch.sortName')
    case 'newest': return t('cm.tagfetch.sortNewest')
    case 'oldest': return t('cm.tagfetch.sortOldest')
  }
}

// ── Settings / media dir ─────────────────────────────────────────────────────

const mediaDir = ref('')
const rootDir = ref('')
const settingsError = ref('')

/** GET /api/settings → media_dir for folder roots. */
async function loadSettings(): Promise<void> {
  try {
    const resp = await fetch('/api/settings')
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    const data = (await resp.json()) as { media_dir?: string }
    mediaDir.value = data.media_dir ?? ''
    rootDir.value = mediaDir.value
  } catch (err) {
    settingsError.value = errorText(err)
  }
}

// ── Selection state ──────────────────────────────────────────────────────────

const selected = ref<BrowseEntry | null>(null)

// ── Selected-row highlight in the left list ─────────────────────────────────
// FileBrowser owns the row DOM (and must stay untouched), so the view mirrors
// `selected` onto rows via a marker class; CSS does the transition.

const SELECTED_ROW_CLS = 'tfm-row-selected'

function syncSelectedRow(): void {
  const host = leftRef.value
  if (!host) return
  const name = selected.value?.name ?? ''
  host.querySelectorAll<HTMLElement>('.fb-entry--file').forEach(row => {
    const rowName = row.querySelector('.fb-entry-name')?.textContent ?? ''
    row.classList.toggle(SELECTED_ROW_CLS, name !== '' && rowName === name)
  })
}

/** Rows mount/patch asynchronously (dir loads, filters) → re-sync on DOM churn. */
let rowObserver: MutationObserver | null = null

watch(selected, () => {
  void nextTick(syncSelectedRow)
})

// ── Hover preview popup ─────────────────────────────────────────────────────

const leftRef = ref<HTMLElement | null>(null)
const hoverName = ref('')
const hoverPath = ref('')
/** Popup top (px) inside .tfm-left — aligned to hovered row, clamped to panel. */
const hoverTop = ref(8)

const POPUP_H = 165
const POPUP_MARGIN = 8

/** Spring by default; instant when the user prefers reduced motion. */
const popTransition = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ? { duration: 0 }
  : { type: 'spring' as const, stiffness: 380, damping: 28 }

// ── Enter animations (one-shot; gated by prefers-reduced-motion) ────────────
// Reactive gate for the task-19 micro-animations: springs collapse to an
// instant render when the user prefers reduced motion (mirrors popTransition's
// contract, but stays live if the preference flips mid-session).
const reduceMotion = useReducedMotion()

type EnterTransition =
  | { duration: 0 }
  | { type: 'spring'; stiffness: number; damping: number; delay: number }

/** Site-preview card enter: fade + y-offset spring, ~8ms stagger per index.
 *  Under reduced motion the initial state is skipped entirely (:initial=false)
 *  so cards render finished — zero animated frames. */
const cardInitial = computed(() => (reduceMotion.value ? false : { opacity: 0, y: 14 }))

function cardTransition(index: number): EnterTransition {
  if (reduceMotion.value) return { duration: 0 }
  return { type: 'spring', stiffness: 320, damping: 28, delay: index * 0.008 }
}

const dbtagsTransition = computed<EnterTransition>(() =>
  reduceMotion.value
    ? { duration: 0 }
    : { type: 'spring', stiffness: 300, damping: 26, delay: 0 },
)

function onSelect(file: BrowseEntry): void {
  selected.value = file
  resetFetchState()
  fileDims.value = ''
  // Dims source priority: fetchedData → selected BrowseEntry → /api/fileinfo.
  // Neither FetchFileResponse nor BrowseEntry carry dimensions, so the lazy
  // fileinfo call is the live source — fire-and-forget, never blocks render.
  void loadDims(file.rel_path)
}

function hideHover(): void {
  hoverPath.value = ''
  hoverName.value = ''
}

function onHover(path: string, name: string, rowEl?: HTMLElement): void {
  if (!path) {
    hideHover()
    return
  }
  hoverPath.value = path
  hoverName.value = name
  const host = leftRef.value
  if (rowEl && host) {
    // Visual position of the row within .tfm-left (accounts for list scroll).
    const rowTop = rowEl.getBoundingClientRect().top - host.getBoundingClientRect().top
    const maxTop = Math.max(POPUP_MARGIN, host.clientHeight - POPUP_H - POPUP_MARGIN)
    hoverTop.value = Math.min(Math.max(rowTop, POPUP_MARGIN), maxTop)
  }
}

/** Scroll does not bubble — capture-phase listener catches inner list scrolls. */
function onDocScroll(ev: Event): void {
  if (ev.target instanceof Node && leftRef.value?.contains(ev.target)) hideHover()
}

// ── Fetch / save state ───────────────────────────────────────────────────────

const fetching = ref(false)
const savingSource = ref<SaveSource | null>(null)
const savingAll = ref(false)
const clearing = ref(false)

const fetchedData = ref<FetchFileResponse | null>(null)
const dbTags = ref('')
const tagColors = ref<Record<string, string>>({})
const r34ImgBroken = ref(false)
const danImgBroken = ref(false)

function resetFetchState(): void {
  fetchedData.value = null
  dbTags.value = ''
  tagColors.value = {}
  r34ImgBroken.value = false
  danImgBroken.value = false
}

/**
 * DB tags panel re-keys when a fetch completes → its slide-up entrance plays
 * exactly once per fetch (mounting in the idle state skips the animation via
 * :initial="false", so the panel only animates AFTER data arrives — and under
 * reduced motion even the data mount renders finished immediately).
 */
const dbtagsInitial = computed(() =>
  fetchedData.value && !reduceMotion.value ? { opacity: 0, y: 16 } : false,
)
const dbtagsKey = computed(
  () => `${selected.value?.rel_path ?? ''}:${fetchedData.value ? 'fetched' : 'idle'}`,
)

// ── Computed views over fetch data ───────────────────────────────────────────

const r34Tags = computed<string[]>(() => fetchedData.value?.r34 ?? [])

const r34Image = computed<string>(() => {
  const d = fetchedData.value
  if (!d) return ''
  return d.r34_image || d.r34_preview || ''
})

const danImage = computed<string>(() => {
  const d = fetchedData.value
  if (!d) return ''
  return d.dan_image || d.dan_preview || ''
})

/** Danbooru tag groups in display order; empty groups are dropped. */
const DAN_GROUP_DEFS: Array<{ key: keyof FetchFileResponse; category: string }> = [
  { key: 'dan_artist', category: 'artist' },
  { key: 'dan_character', category: 'character' },
  { key: 'dan_copyright', category: 'copyright' },
  { key: 'dan_meta', category: 'meta' },
  { key: 'dan_general', category: 'general' },
]

const danGroups = computed<DanGroup[]>(() => {
  const d = fetchedData.value
  if (!d) return []
  const groups: DanGroup[] = []
  for (const def of DAN_GROUP_DEFS) {
    const tags = d[def.key] as string[] | undefined
    if (tags && tags.length > 0) {
      groups.push({
        category: def.category,
        label: CATEGORY_LABELS[def.category] ?? def.category,
        tags,
      })
    }
  }
  return groups
})

const danTotal = computed<number>(() =>
  danGroups.value.reduce((acc, g) => acc + g.tags.length, 0),
)

/** DB tags parsed into chips colored by category map. */
const dbChips = computed<TagChip[]>(() =>
  dbTags.value
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(tag => ({ tag, color: tagColors.value[tag] ?? '' })),
)

// ── File helpers ─────────────────────────────────────────────────────────────

const VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.avi', '.mkv']

function isVideo(name: string): boolean {
  const dot = name.lastIndexOf('.')
  return dot !== -1 && VIDEO_EXTS.includes(name.slice(dot).toLowerCase())
}

const isVideoSelected = computed<boolean>(() =>
  selected.value ? isVideo(selected.value.name) : false,
)

const thumbUrl = computed<string>(() => {
  if (!selected.value) return ''
  return `/api/thumbnail?path=${encodeURIComponent(selected.value.rel_path)}`
})

/** Hover popup thumbnail — same endpoint/param convention as thumbUrl. */
const hoverThumbUrl = computed<string>(() =>
  hoverPath.value ? `/api/thumbnail?path=${encodeURIComponent(hoverPath.value)}` : '',
)

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`
}

const sizeLabel = computed<string>(() => formatSize(selected.value?.size))

/** WxH label for the selected file (e.g. «1920×1080»), best-effort. */
const fileDims = ref('')

/** GET /api/fileinfo?path= → dimensions string; stale responses are dropped. */
async function loadDims(relPath: string): Promise<void> {
  try {
    const resp = await fetch(`/api/fileinfo?path=${encodeURIComponent(relPath)}`)
    if (!resp.ok) return
    const data = (await resp.json()) as { dimensions?: string }
    if (selected.value?.rel_path === relPath) fileDims.value = data.dimensions ?? ''
  } catch {
    // dims are best-effort — meta block renders fine without them
  }
}

/** Inline style for a colored chip (color + translucent bg). */
function chipStyle(color: string): Record<string, string> {
  return { color, background: chipBg(color, 0.15) }
}

/** Open the local preview in the lightbox singleton. */
function openInLightbox(): void {
  if (!selected.value) return
  try {
    window.Lb?.open(0, [{ path: thumbUrl.value, name: selected.value.name }])
  } catch {
    // lightbox not available on this page
  }
}

// ── Actions ──────────────────────────────────────────────────────────────────

/** GET /api/fetch_file — look up tags by MD5 on Rule34 and Danbooru. */
async function fetchTags(): Promise<void> {
  if (!selected.value || fetching.value) return
  fetching.value = true
  r34ImgBroken.value = false
  danImgBroken.value = false
  try {
    const resp = await fetch(`/api/fetch_file?path=${encodeURIComponent(selected.value.rel_path)}`)
    if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
    const data = (await resp.json()) as FetchFileResponse
    fetchedData.value = data
    dbTags.value = data.db_tags ?? ''
    tagColors.value = data.tag_categories ?? {}
    const found = data.r34.length > 0 || data.dan.length > 0
    notify(found ? t('cm.tagfetch.done') : t('cm.tagfetch.noTagsFound'), found ? 'success' : 'info')
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    fetching.value = false
  }
}

/** POST /api/save_file — merge cached API tags into DB for the current file. */
async function saveTo(source: SaveSource): Promise<void> {
  if (!selected.value || savingSource.value) return
  savingSource.value = source
  try {
    const resp = await fetch('/api/save_file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: selected.value.rel_path, source }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
    const data = (await resp.json()) as { ok?: boolean; tags?: string }
    if (data.ok) {
      if (typeof data.tags === 'string') dbTags.value = data.tags
      notify(t('cm.tagfetch.saved'), 'success')
    }
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    savingSource.value = null
  }
}

/** POST /api/clear_cache — drop cached API/MD5 results for the current file. */
async function clearCache(): Promise<void> {
  if (!selected.value || clearing.value) return
  clearing.value = true
  try {
    const resp = await fetch('/api/clear_cache', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: selected.value.rel_path }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
    const data = (await resp.json()) as { ok?: boolean }
    if (data.ok) {
      resetFetchState()
      notify(t('cm.tagfetch.clearCache'), 'success')
    }
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    clearing.value = false
  }
}

/** POST /api/save_all_fetched — save all cached tags for the current file. */
async function saveAll(): Promise<void> {
  if (!selected.value || savingAll.value) return
  savingAll.value = true
  try {
    const resp = await fetch('/api/save_all_fetched', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: [selected.value.rel_path] }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
    const data = (await resp.json()) as {
      saved?: number
      total?: number
      results?: Array<{ saved?: boolean }>
    }
    if (data.results?.[0]?.saved && typeof data.results[0].saved === 'boolean') {
      // refresh DB tags panel from the authoritative save result
      await refreshDbTags()
    }
    notify(`${t('cm.tagfetch.saveAll')}: ${data.saved ?? 0}/${data.total ?? 1}`, 'success')
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    savingAll.value = false
  }
}

/** Re-fetch DB tags for the current file via /api/fetch_file cache hit. */
async function refreshDbTags(): Promise<void> {
  if (!selected.value) return
  try {
    const resp = await fetch(`/api/fetch_file?path=${encodeURIComponent(selected.value.rel_path)}`)
    if (!resp.ok) return
    const data = (await resp.json()) as FetchFileResponse
    dbTags.value = data.db_tags ?? ''
    tagColors.value = data.tag_categories ?? {}
  } catch {
    // keep previous db tags on failure
  }
}

onMounted(() => {
  void loadSettings()
  document.addEventListener('scroll', onDocScroll, { capture: true, passive: true })
  rowObserver = new MutationObserver(syncSelectedRow)
  if (leftRef.value) rowObserver.observe(leftRef.value, { childList: true, subtree: true })
})

onUnmounted(() => {
  document.removeEventListener('scroll', onDocScroll, { capture: true })
  rowObserver?.disconnect()
  rowObserver = null
})
</script>

<template>
  <div class="tfm-page fx-stagger">
    <!-- ── Header: settings (filter/sort) + actions ── -->
    <div class="tfm-header">
      <button
        type="button"
        class="action-btn tfm-settings-toggle"
        :class="{ active: showSettings }"
        :aria-expanded="showSettings"
        @click="showSettings = !showSettings"
      >
        <PhSlidersHorizontal :size="14" />
        {{ t('cm.tagfetch.settings') }}
      </button>

      <button
        type="button"
        class="action-btn action-btn-primary"
        :disabled="!selected || savingAll"
        @click="saveAll"
      >
        <PhCloudArrowDown :size="14" />
        {{ savingAll ? t('cm.tagfetch.saving') : t('cm.tagfetch.saveAll') }}
      </button>
    </div>

    <!-- Expandable "settings before content" row: filter chips + sort dropdown -->
    <AnimatePresence>
      <motion.div
        v-if="showSettings"
        key="tfm-settings"
        class="tfm-settings"
        :initial="reduceMotion ? false : { opacity: 0, height: 0 }"
        :animate="{ opacity: 1, height: 'auto' }"
        :exit="reduceMotion ? { opacity: 0 } : { opacity: 0, height: 0 }"
        :transition="reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 320, damping: 28 }"
      >
        <div class="tfm-settings-inner">
          <span class="tfm-settings-label">{{ t('cm.tagfetch.filterLabel') }}</span>
          <div class="tfm-filter-chips">
            <button
              v-for="fm in FILTER_CYCLE"
              :key="fm"
              type="button"
              class="tfm-filter-chip"
              :class="{ active: filterMode === fm }"
              @click="filterMode = fm"
            >
              {{ filterLabel(fm) }}
            </button>
          </div>

          <span class="tfm-settings-label">{{ t('cm.tagfetch.sortLabel') }}</span>
          <div class="tfm-sort">
            <select
              v-model="sortMode"
              class="tfm-sort-select"
              :aria-label="t('cm.tagfetch.sortLabel')"
            >
              <option v-for="sm in SORT_CYCLE" :key="sm" :value="sm">
                {{ sortLabel(sm) }}
              </option>
            </select>
            <PhCaretDown :size="12" class="tfm-sort-caret" />
          </div>
        </div>
      </motion.div>
    </AnimatePresence>

    <!-- ── Settings warnings ── -->
    <div v-if="settingsError" class="tfm-warning">
      {{ t('cm.tagfetch.loadFailed') }} {{ settingsError }}
    </div>
    <div v-else-if="!mediaDir" class="tfm-warning">
      {{ t('cm.tagfetch.noMediaDir') }}
    </div>

    <!-- ── 3-column layout ── -->
    <div class="tfm-columns">
      <!-- LEFT: folder picker + file browser -->
      <aside ref="leftRef" class="tfm-left" @mouseleave="hideHover">
        <div class="tfm-picker">
          <FolderPicker v-model="rootDir" :media-dir="mediaDir" />
        </div>
        <FileBrowser
          :key="rootDir"
          :media-dir="rootDir"
          v-model:filter="filterMode"
          v-model:sort="sortMode"
          @select="onSelect"
          @hover="onHover"
        />
        <!-- Hover preview popup: overlays right of the file list -->
        <AnimatePresence>
          <motion.div
            v-if="hoverPath"
            key="tfm-hpop"
            class="tfm-hpop"
            :style="{ top: `${hoverTop}px` }"
            :initial="{ opacity: 0, scale: 0.92 }"
            :animate="{ opacity: 1, scale: 1 }"
            :exit="{ opacity: 0, scale: 0.95 }"
            :transition="popTransition"
            aria-hidden="true"
          >
            <img
              v-if="hoverThumbUrl"
              :src="hoverThumbUrl"
              :alt="esc(hoverName)"
              class="tfm-hpop-img"
            />
          </motion.div>
        </AnimatePresence>
      </aside>

      <!-- CENTER: file card + source previews -->
      <section class="tfm-center" :aria-label="t('cm.tagfetch.preview')">
        <div v-if="!selected" class="tfm-empty">
          <PhMagnifyingGlass :size="40" class="tfm-empty-icon" />
          <span>{{ t('cm.tagfetch.noFile') }}</span>
        </div>

        <template v-else>
          <!-- Selected file card (actions live inside, under the meta) -->
          <div class="tfm-file-card">
            <button type="button" class="tfm-thumb" @click="openInLightbox">
              <img
                v-if="!isVideoSelected"
                :src="thumbUrl"
                :alt="esc(selected.name)"
                class="tfm-thumb-img"
                loading="lazy"
              />
              <div v-else class="tfm-thumb-placeholder">
                <PhFileVideo :size="96" />
                <span class="tfm-video-badge">{{ t('cm.tagfetch.video') }}</span>
              </div>
            </button>
            <div class="tfm-file-body">
              <div class="tfm-file-meta">
                <div class="tfm-file-name" :title="selected.name">{{ selected.name }}</div>
                <div v-if="sizeLabel" class="tfm-file-size">{{ sizeLabel }}</div>
                <div v-if="fileDims" class="tfm-file-dims">{{ fileDims }}</div>
                <div class="tfm-file-path" :title="selected.rel_path">{{ selected.rel_path }}</div>
              </div>
              <div class="tfm-card-actions">
                <button
                  type="button"
                  class="action-btn action-btn-primary"
                  :disabled="!selected || fetching"
                  @click="fetchTags"
                >
                  <PhMagnifyingGlass :size="14" />
                  {{ fetching ? t('cm.tagfetch.fetching') : t('cm.tagfetch.fetchTags') }}
                </button>

                <button
                  type="button"
                  class="action-btn"
                  :disabled="!selected || r34Tags.length === 0 || savingSource !== null"
                  @click="saveTo('r34')"
                >
                  <PhDownloadSimple :size="14" />
                  {{ savingSource === 'r34' ? t('cm.tagfetch.saving') : t('cm.tagfetch.saveR34') }}
                </button>

                <button
                  type="button"
                  class="action-btn"
                  :disabled="!selected || danTotal === 0 || savingSource !== null"
                  @click="saveTo('dan')"
                >
                  <PhDownloadSimple :size="14" />
                  {{ savingSource === 'dan' ? t('cm.tagfetch.saving') : t('cm.tagfetch.saveDan') }}
                </button>

                <button
                  type="button"
                  class="action-btn"
                  :disabled="!selected || r34Tags.length === 0 || danTotal === 0 || savingSource !== null"
                  @click="saveTo('both')"
                >
                  <PhDownloadSimple :size="14" />
                  {{ savingSource === 'both' ? t('cm.tagfetch.saving') : t('cm.tagfetch.saveBoth') }}
                </button>

                <button
                  type="button"
                  class="action-btn danger"
                  :disabled="!selected || clearing"
                  @click="clearCache"
                >
                  <PhTrash :size="14" />
                  {{ t('cm.tagfetch.clearCache') }}
                </button>
              </div>
            </div>
          </div>

          <!-- Source previews (enter: fade + y-offset spring, ~8ms stagger) -->
          <div class="tfm-previews">
            <!-- Rule34 -->
            <motion.div
              class="tfm-source"
              :initial="cardInitial"
              :animate="{ opacity: 1, y: 0 }"
              :transition="cardTransition(0)"
            >
              <div class="tfm-source-head">
                <span>{{ t('cm.tagfetch.sourceR34') }}</span>
                <span v-if="fetchedData" class="tfm-count">({{ r34Tags.length }})</span>
              </div>
              <div class="tfm-source-body">
                <template v-if="fetching">
                  <div class="tfm-state">{{ t('cm.tagfetch.fetching') }}</div>
                </template>
                <template v-else-if="!fetchedData">
                  <div class="tfm-state tfm-state--dim">{{ t('cm.tagfetch.notFetched') }}</div>
                </template>
                <template v-else>
                  <img
                    v-if="r34Image && !r34ImgBroken"
                    :src="r34Image"
                    :alt="t('cm.tagfetch.preview')"
                    class="tfm-preview-img"
                    loading="lazy"
                    @error="r34ImgBroken = true"
                  />
                  <div v-else class="tfm-noimg">
                    <PhImage :size="24" />
                    <span>{{ t('cm.tagfetch.noImage') }}</span>
                  </div>
                  <div v-if="r34Tags.length > 0" class="tfm-chips">
                    <span
                      v-for="tag in r34Tags"
                      :key="tag"
                      class="tfm-chip"
                      :style="chipStyle(CATEGORY_COLORS.general)"
                      :title="esc(tag)"
                    >{{ tag }}</span>
                  </div>
                  <div v-else class="tfm-state tfm-state--dim">{{ t('cm.tagfetch.noTagsFound') }}</div>
                </template>
              </div>
            </motion.div>

            <!-- Danbooru -->
            <motion.div
              class="tfm-source"
              :initial="cardInitial"
              :animate="{ opacity: 1, y: 0 }"
              :transition="cardTransition(1)"
            >
              <div class="tfm-source-head">
                <span>{{ t('cm.tagfetch.sourceDan') }}</span>
                <span v-if="fetchedData" class="tfm-count">({{ danTotal }})</span>
              </div>
              <div class="tfm-source-body">
                <template v-if="fetching">
                  <div class="tfm-state">{{ t('cm.tagfetch.fetching') }}</div>
                </template>
                <template v-else-if="!fetchedData">
                  <div class="tfm-state tfm-state--dim">{{ t('cm.tagfetch.notFetched') }}</div>
                </template>
                <template v-else>
                  <img
                    v-if="danImage && !danImgBroken"
                    :src="danImage"
                    :alt="t('cm.tagfetch.preview')"
                    class="tfm-preview-img"
                    loading="lazy"
                    @error="danImgBroken = true"
                  />
                  <div v-else class="tfm-noimg">
                    <PhImage :size="24" />
                    <span>{{ t('cm.tagfetch.noImage') }}</span>
                  </div>
                  <div v-if="danGroups.length > 0" class="tfm-groups">
                    <div v-for="group in danGroups" :key="group.category" class="tfm-group">
                      <div class="tfm-group-label">{{ group.label }}</div>
                      <div class="tfm-chips">
                        <span
                          v-for="tag in group.tags"
                          :key="tag"
                          class="tfm-chip"
                          :style="chipStyle(CATEGORY_COLORS[group.category] ?? CATEGORY_COLORS.uncategorized)"
                          :title="esc(tag)"
                        >{{ tag }}</span>
                      </div>
                    </div>
                  </div>
                  <div v-else class="tfm-state tfm-state--dim">{{ t('cm.tagfetch.noTagsFound') }}</div>
                </template>
              </div>
            </motion.div>
          </div>

          <!-- Database Tags panel — directly under the site previews.
               Slide-up entrance plays when a fetch completes (key flip). -->
          <motion.section
            :key="dbtagsKey"
            class="tfm-dbtags"
            :aria-label="t('cm.tagfetch.dbTags')"
            :initial="dbtagsInitial"
            :animate="{ opacity: 1, y: 0 }"
            :transition="dbtagsTransition"
          >
            <div class="tfm-dbtags-head">
              <PhDatabase :size="14" />
              <span>{{ t('cm.tagfetch.dbTags') }}</span>
              <span v-if="dbChips.length > 0" class="tfm-count">({{ dbChips.length }})</span>
            </div>
            <div v-if="dbChips.length > 0" class="tfm-chips">
              <span
                v-for="chip in dbChips"
                :key="chip.tag"
                class="tfm-chip"
                :style="chip.color ? chipStyle(chip.color) : undefined"
                :title="esc(chip.tag)"
              >{{ chip.tag }}</span>
            </div>
            <div v-else class="tfm-state tfm-state--dim">
              {{ selected ? t('cm.tagfetch.notFetched') : t('cm.tagfetch.noFile') }}
            </div>
          </motion.section>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.tfm-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  min-height: 0;
  padding: 20px;
}

/* ── Header ── */
.tfm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

/* Settings toggle (filter/sort reveal) — tonal button, active = accent */
.tfm-settings-toggle {
  color: var(--text2);
}

.tfm-settings-toggle.active {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--accent-glow);
}

/* ── Expandable "settings before content" row ── */
.tfm-settings {
  overflow: hidden;
}

.tfm-settings-inner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 12px; /* panel tier */
  background: var(--surface);
}

.tfm-settings-label {
  font-size: 11px;
  font-weight: 700;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.tfm-filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tfm-filter-chip {
  padding: 4px 12px;
  border: 1px solid var(--border);
  border-radius: 6px; /* chip tier */
  background: var(--surface2);
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition), color var(--transition),
    border-color var(--transition);
}

.tfm-filter-chip:hover {
  color: var(--text);
  border-color: var(--border-light);
}

.tfm-filter-chip.active {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--accent-glow);
}

.tfm-sort {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.tfm-sort-select {
  appearance: none;
  -webkit-appearance: none;
  padding: 4px 26px 4px 12px;
  border: 1px solid var(--border);
  border-radius: 6px; /* chip tier */
  background: var(--surface2);
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color var(--transition);
}

.tfm-sort-select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.tfm-sort-caret {
  position: absolute;
  right: 8px;
  pointer-events: none;
  color: var(--text2);
}

/* ── Warnings ── */
.tfm-warning {
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 45%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--warning) 12%, var(--surface));
  color: var(--warning);
  font-size: 13px;
}

/* ── Columns ── */
.tfm-columns {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
  flex: 1;
  min-height: 0;
}

/* LEFT sidebar */
.tfm-left {
  width: 280px;
  min-width: 280px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  position: relative; /* anchor for the hover preview popup */
}

.tfm-picker {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 12px; /* panel tier */
  background: var(--surface);
}

.tfm-left :deep(.fb) {
  flex: 1;
  min-height: 0;
}

.tfm-left :deep(.fb-entries) {
  max-height: none;
}

/* Hover preview popup — overlays right of the file list (absolute: no layout shift) */
.tfm-hpop {
  position: absolute;
  left: 100%;
  top: 8px;
  margin-left: 8px;
  width: 220px;
  height: 165px;
  background: var(--surface3);
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.45);
  overflow: hidden;
  z-index: 30;
  transform-origin: left center;
  pointer-events: none; /* never steal hover from the list rows */
}

.tfm-hpop-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: var(--surface2); /* neutral placeholder behind contained img */
}

@media (prefers-reduced-motion: reduce) {
  .tfm-hpop,
  .tfm-header .action-btn,
  .tfm-card-actions .action-btn,
  .tfm-left :deep(.fb-entry--file),
  .tfm-filter-chip,
  .tfm-sort-select {
    transition: none !important;
    animation: none !important;
  }
}

/* CENTER */
.tfm-center {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
}

.tfm-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 1px dashed var(--border);
  border-radius: 12px; /* panel tier (empty state inside picker) */
  background: var(--surface);
  color: var(--text2);
  font-size: 14px;
  min-height: 240px;
}

.tfm-empty-icon {
  opacity: 0.5;
}

/* Selected file card */
.tfm-file-card {
  display: flex;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 10px; /* card tier */
  background: var(--surface);
}

.tfm-thumb {
  position: relative;
  width: 360px;
  max-width: 100%;
  height: auto;
  flex-shrink: 0;
  padding: 0;
  background: var(--surface2);
  overflow: hidden;
  cursor: zoom-in;
}

/* Natural-aspect preview: width-driven, no crop (object-fit unset → contain-by-nature). */
.tfm-thumb-img {
  width: 100%;
  height: auto;
  max-height: none;
  display: block;
}

.tfm-thumb-placeholder {
  width: 100%;
  min-height: 202px; /* 9/16-safe floor for the 360px frame */
  height: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text2);
  position: relative;
}

.tfm-video-badge {
  position: absolute;
  bottom: 4px;
  right: 4px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  text-transform: uppercase;
}

.tfm-file-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-width: 0;
}

/* Action buttons row inside the file card (under the meta) */
.tfm-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* ── Micro-animation plumbing (task 19) ──
   Disabled-state opacity transition on action buttons (explicit property
   list so opacity is guaranteed covered; --transition = "0.2s ease"). */
.tfm-header .action-btn,
.tfm-card-actions .action-btn {
  transition: opacity var(--transition), background-color var(--transition),
    border-color var(--transition), color var(--transition), box-shadow var(--transition);
}

/* Selected file row highlight — rows belong to FileBrowser (untouched),
   so the marker class + transition are applied from this side via :deep. */
.tfm-left :deep(.fb-entry--file) {
  transition: background var(--transition), box-shadow var(--transition);
}

.tfm-left :deep(.fb-entry--file.tfm-row-selected) {
  background: var(--accent-glow);
  box-shadow: inset 2px 0 0 var(--accent);
}

.tfm-file-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.tfm-file-name {
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tfm-file-size {
  font-size: 12px;
  color: var(--text2);
}

.tfm-file-dims {
  font-size: 12px;
  color: var(--text2);
}

.tfm-file-path {
  font-size: 11px;
  color: var(--text2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
}

/* Source previews */
.tfm-previews {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
}

@media (max-width: 1100px) {
  .tfm-previews {
    grid-template-columns: 1fr;
  }
}

.tfm-source {
  display: flex;
  flex-direction: column;
  background: var(--surface);
  overflow: hidden;
}

.tfm-source-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
}

.tfm-count {
  color: var(--text2);
  font-weight: 600;
  font-size: 12px;
}

.tfm-source-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
}

.tfm-preview-img {
  width: 100%;
  height: 300px;
  object-fit: contain;
  background: var(--surface2); /* neutral letterbox behind contained img */
}

.tfm-noimg {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 18px;
  color: var(--text2);
  font-size: 12px;
}

.tfm-state {
  padding: 14px;
  text-align: center;
  font-size: 13px;
  color: var(--text);
}

.tfm-state--dim {
  color: var(--text2);
}

/* Tag groups (Danbooru) */
.tfm-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tfm-group-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 4px;
}

/* Chips */
.tfm-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.tfm-chip {
  display: inline-block;
  padding: 2px 8px;
  border-radius: var(--radius);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  background: var(--chip-bg);
  color: var(--chip-text);
}

/* BOTTOM DB tags panel (lives inside the center stack, under previews) */
.tfm-dbtags {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 10px; /* card tier (content card in center stack) */
  background: var(--surface);
}

.tfm-dbtags-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

/* Narrow screens: stack columns vertically */
@media (max-width: 900px) {
  .tfm-columns {
    grid-template-columns: 1fr;
  }

  .tfm-left {
    width: 100%;
    min-width: 0;
  }

  .tfm-left :deep(.fb-entries) {
    max-height: 300px;
  }
}
</style>
