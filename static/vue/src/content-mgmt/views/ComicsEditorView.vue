<script setup lang="ts">
/**
 * ComicsEditorView — A-base editor home (user hybrid decision): comic grid +
 * EDIT MODAL with a vertical filmstrip (motion-v Reorder DnD on stable ids),
 * incremental page add/remove, cover & title editing, split-at-page and
 * two-comic merge. CREATION moved to the wizard route (/comics/wizard).
 *
 * Backend surface (src/app/routes/comics.py + admin.py + media.py):
 *   GET  /api/comics/list                     → grid items (store.load)
 *   POST /api/comics/get                      → edit payload (pages)
 *   POST /api/comics/update                   → differential save (store.update)
 *   POST /api/comics/{id}/split {at_page}     → tail → '{title} (II)' (store.split)
 *   POST /api/comics/merge {ids:[a,b]}        → b appended to a (store.merge)
 *   POST /api/comics/delete                   → store.remove
 *   GET/POST /api/comics/metadata-export|import
 *   POST /api/comics/auto-fetch | enrich-metadata (+ scan-progress polling)
 *   GET  /api/gallery                         → picker source
 *   GET  /api/thumbnail?path=                 → covers and picker thumbs
 *
 * Exposed API (legacy bridge / tests): openPageViewer(path), comicThumb(cover).
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowsDownUp,
  PhArrowsMerge,
  PhBookOpen,
  PhCheck,
  PhCircleNotch,
  PhCloudArrowDown,
  PhDownloadSimple,
  PhImages,
  PhMagnifyingGlass,
  PhPencilSimple,
  PhPlus,
  PhScissors,
  PhSparkle,
  PhStack,
  PhTrash,
  PhUploadSimple,
  PhX,
} from '@phosphor-icons/vue'
import MasonryWall from '../../components/masonry-wall.vue'
import ComicPageViewer from '../components/ComicPageViewer.vue'
import PageFilmstrip from '../components/comics/PageFilmstrip.vue'
import type { FilmstripItem } from '../components/comics/PageFilmstrip.vue'
import { getComic } from '../api/comics'
import type { ComicDetail, ComicListItem } from '../api/comics'
import { useComicsStore } from '../stores/useComicsStore'
import { errorText, notify, readApiError } from '../utils'

const { t } = useI18n()
const store = useComicsStore()

// ── Source badges ────────────────────────────────────────────────────────────
// Badge colors fixed by spec: R34=#4488ff, Dan=#44cc44, NH=#ff8800.

type SourceKind = 'r34' | 'dan' | 'nh'

const SOURCE_COLORS: Record<SourceKind, string> = {
  r34: '#4488ff',
  dan: '#44cc44',
  nh: '#ff8800',
}

function sourceColor(source: string): string {
  const s = source.trim().toLowerCase()
  if (s === 'r34' || s === 'rule34') return SOURCE_COLORS.r34
  if (s === 'dan' || s === 'danbooru') return SOURCE_COLORS.dan
  if (s === 'nh' || s === 'nhentai') return SOURCE_COLORS.nh
  return ''
}

function sourceLabel(source: string): string {
  const s = source.trim().toLowerCase()
  if (s === 'r34' || s === 'rule34') return 'R34'
  if (s === 'dan' || s === 'danbooru') return 'Dan'
  if (s === 'nh' || s === 'nhentai') return 'NH'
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
    const data = (await resp.json()) as {
      status?: string
      folders_done?: number
      total_folders?: number
      current_folder?: string
    }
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
  void store.load()
}

// ── Per-card actions ─────────────────────────────────────────────────────────

async function deleteComic(comic: ComicListItem): Promise<void> {
  if (!window.confirm(`${t('cm.common.delete')} "${comic.title}"?`)) return
  try {
    await store.remove(comic.id)
    notify(t('cm.common.deleted'), 'success')
    mergeSel.value = mergeSel.value.filter((c) => c.id !== comic.id)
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
    await store.load()
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

// ── Merge selection (exactly two comics, order matters) ──────────────────────

/** Ordered selection: first pick = target, second = appended comic. */
const mergeSel = ref<ComicListItem[]>([])

function toggleMergeSel(comic: ComicListItem): void {
  const idx = mergeSel.value.findIndex((c) => c.id === comic.id)
  if (idx >= 0) {
    mergeSel.value = mergeSel.value.filter((c) => c.id !== comic.id)
    return
  }
  if (mergeSel.value.length >= 2) mergeSel.value = [mergeSel.value[1] as ComicListItem]
  mergeSel.value = [...mergeSel.value, comic]
}

