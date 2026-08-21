<script setup lang="ts">
/**
 * ComicsEditorView — comics CRUD grid for Content Management.
 *
 * Masonry grid of comic cards (cover / title / page count / source badge /
 * hover toolbar), create+edit modal with a file picker, per-comic metadata
 * export/import, background auto-fetch and metadata enrichment with progress
 * polling, and a single-page preview through ComicPageViewer.
 *
 * Backend surface (src/app/routes/comics.py + tagfetch.py + admin.py):
 *   GET  /api/comics/list                     → grid items
 *   POST /api/comics/get                      → edit payload (pages)
 *   POST /api/comics/add | update | delete    → CRUD
 *   GET  /api/comics/metadata-export?comic_id → write metadata.json
 *   POST /api/comics/metadata-import?comic_id → read metadata.json back
 *   POST /api/comics/auto-fetch               → bg: auto-create from folders
 *   POST /api/comics/enrich-metadata          → bg: enrich existing comics
 *   GET  /api/admin/scan-progress             → poll bg jobs every 2s
 *   GET  /api/gallery                         → file picker source
 *   GET  /api/thumbnail?path=                 → covers and picker thumbs
 *
 * Exposed API (legacy bridge / tests): openPageViewer(path) opens the page
 * preview for an absolute-or-relative media path; comicThumb(cover) builds a
 * thumbnail URL (null for a missing cover).
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhBookOpen,
  PhCaretDown,
  PhCaretUp,
  PhCheck,
  PhCircleNotch,
  PhCloudArrowDown,
  PhDownloadSimple,
  PhImages,
  PhMagnifyingGlass,
  PhPencilSimple,
  PhPlus,
  PhSparkle,
  PhStack,
  PhTrash,
  PhUploadSimple,
  PhX,
} from '@phosphor-icons/vue'
import MasonryWall from '../../components/masonry-wall.vue'
import ComicPageViewer from '../components/ComicPageViewer.vue'
import { errorText, notify, readApiError } from '../utils'

const { t } = useI18n()

// ── Types ────────────────────────────────────────────────────────────────────

/** Row of GET /api/comics/list. */
interface ComicListItem {
  id: number
  title: string
  cover: string | null
  created_at: string | number
  source: string
  page_count: number
}

/** Row of POST /api/comics/get. */
interface ComicDetail {
  id: number
  title: string
  cover: string | null
  pages: { page_number: number; path: string }[]
}

/** Row of GET /api/gallery → files[]. */
interface GalleryFile {
  path: string
  name: string
  tags?: string
  type?: string
  width?: number
  height?: number
  mtime?: number
  fetched?: boolean
}

interface GalleryResponse {
  files: GalleryFile[]
  total: number
  media_dir_set?: boolean
}

/** Snapshot of GET /api/admin/scan-progress. */
interface ScanProgress {
  status?: string
  type?: string
  current_folder?: string
  total_folders?: number
  folders_done?: number
  error?: string
}

/** File chosen for the comic being created/edited (order = page order). */
interface SelectedFile {
  path: string
  name: string
}

// ── Grid state ───────────────────────────────────────────────────────────────

const comics = ref<ComicListItem[]>([])
const loading = ref(true)
const loadError = ref('')

async function loadComics(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const resp = await fetch('/api/comics/list')
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    comics.value = (await resp.json()) as ComicListItem[]
  } catch (err) {
    loadError.value = errorText(err)
  } finally {
    loading.value = false
  }
}

// ── Source badges ────────────────────────────────────────────────────────────
// Badge colors fixed by spec: R34=#4488ff, Dan=#44cc44, NH=#ff8800.

type SourceKind = 'r34' | 'dan' | 'nh'

const SOURCE_COLORS: Record<SourceKind, string> = {
  r34: '#4488ff',
  dan: '#44cc44',
  nh: '#ff8800',
}

function sourceKind(source: string): SourceKind | null {
  const s = source.trim().toLowerCase()
  if (s === 'r34' || s === 'rule34') return 'r34'
  if (s === 'dan' || s === 'danbooru') return 'dan'
  if (s === 'nh' || s === 'nhentai') return 'nh'
  return null
}

