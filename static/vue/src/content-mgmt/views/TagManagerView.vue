<script setup lang="ts">
// Порт content/tags-manage/tags-manage.ts + content/comics-tags.ts (F5).
// Два сегмента: «Файлы» (сетка файлов + панель тегов, drag-назначение тегов)
// и «Комиксы» (список комиксов + превью ComicPageViewer + панель тегов
// страниц через эндпоинты B1: /api/comics/pages/tag|untag, /api/fileinfo).
//
// Deep-link: /tags?mode=comics — открывает таб «Комиксы» (роутер сам читает
// route.query.mode; здесь зеркалим через watch на route.query).
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import {
  PhMagnifyingGlass,
  PhSortAscending,
  PhSortDescending,
  PhFileText,
  PhPlay,
  PhCaretLeft,
  PhCaretRight,
  PhX,
  PhPlus,
  PhTrash,
  PhArrowLeft,
  PhArrowRight,
  PhBookBookmark,
  PhNoteBlank,
  PhFunnelSimple,
} from '@phosphor-icons/vue'
import ComicPageViewer from '../components/ComicPageViewer.vue'
import { hexToRgba, esc, notify, errorText, readApiError } from '../utils'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

/* ───────── Типы (зеркала legacy-контрактов) ───────── */

interface GalleryFile {
  path: string
  name: string
  tags: string
  type: string
  width: number
  height: number
  mtime: number
  fetched?: boolean
}

interface CatGroup {
  name: string
  color: string
  tags: string[]
}

interface PopularTag {
  name: string
  count: number
}

interface ComicItem {
  id: number
  title: string
  cover?: string
  source?: string
  page_count?: number
}

interface ComicPage {
  path: string
  page_number?: number
}

interface ComicDetail {
  id: number
  title: string
  cover?: string
  pages?: ComicPage[]
}

/* ───────── Активный таб: Файлы / Комиксы ───────── */

type CmMode = 'files' | 'comics'

const activeMode = ref<CmMode>('files')

function switchMode(mode: CmMode): void {
  if (activeMode.value === mode) return
  router.replace({ query: { ...route.query, mode } })
}

/* ───────── Состояние категорий и тегов ───────── */

const cats = ref<CatGroup[]>([])
const tagToCat = ref<Record<string, string>>({})
const catCache = ref<Record<string, string>>({})
const popTags = ref<PopularTag[]>([])

interface CategoriesData {
  categories?: Array<{ name: string; color: string }>
  members?: Record<string, string[]>
  cat_colors?: Record<string, string>
  cat_map?: Record<string, string>
}

interface GalleryData {
  files?: GalleryFile[]
}

interface PopularTagsData {
  tags?: PopularTag[]
}

interface FilesWithoutTagsData {
  ok?: boolean
  files?: GalleryFile[]
}

interface FileInfoData {
  db_tags?: string
}

function applyCategories(data: CategoriesData): void {
  const categories = data.categories || []
  const members = data.members || {}
  cats.value = categories.map((c) => ({ name: c.name, color: c.color, tags: members[c.name] || [] }))
  tagToCat.value = {}
  catCache.value = {}
  cats.value.forEach((c) =>
    c.tags.forEach((tag) => {
      tagToCat.value[tag] = c.name
      catCache.value[tag] = c.color
    }),
  )
}

/** Секции левой панели: категории (с фильтром по поиску) + несортированные. */
const tagSections = computed(() => {
  const q = tagSearchQ.value.toLowerCase()
  const sections: Array<{ name: string; color: string; tags: Array<{ name: string; count: number }> }> = []
  cats.value.forEach((cat) => {
    let tags = cat.tags
    if (q) tags = tags.filter((tag) => tag.toLowerCase().includes(q))
    if (!tags.length && !cat.name.toLowerCase().includes(q)) return
    sections.push({ name: cat.name, color: cat.color, tags: tags.map((tag) => ({ name: tag, count: 0 })) })
  })
  const uncat = popTags.value.filter((item) => {
    if (q && !item.name.toLowerCase().includes(q)) return false
    return !tagToCat.value[item.name]
  })
  if (uncat.length) {
    sections.push({ name: 'uncategorized', color: '#999999', tags: uncat.slice(0, 20) })
  }
  return sections
})

/* ───────── Файлы: загрузка / фильтрация / пагинация ───────── */

const allFiles = ref<GalleryFile[]>([])
const filteredFiles = ref<GalleryFile[]>([])
const untaggedFiles = ref<GalleryFile[]>([])
const untaggedMode = ref(false)
const filesSearchQ = ref('')
const tagSearchQ = ref('')

const loading = ref(false)
const error = ref('')

// Префы раскладки из localStorage (ключи как в легаси).
const layoutMode = ref('columns')
const thumbSize = ref(160)
const sortMode = ref<'name' | 'newest' | 'oldest'>('name')
const pageSize = ref(0)
const currentPage = ref(1)

