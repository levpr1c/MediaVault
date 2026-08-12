<script setup lang="ts">
// Порт content/comics.js + ComicPicker (F5). Карточки комиксов, CRUD,
// создание/редактирование через модалку с выбором файлов из галереи,
// авто-фетч/обогащение метаданных с поллингом scan-progress.
//
// API (comics.py):
//   GET  /api/comics/list                          → [{id,title,cover,created_at,source,page_count}]
//   POST /api/comics/get {id}                      → {id,title,cover,pages:[{page_number,path}]}
//   POST /api/comics/add {title,paths[],cover_path?}→ {id,title}
//   POST /api/comics/update {id,title,paths,cover_path} → {ok}
//   POST /api/comics/delete {id}                   → {ok}
//   GET  /api/comics/metadata-export?comic_id=     → {ok,path}
//   POST /api/comics/metadata-import?comic_id=     → {ok,message,title}
//   POST /api/comics/auto-fetch, /enrich-metadata  → {ok,async:true} / {skipped:'scan_in_progress'}
//   GET  /api/admin/scan-progress                  → {status,type,total_folders,folders_done,current_folder,error}
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import {
  PhPlus,
  PhDownloadSimple,
  PhUploadSimple,
  PhTrash,
  PhImages,
  PhCircleNotch,
  PhArrowsClockwise,
} from '@phosphor-icons/vue'
import ComicPageViewer from '../components/ComicPageViewer.vue'
import type { ComicSummary } from '../stores/useContentMgmtStore'
import { notify, errorText, readApiError } from '../utils'

const { t } = useI18n()

// ── Галерея (для модалки выбора файлов) ─────────────────────────

interface GalleryFile {
  path: string
  name: string
  type?: string
  width?: number
  height?: number
  mtime?: number
}

// ── Состояние ────────────────────────────────────────────────────

const comics = ref<ComicSummary[]>([])
const loading = ref(false)
const error = ref<string | null>(null)

// Авто-фетч / обогащение
const autoFetchBusy = ref(false)
const enrichBusy = ref(false)
let pollTimer: ReturnType<typeof setInterval> | null = null

// Модалка пикера
const pickerOpen = ref(false)
const pickerSaving = ref(false)
const editingId = ref<number | null>(null)
const title = ref('')
const selectedPaths = ref<string[]>([])
const coverPath = ref<string | null>(null)
const galleryFiles = ref<GalleryFile[]>([])
const galleryLoading = ref(false)
const sourceFilter = ref<'all' | 'gallery' | 'downloads' | 'comics'>('all')
const fileSearch = ref('')

// Просмотр страницы
const viewerPageUrl = ref<string | null>(null)
const viewerTitle = ref('')

// ── Загрузка списка ──────────────────────────────────────────────

async function loadComics(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const resp = await fetch('/api/comics/list')
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    comics.value = (await resp.json()) as ComicSummary[]
  } catch (err) {
    error.value = errorText(err)
  } finally {
    loading.value = false
  }
}

onMounted(loadComics)
onUnmounted(stopPoll)

// ── Авто-фетч / обогащение ───────────────────────────────────────

async function startAutoFetch(): Promise<void> {
  if (autoFetchBusy.value) return
  autoFetchBusy.value = true
  error.value = null
  try {
    const resp = await fetch('/api/comics/auto-fetch', { method: 'POST' })
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    const data = (await resp.json()) as { skipped?: string }
    if (data.skipped === 'scan_in_progress') {
      notify('Скан уже выполняется', 'warning')
      return
    }
    notify('Авто-фетч запущен', 'success')
    startPoll()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  } finally {
    autoFetchBusy.value = false
  }
}

async function startEnrich(): Promise<void> {
  if (enrichBusy.value) return
  enrichBusy.value = true
  error.value = null
  try {
    const resp = await fetch('/api/comics/enrich-metadata', { method: 'POST' })
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    const data = (await resp.json()) as { skipped?: string }
    if (data.skipped === 'scan_in_progress') {
      notify('Скан уже выполняется', 'warning')
      return
    }
    notify('Обогащение метаданных запущено', 'success')
    startPoll()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  } finally {
    enrichBusy.value = false
  }
}

