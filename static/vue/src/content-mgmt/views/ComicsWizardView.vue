<script setup lang="ts">
/**
 * ComicsWizardView — B-base creation wizard (user hybrid decision):
 *   step 1 SOURCE   — four selectable cards: Library / Upload / Folder / CBZ
 *   step 2 PREVIEW  — vertical filmstrip of collected pages (remove + order)
 *   step 3 METADATA — title, cover pick, tags → POST create via the store
 *
 * Data layer: stores/useComicsStore (create/uploadFile/importCbz) +
 * api/comics (setComicTags for the optional tag step). Folder validation
 * goes through GET /api/browse (media_dir containment is server-side).
 *
 * Step transitions are AnimatePresence mode="wait" springs, gated by
 * useReducedMotion (duration-0 fallback).
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { AnimatePresence, motion, useReducedMotion } from 'motion-v'
import {
  PhArrowDown,
  PhArrowLeft,
  PhArrowRight,
  PhArrowUp,
  PhBookOpen,
  PhCheck,
  PhCircleNotch,
  PhFolderSimple,
  PhImages,
  PhMagnifyingGlass,
  PhPlus,
  PhStack,
  PhTag,
  PhUploadSimple,
  PhX,
} from '@phosphor-icons/vue'
import PageFilmstrip from '../components/comics/PageFilmstrip.vue'
import type { FilmstripItem } from '../components/comics/PageFilmstrip.vue'
import { setComicTags } from '../api/comics'
import { useComicsStore } from '../stores/useComicsStore'
import { errorText, notify } from '../utils'

const { t } = useI18n()
const router = useRouter()
const store = useComicsStore()
const reduceMotion = useReducedMotion()

// ── Wizard state ─────────────────────────────────────────────────────────────

type StepIndex = 1 | 2 | 3
type SourceKind = 'library' | 'upload' | 'folder' | 'cbz'

const step = ref<StepIndex>(1)
/** +1 forward / −1 back — drives the slide direction of step transitions. */
const direction = ref<1 | -1>(1)

const sourceKind = ref<SourceKind>('library')
const pages = ref<FilmstripItem[]>([])
const coverPath = ref('')
const formTitle = ref('')
const tagsInput = ref('')
const stepError = ref('')
const creating = ref(false)

let pageIdSeq = 1

function makeItem(path: string, name: string): FilmstripItem {
  return { id: pageIdSeq++, path, name }
}

function baseName(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? path : path.slice(idx + 1)
}

/** Windows backslashes → forward slashes (backend contract). */
function normPath(path: string): string {
  return path.replace(/\\/g, '/')
}

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp'])

function hasImageExt(name: string): boolean {
  const dot = name.lastIndexOf('.')
  if (dot === -1) return false
  return IMAGE_EXTS.has(name.slice(dot + 1).toLowerCase())
}

function addPage(path: string, name?: string): void {
  const p = normPath(path)
  if (pages.value.some((it) => it.path === p)) return // dedupe by path
  pages.value = [...pages.value, makeItem(p, name ?? baseName(p))]
}

function removePage(item: FilmstripItem): void {
  pages.value = pages.value.filter((it) => it.id !== item.id)
  if (coverPath.value === item.path) {
    coverPath.value = pages.value[0]?.path ?? ''
  }
}

/** Click on a thumb promotes the cover; second click resets to first page. */
function pickCover(item: FilmstripItem): void {
  coverPath.value = coverPath.value === item.path ? '' : item.path
}

// ── Stepper ──────────────────────────────────────────────────────────────────

const STEPS: Array<{ index: StepIndex; labelKey: string }> = [
  { index: 1, labelKey: 'cm.wizard.stepSource' },
  { index: 2, labelKey: 'cm.wizard.stepPreview' },
  { index: 3, labelKey: 'cm.wizard.stepMeta' },
]

const canNext = computed(() =>
  step.value === 3 ? formTitle.value.trim().length > 0 : pages.value.length > 0,
)

function goTo(next: StepIndex): void {
  direction.value = next > step.value ? 1 : -1
  stepError.value = ''
  step.value = next
}

function goBack(): void {
  if (step.value > 1) goTo((step.value - 1) as StepIndex)
}