function loadLayoutPrefs(): void {
  try {
    layoutMode.value = localStorage.getItem('content_files_layout') || 'columns'
    thumbSize.value = parseInt(localStorage.getItem('content_files_thumb') || '160', 10) || 160
    const s = localStorage.getItem('content_files_sort')
    sortMode.value = s === 'newest' || s === 'oldest' ? s : 'name'
    pageSize.value = parseInt(localStorage.getItem('content_files_pagesize') || '0', 10) || 0
  } catch {
    // localStorage недоступен — остаёмся на дефолтах
  }
}

function saveLayoutPrefs(): void {
  try {
    localStorage.setItem('content_files_layout', layoutMode.value)
    localStorage.setItem('content_files_thumb', String(thumbSize.value))
    localStorage.setItem('content_files_sort', sortMode.value)
    localStorage.setItem('content_files_pagesize', String(pageSize.value))
  } catch {
    // ignore
  }
}

async function loadFilesTab(): Promise<void> {
  loadLayoutPrefs()
  loading.value = true
  error.value = ''
  try {
    const [catData, galleryData, popData] = await Promise.all([
      fetchJson<CategoriesData>('/api/categories'),
      fetchJson<GalleryData>('/api/gallery?per_page=0&folders=gallery,downloads'),
      fetchJson<PopularTagsData>('/api/popular_tags'),
    ])
    applyCategories(catData)
    allFiles.value = galleryData.files || []
    popTags.value = popData.tags || []
    untaggedMode.value = false
    sortAndFilter()
  } catch (e) {
    error.value = errorText(e)
    notify(error.value, 'error')
  } finally {
    loading.value = false
  }
}

function sortAndFilter(): void {
  const q = filesSearchQ.value.toLowerCase()
  const source = untaggedMode.value ? untaggedFiles.value : allFiles.value
  let list = source.slice()
  if (q) list = list.filter((f) => (f.name || '').toLowerCase().includes(q))
  if (sortMode.value === 'newest') list.sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
  else if (sortMode.value === 'oldest') list.sort((a, b) => (a.mtime || 0) - (b.mtime || 0))
  else list.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  filteredFiles.value = list
  currentPage.value = 1
}

function toggleSort(): void {
  const modes: Array<'name' | 'newest' | 'oldest'> = ['name', 'newest', 'oldest']
  const idx = modes.indexOf(sortMode.value)
  sortMode.value = modes[(idx + 1) % modes.length]
  saveLayoutPrefs()
  sortAndFilter()
}

function setPageSize(size: number): void {
  pageSize.value = size
  currentPage.value = 1
  saveLayoutPrefs()
}

function setThumbSize(size: number): void {
  thumbSize.value = size
  saveLayoutPrefs()
}

const pageItems = computed<GalleryFile[]>(() => {
  if (pageSize.value <= 0) return filteredFiles.value
  const start = (currentPage.value - 1) * pageSize.value
  return filteredFiles.value.slice(start, start + pageSize.value)
})

const totalPages = computed(() =>
  pageSize.value > 0 ? Math.max(1, Math.ceil(filteredFiles.value.length / pageSize.value)) : 1,
)

/** Номера страниц с эллипсами (как в легаси). */
const visiblePages = computed<number[]>(() => {
  const total = totalPages.value
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const half = 3
  const cur = currentPage.value
  if (cur <= half + 1) return Array.from({ length: 7 }, (_, i) => i + 1)
  if (cur >= total - half) return Array.from({ length: 7 }, (_, i) => total - 6 + i)
  return [1, cur - half, cur - half + 1, cur - half + 2, cur + half - 2, cur + half - 1, total]
})

function goToPage(page: number): void {
  currentPage.value = Math.max(1, Math.min(page, totalPages.value))
}

async function showFilesWithoutTags(): Promise<void> {
  untaggedMode.value = !untaggedMode.value
  if (!untaggedMode.value) {
    sortAndFilter()
    return
  }
  try {
    const data = await fetchJson<FilesWithoutTagsData>('/api/content-mgmt/files-without-tags')
    untaggedFiles.value = data.files || []
    sortAndFilter()
  } catch (e) {
    error.value = errorText(e)
    notify(error.value, 'error')
    untaggedMode.value = false
  }
}

function openFindOriginals(): void {
  if (window.FindOriginals?.open) window.FindOriginals.open()
  else notify(t('cm.tags.findOriginalsUnavailable', 'Find Originals недоступен в SPA'), 'error')
}

/* ───────── Назначение тега файлу / комиксу (drag-n-drop) ───────── */

const dragOverPath = ref<string | null>(null)

function onChipDragStart(e: DragEvent, tag: string): void {
  if (!e.dataTransfer) return
  e.dataTransfer.setData('text/plain', tag)
  e.dataTransfer.effectAllowed = 'copy'
}

async function assignTag(path: string, tag: string): Promise<void> {
  try {
    await fetchJson('/api/tags', {
      method: 'POST',
      body: { path, tags: [tag], action: 'add' },
    })
    notify(`${tag} → ${path.split('/').pop()}`, 'success')
  } catch (e) {
    notify(errorText(e), 'error')
  }
}

function onFileDrop(e: DragEvent, path: string): void {
  const tag = e.dataTransfer?.getData('text/plain')
  dragOverPath.value = null
  if (tag) assignTag(path, tag)
}