function startPoll(): void {
  stopPoll()
  pollTimer = setInterval(async () => {
    try {
      const resp = await fetch('/api/admin/scan-progress')
      if (!resp.ok) return
      const data = (await resp.json()) as { status: string; error?: string }
      if (data.status === 'done' || data.status === 'idle') {
        stopPoll()
        await loadComics()
        notify('Готово!', 'success')
      } else if (data.status === 'error') {
        stopPoll()
        notify(data.error || 'Ошибка скана', 'error')
      }
    } catch {
      stopPoll()
    }
  }, 2000)
}

function stopPoll(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

// ── CRUD ─────────────────────────────────────────────────────────

async function deleteComic(id: number): Promise<void> {
  const comic = comics.value.find(c => c.id === id)
  if (!comic) return
  if (!window.confirm(`${t('cm.common.delete', 'Удалить')} «${comic.title}»?`)) return
  error.value = null
  try {
    const resp = await fetch('/api/comics/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    notify(t('cm.common.deleted', 'Удалено'), 'success')
    await loadComics()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  }
}

async function exportMetadata(id: number): Promise<void> {
  error.value = null
  try {
    const resp = await fetch(`/api/comics/metadata-export?comic_id=${id}`)
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    const data = (await resp.json()) as { ok?: boolean; error?: string }
    if (!data.ok) throw new Error(data.error || 'Ошибка экспорта')
    notify(t('cm.comics.metadataExported', 'Метаданные экспортированы'), 'success')
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  }
}

async function importMetadata(id: number): Promise<void> {
  error.value = null
  try {
    const resp = await fetch(`/api/comics/metadata-import?comic_id=${id}`, { method: 'POST' })
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    const data = (await resp.json()) as { ok?: boolean; error?: string }
    if (!data.ok) throw new Error(data.error || 'Ошибка импорта')
    notify(t('cm.comics.metadataImported', 'Метаданные импортированы'), 'success')
    await loadComics()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  }
}

// ── Пикер: открыть на создание / редактирование ──────────────────

async function openCreate(): Promise<void> {
  editingId.value = null
  title.value = ''
  selectedPaths.value = []
  coverPath.value = null
  fileSearch.value = ''
  sourceFilter.value = 'all'
  pickerOpen.value = true
  await loadGallery()
}

async function openEdit(id: number): Promise<void> {
  error.value = null
  try {
    const resp = await fetch('/api/comics/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    if (!resp.ok) {
      const msg = await readApiError(resp, `HTTP ${resp.status}`)
      throw new Error(msg === 'not_found' ? 'Комикс не найден' : msg)
    }
    const comic = (await resp.json()) as { id: number; title: string; cover: string | null; pages: Array<{ page_number: number; path: string }> }
    editingId.value = id
    title.value = comic.title
    selectedPaths.value = comic.pages.map(p => p.path)
    coverPath.value = comic.cover
    fileSearch.value = ''
    sourceFilter.value = 'all'
    pickerOpen.value = true
    await loadGallery()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  }
}

function closePicker(): void {
  pickerOpen.value = false
}

async function loadGallery(): Promise<void> {
  galleryLoading.value = true
  try {
    const resp = await fetch('/api/gallery?per_page=0')
    if (!resp.ok) return
    const data = (await resp.json()) as { files?: GalleryFile[] }
    galleryFiles.value = (data.files || []).filter(f => f.path)
  } catch {
    // не фатально — можно выбрать из пустого списка
  } finally {
    galleryLoading.value = false
  }
}

// Фильтрация файлов по источнику + поиску (копия _getFilteredGalleryData)
const filteredGallery = computed(() => {
  let list = galleryFiles.value
  if (sourceFilter.value === 'gallery') {
    list = list.filter(f => {
      if (f.path.startsWith('Comics/')) return false
      if (f.path.startsWith('Downloads/nHentai/')) return false
      if (f.path.startsWith('Gallery/')) return true
      if (f.path.startsWith('Downloads/rule34/')) return true
      if (f.path.startsWith('Downloads/danbooru/')) return true
      if (!f.path.includes('/')) return true
      return false
    })
  } else if (sourceFilter.value === 'downloads') {
    list = list.filter(f => f.path.startsWith('Downloads/') && !f.path.startsWith('Downloads/nHentai/'))
  } else if (sourceFilter.value === 'comics') {
    list = list.filter(f => f.path.startsWith('Comics/') || f.path.startsWith('Downloads/nHentai/'))
  }
  const q = fileSearch.value.trim().toLowerCase()
  if (q) list = list.filter(f => (f.name || '').toLowerCase().includes(q))
  return list
})

function isSelected(path: string): boolean {
  return selectedPaths.value.includes(path)
}

function toggleSelect(path: string): void {
  const idx = selectedPaths.value.indexOf(path)
  if (idx >= 0) {
    selectedPaths.value.splice(idx, 1)
    if (coverPath.value === path) coverPath.value = selectedPaths.value[0] ?? null
  } else {
    selectedPaths.value.push(path)
    if (!coverPath.value) coverPath.value = path
  }
}

function setCover(path: string): void {
  coverPath.value = path
}

function removePath(idx: number): void {
  const removed = selectedPaths.value[idx]
  selectedPaths.value.splice(idx, 1)
  if (coverPath.value === removed) coverPath.value = selectedPaths.value[0] ?? null
}

function movePath(idx: number, dir: -1 | 1): void {
  const target = idx + dir
  if (target < 0 || target >= selectedPaths.value.length) return
  const tmp = selectedPaths.value[idx]
  selectedPaths.value[idx] = selectedPaths.value[target]
  selectedPaths.value[target] = tmp
}

async function saveComic(): Promise<void> {
  const name = title.value.trim()
  if (!name) {
    notify(t('cm.comics.titleRequired', 'Введите название'), 'error')
    return
  }
  if (!selectedPaths.value.length) {
    notify(t('cm.comics.selectFiles', 'Выберите хотя бы один файл'), 'error')
    return
  }
  pickerSaving.value = true
  error.value = null
  try {
    const body: Record<string, unknown> = {
      title: name,
      paths: selectedPaths.value,
    }
    if (coverPath.value) body.cover_path = coverPath.value
    if (editingId.value !== null) body.id = editingId.value
    const url = editingId.value !== null ? '/api/comics/update' : '/api/comics/add'
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    const data = (await resp.json()) as { error?: string }
    if (data.error) throw new Error(data.error)
    notify(
      editingId.value !== null
        ? t('cm.comics.updated', 'Комикс обновлён')
        : t('cm.comics.created', 'Комикс создан'),
      'success',
    )
    closePicker()
    await loadComics()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  } finally {
    pickerSaving.value = false
  }
}

// ── Просмотр страницы ────────────────────────────────────────────

function openPageViewer(path: string): void {
  viewerPageUrl.value = `/api/thumbnail?path=${encodeURIComponent(path)}`
  viewerTitle.value = path.split('/').pop() || ''
}

function closeViewer(): void {
  viewerPageUrl.value = null
}

function comicThumb(cover: string | null): string | null {
  return cover ? `/api/thumbnail?path=${encodeURIComponent(cover)}` : null
}

const SOURCE_LABELS: Record<string, string> = { r34: 'R34', dan: 'Dan', nhentai: 'NH' }

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] || source || ''
}