function goForward(): void {
  if (!canNext.value) {
    stepError.value = step.value === 3 ? t('cm.wizard.needTitle') : t('cm.wizard.needPages')
    return
  }
  if (step.value < 3) goTo((step.value + 1) as StepIndex)
  else void createComic()
}

// ── Source 1: Library picker ─────────────────────────────────────────────────

interface GalleryFile {
  path: string
  name: string
  /** Unix seconds from the gallery API — used for client-side date sorting. */
  mtime: number | null
}

interface GalleryResponse {
  files: GalleryFile[]
  media_dir_set?: boolean
}

const libraryLoading = ref(false)
const libraryLoaded = ref(false)
const libraryFiles = ref<GalleryFile[]>([])
const libraryQuery = ref('')
const sortKey = ref<'name' | 'date'>('name')
const sortAsc = ref(true)

async function ensureLibrary(): Promise<void> {
  if (libraryLoaded.value || libraryLoading.value) return
  libraryLoading.value = true
  try {
    const resp = await fetch('/api/gallery?per_page=0')
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = (await resp.json()) as GalleryResponse
    // Comic pages must be images — videos are not usable here.
    libraryFiles.value = (data.files ?? []).filter((f) => hasImageExt(f.name))
    libraryLoaded.value = true
  } catch (err) {
    stepError.value = errorText(err)
  } finally {
    libraryLoading.value = false
  }
}

const filteredLibrary = computed<GalleryFile[]>(() => {
  const q = libraryQuery.value.trim().toLowerCase()
  if (!q) return libraryFiles.value
  return libraryFiles.value.filter((f) => f.name.toLowerCase().includes(q))
})

/** Toggle sort key; re-clicking the active key flips the direction. */
function setSort(key: 'name' | 'date'): void {
  if (sortKey.value === key) {
    sortAsc.value = !sortAsc.value
    return
  }
  sortKey.value = key
  // Defaults: name → ascending, date → newest first.
  sortAsc.value = key === 'name'
}

/** Search first (filteredLibrary), then sort on top. */
const sortedLibrary = computed<GalleryFile[]>(() => {
  const dir = sortAsc.value ? 1 : -1
  return [...filteredLibrary.value].sort((a, b) => {
    const cmp = sortKey.value === 'name'
      ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
      : (a.mtime ?? 0) - (b.mtime ?? 0)
    return cmp * dir
  })
})

const pickedPaths = computed(() => new Set(pages.value.map((it) => it.path)))

function toggleLibraryFile(file: GalleryFile): void {
  const p = normPath(file.path)
  if (pickedPaths.value.has(p)) {
    const item = pages.value.find((it) => it.path === p)
    if (item) removePage(item)
    return
  }
  addPage(p, file.name)
}

// ── Source 2: Upload (drag & drop zone) ──────────────────────────────────────

const uploadBusy = ref(false)
const dragOver = ref(false)

async function uploadFiles(files: FileList | File[]): Promise<void> {
  const list = Array.from(files).filter((f) => hasImageExt(f.name))
  if (list.length === 0) return
  uploadBusy.value = true
  stepError.value = ''
  try {
    for (const file of list) {
      const res = await store.uploadFile(file)
      addPage(res.path, res.name)
    }
  } catch (err) {
    stepError.value = errorText(err)
  } finally {
    uploadBusy.value = false
  }
}

function onDropZoneDrop(event: DragEvent): void {
  dragOver.value = false
  if (event.dataTransfer?.files.length) void uploadFiles(event.dataTransfer.files)
}

function onDropZoneChange(event: Event): void {
  const input = event.target as HTMLInputElement
  if (input.files?.length) void uploadFiles(input.files)
  input.value = ''
}

// ── Source 3: Folder by path ─────────────────────────────────────────────────

interface BrowseEntry {
  name: string
  path: string
  rel_path: string
  is_dir: boolean
}

interface BrowseResponse {
  entries?: BrowseEntry[]
}

const folderPath = ref('')
const folderLoading = ref(false)