// ── Комиксы: назначение тега всем страницам (как comics-tags.ts) ──

const taggedComics = ref<Set<number>>(new Set())

function onComicDrop(e: DragEvent, comicId: number): void {
  const tag = e.dataTransfer?.getData('text/plain')
  dragOverPath.value = null
  if (tag) assignTagToComic(comicId, tag)
}

async function assignTagToComic(comicId: number, tag: string): Promise<void> {
  try {
    const comic = (await fetchJson('/api/comics/get', { method: 'POST', body: { id: comicId } })) as ComicDetail
    const pages = comic.pages || []
    if (!pages.length) return
    const source = tagToCat.value[tag] ? 'manual' : ''
    let completed = 0
    for (const page of pages) {
      try {
        await fetchJson('/api/comics/pages/tag', { method: 'POST', body: { path: page.path, tag, source } })
      } finally {
        completed++
      }
    }
    if (completed === pages.length) {
      taggedComics.value = new Set(taggedComics.value).add(comicId)
      notify(`${tag} → ${comic.title}`, 'success')
    }
  } catch (e) {
    notify(errorText(e), 'error')
  }
}

/* ───────── Комиксы: список + превью + теги страниц (B1) ───────── */

const comics = ref<ComicItem[]>([])
const comicsSearchQ = ref('')

async function loadComicsTab(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [catData, listData] = await Promise.all([
      fetchJson<CategoriesData>('/api/categories?sources=auto,rule34,danbooru'),
      fetchJson<ComicItem[]>('/api/comics/list'),
    ])
    applyCategories(catData)
    comics.value = listData || []
  } catch (e) {
    error.value = errorText(e)
    notify(error.value, 'error')
  } finally {
    loading.value = false
  }
}

const filteredComics = computed(() => {
  const q = comicsSearchQ.value.toLowerCase()
  if (!q) return comics.value
  return comics.value.filter((c) => (c.title || '').toLowerCase().includes(q))
})

// Превью комикса: текущий комикс, страницы, индекс, теги страницы.
const preview = ref<ComicDetail | null>(null)
const previewPageIdx = ref(0)
const pageTags = ref<string[]>([])
const newPageTag = ref('')

const previewPage = computed<ComicPage | null>(() => preview.value?.pages?.[previewPageIdx.value] ?? null)
const previewPageUrl = computed(() => (previewPage.value ? mediaUrl(previewPage.value.path) : ''))

async function openComic(comic: ComicItem): Promise<void> {
  try {
    const detail = (await fetchJson('/api/comics/get', { method: 'POST', body: { id: comic.id } })) as ComicDetail
    if (!detail.pages?.length) return
    preview.value = detail
    previewPageIdx.value = 0
    await loadPageTags()
  } catch (e) {
    notify(errorText(e), 'error')
  }
}

function closePreview(): void {
  preview.value = null
  previewPageIdx.value = 0
  pageTags.value = []
}

function prevPage(): void {
  if (!preview.value?.pages?.length) return
  previewPageIdx.value = (previewPageIdx.value - 1 + preview.value.pages.length) % preview.value.pages.length
  loadPageTags()
}

function nextPage(): void {
  if (!preview.value?.pages?.length) return
  previewPageIdx.value = (previewPageIdx.value + 1) % preview.value.pages.length
  loadPageTags()
}

function setPreviewPage(idx: number): void {
  previewPageIdx.value = idx
  loadPageTags()
}

/** Теги текущей страницы: GET /api/fileinfo → db_tags (B1-чтение). */
async function loadPageTags(): Promise<void> {
  const page = previewPage.value
  if (!page) {
    pageTags.value = []
    return
  }
  try {
    const info = await fetchJson<FileInfoData>(`/api/fileinfo?path=${encodeURIComponent(page.path)}`)
    pageTags.value = (info.db_tags || '').split(',').map((s: string) => s.trim()).filter(Boolean)
  } catch {
    pageTags.value = []
  }
}

async function addPageTag(tag: string): Promise<void> {
  const page = previewPage.value
  if (!page || !tag.trim()) return
  try {
    await fetchJson('/api/comics/pages/tag', {
      method: 'POST',
      body: { path: page.path, tag: tag.trim(), source: tagToCat.value[tag.trim()] ? 'manual' : '' },
    })
    if (!pageTags.value.includes(tag.trim())) pageTags.value.push(tag.trim())
    notify(`${tag.trim()} → ${t('cm.tags.page', 'страница')}`, 'success')
  } catch (e) {
    notify(errorText(e), 'error')
  }
}

function submitPageTag(): void {
  const tag = newPageTag.value.trim()
  if (!tag) return
  newPageTag.value = ''
  addPageTag(tag)
}

async function removePageTag(tag: string): Promise<void> {
  const page = previewPage.value
  if (!page) return
  try {
    await fetchJson('/api/comics/pages/untag', {
      method: 'POST',
      body: { path: page.path, tag },
    })
    pageTags.value = pageTags.value.filter((x) => x !== tag)
  } catch (e) {
    notify(errorText(e), 'error')
  }
}

// ── Клавиатура: ←/→ для страниц в превью (Esc закрывает через ComicPageViewer) ──