// Экспонирование внутренних функций для unit-тестов: script setup без
// defineExpose не отдаёт их через wrapper.vm (прецедент — LightboxManga.vue).
defineExpose({ openPageViewer, comicThumb })
</script>

<template>
  <motion.div
    class="cm-main cm-comics-editor"
    :initial="{ opacity: 0, y: 8 }"
    :animate="{ opacity: 1, y: 0 }"
    :transition="{ duration: 0.25 }"
    :reduced-motion="'user'"
  >
    <div class="cm-page-header">
      <h1 class="cm-page-title">{{ t('cm.comics.title', 'Комиксы') }}</h1>

      <div class="cm-editor-actions">
        <button class="action-btn" type="button" :disabled="enrichBusy" @click="startEnrich">
          <PhArrowsClockwise :size="16" />
          <span v-if="enrichBusy">{{ t('cm.common.loading', 'Загрузка…') }}</span>
          <span v-else>{{ t('cm.comics.enrich', 'Обогатить метаданные') }}</span>
        </button>
        <button class="action-btn" type="button" :disabled="autoFetchBusy" @click="startAutoFetch">
          <PhCircleNotch v-if="autoFetchBusy" :size="16" class="cm-spin" />
          <PhDownloadSimple v-else :size="16" />
          <span v-if="autoFetchBusy">{{ t('cm.common.loading', 'Загрузка…') }}</span>
          <span v-else>{{ t('cm.comics.autoFetch', 'Авто-фетч') }}</span>
        </button>
      </div>
    </div>

    <!-- Ошибка -->
    <div v-if="error" class="cm-editor-error">
      {{ error }}
    </div>

    <!-- Загрузка -->
    <div v-if="loading" class="cm-editor-loading">
      <PhCircleNotch :size="20" class="cm-spin" weight="bold" />
      <span>{{ t('cm.common.loading', 'Загрузка…') }}</span>
    </div>

    <!-- Сетка комиксов -->
    <div v-else-if="comics.length" class="cm-comics-grid">
      <div
        v-for="c in comics"
        :key="c.id"
        class="cm-comic-card"
        @click="openEdit(c.id)"
      >
        <div class="cm-comic-cover">
          <img
            v-if="comicThumb(c.cover)"
            :src="comicThumb(c.cover)!"
            loading="lazy"
            alt=""
          />
          <span v-else class="cm-comic-fallback"><PhImages :size="32" /></span>
        </div>
        <div class="cm-comic-info">
          <span class="cm-comic-title">{{ c.title }}</span>
          <div class="cm-comic-meta">
            <span v-if="c.page_count" class="cm-comic-pages">{{ c.page_count }}p</span>
            <span v-if="sourceLabel(c.source)" class="cm-comic-site-badge">{{ sourceLabel(c.source) }}</span>
          </div>
        </div>
        <div class="cm-comic-toolbar">
          <button
            class="action-btn"
            type="button"
            :title="t('cm.comics.exportMeta', 'Экспорт метаданных')"
            @click.stop="exportMetadata(c.id)"
          >
            <PhDownloadSimple :size="14" />
          </button>
          <button
            class="action-btn"
            type="button"
            :title="t('cm.comics.importMeta', 'Импорт метаданных')"
            @click.stop="importMetadata(c.id)"
          >
            <PhUploadSimple :size="14" />
          </button>
          <button
            class="action-btn danger"
            type="button"
            :title="t('cm.common.delete', 'Удалить')"
            @click.stop="deleteComic(c.id)"
          >
            <PhTrash :size="14" />
          </button>
        </div>
      </div>

      <!-- Карточка создания -->
      <div class="cm-comic-add-card" @click="openCreate">
        <div class="cm-comic-add-icon"><PhPlus :size="40" /></div>
        <div class="cm-comic-add-label">{{ t('cm.comics.create', 'Создать комикс') }}</div>
      </div>
    </div>

    <!-- Пусто -->
    <div v-else-if="!loading" class="cm-editor-empty">
      <button class="action-btn action-btn-primary" type="button" @click="openCreate">
        <PhPlus :size="16" />
        <span>{{ t('cm.comics.create', 'Создать комикс') }}</span>
      </button>
    </div>

    <!-- ── Модалка пикера ── -->
    <Teleport to="body">
      <div v-if="pickerOpen" class="cm-modal-overlay" @click.self="closePicker">
        <div class="cm-modal">
          <div class="cm-modal-head">
            <span class="cm-modal-title">
              {{ editingId !== null ? t('cm.comics.edit', 'Редактировать комикс') : t('cm.comics.create', 'Создать комикс') }}
            </span>
            <button class="cm-modal-close" type="button" @click="closePicker">✕</button>
          </div>

          <div class="cm-modal-body">
            <!-- Название -->
            <input
              v-model="title"
              class="cm-modal-title-input"
              type="text"
              :placeholder="t('cm.comics.titlePlaceholder', 'Название комикса…')"
              @keyup.enter="saveComic"
            />

            <!-- Выбранные файлы -->
            <div v-if="selectedPaths.length" class="cm-selected">
              <div class="cm-selected-head">
                <span class="cm-selected-label">
                  {{ t('cm.comics.selected', 'Выбрано') }}: {{ selectedPaths.length }}
                </span>
                <span class="cm-selected-hint">
                  {{ t('cm.comics.coverHint', 'Клик по файлу — обложка, стрелки — порядок') }}
                </span>
              </div>
              <div class="cm-selected-list">
                <div
                  v-for="(p, idx) in selectedPaths"
                  :key="p"
                  class="cm-selected-item"
                  :class="{ 'is-cover': coverPath === p }"
                  @click="setCover(p)"
                >
                  <span class="cm-selected-idx">{{ idx + 1 }}</span>
                  <span class="cm-selected-name" :title="p">{{ p.split('/').pop() }}</span>
                  <button class="cm-selected-btn" type="button" title="Вверх" @click.stop="movePath(idx, -1)">↑</button>
                  <button class="cm-selected-btn" type="button" title="Вниз" @click.stop="movePath(idx, 1)">↓</button>
                  <button class="cm-selected-btn danger" type="button" title="Убрать" @click.stop="removePath(idx)">✕</button>
                </div>
              </div>
            </div>

            <!-- Поиск + источник -->
            <div class="cm-picker-toolbar">
              <input
                v-model="fileSearch"
                class="cm-picker-search"
                type="text"
                :placeholder="t('cm.comics.searchFiles', 'Поиск файлов…')"
              />
              <div class="cm-picker-sources">
                <button
                  v-for="s in ['all', 'gallery', 'downloads', 'comics'] as const"
                  :key="s"
                  class="cpage-source-btn"
                  :class="{ active: sourceFilter === s }"
                  type="button"
                  @click="sourceFilter = s"
                >
                  {{ s === 'all' ? t('cm.common.all', 'Все') : s }}
                </button>
              </div>
            </div>

            <!-- Сетка файлов -->
            <div class="cm-picker-gallery">
              <div v-if="galleryLoading" class="cm-picker-loading">
                <PhCircleNotch :size="18" class="cm-spin" weight="bold" />
                <span>{{ t('cm.common.loading', 'Загрузка…') }}</span>
              </div>
              <div
                v-for="f in filteredGallery"
                :key="f.path"
                class="cm-picker-file"
                :class="{ selected: isSelected(f.path) }"
                @click="toggleSelect(f.path)"
              >
                <span class="cm-picker-file-check">✓</span>
                <span class="cm-picker-file-name" :title="f.path">{{ f.name }}</span>
              </div>
              <div v-if="!galleryLoading && !filteredGallery.length" class="cm-picker-empty">
                {{ t('cm.comics.noFiles', 'Нет файлов') }}
              </div>
            </div>
          </div>

          <div class="cm-modal-foot">
            <button class="action-btn" type="button" @click="closePicker">
              {{ t('cm.common.cancel', 'Отмена') }}
            </button>
            <button class="action-btn action-btn-primary" type="button" :disabled="pickerSaving" @click="saveComic">
              <span v-if="pickerSaving">{{ t('cm.common.saving', 'Сохранение…') }}</span>
              <span v-else>{{ t('cm.common.save', 'Сохранить') }}</span>
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Просмотр страницы (из превью в будущем) -->
    <ComicPageViewer
      v-if="viewerPageUrl"
      :page-url="viewerPageUrl"
      :title="viewerTitle"
      @close="closeViewer"
    />
  </motion.div>