async function loadFolder(): Promise<void> {
  const p = folderPath.value.trim()
  if (!p) return
  folderLoading.value = true
  stepError.value = ''
  try {
    const resp = await fetch(`/api/browse?path=${encodeURIComponent(p)}`)
    if (!resp.ok) throw new Error(await readBrowseError(resp))
    const data = (await resp.json()) as BrowseResponse
    const found = (data.entries ?? []).filter(
      (e) => !e.is_dir && e.rel_path && hasImageExt(e.name),
    )
    if (found.length === 0) {
      stepError.value = t('cm.wizard.folderEmpty')
      return
    }
    for (const e of found) addPage(e.rel_path, e.name)
    notify(t('cm.wizard.folderLoaded', { n: found.length }), 'success')
  } catch (err) {
    stepError.value = errorText(err)
  } finally {
    folderLoading.value = false
  }
}

async function readBrowseError(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string }
    if (data.error) return data.error
  } catch {
    // not JSON
  }
  return `HTTP ${resp.status}`
}

// ── Source 4: CBZ archive ────────────────────────────────────────────────────

const cbzBusy = ref(false)

async function importCbzFile(file: File): Promise<void> {
  if (!file.name.toLowerCase().endsWith('.cbz')) {
    stepError.value = t('cm.wizard.needCbz')
    return
  }
  cbzBusy.value = true
  stepError.value = ''
  try {
    const res = await store.importCbz(file)
    for (const p of res.paths) addPage(p)
    notify(t('cm.wizard.cbzImported', { n: res.paths.length }), 'success')
  } catch (err) {
    stepError.value = errorText(err)
  } finally {
    cbzBusy.value = false
  }
}

function onCbzDrop(event: DragEvent): void {
  dragOver.value = false
  const file = event.dataTransfer?.files[0]
  if (file) void importCbzFile(file)
}

function onCbzChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) void importCbzFile(file)
  input.value = ''
}

// ── Source cards ─────────────────────────────────────────────────────────────

const SOURCE_CARDS: Array<{ kind: SourceKind; labelKey: string; descKey: string }> = [
  { kind: 'library', labelKey: 'cm.wizard.srcLibrary', descKey: 'cm.wizard.srcLibraryDesc' },
  { kind: 'upload', labelKey: 'cm.wizard.srcUpload', descKey: 'cm.wizard.srcUploadDesc' },
  { kind: 'folder', labelKey: 'cm.wizard.srcFolder', descKey: 'cm.wizard.srcFolderDesc' },
  { kind: 'cbz', labelKey: 'cm.wizard.srcCbz', descKey: 'cm.wizard.srcCbzDesc' },
]

function chooseSource(kind: SourceKind): void {
  sourceKind.value = kind
  stepError.value = ''
  if (kind === 'library') void ensureLibrary()
}

// Default source is the library — warm it up immediately.
onMounted(() => {
  void ensureLibrary()
})

// ── Create (step 3) ──────────────────────────────────────────────────────────

async function createComic(): Promise<void> {
  const title = formTitle.value.trim()
  if (!title) {
    stepError.value = t('cm.wizard.needTitle')
    return
  }
  creating.value = true
  stepError.value = ''
  try {
    const paths = pages.value.map((it) => it.path)
    const id = await store.create({
      title,
      paths,
      cover_path: coverPath.value || paths[0],
    })
    const tags = tagsInput.value.trim()
    if (tags) await setComicTags(id, tags)
    notify(t('cm.wizard.createdGo'), 'success')
    await router.push('/comics')
  } catch (err) {
    stepError.value = errorText(err)
  } finally {
    creating.value = false
  }
}

// ── Step transition variants (direction-aware, reduced-motion gated) ─────────

function stepVariants() {
  const dx = 32 * direction.value
  return reduceMotion.value
    ? { initial: false, animate: {}, exit: {} }
    : {
        initial: { opacity: 0, x: dx },
        animate: { opacity: 1, x: 0 },
        exit: { opacity: 0, x: -dx },
      }
}
</script>