/** Inline badge color; empty string hides the badge entirely. */
function sourceColor(source: string): string {
  const kind = sourceKind(source)
  return kind ? SOURCE_COLORS[kind] : ''
}

/** Short site identifier shown inside the badge (proper noun, not translated). */
function sourceLabel(source: string): string {
  const kind = sourceKind(source)
  if (kind === 'r34') return 'R34'
  if (kind === 'dan') return 'Dan'
  if (kind === 'nh') return 'NH'
  return ''
}

// ── Page preview (ComicPageViewer wrapper) ───────────────────────────────────

const viewerShow = ref(false)
const viewerPageUrl = ref('')

/** Thumbnail URL for a media path; null when there is no cover to show. */
function comicThumb(cover: string | null | undefined): string | null {
  if (!cover) return null
  return `/api/thumbnail?path=${encodeURIComponent(cover)}`
}

/** Open the fullscreen single-page preview for a media path. */
function openPageViewer(path: string): void {
  const url = comicThumb(path)
  if (!url) return
  viewerPageUrl.value = url
  viewerShow.value = true
}

function closeViewer(): void {
  viewerShow.value = false
}

// ── Background jobs: auto-fetch / enrich ─────────────────────────────────────
// Both endpoints spawn a fire-and-forget task that reports through the shared
// scan_progress dict; we poll GET /api/admin/scan-progress every 2 seconds.

type JobKind = 'autoFetch' | 'enrich'

const JOB_ENDPOINTS: Record<JobKind, string> = {
  autoFetch: '/api/comics/auto-fetch',
  enrich: '/api/comics/enrich-metadata',
}

const POLL_INTERVAL_MS = 2000
/** Hard cap: ~30 minutes of polling before giving up. */
const MAX_POLLS = 900

const jobRunning = ref(false)
const jobProgress = ref({ done: 0, total: 0, current: '' })

let pollTimer: ReturnType<typeof setTimeout> | undefined
let pollCount = 0