function onKeydown(e: KeyboardEvent): void {
  if (!preview.value) return
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    prevPage()
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    nextPage()
  }
}

/* ───────── Хелперы URL / fetch ───────── */

function thumbUrl(path: string): string {
  return '/api/thumbnail?path=' + encodeURIComponent(path)
}

function mediaUrl(path: string): string {
  return '/api/media?path=' + encodeURIComponent(path)
}

async function fetchJson<T = unknown>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const resp = await fetch(url, {
    method: init?.method || 'GET',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  })
  if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
  return (await resp.json()) as T
}

function isVideo(f: GalleryFile): boolean {
  return f.type === 'video' || /\.(mp4|webm|mkv|avi|mov)$/i.test(f.name)
}

function isImage(f: GalleryFile): boolean {
  return f.type === 'image' || /\.(jpg|jpeg|png|gif|webp|avif|bmp)$/i.test(f.name)
}

function onCoverError(e: Event): void {
  const img = e.currentTarget as HTMLImageElement | null
  if (img) img.style.display = 'none'
}

/** Просмотр файла: лайтбокс если загружен, иначе — в новой вкладке. */
function viewFile(path: string): void {
  const idx = filteredFiles.value.findIndex((f) => f.path === path)
  if (idx < 0) return
  if (window.Lb?.open) {
    window.Lb.open(idx, filteredFiles.value, {
      prefix: 'cm',
      tagPanel: true,
      onSaveTags: (p, tags) => fetchJson('/api/save_file', { method: 'POST', body: { path: p, source: tags } }),
      getCatListFn: () => cats.value.map((c) => ({ name: c.name, color: c.color })),
      getTagCategoryNameFn: (tag) => tagToCat.value[tag] || '',
      getVisualOrderFn: () => [],
      hexToRgba,
    })
  } else {
    window.open('/api/media?path=' + encodeURIComponent(path), '_blank')
  }
}