</template>

<style scoped>
.cm-editor-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.cm-editor-error {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--danger);
  background: var(--surface);
  color: var(--danger);
  font-size: 13px;
  margin-bottom: 12px;
}

.cm-editor-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px;
  color: var(--text2);
  font-size: 13px;
}

.cm-spin {
  animation: cm-spin 0.8s linear infinite;
}

@keyframes cm-spin {
  to { transform: rotate(360deg); }
}

.cm-comics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 8px;
  padding: 4px 0;
}

.cm-comic-card {
  display: flex;
  flex-direction: column;
  aspect-ratio: 3 / 4;
  border-radius: 12px;
  border: 1px solid var(--border);
  overflow: hidden;
  background: var(--surface);
  cursor: pointer;
  position: relative;
  transition: all 0.15s;
}

.cm-comic-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 16px var(--shadow);
  transform: translateY(-2px);
}

.cm-comic-cover {
  width: 100%;
  flex: 1;
  background: var(--surface2);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cm-comic-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cm-comic-fallback {
  font-size: 32px;
  line-height: 1;
  color: var(--text2);
  display: flex;
}

.cm-comic-info {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.55));
  backdrop-filter: blur(3px);
}

.cm-comic-title {
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #fff;
}

.cm-comic-meta {
  display: flex;
  gap: 4px;
  align-items: center;
  flex-shrink: 0;
}