<template>
  <div class="cwiz fx-stagger">
    <!-- ── Header ── -->
    <header class="cwiz-head">
      <h1 class="cwiz-title">
        <PhBookOpen :size="20" :aria-hidden="true" />
        {{ t('cm.wizard.title') }}
      </h1>
      <p class="cwiz-subtitle">{{ t('cm.wizard.subtitle') }}</p>
    </header>

    <!-- ── Stepper (progress segments) ── -->
    <nav class="cwiz-steps" :aria-label="t('cm.wizard.title')">
      <button
        v-for="(s, i) in STEPS"
        :key="s.index"
        class="cwiz-step"
        :class="{
          'cwiz-step--active': step === s.index,
          'cwiz-step--done': step > s.index,
        }"
        type="button"
        :disabled="s.index >= step"
        @click="goTo(s.index)"
      >
        <span class="cwiz-step-dot">
          <PhCheck v-if="step > s.index" :size="11" weight="bold" :aria-hidden="true" />
          <span v-else>{{ i + 1 }}</span>
        </span>
        <span class="cwiz-step-label">{{ t(s.labelKey) }}</span>
      </button>
    </nav>

    <!-- ── Steps (AnimatePresence, gated springs) ── -->
    <div class="cwiz-stage">
      <AnimatePresence mode="wait">
        <motion.div
          :key="step"
          class="cwiz-pane"
          v-bind="stepVariants()"
          :transition="reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 380, damping: 34 }"
        >
          <!-- ═══ STEP 1 · SOURCE ═══ -->
          <section v-if="step === 1" class="cwiz-source">
            <div class="cwiz-cards" role="radiogroup" :aria-label="t('cm.wizard.stepSource')">
              <button
                v-for="card in SOURCE_CARDS"
                :key="card.kind"
                class="cwiz-card fx-corner"
                :class="{ 'cwiz-card--active': sourceKind === card.kind }"
                type="button"
                role="radio"
                :aria-checked="sourceKind === card.kind"
                @click="chooseSource(card.kind)"
              >
                <PhImages v-if="card.kind === 'library'" :size="26" :aria-hidden="true" />
                <PhUploadSimple v-else-if="card.kind === 'upload'" :size="26" :aria-hidden="true" />
                <PhFolderSimple v-else-if="card.kind === 'folder'" :size="26" :aria-hidden="true" />
                <PhBookOpen v-else :size="26" :aria-hidden="true" />
                <span class="cwiz-card-label">{{ t(card.labelKey) }}</span>
                <span class="cwiz-card-desc">{{ t(card.descKey) }}</span>
              </button>
            </div>

            <!-- Library picker -->
            <div v-if="sourceKind === 'library'" class="cwiz-panel">
              <div class="cwiz-search">
                <PhMagnifyingGlass :size="14" class="cwiz-search-icon" :aria-hidden="true" />
                <input
                  v-model="libraryQuery"
                  type="search"
                  class="cwiz-search-input"
                  :placeholder="t('cm.comics.searchFiles')"
                >
              </div>
              <div class="cwiz-sort" role="group" :aria-label="t('cm.wizard.sortName')">
                <button
                  type="button"
                  class="cwiz-sort-btn"
                  :class="{ 'cwiz-sort-btn--active': sortKey === 'name' }"
                  :aria-pressed="sortKey === 'name'"
                  @click="setSort('name')"
                >
                  {{ t('cm.wizard.sortName') }}
                  <PhArrowUp
                    v-if="sortKey === 'name' && sortAsc"
                    :size="12"
                    weight="bold"
                    :title="t('cm.wizard.sortAsc')"
                    :aria-hidden="true"
                  />
                  <PhArrowDown
                    v-else-if="sortKey === 'name'"
                    :size="12"
                    weight="bold"
                    :title="t('cm.wizard.sortDesc')"
                    :aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  class="cwiz-sort-btn"
                  :class="{ 'cwiz-sort-btn--active': sortKey === 'date' }"
                  :aria-pressed="sortKey === 'date'"
                  @click="setSort('date')"
                >
                  {{ t('cm.wizard.sortDate') }}
                  <PhArrowUp
                    v-if="sortKey === 'date' && sortAsc"
                    :size="12"
                    weight="bold"
                    :title="t('cm.wizard.sortAsc')"
                    :aria-hidden="true"
                  />
                  <PhArrowDown
                    v-else-if="sortKey === 'date'"
                    :size="12"
                    weight="bold"
                    :title="t('cm.wizard.sortDesc')"
                    :aria-hidden="true"
                  />
                </button>
              </div>
              <div v-if="libraryLoading" class="cwiz-empty">{{ t('cm.common.loading') }}</div>
              <div v-else-if="filteredLibrary.length === 0" class="cwiz-empty">
                {{ t('cm.comics.noFiles') }}
              </div>
              <div v-else class="cwiz-grid">
                <button
                  v-for="file in sortedLibrary"
                  :key="file.path"
                  class="cwiz-cell"
                  :class="{ 'cwiz-cell--picked': pickedPaths.has(normPath(file.path)) }"
                  type="button"
                  :title="file.name"
                  @click="toggleLibraryFile(file)"
                >
                  <img
                    :src="`/api/thumbnail?path=${encodeURIComponent(file.path)}`"
                    :alt="file.name"
                    loading="lazy"
                  >
                  <span v-if="pickedPaths.has(normPath(file.path))" class="cwiz-cell-check">
                    <PhCheck :size="12" weight="bold" :aria-hidden="true" />
                  </span>
                </button>
              </div>
            </div>

            <!-- Upload dropzone -->
            <div v-else-if="sourceKind === 'upload'" class="cwiz-panel">
              <label
                class="cwiz-dropzone"
                :class="{ 'cwiz-dropzone--over': dragOver, 'cwiz-dropzone--busy': uploadBusy }"
                @dragover.prevent="dragOver = true"
                @dragleave.prevent="dragOver = false"
                @drop.prevent="onDropZoneDrop"
              >
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  class="cwiz-file-input"
                  :disabled="uploadBusy"
                  @change="onDropZoneChange"
                >
                <PhCircleNotch v-if="uploadBusy" :size="26" class="cwiz-spin" :aria-hidden="true" />
                <PhUploadSimple v-else :size="26" :aria-hidden="true" />
                <span>{{ t('cm.wizard.dropHere') }}</span>
              </label>
            </div>

            <!-- Folder path -->
            <div v-else-if="sourceKind === 'folder'" class="cwiz-panel cwiz-panel--narrow">
              <label class="cwiz-field-label" for="cwiz-folder-path">{{ t('cm.wizard.srcFolder') }}</label>
              <div class="cwiz-folder-row">
                <input
                  id="cwiz-folder-path"
                  v-model="folderPath"
                  type="text"
                  class="cwiz-input"
                  :placeholder="t('cm.wizard.folderPlaceholder')"
                  @keydown.enter="loadFolder"
                >
                <button
                  class="action-btn action-btn-primary"
                  type="button"
                  :disabled="folderLoading || !folderPath.trim()"
                  @click="loadFolder"
                >
                  <PhCircleNotch v-if="folderLoading" :size="14" class="cwiz-spin" :aria-hidden="true" />
                  <PhPlus v-else :size="14" :aria-hidden="true" />
                  {{ t('cm.wizard.folderLoad') }}
                </button>
              </div>
              <p class="cwiz-hint">{{ t('cm.wizard.folderHint') }}</p>
            </div>

            <!-- CBZ -->
            <div v-else class="cwiz-panel">
              <label
                class="cwiz-dropzone"
                :class="{ 'cwiz-dropzone--over': dragOver, 'cwiz-dropzone--busy': cbzBusy }"
                @dragover.prevent="dragOver = true"
                @dragleave.prevent="dragOver = false"
                @drop.prevent="onCbzDrop"
              >
                <input
                  type="file"
                  accept=".cbz"
                  class="cwiz-file-input"
                  :disabled="cbzBusy"
                  @change="onCbzChange"
                >
                <PhCircleNotch v-if="cbzBusy" :size="26" class="cwiz-spin" :aria-hidden="true" />
                <PhBookOpen v-else :size="26" :aria-hidden="true" />
                <span>{{ t('cm.wizard.dropCbz') }}</span>
              </label>
            </div>
          </section>

          <!-- ═══ STEP 2 · PREVIEW ═══ -->
          <section v-else-if="step === 2" class="cwiz-preview">
            <div class="cwiz-preview-bar">
              <span class="cwiz-count-pill">
                <PhStack :size="12" :aria-hidden="true" />
                {{ t('cm.wizard.pagesCount', { n: pages.length }) }}
              </span>
              <span class="cwiz-hint">{{ t('cm.wizard.pickCover') }}</span>
            </div>
            <PageFilmstrip
              v-model:items="pages"
              :cover-path="coverPath"
              removable
              @remove="removePage"
              @pick-cover="pickCover"
            />
          </section>

          <!-- ═══ STEP 3 · METADATA ═══ -->
          <section v-else class="cwiz-meta">
            <div class="cwiz-meta-form">
              <label class="cwiz-field-label" for="cwiz-title">{{ t('cm.wizard.titleLabel') }}</label>
              <input
                id="cwiz-title"
                v-model="formTitle"
                type="text"
                class="cwiz-input"
                :placeholder="t('cm.comics.titlePlaceholder')"
              >

              <label class="cwiz-field-label" for="cwiz-tags">
                <PhTag :size="12" :aria-hidden="true" />
                {{ t('cm.wizard.tagsLabel') }}
              </label>
              <input
                id="cwiz-tags"
                v-model="tagsInput"
                type="text"
                class="cwiz-input"
                :placeholder="t('cm.wizard.tagsPlaceholder')"
              >
              <p class="cwiz-hint">{{ t('cm.wizard.pickCover') }}</p>
            </div>
            <PageFilmstrip
              v-model:items="pages"
              :cover-path="coverPath"
              @pick-cover="pickCover"
            />
          </section>
        </motion.div>
      </AnimatePresence>
    </div>

    <!-- ── Error strip ── -->
    <div v-if="stepError" class="cwiz-error" role="alert">
      <PhX :size="13" weight="bold" :aria-hidden="true" />
      {{ stepError }}
    </div>

    <!-- ── Footer nav ── -->
    <footer class="cwiz-footer">
      <button
        class="action-btn"
        type="button"
        :disabled="step === 1 || creating"
        @click="goBack"
      >
        <PhArrowLeft :size="14" :aria-hidden="true" />
        {{ t('cm.wizard.back') }}
      </button>
      <span class="cwiz-spacer" />
      <button
        class="action-btn action-btn-primary"
        type="button"
        :disabled="creating"
        @click="goForward"
      >
        <PhCircleNotch v-if="creating" :size="14" class="cwiz-spin" :aria-hidden="true" />
        <template v-if="step < 3">
          {{ t('cm.wizard.next') }}
          <PhArrowRight :size="14" :aria-hidden="true" />
        </template>
        <template v-else>
          {{ creating ? t('cm.wizard.creating') : t('cm.wizard.create') }}
          <PhCheck v-if="!creating" :size="14" :aria-hidden="true" />
        </template>
      </button>
    </footer>
  </div>