// Deep-link: /tags?mode=comics — открывает таб «Комиксы» (роутер сам читает
// route.query.mode; здесь зеркалим через watch на route.query).
// ⚠ watch с { immediate: true } обязан стоять ПОСЛЕ всех объявлений refs,
// на которые опираются loadFilesTab()/loadComicsTab() — иначе ReferenceError
// (TDZ: 'loading' и др. ещё не инициализированы при синхронном вызове).
watch(
  () => route.query.mode,
  (mode) => {
    activeMode.value = mode === 'comics' ? 'comics' : 'files'
    if (activeMode.value === 'files') loadFilesTab()
    else loadComicsTab()
  },
  { immediate: true },
)

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <motion.div
    class="cm-tagmanager"
    :initial="{ opacity: 0, y: 8 }"
    :animate="{ opacity: 1, y: 0 }"
    :transition="{ duration: 0.25 }"
    :reduced-motion="'user'"
  >
    <!-- ── Табы ── -->
    <div class="cm-tabs" role="tablist">
      <button
        type="button"
        class="cm-tab"
        :class="{ active: activeMode === 'files' }"
        role="tab"
        :aria-selected="activeMode === 'files'"
        @click="switchMode('files')"
      >
        {{ t('cm.tags.files', 'Файлы') }}
      </button>
      <button
        type="button"
        class="cm-tab"
        :class="{ active: activeMode === 'comics' }"
        role="tab"
        :aria-selected="activeMode === 'comics'"
        @click="switchMode('comics')"
      >
        {{ t('cm.tags.comics', 'Комиксы') }}
      </button>
    </div>

    <div v-if="loading" class="cm-loading">
      <span class="fetch-spinner"></span>
      <span>{{ t('cm.loading', 'Загрузка…') }}</span>
    </div>

    <div v-else-if="error" class="cm-error">{{ error }}</div>

    <!-- ══════════ ТАБ «ФАЙЛЫ» ══════════ -->
    <div v-else-if="activeMode === 'files'" class="cm-files">
      <div class="cm-files-toolbar cm-files-toolbar-desktop">
        <div class="cm-tb-search">
          <PhMagnifyingGlass :size="14" class="cm-tb-search-icon" />
          <input
            v-model="filesSearchQ"
            type="text"
            class="cm-tb-search-input"
            :placeholder="t('cm.tags.searchFiles', 'Поиск файлов…')"
            @input="sortAndFilter"
          />
        </div>
        <span class="cm-files-count">{{ filteredFiles.length }}</span>
        <span class="cm-files-tb-sep"></span>

        <button type="button" class="cm-files-tb-action" :title="t('cm.tags.sort', 'Сортировка')" @click="toggleSort">
          <PhSortAscending v-if="sortMode === 'name'" :size="14" />
          <PhSortDescending v-else :size="14" />
        </button>
        <span class="cm-files-tb-label">
          {{
            sortMode === 'name'
              ? t('cm.tags.sortByName', 'По имени')
              : sortMode === 'newest'
                ? t('cm.tags.sortByNewest', 'Сначала новые')
                : t('cm.tags.sortByOldest', 'Сначала старые')
          }}
        </span>

        <span class="cm-files-tb-sep"></span>
        <button
          type="button"
          class="cm-files-tb-action"
          :class="{ active: pageSize === 0 }"
          @click="setPageSize(0)"
        >
          {{ t('cm.tags.all', 'Все') }}
        </button>
        <button
          type="button"
          class="cm-files-tb-action"
          :class="{ active: pageSize === 30 }"
          @click="setPageSize(30)"
        >
          30
        </button>
        <button
          type="button"
          class="cm-files-tb-action"
          :class="{ active: pageSize === 60 }"
          @click="setPageSize(60)"
        >
          60
        </button>
        <button
          type="button"
          class="cm-files-tb-action"
          :class="{ active: pageSize === 90 }"
          @click="setPageSize(90)"
        >
          90
        </button>

        <span class="cm-files-tb-sep"></span>
        <button
          type="button"
          class="cm-files-tb-action thumb-size"
          :class="{ active: thumbSize === 140 }"
          :title="'S'"
          @click="setThumbSize(140)"
        >
          S
        </button>
        <button
          type="button"
          class="cm-files-tb-action thumb-size"
          :class="{ active: thumbSize === 180 }"
          :title="'M'"
          @click="setThumbSize(180)"
        >
          M
        </button>
        <button
          type="button"
          class="cm-files-tb-action thumb-size"
          :class="{ active: thumbSize === 220 }"
          :title="'L'"
          @click="setThumbSize(220)"
        >
          L
        </button>

        <span class="cm-files-tb-sep"></span>
        <button type="button" class="cm-action-btn" :class="{ active: untaggedMode }" @click="showFilesWithoutTags">
          <PhFunnelSimple :size="14" />
          <span>{{ t('cm.tags.filesWithoutTags', 'Без тегов') }}</span>
        </button>
        <button type="button" class="cm-action-btn" @click="openFindOriginals">
          <PhMagnifyingGlass :size="14" />
          <span>{{ t('cm.tags.findOriginals', 'Оригиналы') }}</span>
        </button>
      </div>

      <div class="cm-files-body">
        <!-- Левая панель: категории + чипы (drag source) -->
        <aside class="cm-files-left cm-tag-panel">
          <div class="cm-files-left-search">
            <input
              v-model="tagSearchQ"
              type="text"
              class="cm-tag-search-input"
              :placeholder="t('cm.tags.searchTags', 'Поиск тегов…')"
            />
          </div>
          <div class="cm-files-left-content">
            <template v-if="tagSections.length">
              <div v-for="sec in tagSections" :key="sec.name" class="cm-files-left-section">
                <div class="cm-files-left-section-title" :style="{ color: sec.color }">
                  {{ sec.name === 'uncategorized' ? t('cm.tags.uncategorized', 'Без категории') : sec.name }}
                </div>
                <div class="cm-files-left-tags">
                  <span
                    v-for="tagItem in sec.tags"
                    :key="tagItem.name"
                    class="tag-chip cm-tags-chip"
                    draggable="true"
                    :title="`${tagItem.name}${tagItem.count ? ' (' + tagItem.count + ')' : ''}`"
                    :style="{ color: sec.color, background: hexToRgba(sec.color, 0.12) }"
                    @dragstart="onChipDragStart($event, tagItem.name)"
                  >
                    {{ tagItem.name }}
                    <span v-if="tagItem.count" class="cm-tags-count-badge">({{ tagItem.count }})</span>
                  </span>
                </div>
              </div>
            </template>
            <div v-else class="cm-files-left-empty">{{ t('cm.tags.noTags', 'Теги не найдены') }}</div>
          </div>
        </aside>

        <!-- Правая часть: сетка файлов -->
        <div class="cm-files-right">
          <div class="cm-files-right-scroll">
            <div
              class="cm-files-gallery"
              :class="{ [layoutMode]: layoutMode !== 'columns' }"
              :style="{ '--thumb-size': thumbSize + 'px' }"
            >
              <div
                v-for="f in pageItems"
                :key="f.path"
                class="file-card"
                :class="{ 'tag-dragover': dragOverPath === f.path }"
                :data-filepath="f.path"
                @click="viewFile(f.path)"
                @dragover.prevent="dragOverPath = f.path"
                @dragleave="dragOverPath === f.path && (dragOverPath = null)"
                @drop.prevent="onFileDrop($event, f.path)"
              >
                <div class="file-card-thumb">
                  <img v-if="isImage(f) || isVideo(f)" :src="thumbUrl(f.path)" loading="lazy" :alt="f.name" />
                  <PhNoteBlank v-else :size="24" class="file-card-fallback" />
                  <PhPlay v-if="isVideo(f)" :size="16" class="file-card-video-badge" weight="fill" />
                </div>
                <div class="file-card-body">
                  <div class="file-card-name">{{ f.name }}</div>
                </div>
              </div>
              <div v-if="!pageItems.length" class="cm-files-gallery-empty">
                {{ t('cm.tags.mediaDirEmpty', 'Файлы не найдены') }}
              </div>
            </div>
          </div>

          <!-- Пагинация -->
          <div v-if="pageSize > 0 && filteredFiles.length > pageSize" class="cm-files-pagination">
            <button
              type="button"
              class="cm-files-tb-action"
              :disabled="currentPage <= 1"
              @click="goToPage(currentPage - 1)"
            >
              <PhCaretLeft :size="14" />
            </button>
            <template v-if="visiblePages[0] > 1">
              <button type="button" class="cm-files-tb-action page-num" @click="goToPage(1)">1</button>
              <span v-if="visiblePages[0] > 2" class="page-num-ellipsis">…</span>
            </template>
            <button
              v-for="pg in visiblePages"
              :key="pg"
              type="button"
              class="cm-files-tb-action page-num"
              :class="{ active: pg === currentPage }"
              @click="goToPage(pg)"
            >
              {{ pg }}
            </button>
            <template v-if="visiblePages[visiblePages.length - 1] < totalPages">
              <span v-if="visiblePages[visiblePages.length - 1] < totalPages - 1" class="page-num-ellipsis">…</span>
              <button
                type="button"
                class="cm-files-tb-action page-num"
                @click="goToPage(totalPages)"
              >
                {{ totalPages }}
              </button>
            </template>
            <button
              type="button"
              class="cm-files-tb-action"
              :disabled="currentPage >= totalPages"
              @click="goToPage(currentPage + 1)"
            >
              <PhCaretRight :size="14" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- ══════════ ТАБ «КОМИКСЫ» ══════════ -->
    <div v-else class="cm-files cm-comics">
      <div class="cm-files-toolbar cm-files-toolbar-desktop">
        <div class="cm-tb-search">
          <PhMagnifyingGlass :size="14" class="cm-tb-search-icon" />
          <input
            v-model="comicsSearchQ"
            type="text"
            class="cm-tb-search-input"
            :placeholder="t('cm.tags.searchComics', 'Поиск комиксов…')"
          />
        </div>
        <span class="cm-files-count">{{ filteredComics.length }}</span>
      </div>

      <div class="cm-files-body">
        <!-- Та же левая панель категорий -->
        <aside class="cm-files-left cm-tag-panel">
          <div class="cm-files-left-search">
            <input
              v-model="tagSearchQ"
              type="text"
              class="cm-tag-search-input"
              :placeholder="t('cm.tags.searchTags', 'Поиск тегов…')"
            />
          </div>
          <div class="cm-files-left-content">
            <template v-if="tagSections.length">
              <div v-for="sec in tagSections" :key="sec.name" class="cm-files-left-section">
                <div class="cm-files-left-section-title" :style="{ color: sec.color }">
                  {{ sec.name === 'uncategorized' ? t('cm.tags.uncategorized', 'Без категории') : sec.name }}
                </div>
                <div class="cm-files-left-tags">
                  <span
                    v-for="tagItem in sec.tags"
                    :key="tagItem.name"
                    class="tag-chip cm-tags-chip"
                    draggable="true"
                    :style="{ color: sec.color, background: hexToRgba(sec.color, 0.12) }"
                    @dragstart="onChipDragStart($event, tagItem.name)"
                  >
                    {{ tagItem.name }}
                  </span>
                </div>
              </div>
            </template>
            <div v-else class="cm-files-left-empty">{{ t('cm.tags.noTags', 'Теги не найдены') }}</div>
          </div>
        </aside>

        <!-- Сетка комиксов -->
        <div class="cm-comics-tags-grid">
          <div class="cm-comics-tags-grid-inner">
            <template v-if="filteredComics.length">
              <div
                v-for="comic in filteredComics"
                :key="comic.id"
                class="cm-comic-card"
                :class="{ 'has-tags': taggedComics.has(comic.id) }"
                :data-comic-id="comic.id"
                @click="openComic(comic)"
                @dragover.prevent="dragOverPath = String(comic.id)"
                @dragleave="dragOverPath === String(comic.id) && (dragOverPath = null)"
                @drop.prevent="onComicDrop($event, comic.id)"
              >
                <div class="cm-comic-cover">
                  <img
                    v-if="comic.cover"
                    :src="mediaUrl(comic.cover)"
                    loading="lazy"
                    :alt="comic.title"
                    @error="onCoverError"
                  />
                  <PhBookBookmark v-else :size="32" class="cm-comic-fallback" />
                </div>
                <div class="cm-comic-info">
                  <span class="cm-comic-title">{{ comic.title }}</span>
                  <div class="cm-comic-meta">
                    <span v-if="comic.page_count" class="cm-comic-pages">{{ comic.page_count }}p</span>
                    <span v-if="comic.source" class="cm-comic-site-badge">{{ comic.source }}</span>
                  </div>
                </div>
              </div>
            </template>
            <div v-else class="cm-comics-tags-empty">
              {{ t('cm.tags.comicsEmpty', 'Комиксы не найдены') }}
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ── Превью комикса: ComicPageViewer + панель тегов страницы ── -->
    <ComicPageViewer
      v-if="preview"
      :page-url="previewPageUrl"
      :title="preview ? `${preview.title} — ${t('cm.tags.page', 'стр')} ${previewPageIdx + 1}/${preview?.pages?.length || ''}` : ''"
      @close="closePreview"
    />

    <Teleport v-if="preview" to="body">
      <aside class="cm-page-tags-panel">
        <div class="cm-page-tags-head">
          <span class="cm-page-tags-title">{{ t('cm.tags.pageTags', 'Теги страницы') }}</span>
          <div class="cm-page-tags-nav">
            <button type="button" class="cm-page-tags-btn" :title="t('cm.tags.prevPage', '←')" @click="prevPage">
              <PhArrowLeft :size="14" />
            </button>
            <button type="button" class="cm-page-tags-btn" :title="t('cm.tags.nextPage', '→')" @click="nextPage">
              <PhArrowRight :size="14" />
            </button>
            <button type="button" class="cm-page-tags-btn" :title="t('cm.tags.close', 'Закрыть')" @click="closePreview">
              <PhX :size="14" />
            </button>
          </div>
        </div>

        <!-- Миниатюры страниц -->
        <div class="cm-page-strip">
          <button
            v-for="(page, idx) in preview?.pages || []"
            :key="page.path + idx"
            type="button"
            class="cm-page-thumb"
            :class="{ active: idx === previewPageIdx }"
            @click="setPreviewPage(idx)"
          >
            <img :src="thumbUrl(page.path)" loading="lazy" :alt="`${idx + 1}`" />
          </button>
        </div>

        <!-- Текущие теги страницы -->
        <div class="cm-page-tags-list">
          <span v-for="tag in pageTags" :key="tag" class="cm-page-tag" :style="{ color: catCache[tag] || '#cccccc' }">
            {{ tag }}
            <button
              type="button"
              class="cm-page-tag-rm"
              :title="t('cm.tags.removeTag', 'Удалить тег')"
              @click="removePageTag(tag)"
            >
              <PhTrash :size="11" />
            </button>
          </span>
          <div v-if="!pageTags.length" class="cm-page-tags-empty">
            {{ t('cm.tags.noPageTags', 'Нет тегов') }}
          </div>
        </div>

        <!-- Добавить тег -->
        <div class="cm-page-tag-add">
          <input
            v-model="newPageTag"
            type="text"
            class="cm-page-tag-input"
            :placeholder="t('cm.tags.addTag', 'Добавить тег…')"
            @keydown.enter="submitPageTag"
          />
          <button type="button" class="cm-page-tag-add-btn" :title="t('cm.tags.addTag', 'Добавить тег')" @click="submitPageTag">
            <PhPlus :size="14" />
          </button>
        </div>
      </aside>
    </Teleport>
  </motion.div>