async function startJob(kind: JobKind): Promise<void> {
  if (jobRunning.value) return
  try {
    const resp = await fetch(JOB_ENDPOINTS[kind], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    const data = (await resp.json()) as { ok?: boolean; skipped?: string }
    if (data.skipped) return // another scan owns the lock — nothing to poll
    jobRunning.value = true
    jobProgress.value = { done: 0, total: 0, current: '' }
    pollCount = 0
    schedulePoll()
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

function schedulePoll(): void {
  clearTimeout(pollTimer)
  pollTimer = setTimeout(() => { void pollJob() }, POLL_INTERVAL_MS)
}

async function pollJob(): Promise<void> {
  if (!jobRunning.value) return
  pollCount++
  if (pollCount > MAX_POLLS) {
    stopJob()
    return
  }
  try {
    const resp = await fetch('/api/admin/scan-progress')
    if (!resp.ok) throw new Error(String(resp.status))
    const data = (await resp.json()) as ScanProgress
    jobProgress.value = {
      done: data.folders_done ?? 0,
      total: data.total_folders ?? 0,
      current: data.current_folder ?? '',
    }
    if (data.status && data.status !== 'scanning') {
      stopJob()
      return
    }
  } catch {
    // transient network hiccup — keep polling until the cap
  }
  schedulePoll()
}

function stopJob(): void {
  clearTimeout(pollTimer)
  pollTimer = undefined
  jobRunning.value = false
  void loadComics()
}

// ── Per-card actions ─────────────────────────────────────────────────────────

async function deleteComic(comic: ComicListItem): Promise<void> {
  if (!window.confirm(`${t('cm.common.delete')} "${comic.title}"?`)) return
  try {
    const resp = await fetch('/api/comics/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: comic.id }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    notify(t('cm.common.deleted'), 'success')
    await loadComics()
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

async function exportMetadata(comic: ComicListItem): Promise<void> {
  try {
    const resp = await fetch(`/api/comics/metadata-export?comic_id=${comic.id}`)
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    const data = (await resp.json()) as { ok?: boolean; path?: string }
    const where = data.path ? `: ${data.path}` : ''
    notify(`${t('cm.comics.metadataExported')}${where}`, 'success')
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

async function importMetadata(comic: ComicListItem): Promise<void> {
  try {
    const resp = await fetch(`/api/comics/metadata-import?comic_id=${comic.id}`, { method: 'POST' })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    notify(t('cm.comics.metadataImported'), 'success')
    await loadComics()
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

// ── Create / edit modal ──────────────────────────────────────────────────────

const modalOpen = ref(false)
const editingId = ref<number | null>(null)
const modalSaving = ref(false)
const modalError = ref('')
const formTitle = ref('')
const selectedFiles = ref<SelectedFile[]>([])
const coverPath = ref('')

function openCreate(): void {
  editingId.value = null
  formTitle.value = ''
  selectedFiles.value = []
  coverPath.value = ''
  modalError.value = ''
  modalOpen.value = true
  void loadPicker()
}

async function openEdit(comic: ComicListItem): Promise<void> {
  modalError.value = ''
  try {
    const resp = await fetch('/api/comics/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: comic.id }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    const detail = (await resp.json()) as ComicDetail
    editingId.value = detail.id
    formTitle.value = detail.title
    selectedFiles.value = detail.pages.map(p => ({ path: p.path, name: baseName(p.path) }))
    coverPath.value = detail.cover ?? ''
    modalOpen.value = true
    void loadPicker()
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

function closeModal(): void {
  modalOpen.value = false
}

function baseName(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? path : path.slice(idx + 1)
}

// ── Selected files list: cover / reorder / remove ────────────────────────────

/** Click on a selected thumbnail promotes it to cover; second click resets to first page. */
function setCover(file: SelectedFile): void {
  coverPath.value = coverPath.value === file.path ? '' : file.path
}

function moveUp(index: number): void {
  if (index <= 0) return
  const files = [...selectedFiles.value]
  const [item] = files.splice(index, 1)
  files.splice(index - 1, 0, item as SelectedFile)
  selectedFiles.value = files
}

function moveDown(index: number): void {
  const files = [...selectedFiles.value]
  if (index >= files.length - 1) return
  const [item] = files.splice(index, 1)
  files.splice(index + 1, 0, item as SelectedFile)
  selectedFiles.value = files
}

function removeSelected(index: number): void {
  const removed = selectedFiles.value[index]
  const files = [...selectedFiles.value]
  files.splice(index, 1)
  selectedFiles.value = files
  if (removed && coverPath.value === removed.path) {
    coverPath.value = files[0]?.path ?? ''
  }
}

const isSelected = computed(() => {
  const set = new Set(selectedFiles.value.map(f => f.path))
  return (path: string): boolean => set.has(path)
})

/** Toggle a gallery file in/out of the selection (append keeps click order). */
function toggleFile(file: GalleryFile): void {
  const idx = selectedFiles.value.findIndex(f => f.path === file.path)
  if (idx >= 0) {
    removeSelected(idx)
    return
  }
  selectedFiles.value = [...selectedFiles.value, { path: file.path, name: file.name }]
  if (!coverPath.value) coverPath.value = file.path
}

// ── File picker: search + source filter + gallery grid ───────────────────────

type PickerSource = 'all' | SourceKind

const PICKER_SOURCES: PickerSource[] = ['all', 'r34', 'dan', 'nh']

const pickerLoading = ref(false)
const pickerError = ref('')
const galleryFiles = ref<GalleryFile[]>([])
const pickerQuery = ref('')
const pickerSource = ref<PickerSource>('all')

/** Load the gallery index once per modal session (client-side filtering after). */
async function loadPicker(): Promise<void> {
  if (galleryFiles.value.length > 0) return
  pickerLoading.value = true
  pickerError.value = ''
  try {
    const resp = await fetch('/api/gallery?per_page=2000')
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    const data = (await resp.json()) as GalleryResponse
    if (data.media_dir_set === false) {
      pickerError.value = t('cm.tagfetch.noMediaDir')
    }
    galleryFiles.value = data.files ?? []
  } catch (err) {
    pickerError.value = errorText(err)
  } finally {
    pickerLoading.value = false
  }
}

/** Download-source folder conventions written by content-search tasks. */
function matchesSource(path: string, source: PickerSource): boolean {
  if (source === 'all') return true
  const p = path.toLowerCase()
  if (source === 'r34') return p.includes('/rule34/')
  if (source === 'dan') return p.includes('/danbooru/')
  return p.includes('/nhentai/')
}

const filteredGallery = computed<GalleryFile[]>(() => {
  const q = pickerQuery.value.trim().toLowerCase()
  return galleryFiles.value.filter((f) => {
    if (!matchesSource(f.path, pickerSource.value)) return false
    if (q && !f.name.toLowerCase().includes(q)) return false
    return true
  })
})

/** Site identifier for a picker source chip (proper nouns, not translated). */
function pickerSourceLabel(source: PickerSource): string {
  if (source === 'all') return t('cm.common.all')
  if (source === 'r34') return 'R34'
  if (source === 'dan') return 'Dan'
  return 'NH'
}

// ── Save (create or update) ──────────────────────────────────────────────────

async function saveComic(): Promise<void> {
  const title = formTitle.value.trim()
  if (!title) {
    modalError.value = t('cm.comics.titleRequired')
    return
  }
  if (selectedFiles.value.length === 0) {
    modalError.value = t('cm.comics.selectFiles')
    return
  }
  modalSaving.value = true
  modalError.value = ''
  const paths = selectedFiles.value.map(f => f.path)
  const payload: Record<string, unknown> = {
    title,
    paths,
    cover_path: coverPath.value || paths[0],
  }
  if (editingId.value !== null) payload.id = editingId.value
  try {
    const url = editingId.value !== null ? '/api/comics/update' : '/api/comics/add'
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    notify(editingId.value !== null ? t('cm.comics.updated') : t('cm.comics.created'), 'success')
    closeModal()
    await loadComics()
  } catch (err) {
    modalError.value = errorText(err)
  } finally {
    modalSaving.value = false
  }
}

// ── Modal chrome: scroll lock + Escape ───────────────────────────────────────

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  if (viewerShow.value) return // ComicPageViewer owns Escape while open
  if (modalOpen.value) closeModal()
}

watch(modalOpen, (open) => {
  document.body.style.overflow = open ? 'hidden' : ''
})

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void loadComics()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  clearTimeout(pollTimer)
  document.body.style.overflow = ''
})

defineExpose({ openPageViewer, comicThumb })
</script>

<template>
  <div class="cm-comics fx-stagger">
    <!-- ── Header + toolbar ── -->
    <div class="cm-comics-head">
      <h1 class="cm-page-title">{{ t('cm.comics.title') }}</h1>
      <div class="cm-comics-actions">
        <button
          class="action-btn"
          type="button"
          :disabled="jobRunning"
          :title="t('cm.comics.enrich')"
          @click="startJob('enrich')"
        >
          <PhSparkle :size="14" :aria-hidden="true" />
          {{ t('cm.comics.enrich') }}
        </button>
        <button
          class="action-btn"
          type="button"
          :disabled="jobRunning"
          :title="t('cm.comics.autoFetch')"
          @click="startJob('autoFetch')"
        >
          <PhCloudArrowDown :size="14" :aria-hidden="true" />
          {{ t('cm.comics.autoFetch') }}
        </button>
        <button class="action-btn action-btn-primary" type="button" @click="openCreate">
          <PhPlus :size="14" :aria-hidden="true" />
          {{ t('cm.comics.create') }}
        </button>
      </div>
    </div>

    <!-- ── Background job progress strip ── -->
    <div v-if="jobRunning" class="cm-comics-job" role="status">
      <PhCircleNotch :size="16" class="cm-comics-job-spin" :aria-hidden="true" />
      <span class="cm-comics-job-counter">{{ jobProgress.done }} / {{ jobProgress.total }}</span>
      <span v-if="jobProgress.current" class="cm-comics-job-folder">{{ jobProgress.current }}</span>
    </div>

    <!-- ── Grid states ── -->
    <div v-if="loadError" class="cm-comics-state cm-comics-state--error">{{ loadError }}</div>
    <div v-else-if="loading" class="cm-comics-state">{{ t('cm.common.loading') }}</div>
    <div v-else-if="comics.length === 0" class="cm-comics-state">{{ t('cm.comics.noFiles') }}</div>

    <!-- ── Masonry grid ── -->
    <MasonryWall
      v-else
      :items="comics"
      :column-width="230"
      :gap="12"
      :key-mapper="(item) => item.id"
    >
      <template #default="{ item }">
        <article class="cm-comic-card fx-shine">
          <div
            class="cm-comic-cover"
            role="button"
            tabindex="0"
            :aria-label="item.title"
            @click="openPageViewer(item.cover ?? '')"
            @keydown.enter.prevent="openPageViewer(item.cover ?? '')"
          >
            <img
              v-if="comicThumb(item.cover)"
              :src="comicThumb(item.cover) ?? ''"
              :alt="item.title"
              class="cm-comic-img"
              loading="lazy"
            >
            <div v-else class="cm-comic-fallback">
              <PhBookOpen :size="36" :aria-hidden="true" />
            </div>

            <span
              v-if="sourceColor(item.source)"
              class="cm-comic-source"
              :style="{ backgroundColor: sourceColor(item.source) }"
            >{{ sourceLabel(item.source) }}</span>

            <!-- Hover toolbar -->
            <div class="cm-comic-toolbar" @click.stop>
              <button
                class="cm-comic-tool"
                type="button"
                :title="t('cm.comics.edit')"
                :aria-label="t('cm.comics.edit')"
                @click="openEdit(item)"
              >
                <PhPencilSimple :size="14" :aria-hidden="true" />
              </button>
              <button
                class="cm-comic-tool"
                type="button"
                :title="t('cm.comics.exportMeta')"
                :aria-label="t('cm.comics.exportMeta')"
                @click="exportMetadata(item)"
              >
                <PhDownloadSimple :size="14" :aria-hidden="true" />
              </button>
              <button
                class="cm-comic-tool"
                type="button"
                :title="t('cm.comics.importMeta')"
                :aria-label="t('cm.comics.importMeta')"
                @click="importMetadata(item)"
              >
                <PhUploadSimple :size="14" :aria-hidden="true" />
              </button>
              <button
                class="cm-comic-tool cm-comic-tool--danger"
                type="button"
                :title="t('cm.common.delete')"
                :aria-label="t('cm.common.delete')"
                @click="deleteComic(item)"
              >
                <PhTrash :size="14" :aria-hidden="true" />
              </button>
            </div>
          </div>

          <div class="cm-comic-meta">
            <span class="cm-comic-title" :title="item.title">{{ item.title }}</span>
            <span class="cm-comic-pages">
              <PhStack :size="13" :aria-hidden="true" />
              {{ item.page_count }}
            </span>
          </div>
        </article>
      </template>
    </MasonryWall>

    <!-- ── Create / edit modal ── -->
    <Teleport to="body">
      <Transition name="cmce-modal">
        <div v-if="modalOpen" class="cmce-backdrop" @click.self="closeModal">
          <div class="cmce-panel" role="dialog" aria-modal="true">
            <header class="cmce-header">
              <span class="cmce-title">
                {{ editingId !== null ? t('cm.comics.edit') : t('cm.comics.create') }}
              </span>
              <button
                class="cmce-icon-btn"
                type="button"
                :aria-label="t('cm.common.cancel')"
                @click="closeModal"
              >
                <PhX :size="16" weight="bold" :aria-hidden="true" />
              </button>
            </header>

            <div class="cmce-body">
              <!-- Left pane: title + ordered selection -->
              <section class="cmce-pane">
                <input
                  v-model="formTitle"
                  class="cmce-input"
                  type="text"
                  :placeholder="t('cm.comics.titlePlaceholder')"
                >

                <div class="cmce-pane-label">
                  {{ t('cm.comics.selected') }}
                  <span class="cmce-count">{{ selectedFiles.length }}</span>
                </div>
                <div class="cmce-hint">{{ t('cm.comics.coverHint') }}</div>

                <div v-if="selectedFiles.length === 0" class="cmce-empty">
                  {{ t('cm.comics.noFiles') }}
                </div>
                <ol v-else class="cmce-selected">
                  <li
                    v-for="(file, i) in selectedFiles"
                    :key="file.path"
                    class="cmce-selected-row"
                    :class="{ 'cmce-selected-row--cover': coverPath === file.path }"
                  >
                    <span class="cmce-index">{{ i + 1 }}</span>
                    <button
                      class="cmce-thumb"
                      type="button"
                      :title="t('cm.comics.coverHint')"
                      @click="setCover(file)"
                    >
                      <img
                        v-if="comicThumb(file.path)"
                        :src="comicThumb(file.path) ?? ''"
                        :alt="file.name"
                        loading="lazy"
                      >
                      <PhBookOpen v-else :size="16" :aria-hidden="true" />
                    </button>
                    <span class="cmce-name" :title="file.name">{{ file.name }}</span>
                    <span class="cmce-row-actions">
                      <button
                        class="cmce-icon-btn"
                        type="button"
                        :disabled="i === 0"
                        :aria-label="t('cm.comics.coverHint')"
                        @click="moveUp(i)"
                      >
                        <PhCaretUp :size="13" :aria-hidden="true" />
                      </button>
                      <button
                        class="cmce-icon-btn"
                        type="button"
                        :disabled="i === selectedFiles.length - 1"
                        :aria-label="t('cm.comics.coverHint')"
                        @click="moveDown(i)"
                      >
                        <PhCaretDown :size="13" :aria-hidden="true" />
                      </button>
                      <button
                        class="cmce-icon-btn cmce-icon-btn--danger"
                        type="button"
                        :aria-label="t('cm.common.delete')"
                        @click="removeSelected(i)"
                      >
                        <PhX :size="13" weight="bold" :aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                </ol>
              </section>

              <!-- Right pane: file search + source filter + gallery grid -->
              <section class="cmce-pane">
                <div class="cmce-picker-bar">
                  <div class="cmce-search">
                    <PhMagnifyingGlass :size="14" class="cmce-search-icon" :aria-hidden="true" />
                    <input
                      v-model="pickerQuery"
                      type="search"
                      class="cmce-search-input"
                      :placeholder="t('cm.comics.searchFiles')"
                    >
                  </div>
                  <div class="cmce-source-filter" role="group" :aria-label="t('cm.comics.searchFiles')">
                    <button
                      v-for="s in PICKER_SOURCES"
                      :key="s"
                      class="action-btn"
                      :class="{ active: pickerSource === s }"
                      type="button"
                      @click="pickerSource = s"
                    >
                      {{ pickerSourceLabel(s) }}
                    </button>
                  </div>
                </div>

                <div v-if="pickerError" class="cmce-picker-error">{{ pickerError }}</div>
                <div v-else-if="pickerLoading" class="cmce-empty">{{ t('cm.common.loading') }}</div>
                <div v-else-if="filteredGallery.length === 0" class="cmce-empty">
                  {{ t('cm.comics.noFiles') }}
                </div>

                <div v-else class="cmce-gallery">
                  <button
                    v-for="file in filteredGallery"
                    :key="file.path"
                    class="cmce-cell"
                    type="button"
                    :class="{ 'cmce-cell--picked': isSelected(file.path) }"
                    :title="file.name"
                    @click="toggleFile(file)"
                  >
                    <img
                      v-if="comicThumb(file.path)"
                      :src="comicThumb(file.path) ?? ''"
                      :alt="file.name"
                      loading="lazy"
                    >
                    <span v-else class="cmce-cell-fallback">
                      <PhImages :size="20" :aria-hidden="true" />
                    </span>
                    <span v-if="isSelected(file.path)" class="cmce-cell-check">
                      <PhCheck :size="12" weight="bold" :aria-hidden="true" />
                    </span>
                  </button>
                </div>
              </section>
            </div>

            <footer class="cmce-footer">
              <span v-if="modalError" class="cmce-error">{{ modalError }}</span>
              <span class="cmce-spacer" />
              <button class="action-btn" type="button" :disabled="modalSaving" @click="closeModal">
                {{ t('cm.common.cancel') }}
              </button>
              <button
                class="action-btn action-btn-primary"
                type="button"
                :disabled="modalSaving"
                @click="saveComic"
              >
                {{ modalSaving ? t('cm.common.saving') : t('cm.common.save') }}
              </button>
            </footer>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- ── Single-page preview ── -->
    <ComicPageViewer :page-url="viewerPageUrl" :show="viewerShow" @close="closeViewer" />
  </div>
</template>

<style scoped>
/* ─── Page layout ─── */
.cm-comics {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px;
  min-height: 0;
}

.cm-comics-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.cm-comics-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* ─── Background job strip ─── */
.cm-comics-job {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  font-size: 13px;
  color: var(--text2);
}

.cm-comics-job-spin {
  color: var(--accent);
  animation: cmce-spin 0.8s linear infinite;
}

@keyframes cmce-spin {
  to { transform: rotate(360deg); }
}

.cm-comics-job-counter {
  min-width: 72px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.cm-comics-job-folder {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ─── States ─── */
.cm-comics-state {
  padding: 32px 0;
  text-align: center;
  color: var(--text2);
  font-size: 14px;
}

.cm-comics-state--error {
  color: var(--danger);
}

/* ─── Comic card ─── */
.cm-comic-card {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--surface);
  transition: border-color var(--transition), box-shadow var(--transition);
}

.cm-comic-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 16px var(--shadow);
}

.cm-comic-cover {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  background: var(--surface2);
  cursor: zoom-in;
  overflow: hidden;
}

.cm-comic-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cm-comic-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text2);
  background:
    radial-gradient(240px 160px at 50% 30%, var(--accent-glow), transparent 70%),
    var(--surface2);
}

/* Source badge (top-left corner) */
.cm-comic-source {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
  padding: 2px 8px;
  border-radius: 999px;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

/* Hover toolbar (top-right corner) */
.cm-comic-toolbar {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 3;
  display: flex;
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius);
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(6px);
  opacity: 0;
  transform: translateY(-4px);
  transition: opacity var(--transition), transform var(--transition);
}

.cm-comic-cover:hover .cm-comic-toolbar,
.cm-comic-cover:focus-within .cm-comic-toolbar {
  opacity: 1;
  transform: translateY(0);
}

.cm-comic-tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #fff;
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.cm-comic-tool:hover {
  background: rgba(255, 255, 255, 0.18);
}

.cm-comic-tool--danger:hover {
  background: color-mix(in srgb, var(--danger) 70%, transparent);
}

@media (hover: none) {
  /* Touch devices: toolbar always visible */
  .cm-comic-toolbar {
    opacity: 1;
    transform: none;
  }
}

/* Card meta row */
.cm-comic-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
}

.cm-comic-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.cm-comic-pages {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

/* ─── Modal ─── */
.cmce-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
  backdrop-filter: blur(4px);
}

.cmce-panel {
  display: flex;
  flex-direction: column;
  width: min(1100px, 96vw);
  height: min(720px, 92vh);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  overflow: hidden;
}

.cmce-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  height: 48px;
  padding: 0 12px 0 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.cmce-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--text);
}

.cmce-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(280px, 5fr) minmax(320px, 7fr);
}

@media (max-width: 860px) {
  .cmce-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}

.cmce-pane {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  padding: 14px;
  overflow: hidden;
}

.cmce-pane + .cmce-pane {
  border-left: 1px solid var(--border);
}

@media (max-width: 860px) {
  .cmce-pane + .cmce-pane {
    border-left: none;
    border-top: 1px solid var(--border);
  }
}

.cmce-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 14px;
}

.cmce-input:focus {
  outline: none;
  border-color: var(--accent);
}

.cmce-pane-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text2);
}

.cmce-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}