</template>

<style scoped>
/* ─── Page layout ─── */
.cwiz {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  max-width: 980px;
  margin: 0 auto;
  min-height: fit-content;
  flex: 1;
}

.cwiz-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cwiz-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 20px;
  font-weight: 700;
  color: var(--text);
}

.cwiz-title svg {
  color: var(--accent);
}

.cwiz-subtitle {
  font-size: 13px;
  color: var(--text2);
}

/* ─── Stepper ─── */
.cwiz-steps {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.cwiz-step {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-hero);
  background: var(--surface);
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  overflow: hidden;
  transition: border-color var(--transition), color var(--transition), background var(--transition);
}

.cwiz-step:disabled {
  cursor: default;
  opacity: 0.75;
}

.cwiz-step--done {
  color: var(--text);
  border-color: var(--accent);
}

.cwiz-step--active {
  color: var(--text);
  border-color: var(--accent);
  background: var(--accent-glow);
}

.cwiz-step-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--surface2);
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  transition: background var(--transition), color var(--transition);
}

.cwiz-step--done .cwiz-step-dot,
.cwiz-step--active .cwiz-step-dot {
  background: var(--accent);
  color: #fff;
}

/* ─── Stage / panes ─── */
.cwiz-stage {
  flex: 1;
  min-height: 320px;
  display: flex;
}