.cm-comic-pages {
  font-size: 10px;
  color: #fff;
  opacity: 0.8;
}

.cm-comic-site-badge {
  font-size: 10px;
  font-weight: 700;
  color: #fff;
  background: var(--accent);
  border-radius: 4px;
  padding: 1px 5px;
}

.cm-comic-toolbar {
  position: absolute;
  top: 6px;
  right: 6px;
  display: none;
  gap: 4px;
}

.cm-comic-card:hover .cm-comic-toolbar {
  display: flex;
}

.cm-comic-toolbar .action-btn {
  padding: 4px;
  background: rgba(0, 0, 0, 0.5);
  color: #fff;
  border-color: transparent;
}

.cm-comic-toolbar .action-btn:hover {
  background: rgba(0, 0, 0, 0.75);
  color: var(--accent);
}

.cm-comic-add-card {
  flex: 0 0 200px;
  height: 280px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--border);
  border-radius: 12px;
  cursor: pointer;
  transition: all 0.15s;
  color: var(--text2);
  gap: 8px;
  flex-shrink: 0;
}

.cm-comic-add-card:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-glow);
}

.cm-comic-add-icon {
  font-size: 40px;
  opacity: 0.6;
  line-height: 1;
  display: flex;
}

.cm-comic-add-label {
  font-size: 14px;
  font-weight: 600;
}