function isMergeSel(comic: ComicListItem): boolean {
  return mergeSel.value.some((c) => c.id === comic.id)
}

const merging = ref(false)

async function mergeSelected(): Promise<void> {
  const [a, b] = mergeSel.value
  if (!a || !b) return
  if (!window.confirm(t('cm.editor.mergeConfirm', { a: a.title, b: b.title }))) return
  merging.value = true
  try {
    await store.merge([a.id, b.id])
    notify(t('cm.editor.merged'), 'success')
    mergeSel.value = []
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    merging.value = false
  }
}

// ── Edit modal ───────────────────────────────────────────────────────────────

const modalOpen = ref(false)
const editingId = ref<number | null>(null)
const editingTitle = ref('')
const modalSaving = ref(false)
const modalError = ref('')
const pageItems = ref<FilmstripItem[]>([])
const coverPath = ref('')
/** Selected filmstrip row = split boundary candidate. */
const selectedPageId = ref<number | null>(null)
const detailLoading = ref(false)

let pageIdSeq = 1

async function openEdit(comic: ComicListItem): Promise<void> {
  modalError.value = ''
  detailLoading.value = true
  modalOpen.value = true
  try {
    const detail: ComicDetail = await getComic(comic.id)
    editingId.value = detail.id
    editingTitle.value = detail.title
    pageItems.value = detail.pages.map((p) => ({
      id: pageIdSeq++,
      path: p.path.replace(/\\/g, '/'),
      name: baseName(p.path),
    }))
    coverPath.value = detail.cover ?? pageItems.value[0]?.path ?? ''
    selectedPageId.value = null
    void loadPicker()
  } catch (err) {
    modalError.value = errorText(err)
    modalOpen.value = false
  } finally {
    detailLoading.value = false
  }
}

/** Refresh the open comic's pages after a split (tail moved away). */
async function reloadEditingDetail(): Promise<void> {
  if (editingId.value === null) return
  const detail = await getComic(editingId.value)
  editingTitle.value = detail.title
  pageItems.value = detail.pages.map((p) => ({
    id: pageIdSeq++,
    path: p.path.replace(/\\/g, '/'),
    name: baseName(p.path),
  }))
  if (detail.cover && !pageItems.value.some((it) => it.path === coverPath.value)) {
    coverPath.value = detail.cover
  }
  selectedPageId.value = null
}

function closeModal(): void {
  modalOpen.value = false
}

function baseName(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? path : path.slice(idx + 1)
}

function removePage(item: FilmstripItem): void {
  pageItems.value = pageItems.value.filter((it) => it.id !== item.id)
  if (selectedPageId.value === item.id) selectedPageId.value = null
  if (coverPath.value === item.path) {
    coverPath.value = pageItems.value[0]?.path ?? ''
  }
}

function pickCover(item: FilmstripItem): void {
  coverPath.value = coverPath.value === item.path ? '' : item.path
}

function selectPage(item: FilmstripItem): void {
  selectedPageId.value = selectedPageId.value === item.id ? null : item.id
}

const selectedIndex = computed(() =>
  pageItems.value.findIndex((it) => it.id === selectedPageId.value),
)

// ── Split at selected page boundary ──────────────────────────────────────────

const splitting = ref(false)

async function splitAtSelected(): Promise<void> {
  if (editingId.value === null || selectedIndex.value < 0) return
  const atPage = selectedIndex.value + 1
  // Backend contract: 2 <= at_page <= len(pages) — both sides keep >= 1 page.
  if (pageItems.value.length < 2 || atPage > pageItems.value.length) {
    modalError.value = t('cm.editor.splitNeed')
    return
  }
  if (!window.confirm(t('cm.editor.splitConfirm', { n: atPage }))) return
  splitting.value = true
  modalError.value = ''
  try {
    const result = await store.split(editingId.value, atPage)
    notify(t('cm.editor.splitted', { title: result.title }), 'success')
    await reloadEditingDetail()
  } catch (err) {
    modalError.value = errorText(err)
  } finally {
    splitting.value = false
  }
}

// ── Incremental add: library picker + upload ─────────────────────────────────

interface GalleryFile {
  path: string
  name: string
  /** Unix mtime (seconds) — returned by /api/gallery; drives newest/oldest sort. */
  mtime?: number
}

interface GalleryResponse {
  files: GalleryFile[]
  media_dir_set?: boolean
}

type PickerSource = 'all' | SourceKind

const PICKER_SOURCES: PickerSource[] = ['all', 'r34', 'dan', 'nh']