.cwiz-pane {
  flex: 1;
  min-height: min-content;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* ─── Step 1: source cards ─── */
.cwiz-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px;
}

.cwiz-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  color: var(--text2);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--transition), background var(--transition), color var(--transition);
}

.cwiz-card svg {
  color: var(--text2);
  transition: color var(--transition);
}

.cwiz-card:hover {
  border-color: var(--border-light);
  color: var(--text);
}

.cwiz-card--active {
  border-color: var(--accent);
  background: var(--accent-glow);
  color: var(--text);
}

.cwiz-card--active svg {
  color: var(--accent);
}

.cwiz-card-label {
  font-size: 14px;
  font-weight: 700;
}

.cwiz-card-desc {
  font-size: 12px;
  line-height: 1.4;
}

/* ─── Panels ─── */
.cwiz-panel {
  flex: 1;
  min-height: 220px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}

.cwiz-panel--narrow {
  flex: initial;
}

.cwiz-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--text2);
  font-size: 13px;
}

.cwiz-hint {
  font-size: 12px;
  color: var(--text2);
}

/* Search bar */
.cwiz-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  transition: border-color var(--transition);
}

.cwiz-search:focus-within {
  border-color: var(--accent);
}

.cwiz-search-icon {
  color: var(--text2);
  flex-shrink: 0;
}