.cmce-hint {
  margin-top: -4px;
  font-size: 12px;
  color: var(--text2);
}

.cmce-empty {
  padding: 24px 0;
  text-align: center;
  color: var(--text2);
  font-size: 13px;
}

/* Selected list */
.cmce-selected {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cmce-selected-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

.cmce-selected-row--cover {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}

.cmce-index {
  width: 20px;
  flex-shrink: 0;
  text-align: right;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.cmce-thumb {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  color: var(--text2);
  cursor: pointer;
  overflow: hidden;
  transition: border-color var(--transition);
}

.cmce-thumb:hover {
  border-color: var(--accent);
}

.cmce-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cmce-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--text);
}

.cmce-row-actions {
  display: inline-flex;
  gap: 2px;
  flex-shrink: 0;
}

/* Icon buttons (modal chrome + rows) */
.cmce-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  color: var(--text2);
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.cmce-icon-btn:hover:not(:disabled) {
  background: var(--surface3);
  color: var(--text);
}

.cmce-icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
  pointer-events: none;
}

.cmce-icon-btn--danger:hover {
  background: color-mix(in srgb, var(--danger) 15%, transparent);
  color: var(--danger);
  border-color: var(--danger);
}

/* Picker bar */
.cmce-picker-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cmce-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 160px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  transition: border-color var(--transition);
}