const pickerLoading = ref(false)
const pickerError = ref('')
const galleryFiles = ref<GalleryFile[]>([])
const pickerQuery = ref('')
const pickerSource = ref<PickerSource>('all')
type PickerSort = 'name' | 'newest' | 'oldest'
const PICKER_SORT_CYCLE: readonly PickerSort[] = ['name', 'newest', 'oldest']
const pickerSort = ref<PickerSort>('name')

async function loadPicker(): Promise<void> {
  if (galleryFiles.value.length > 0) return
  pickerLoading.value = true
  pickerError.value = ''
  try {
    const resp = await fetch('/api/gallery?per_page=0')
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

function matchesSource(path: string, source: PickerSource): boolean {
  if (source === 'all') return true
  // Match the source folder as a path segment, case-insensitively and
  // regardless of a wrapper dir (Downloads/Rule34, rule34, Rule34, ...).
  const segs = path.replace(/\\/g, '/').toLowerCase().split('/')
  if (source === 'r34') return segs.includes('rule34')
  if (source === 'dan') return segs.includes('danbooru')
  return segs.includes('nhentai')
}

function cyclePickerSort(): void {
  const idx = PICKER_SORT_CYCLE.indexOf(pickerSort.value)
  pickerSort.value = PICKER_SORT_CYCLE[(idx + 1) % PICKER_SORT_CYCLE.length]
}

function pickerSortLabel(sort: PickerSort): string {
  if (sort === 'name') return t('cm.tagfetch.sortName')
  if (sort === 'newest') return t('cm.tagfetch.sortNewest')
  return t('cm.tagfetch.sortOldest')
}

const filteredGallery = computed<GalleryFile[]>(() => {
  const q = pickerQuery.value.trim().toLowerCase()
  const list = galleryFiles.value.filter((f) => {
    if (!matchesSource(f.path, pickerSource.value)) return false
    if (q && !f.name.toLowerCase().includes(q)) return false
    return true
  })
  const sort = pickerSort.value
  if (sort === 'name') {
    return [...list].sort((a, b) => a.name.localeCompare(b.name))
  }
  const dir = sort === 'newest' ? -1 : 1
  return [...list].sort((a, b) => dir * ((a.mtime ?? 0) - (b.mtime ?? 0)))
})

function pickerSourceLabel(source: PickerSource): string {
  if (source === 'all') return t('cm.common.all')
  if (source === 'r34') return 'R34'
  if (source === 'dan') return 'Dan'
  return 'NH'
}

const pickedPaths = computed(() => new Set(pageItems.value.map((it) => it.path)))

/** Append a gallery file to the strip (click again removes it). */
function toggleFile(file: GalleryFile): void {
  const p = file.path.replace(/\\/g, '/')
  const existing = pageItems.value.find((it) => it.path === p)
  if (existing) {
    removePage(existing)
    return
  }
  pageItems.value = [...pageItems.value, { id: pageIdSeq++, path: p, name: file.name }]
  if (!coverPath.value) coverPath.value = p
}

const uploadBusy = ref(false)

async function uploadPages(files: FileList | File[]): Promise<void> {
  const list = Array.from(files)
  if (list.length === 0) return
  uploadBusy.value = true
  modalError.value = ''
  try {
    for (const file of list) {
      const res = await store.uploadFile(file)
      const p = res.path.replace(/\\/g, '/')
      if (pickedPaths.value.has(p)) continue
      pageItems.value = [...pageItems.value, { id: pageIdSeq++, path: p, name: res.name }]
      if (!coverPath.value) coverPath.value = p
    }
  } catch (err) {
    modalError.value = errorText(err)
  } finally {
    uploadBusy.value = false
  }
}

function onUploadChange(event: Event): void {
  const input = event.target as HTMLInputElement
  if (input.files?.length) void uploadPages(input.files)
  input.value = ''
}

// ── Save (differential update; ids preserved server-side) ────────────────────

async function saveComic(): Promise<void> {
  if (editingId.value === null) return
  const title = editingTitle.value.trim()
  if (!title) {
    modalError.value = t('cm.comics.titleRequired')
    return
  }
  if (pageItems.value.length === 0) {
    modalError.value = t('cm.comics.selectFiles')
    return
  }
  modalSaving.value = true
  modalError.value = ''
  try {
    await store.update({
      id: editingId.value,
      title,
      paths: pageItems.value.map((it) => it.path),
      cover_path: coverPath.value || pageItems.value[0]?.path,
    })
    notify(t('cm.comics.updated'), 'success')
    closeModal()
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
  void store.load()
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
        <button
          class="action-btn"
          type="button"
          :disabled="merging || mergeSel.length !== 2"
          :title="t('cm.editor.mergeHint')"
          @click="mergeSelected"
        >
          <PhCircleNotch v-if="merging" :size="14" class="cmce-spin" :aria-hidden="true" />
          <PhArrowsMerge v-else :size="14" :aria-hidden="true" />
          {{ t('cm.editor.merge') }}
        </button>
        <RouterLink
          to="/comics/wizard"
          class="action-btn action-btn-primary"
          data-testid="create-wizard-link"
        >
          <PhPlus :size="14" :aria-hidden="true" />
          {{ t('cm.comics.create') }}
        </RouterLink>
      </div>
    </div>

    <!-- ── Background job progress strip ── -->
    <div v-if="jobRunning" class="cm-comics-job" role="status">
      <PhCircleNotch :size="16" class="cm-comics-job-spin" :aria-hidden="true" />
      <span class="cm-comics-job-counter">{{ jobProgress.done }} / {{ jobProgress.total }}</span>
      <span v-if="jobProgress.current" class="cm-comics-job-folder">{{ jobProgress.current }}</span>
    </div>

    <!-- ── Grid states ── -->
    <div v-if="store.error" class="cm-comics-state cm-comics-state--error">{{ store.error }}</div>
    <div v-else-if="store.loading" class="cm-comics-state">{{ t('cm.common.loading') }}</div>
    <div v-else-if="store.comics.length === 0" class="cm-comics-state">{{ t('cm.comics.noFiles') }}</div>

    <!-- ── Masonry grid ── -->
    <MasonryWall
      v-else
      :items="store.comics"
      :column-width="230"
      :gap="12"
      :key-mapper="(item: ComicListItem) => item.id"
    >
      <template #default="{ item }">
        <article class="cm-comic-card fx-shine" :class="{ 'cm-comic-card--mergesel': isMergeSel(item) }">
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

            <!-- Merge-selection circle (top-left under the source badge) -->
            <button
              class="cm-comic-mergesel"
              :class="{ 'cm-comic-mergesel--on': isMergeSel(item) }"
              type="button"
              :title="t('cm.editor.selectForMerge')"
              :aria-label="t('cm.editor.selectForMerge')"
              @click.stop="toggleMergeSel(item)"
            >
              <PhCheck v-if="isMergeSel(item)" :size="12" weight="bold" :aria-hidden="true" />
            </button>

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

    <!-- ── Edit modal ── -->
    <Teleport to="body">
      <Transition name="cmce-modal">
        <div v-if="modalOpen" class="cmce-backdrop" @click.self="closeModal">
          <div class="cmce-panel" role="dialog" aria-modal="true">
            <header class="cmce-header">
              <input
                v-model="editingTitle"
                class="cmce-title-input"
                type="text"
                :placeholder="t('cm.comics.titlePlaceholder')"
                :aria-label="t('cm.wizard.titleLabel')"
              >
              <button
                class="cmce-icon-btn"
                type="button"
                :aria-label="t('cm.common.cancel')"
                @click="closeModal"
              >
                <PhX :size="16" weight="bold" :aria-hidden="true" />
              </button>
            </header>

            <div v-if="detailLoading" class="cmce-loading">{{ t('cm.common.loading') }}</div>

            <div v-else class="cmce-body">
              <!-- Left pane: vertical filmstrip (BINDING layout) + split -->
              <section class="cmce-pane cmce-pane--strip">
                <div class="cmce-strip-bar">
                  <span class="cmce-count">
                    <PhStack :size="12" :aria-hidden="true" />
                    {{ pageItems.length }}
                  </span>
                  <span class="cmce-hint">{{ t('cm.comics.coverHint') }}</span>
                  <button
                    class="action-btn"
                    type="button"
                    :disabled="splitting || selectedIndex < 0 || pageItems.length < 2"
                    :title="selectedIndex >= 0 ? t('cm.editor.splitAt', { n: selectedIndex + 1 }) : t('cm.editor.split')"
                    @click="splitAtSelected"
                  >
                    <PhCircleNotch v-if="splitting" :size="14" class="cmce-spin" :aria-hidden="true" />
                    <PhScissors v-else :size="14" :aria-hidden="true" />
                    {{
                      selectedIndex >= 0
                        ? t('cm.editor.splitAt', { n: selectedIndex + 1 })
                        : t('cm.editor.split')
                    }}
                  </button>
                </div>

                <div v-if="pageItems.length === 0" class="cmce-empty">
                  {{ t('cm.comics.noFiles') }}
                </div>
                <PageFilmstrip
                  v-else
                  v-model:items="pageItems"
                  :cover-path="coverPath"
                  removable
                  show-dims
                  :selected-id="selectedPageId"
                  @remove="removePage"
                  @pick-cover="pickCover"
                  @select="selectPage"
                />
              </section>

              <!-- Right pane: incremental add (library picker + upload) -->
              <section class="cmce-pane">
                <div class="cmce-pane-label">{{ t('cm.editor.addFromLibrary') }}</div>

                <label class="cmce-upload action-btn" :class="{ 'cmce-upload--busy': uploadBusy }">
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    class="cmce-file-input"
                    :disabled="uploadBusy"
                    @change="onUploadChange"
                  >
                  <PhCircleNotch v-if="uploadBusy" :size="14" class="cmce-spin" :aria-hidden="true" />
                  <PhUploadSimple v-else :size="14" :aria-hidden="true" />
                  {{ t('cm.editor.uploadPage') }}
                </label>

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
                  <button
                    class="action-btn cmce-sort-btn"
                    type="button"
                    :title="t('cm.comics.sort')"
                    @click="cyclePickerSort"
                  >
                    <PhArrowsDownUp :size="14" :aria-hidden="true" />
                    {{ pickerSortLabel(pickerSort) }}
                  </button>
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
                    :class="{ 'cmce-cell--picked': pickedPaths.has(file.path.replace(/\\/g, '/')) }"
                    type="button"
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
                    <span v-if="pickedPaths.has(file.path.replace(/\\/g, '/'))" class="cmce-cell-check">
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
  justify-content: flex-end;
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
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface);
  transition: border-color var(--transition), box-shadow var(--transition);
}

.cm-comic-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 16px var(--shadow);
}

.cm-comic-card--mergesel {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow), 0 4px 16px var(--shadow);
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
  border-radius: 6px;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

/* Merge-selection circle (below the source badge) */
.cm-comic-mergesel {
  position: absolute;
  top: 36px;
  left: 8px;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  color: #fff;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.cm-comic-mergesel:hover {
  border-color: #fff;
}

.cm-comic-mergesel--on {
  background: var(--accent);
  border-color: var(--accent);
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
  width: min(1416px, 96vw);
  height: min(760px, 92vh);
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  overflow: hidden;
}

.cmce-header {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
  height: 52px;
  padding: 0 12px 0 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.cmce-title-input {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 15px;
  font-weight: 700;
  transition: border-color var(--transition), background var(--transition);
}

.cmce-title-input:hover {
  background: var(--surface2);
}

.cmce-title-input:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--surface2);
}