.cwiz-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
}

.cwiz-search-input::placeholder {
  color: var(--text2);
}

/* Sort segmented control (mirrors .tc-presets: subtle border, accent-glow pill). */
.cwiz-sort {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
}
.cwiz-sort-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: none;
  border-radius: calc(var(--radius) - 2px);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.cwiz-sort-btn:hover:not(.cwiz-sort-btn--active) {
  color: var(--text);
  background: var(--surface);
}
.cwiz-sort-btn--active {
  background: var(--accent-glow);
  color: var(--accent);
}
.cwiz-sort-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* Library grid */
.cwiz-grid {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 8px;
  align-content: start;
}

.cwiz-cell {
  position: relative;
  aspect-ratio: 3 / 4;
  padding: 0;
  border: 2px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  cursor: pointer;
  overflow: hidden;
  transition: border-color var(--transition);
}

.cwiz-cell:hover {
  border-color: var(--border-light);
}

.cwiz-cell--picked {
  border-color: var(--accent);
}

.cwiz-cell img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cwiz-cell-check {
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

/* Dropzones */
.cwiz-dropzone {
  flex: 1;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  border: 2px dashed var(--border-light);
  border-radius: 12px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 13px;
  text-align: center;
  cursor: pointer;
  transition: border-color var(--transition), background var(--transition), color var(--transition);
}

.cwiz-dropzone:hover,
.cwiz-dropzone--over {
  border-color: var(--accent);
  background: var(--accent-glow);
  color: var(--text);
}

.cwiz-dropzone--busy {
  pointer-events: none;
  opacity: 0.8;
}

.cwiz-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

/* Folder row */
.cwiz-folder-row {
  display: flex;
  gap: 8px;
}

.cwiz-folder-row .cwiz-input {
  flex: 1;
}

/* Inputs */
.cwiz-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  font-family: inherit;
  font-size: 14px;
  transition: border-color var(--transition);
}

.cwiz-input:focus {
  outline: none;
  border-color: var(--accent);
}

.cwiz-input::placeholder {
  color: var(--text2);
}

.cwiz-field-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text2);
}

/* ─── Step 2/3 ─── */
.cwiz-preview {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cwiz-preview-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.cwiz-count-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 10px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.cwiz-meta {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(260px, 2fr) minmax(280px, 3fr);
  gap: 12px;
}

@media (max-width: 760px) {
  .cwiz-meta {
    grid-template-columns: 1fr;
  }
}

.cwiz-meta-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  align-self: start;
}

/* ─── Error / footer ─── */
.cwiz-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--danger) 12%, var(--surface));
  color: var(--danger);
  font-size: 13px;
}

.cwiz-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 4px;
  border-top: 1px solid var(--border);
}

.cwiz-spacer {
  flex: 1;
}

.cwiz-spin {
  animation: cwiz-spin 0.8s linear infinite;
}

@keyframes cwiz-spin {
  to { transform: rotate(360deg); }
}

/* ─── Reduced motion gate ─── */
@media (prefers-reduced-motion: reduce) {
  .cwiz-spin,
  .cwiz-step,
  .cwiz-step-dot,
  .cwiz-card,
  .cwiz-card svg,
  .cwiz-cell,
  .cwiz-dropzone,
  .cwiz-input,
  .cwiz-search,
  .cwiz-sort-btn {
    animation: none !important;
    transition: none !important;
  }
}
</style>