.cmce-search:focus-within {
  border-color: var(--accent);
}

.cmce-search-icon {
  color: var(--text2);
  flex-shrink: 0;
}

.cmce-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
}

.cmce-search-input::placeholder {
  color: var(--text2);
}

.cmce-source-filter {
  display: inline-flex;
  gap: 4px;
}

.cmce-picker-error {
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 45%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--warning) 12%, var(--surface));
  color: var(--warning);
  font-size: 13px;
}

/* Gallery grid */
.cmce-gallery {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 8px;
  align-content: start;
  padding-right: 2px;
}

.cmce-cell {
  position: relative;
  aspect-ratio: 3 / 4;
  padding: 0;
  border: 2px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  cursor: pointer;
  overflow: hidden;
  transition: border-color var(--transition), transform var(--transition);
}

.cmce-cell:hover {
  border-color: var(--border-light);
}

.cmce-cell--picked {
  border-color: var(--accent);
}

.cmce-cell img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cmce-cell-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text2);
}

.cmce-cell-check {
  position: absolute;
  top: 4px;
  right: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
}

/* Footer */
.cmce-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 10px 14px;
  background: var(--surface);
  border-top: 1px solid var(--border);
}

.cmce-error {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--danger);
}

.cmce-spacer {
  flex: 1;
}

/* Modal transition */
.cmce-modal-enter-active,
.cmce-modal-leave-active {
  transition: opacity 0.2s ease;
}

.cmce-modal-enter-active .cmce-panel,
.cmce-modal-leave-active .cmce-panel {
  transition: transform 0.2s ease;
}

.cmce-modal-enter-from,
.cmce-modal-leave-to {
  opacity: 0;
}

.cmce-modal-enter-from .cmce-panel,
.cmce-modal-leave-to .cmce-panel {
  transform: scale(0.985);
}

@media (prefers-reduced-motion: reduce) {
  .cm-comics-job-spin,
  .cmce-modal-enter-active,
  .cmce-modal-leave-active,
  .cmce-modal-enter-active .cmce-panel,
  .cmce-modal-leave-active .cmce-panel,
  .cm-comic-card,
  .cm-comic-toolbar,
  .cmce-cell {
    animation: none !important;
    transition: none !important;
  }
}
</style>