.cmce-loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text2);
  font-size: 13px;
}

.cmce-body {
  flex: 1;
  min-height: 0;
  display: grid;
  /* Strip (filmstrip) on the LEFT, wider; picker on the RIGHT. */
  grid-template-columns: minmax(320px, 7fr) minmax(300px, 5fr);
}

@media (max-width: 900px) {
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

@media (max-width: 900px) {
  .cmce-pane + .cmce-pane {
    border-left: none;
    border-top: 1px solid var(--border);
  }
}

.cmce-pane-label {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text2);
}

/* Upload button (styled like action-btn, label-driven) */
.cmce-upload {
  position: relative;
  align-self: flex-start;
}

.cmce-upload--busy {
  pointer-events: none;
  opacity: 0.7;
}

.cmce-file-input {
  position: absolute;
  inset: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.cmce-spin {
  animation: cmce-spin 0.8s linear infinite;
}

/* Strip pane */
.cmce-pane--strip {
  gap: 8px;
}

.cmce-strip-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.cmce-count {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 20px;
  padding: 1px 9px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.cmce-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text2);
}

.cmce-empty {
  padding: 24px 0;
  text-align: center;
  color: var(--text2);
  font-size: 13px;
}

/* Icon buttons (modal chrome) */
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
  min-height: 96px;
  padding: 0;
  border: 2px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  cursor: pointer;
  overflow: hidden;
  transition: border-color var(--transition);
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
  height: auto;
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
  .cmce-spin,
  .cmce-modal-enter-active,
  .cmce-modal-leave-active,
  .cmce-modal-enter-active .cmce-panel,
  .cmce-modal-leave-active .cmce-panel,
  .cm-comic-card,
  .cm-comic-toolbar,
  .cm-comic-mergesel,
  .cmce-cell,
  .cmce-title-input {
    animation: none !important;
    transition: none !important;
  }
}
</style>