</template>

<style scoped>
/* ───────── Табы ───────── */
.cm-tagmanager {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.cm-tabs {
  display: flex;
  gap: 4px;
  padding: 8px 16px 0;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.cm-tab {
  padding: 8px 16px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 8px 8px 0 0;
  background: transparent;
  color: var(--text2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s;
}

.cm-tab:hover {
  color: var(--text);
  background: var(--surface2);
}

.cm-tab.active {
  color: var(--accent);
  background: var(--surface);
  border-color: var(--border);
  position: relative;
}

.cm-tab.active::after {
  content: '';
  position: absolute;
  bottom: -1px;
  left: 0;
  right: 0;
  height: 1px;
  background: var(--surface);
}

/* ───────── Состояния загрузки/ошибки ───────── */
.cm-loading {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 32px;
  color: var(--text2);
  font-size: 13px;
}

.cm-error {
  padding: 24px 32px;
  color: var(--danger);
  font-size: 13px;
}

/* ───────── Панель «Файлы» (порт легаси-стилей) ───────── */
.cm-files {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.cm-files-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.cm-tb-search {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  max-width: 260px;
  min-width: 120px;
}

.cm-tb-search-icon {
  flex-shrink: 0;
  color: var(--text2);
}

.cm-tb-search-input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  outline: none;
  color: var(--text);
  font-size: 13px;
}

.cm-files-count {
  font-size: 11px;
  color: var(--text2);
  flex-shrink: 0;
  line-height: 28px;
}

.cm-files-tb-sep {
  width: 1px;
  height: 20px;
  background: var(--border);
  flex-shrink: 0;
}

.cm-files-tb-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  min-width: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
  flex-shrink: 0;
}

.cm-files-tb-action:hover:not(:disabled) {
  background: var(--surface2);
  color: var(--text);
  border-color: var(--accent);
}

.cm-files-tb-action.active {
  background: var(--accent-glow);
  color: var(--accent);
  border-color: var(--accent);
}

.cm-files-tb-action:disabled {
  opacity: 0.35;
  cursor: default;
}

.cm-files-tb-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--text2);
  letter-spacing: 0.3px;
  flex-shrink: 0;
}