.cm-editor-empty {
  padding: 48px;
  display: flex;
  justify-content: center;
}

/* ── Модалка ── */
.cm-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 10000);
  background: var(--overlay, rgba(0, 0, 0, 0.7));
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(4px);
  animation: cm-overlay-in 0.2s ease;
}

@keyframes cm-overlay-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}

.cm-modal {
  width: min(760px, 92vw);
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface);
  overflow: hidden;
  animation: cm-modal-in 0.2s ease;
}

@keyframes cm-modal-in {
  from { opacity: 0; transform: scale(0.96) translateY(6px); }
  to   { opacity: 1; transform: scale(1) translateY(0); }
}

@media (prefers-reduced-motion: reduce) {
  .cm-modal-overlay,
  .cm-modal {
    animation: none !important;
  }
}

.cm-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}

.cm-modal-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--text);
}

.cm-modal-close {
  background: none;
  border: none;
  color: var(--text2);
  font-size: 16px;
  cursor: pointer;
  padding: 4px;
  border-radius: 6px;
  transition: color 0.15s;
}

.cm-modal-close:hover {
  color: var(--danger);
}

.cm-modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cm-modal-title-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
  transition: border-color 0.15s;
}

.cm-modal-title-input:focus {
  outline: none;
  border-color: var(--accent);
}

.cm-selected-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.cm-selected-label {
  font-size: 12px;
  font-weight: 700;
  color: var(--text);
}

.cm-selected-hint {
  font-size: 11px;
  color: var(--text2);
}

.cm-selected-list {
  max-height: 160px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 4px;
}

.cm-selected-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.15s;
}

.cm-selected-item:hover {
  background: var(--surface2);
}

.cm-selected-item.is-cover {
  background: var(--accent-glow);
  border: 1px solid var(--accent);
}

.cm-selected-idx {
  font-size: 11px;
  color: var(--text2);
  min-width: 16px;
  text-align: center;
}

.cm-selected-name {
  flex: 1;
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cm-selected-btn {
  background: none;
  border: none;
  color: var(--text2);
  cursor: pointer;
  font-size: 12px;
  padding: 2px 4px;
  border-radius: 4px;
  transition: color 0.15s;
}

.cm-selected-btn:hover {
  color: var(--accent);
}

.cm-selected-btn.danger:hover {
  color: var(--danger);
}

.cm-picker-toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.cm-picker-search {
  flex: 1;
  min-width: 160px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
}

.cm-picker-search:focus {
  outline: none;
  border-color: var(--accent);
}

.cm-picker-sources {
  display: flex;
  gap: 4px;
}

.cpage-source-btn {
  background: none;
  border: 1px solid var(--border);
  color: var(--text2);
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s;
}

.cpage-source-btn:hover {
  border-color: var(--accent);
  color: var(--text);
}

.cpage-source-btn.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}

.cm-picker-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 4px;
  max-height: 240px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
}

.cm-picker-file {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 6px;
  border: 1px solid transparent;
  cursor: pointer;
  font-size: 11px;
  color: var(--text2);
  transition: all 0.15s;
  overflow: hidden;
}

.cm-picker-file:hover {
  background: var(--surface2);
  color: var(--text);
}

.cm-picker-file.selected {
  background: var(--accent-glow);
  border-color: var(--accent);
  color: var(--text);
}

.cm-picker-file-check {
  flex-shrink: 0;
  width: 14px;
  text-align: center;
  color: var(--accent);
  visibility: hidden;
}

.cm-picker-file.selected .cm-picker-file-check {
  visibility: visible;
}

.cm-picker-file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cm-picker-loading,
.cm-picker-empty {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px;
  color: var(--text2);
  font-size: 13px;
}

.cm-modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
}
</style>