.cm-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
  flex-shrink: 0;
}

.cm-action-btn:hover {
  color: var(--text);
  border-color: var(--accent);
}

.cm-action-btn.active {
  background: var(--accent-glow);
  color: var(--accent);
  border-color: var(--accent);
}

.cm-files-body {
  flex: 1;
  display: flex;
  min-height: 0;
  gap: 16px;
  padding: 16px;
}

/* ───────── Левая панель категорий ───────── */
.cm-tag-panel {
  width: 240px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  overflow: hidden;
}

.cm-files-left-search {
  padding: 10px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.cm-tag-search-input {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  color: var(--text);
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s;
}

.cm-tag-search-input:focus {
  border-color: var(--accent);
}

.cm-files-left-content {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cm-files-left-section-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 6px;
}

.cm-files-left-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.cm-files-left-empty,
.cm-files-gallery-empty {
  padding: 16px;
  color: var(--text2);
  font-size: 13px;
  text-align: center;
}

/* ───────── Чипы тегов ───────── */
.tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 8px;
  border-radius: 20px;
  font-size: 12px;
  cursor: grab;
  user-select: none;
  transition: transform 0.1s;
}

.tag-chip:active {
  cursor: grabbing;
  transform: scale(0.95);
}

.tag-chip.dragging {
  opacity: 0.4;
}

.cm-tags-count-badge {
  opacity: 0.5;
  font-size: 10px;
}

/* ───────── Сетка файлов ───────── */
.cm-files-right {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.cm-files-right-scroll {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}

.cm-files-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(var(--thumb-size), 1fr));
  gap: 10px;
  padding-bottom: 12px;
}

.cm-files-gallery.fixed {
  --grid-cols: 6;
  grid-template-columns: repeat(var(--grid-cols), 1fr);
}

.file-card {
  position: relative;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
}

.file-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 12px var(--shadow);
  transform: translateY(-2px);
}

.file-card.tag-dragover {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.file-card-thumb {
  aspect-ratio: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--surface2);
  overflow: hidden;
  position: relative;
}

.file-card-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.file-card-fallback {
  color: var(--text2);
  opacity: 0.5;
}

.file-card-video-badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  color: #fff;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.6));
}

.file-card-name {
  padding: 6px 8px;
  font-size: 11px;
  color: var(--text2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ───────── Пагинация ───────── */
.cm-files-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 10px 0 0;
  flex-shrink: 0;
}

.page-num-ellipsis {
  color: var(--text2);
  font-size: 11px;
  padding: 0 2px;
}

/* ───────── Таб «Комиксы» ───────── */
.cm-comics-tags-grid {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}

.cm-comics-tags-grid-inner {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}

.cm-comic-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
}

.cm-comic-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 12px var(--shadow);
  transform: translateY(-2px);
}

.cm-comic-card.tag-dragover {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.cm-comic-card.has-tags {
  border-color: var(--success);
}

.cm-comic-cover {
  aspect-ratio: 3 / 4;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--surface2);
  overflow: hidden;
}

.cm-comic-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cm-comic-fallback {
  color: var(--text2);
  opacity: 0.5;
}

.cm-comic-info {
  padding: 8px 10px;
}

.cm-comic-title {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cm-comic-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}

.cm-comic-pages {
  font-size: 10px;
  color: var(--text2);
}

.cm-comic-site-badge {
  font-size: 9px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--accent-glow);
  color: var(--accent);
  text-transform: uppercase;
}

.cm-comics-tags-empty {
  grid-column: 1 / -1;
  padding: 24px;
  color: var(--text2);
  text-align: center;
}

/* ───────── Панель тегов страницы (поверх ComicPageViewer) ───────── */
.cm-page-tags-panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  width: 300px;
  z-index: calc(var(--z-modal, 10000) + 10);
  background: var(--surface);
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  padding: 12px;
  gap: 10px;
  animation: cm-panel-slide 0.2s ease;
}

@keyframes cm-panel-slide {
  from { transform: translateX(24px); opacity: 0; }
  to   { transform: translateX(0); opacity: 1; }
}

.cm-page-tags-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cm-page-tags-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
}

.cm-page-tags-nav {
  display: flex;
  gap: 4px;
}

.cm-page-tags-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: all 0.15s;
}

.cm-page-tags-btn:hover {
  border-color: var(--accent);
  color: var(--text);
}

.cm-page-strip {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 4px;
  flex-shrink: 0;
}

.cm-page-thumb {
  width: 52px;
  height: 70px;
  flex-shrink: 0;
  border: 2px solid transparent;
  border-radius: 6px;
  overflow: hidden;
  background: var(--surface2);
  cursor: pointer;
  padding: 0;
  transition: border-color 0.15s;
}

.cm-page-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cm-page-thumb.active {
  border-color: var(--accent);
}

.cm-page-tags-list {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-content: flex-start;
}

.cm-page-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 16px;
  background: var(--surface2);
  font-size: 12px;
}

.cm-page-tag-rm {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  padding: 0;
  opacity: 0.6;
  transition: opacity 0.15s, color 0.15s;
}

.cm-page-tag-rm:hover {
  opacity: 1;
  color: var(--danger);
}

.cm-page-tags-empty {
  color: var(--text2);
  font-size: 12px;
  padding: 8px;
}

.cm-page-tag-add {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.cm-page-tag-input {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  color: var(--text);
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s;
}

.cm-page-tag-input:focus {
  border-color: var(--accent);
}

.cm-page-tag-add-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: all 0.15s;
  flex-shrink: 0;
}

.cm-page-tag-add-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}
</style>
