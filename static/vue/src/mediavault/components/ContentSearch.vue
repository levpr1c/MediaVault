<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useSearch, type CsResultWithSource, type CsLightboxItem, type CsTaskStatus } from '../hooks/useSearch'
import { useDownload } from '../hooks/useDownload'
import { usePlugins } from '../hooks/usePlugins'
import { canDownloadContentSearch } from '../utils/shellAuth'
import type { LightboxFile } from '../../components/Lightbox.vue'
import { PhWarning } from '@phosphor-icons/vue'

import {
  STATIC_SOURCES,
  FALLBACK_CAT_COLORS,
  CARD_WIDTHS,
  type CardSize,
  type JrDownloadMode,
} from '../views/search/ContentSearchShared'
import ContentSearchSearchBar from './ContentSearchSearchBar.vue'
import ContentSearchSourceBar from './ContentSearchSourceBar.vue'
import ContentSearchResults from './ContentSearchResults.vue'
import ContentSearchPagination from './ContentSearchPagination.vue'
import ContentSearchJrDialog from './ContentSearchJrDialog.vue'

interface CsCatItem {
  name: string
  color: string
}

/** Lightbox instance API (subset used by content-search) */
interface LbInstance {
  _el: (suffix: string) => HTMLElement | null
  _getCatListFn?: () => Array<{ name: string; color: string }>
  _getTagCategoryNameFn?: (tag: string) => string
}

// ── Hooks ───────────────────────────────────────────────────────

const {
  query, allResults, currentPage, pageSize, hasMore, loading,
  catColors, nhentaiWarning, error, sourceTypes, selectedSites,
  totalPages, pageItems,
  search, goToPage, setPageSize, getActiveSites, setSiteTypes, setSelectedSites,
} = useSearch()

const { downloadR34Dan, downloadNhentai, downloadPlugin } = useDownload()

const {
  sources, sourceTypes: pluginSourceTypes, sourceLabels, siteLabels, fetchSources,
} = usePlugins()

// ── Card Size ──────────────────────────────────────────────────

const cardSize = ref<CardSize>('m')

/** Dummy items array for skeleton loading state, reactive to pageSize */
const skeletonItems = computed(() => Array.from({ length: pageSize.value }, (_, i) => i))

// ── Local State ─────────────────────────────────────────────────

const searchInput = ref(query.value)
const aiFilter = ref(false)
const loadedImages = ref(new Set<string>())

// ── Source Checkboxes ───────────────────────────────────────────

const allSourceIds = computed(() => {
  const staticIds = STATIC_SOURCES.map(s => s.id)
  const pluginIds = sources.value.map(s => s.id)
  return [...staticIds, ...pluginIds]
})

const sourceState = ref<Record<string, boolean>>({})
const allChecked = computed(() => allSourceIds.value.every(id => sourceState.value[id]))

function initSourceState(): void {
  const state: Record<string, boolean> = {}
  for (const s of STATIC_SOURCES) {
    state[s.id] = s.checked
  }
  for (const p of sources.value) {
    state[p.id] = false
  }
  sourceState.value = state
  syncSelectedSites()
}

function toggleSource(id: string): void {
  sourceState.value[id] = !sourceState.value[id]
  syncSelectedSites()
  const q = searchInput.value.trim()
  if (q) doSearch(q)
}

function toggleAllSources(): void {
  const newVal = !allChecked.value
  const state: Record<string, boolean> = {}
  for (const id of allSourceIds.value) {
    state[id] = newVal
  }
  sourceState.value = state
  syncSelectedSites()
  const q = searchInput.value.trim()
  if (q) doSearch(q)
}

function syncSelectedSites(): void {
  const active = allSourceIds.value.filter(id => sourceState.value[id])
  setSelectedSites(active)
}

// ── Search ──────────────────────────────────────────────────────

function doSearch(q: string): void {
  search(q, aiFilter.value)
}

function onAiFilter(v: boolean): void {
  aiFilter.value = v
  const q = searchInput.value.trim()
  if (q) doSearch(q)
}

function onCardSize(s: CardSize): void {
  cardSize.value = s
}

function onPageSizeChange(size: number): void {
  setPageSize(size)
  // Reset hasMore and refetch because pageSize change may need more results
  if (query.value.trim()) {
    hasMore.value = true
    search(query.value, aiFilter.value)
  }
}

function onImgLoad(id: string | number): void {
  loadedImages.value.add(String(id))
}

// ── Build Lightbox Items ────────────────────────────────────────

function isVideoUrl(url: string): boolean {
  if (!url) return false
  return /\.(mp4|webm|mov|avi|mkv)(\?|$)/i.test(url)
}

function buildSourceUrl(r: CsResultWithSource): string {
  const id = r.id
  switch (r._source) {
    case 'nhentai': return 'https://nhentai.net/g/' + id + '/'
    case 'dan': return 'https://danbooru.donmai.us/posts/' + id
    case 'r34': return 'https://rule34.xxx/index.php?page=post&s=view&id=' + id
    case 'eh': return 'https://e-hentai.org/g/' + id + '/' + (r.token || '') + '/'
    case 'realbooru': return 'https://realbooru.com/index.php?page=post&s=view&id=' + id
    case 'gelbooru': return 'https://gelbooru.com/index.php?page=post&s=view&id=' + id
    case 'e621': return 'https://e621.net/posts/' + id
    default: return r.url || ''
  }
}

function buildLightboxPath(r: CsResultWithSource): string {
  let path = ''
  if (r._source === 'nhentai') {
    path = r.file_url || r.thumbnail || (r.mid ? 'https://t.nhentai.net/galleries/' + r.mid + '/thumb.jpg' : '')
  } else if (r._source === 'eh') {
    path = r.thumbnail || r.preview_url || ''
  } else if (r._source === 'jr') {
    // Волна B: file_url из поиска (даже битый /pics/post/full/*.webm) — лайтбокс
    // пробует проиграть его; ошибка видео эмитит 'jr-video-error' (Lightbox.vue),
    // ContentSearch сбрасывает _galleryFetched и перезапрашивает
    // joyreactor-gallery (настоящий /pics/post/webm/ URL → manga-режим).
    // Постер видео-поста сохраняем в item._poster (resultToLightboxItem).
    path = r.file_url || r.preview_url || r.thumbnail || ''
  } else {
    path = r.file_url || r.sample_url || r.preview_url || r.thumbnail || ''
  }
  if (!path && pluginSourceTypes.value[r._source] === 'gallery') {
    path = r.url || ' '
  }
  if (pluginSourceTypes.value[r._source] === 'gallery' && path && path.startsWith('http') && !path.startsWith('/api/')) {
    path = '/api/media?path=' + encodeURIComponent(path)
  }
  return path
}

function resultToLightboxItem(r: CsResultWithSource): LightboxFile {
  const path = buildLightboxPath(r)
  const srcSite = siteLabels.value[r._source] || r._source
  const srcUrl = buildSourceUrl(r)

  const item: LightboxFile & Record<string, unknown> = {
    path,
    _source: r._source,
    name: r.title || (r._source.toUpperCase() + ' #' + r.id),
    _displayName: r.title || (r._source.toUpperCase() + ' #' + r.id),
    _sourceSite: srcSite,
    _sourceUrl: srcUrl,
    _tagsByCategory: r.tags_by_category || {},
    width: r.width || undefined,
    height: r.height || undefined,
    tags: Array.isArray(r.tags) ? r.tags.join(', ') : (r.tags || ''),
  }

  if (r._source === 'nhentai') {
    item._gid = r.id
    item._mid = r.mid
    item._numPages = r.pages || 1
    item._galleryTitle = r.title || ''
    item._pageUrls = r.page_urls || []
  } else if (pluginSourceTypes.value[r._source] === 'gallery') {
    item._gid = r.id
    item._galleryUrl = r.url || ''
    item._numPages = r.chapters_count || 1
    item._galleryTitle = r.title || ''
    item._pageUrls = r.page_urls || []
  } else if (r._source === 'eh') {
    item._gid = r.id
    item._token = r.token || ''
    item._numPages = r.pages || 1
    item._galleryTitle = r.title || ''
  } else if (r._source === 'jr') {
    item._gid = r.id
    item._numPages = r.file_count || 1
    item._galleryTitle = r.title || ''
    // Волна B: постер видео-поста (file_url битый — постер показываем в
    // default-режиме до фолбэка joyreactor-gallery). Фото/гифы без _poster.
    if (isVideoUrl(r.file_url || '')) {
      item._poster = r.preview_url || r.thumbnail || ''
    }
  }

  if (r.author) item._author = r.author
  if (r.avatar_url) item._avatarUrl = r.avatar_url
  if (r.created_at) item._createdAt = r.created_at

  return item
}

// ── Build Tag Category Maps ─────────────────────────────────────

function buildCategoryMaps(): { catList: CsCatItem[]; tagToCat: Record<string, string> } {
  const tagToCat: Record<string, string> = {}
  const catNames: Record<string, boolean> = {}
  for (const r of allResults.value) {
    const tbc = r.tags_by_category || {}
    for (const cat in tbc) {
      catNames[cat] = true
      tbc[cat].forEach((t: string) => { tagToCat[t] = cat })
    }
  }
  const mergedColors: Record<string, string> = {}
  for (const c in catColors.value) mergedColors[c] = catColors.value[c]
  const catList = Object.keys(catNames).map(n => ({
    name: n,
    color: mergedColors[n] || FALLBACK_CAT_COLORS[n] || '#888',
  }))
  return { catList, tagToCat }
}

// ── Lightbox Integration ────────────────────────────────────────

function showLightbox(index: number): void {
  const { catList, tagToCat } = buildCategoryMaps()
  const items = allResults.value.map(r => resultToLightboxItem(r))
  const csPageStart = (currentPage.value - 1) * pageSize.value

  const lbIndex = csPageStart + index

  // D1 фронт-гейт: user без права download → onDownload отсутствует,
  // лайтбокс не рисует кнопку «Скачать» (LightboxPanel v-if="onDownload").
  // JR-диалог тоже недостижим: downloadJoyreactor вызывается только из onDownload.
  const canDownload = canDownloadContentSearch()

  const lbOpts: NonNullable<Parameters<typeof window.Lb.open>[2]> = {
    prefix: 'cs',
    tagPanel: true,
    readonly: true,
    ...(canDownload
      ? {
          onDownload: (file) => {
            const f = file as unknown as CsLightboxItem
            if (f._source === 'r34' || f._source === 'dan') {
              downloadR34Dan(f)
            } else if (f._source === 'nhentai') {
              downloadNhentai(f)
            } else if (f._source === 'jr') {
              downloadJoyreactor(f)
            } else {
              downloadPlugin(f)
            }
          },
          downloadLabelFn: (file) => {
            const f = file as unknown as CsLightboxItem
            const site = f._sourceSite || 'unknown'
            return '\u2B07 Download from ' + site
          },
        }
      : {}),
    onOpenSource: (file) => {
      const f = file as unknown as CsLightboxItem
      return f._sourceUrl || null
    },
    getCatListFn: () => catList,
    getTagCategoryNameFn: (tag: string) => tagToCat[tag] || '',
  }

  window.Lb?.open(lbIndex, items, lbOpts)
}

// ── NHentai Gallery Fetch ───────────────────────────────────────

function fetchNhentaiGallery(file: CsLightboxItem): void {
  fetch('/api/content-mgmt/search/nhentai-gallery?gid=' + file._gid)
    .then(r => r.json())
    .then(meta => {
      if (!meta || meta.error) return
      file._galleryTitle = meta.title || file._galleryTitle
      file._displayName = meta.title || file._displayName
      if (meta.page_urls && meta.page_urls.length) {
        file._pageUrls = meta.page_urls
        // Page sizes for aspect pre-size (T5): meta.pages carry width/height,
        // meta.page_sizes carries {w,h} — prefer the width/height shape.
        const sizeSrc: Array<{ width?: number; height?: number; w?: number; h?: number }> =
          (meta.pages && meta.pages.length) ? meta.pages : (meta.page_sizes || [])
        file._pageSizes = sizeSrc.map(s => ({ width: s.width ?? s.w, height: s.height ?? s.h }))
        file._numPages = meta.num_pages || meta.page_urls.length
        const tbc: Record<string, string[]> = {}
        if (meta.tag_artist && meta.tag_artist.length) tbc.artist = meta.tag_artist
        if (meta.tag_character && meta.tag_character.length) tbc.character = meta.tag_character
        if (meta.tag_copyright && meta.tag_copyright.length) tbc.copyright = meta.tag_copyright
        if (meta.tag_general && meta.tag_general.length) tbc.general = meta.tag_general
        if (meta.tag_language && meta.tag_language.length) tbc.language = meta.tag_language
        if (meta.tag_category && meta.tag_category.length) tbc.category = meta.tag_category
        file._tagsByCategory = tbc
        if (meta.tags && meta.tags.length) {
          file.tags = meta.tags.map((t: string | { name: string }) => typeof t === 'string' ? t : t.name).join(', ')
        }
      }
    })
    .catch(() => { /* noop */ })
}

// ── Plugin Gallery Fetch ────────────────────────────────────────

function fetchPluginGallery(file: CsLightboxItem): void {
  fetch('/api/content-mgmt/search/plugin-gallery?site=' + encodeURIComponent(file._source) + '&url=' + encodeURIComponent(file._galleryUrl || ''))
    .then(r => r.json())
    .then(meta => {
      if (!meta || meta.error) return
      file._galleryTitle = meta.title || file._galleryTitle
      file._displayName = meta.title || file._displayName
      if (meta.page_urls && meta.page_urls.length) {
        file._pageUrls = meta.page_urls
        file._pageTypes = meta.page_types || []
        file._pagePosters = meta.page_posters || []
        file._numPages = meta.num_pages || meta.page_urls.length
        if (meta.tags && meta.tags.length) {
          file.tags = meta.tags.map((t: string | { name: string }) => typeof t === 'string' ? t : t.name).join(', ')
        }
      }
      file._galleryType = meta.gallery_type || 'manga'
    })
    .catch(() => { /* noop */ })
}

// ── JoyReactor Gallery Fetch ────────────────────────────────────

interface JoyreactorPage {
  image_url: string
  type: string
  preview_url: string
  width?: number
  height?: number
}

interface JoyreactorTag {
  name: string
}

function fetchJoyreactorGallery(file: CsLightboxItem): void {
  fetch('/api/content-mgmt/search/joyreactor-gallery?id=' + file._gid)
    .then(r => r.json())
    .then(meta => {
      if (!meta || meta.error) return
      file._galleryTitle = meta.title || file._galleryTitle
      file._displayName = meta.title || file._displayName
      if (meta.pages && meta.pages.length) {
        const pages = meta.pages as JoyreactorPage[]
        file._pageUrls = pages.map(p => p.image_url)
        file._pageTypes = pages.map(p => p.type)
        file._pagePosters = pages.map(p => p.preview_url)
        file._pageSizes = pages.map(p => ({ width: p.width, height: p.height }))
        file._numPages = meta.total_pages || meta.pages.length
        if (meta.tags && meta.tags.length) {
          const tagItems = meta.tags as Array<string | JoyreactorTag>
          file.tags = tagItems.map(t => typeof t === 'string' ? t : t.name).join(', ')
        }
      }
    })
    .catch(() => { /* noop */ })
}

// ── Watch for async page fetch on file change ──────────────────

const lbCurrentFile = computed(() => {
  const st = window.__lbState
  if (!st) return null
  return st.data?.[st.currentIndex] ?? null
})

watch(lbCurrentFile, (file: LightboxFile | null) => {
  if (!file) return

  // Render metadata panel for every file change
  const lbInstance: LbInstance = { _el: (s: string) => document.getElementById('cs' + s) }
  renderMetadata(lbInstance, file as unknown as CsLightboxItem)

  const csFile = file as unknown as CsLightboxItem

  // NHentai — async fetch pages if not yet loaded
  if (csFile._gid && csFile._mid && (!csFile._pageUrls || csFile._pageUrls.length === 0)) {
    if (csFile._galleryFetched) return
    csFile._galleryFetched = true
    fetchNhentaiGallery(csFile)
    return
  }
  // Plugin gallery — async fetch pages
  if (pluginSourceTypes.value[csFile._source] === 'gallery' && csFile._gid && csFile._galleryUrl) {
    if (!csFile._pageUrls || csFile._pageUrls.length === 0) {
      if (csFile._galleryFetched) return
      csFile._galleryFetched = true
      fetchPluginGallery(csFile)
      return
    }
  }
  // JoyReactor — async fetch pages
  if (csFile._source === 'jr' && csFile._gid) {
    if (!csFile._pageUrls || csFile._pageUrls.length === 0) {
      if (csFile._galleryFetched) return
      csFile._galleryFetched = true
      fetchJoyreactorGallery(csFile)
      return
    }
  }
})

// ── Wave B: JR video error fallback ─────────────────────────────
// Lightbox эмитит 'jr-video-error' (bubbles) при ошибке битого file_url
// видео-поста → сбрасываем _galleryFetched и перезапрашиваем
// joyreactor-gallery (настоящие /pics/post/webm/ URL → manga-режим).
function onJrVideoError(e: Event): void {
  const detail = (e as CustomEvent).detail as { gid?: string | number; file?: CsLightboxItem } | undefined
  if (!detail) return
  let csFile = detail.file
  if (!csFile) {
    const st = window.__lbState
    csFile = (st?.data ?? []).find((f) => f._source === 'jr' && f._gid === detail.gid) as unknown as CsLightboxItem | undefined
  }
  if (!csFile || csFile._source !== 'jr') return
  csFile._galleryFetched = false
  fetchJoyreactorGallery(csFile)
}

// ── JoyReactor Download (Wave F) ───────────────────────────────
// 1-2 файла → сразу mode='files' (без папки). 3+ файлов → модальный
// диалог «по одному» / «set» (папка + metadata.json). Прогресс через
// notify() + pollTask() (готовый паттерн useDownload.ts).

interface JrDialogState {
  file: CsLightboxItem
  fileCount: number
}

const jrDialog = ref<JrDialogState | null>(null)

function jrFileCount(file: CsLightboxItem): number {
  return file._numPages ?? file._pageUrls?.length ?? 1
}

function downloadJoyreactor(file: CsLightboxItem): void {
  const id = file._gid
  if (!id) return
  const fileCount = jrFileCount(file)
  if (fileCount <= 2) {
    startJrDownload(file, 'files')
    return
  }
  jrDialog.value = { file, fileCount }
}

function closeJrDialog(): void {
  jrDialog.value = null
}

function confirmJrDownload(mode: JrDownloadMode): void {
  const pending = jrDialog.value
  if (!pending) return
  jrDialog.value = null
  startJrDownload(pending.file, mode)
}

function startJrDownload(file: CsLightboxItem, mode: JrDownloadMode): void {
  const id = file._gid
  if (!id) return
  const title = file._galleryTitle || file._displayName || ''
  const tags = file.tags || ''
  fetch('/api/content-mgmt/search/download-joyreactor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, title, tags, mode }),
  })
    .then(r => r.json())
    .then((data: { error?: string; task_id?: string }) => {
      if (data.error) {
        notify(data.error, 'error')
        return
      }
      if (data.task_id) {
        notify('Download started', 'info')
        pollTask(data.task_id, (err, result) => {
          if (err) {
            notify(err, 'error')
            return
          }
          notify(`Download completed: ${result?.count || 0} files`, 'success')
        })
      }
    })
    .catch(() => {
      notify('Download failed', 'error')
    })
}

/** Уведомления через window.Shared.notify (копия паттерна useDownload.ts) */
function notify(msg: string, type: 'info' | 'success' | 'error' | 'warn' = 'info'): void {
  try {
    window.Shared?.notify?.(msg, type)
  } catch {
    console.log(`[${type}] ${msg}`)
  }
}

/** Поллинг статуса таска каждые 2s до завершения/ошибки (копия паттерна useDownload.ts) */
function pollTask(
  taskId: string,
  onDone: (err: string | null, result?: { count: number; comics_id?: number }) => void,
): void {
  const iv = setInterval(async () => {
    try {
      const res = await fetch(`/api/content-mgmt/search/task/${taskId}`)
      if (!res.ok) return
      const status: CsTaskStatus = await res.json()

      if (status.status === 'completed') {
        clearInterval(iv)
        onDone(null, status.result)
      } else if (status.status === 'failed') {
        clearInterval(iv)
        onDone(status.message || 'Download failed')
      } else if (status.status === 'running' && status.total && status.total > 0) {
        notify(`Download: ${status.progress || 0}/${status.total}`, 'info')
      }
    } catch {
      // Keep polling on network errors
    }
  }, 2000)
}

// ── Single Page Render (Gallery Plugin) ─────────────────────────

function renderSinglePage(file: CsLightboxItem, mediaEl: HTMLElement): void {
  const url = file._pageUrls![0]
  const type = file._pageTypes?.[0]
  if (type === 'video') {
    const videoEl = document.createElement('video')
    videoEl.src = url
    videoEl.poster = file._pagePosters?.[0] || ''
    videoEl.controls = true
    videoEl.autoplay = true
    videoEl.preload = 'auto'
    videoEl.style.cssText = 'min-width:0;max-width:100%;height:100%;object-fit:contain;border-radius:2px'
    videoEl.onerror = () => {
      videoEl.style.display = 'none'
      const fb = document.createElement('div')
      fb.textContent = '\u26A0 Failed to load video'
      fb.style.cssText = 'display:flex;align-items:center;justify-content:center;height:100%;color:#888;font-size:14px'
      mediaEl.appendChild(fb)
    }
    mediaEl.innerHTML = ''
    mediaEl.appendChild(videoEl)
  } else {
    const imgEl = document.createElement('img')
    imgEl.src = url
    imgEl.style.cssText = 'min-width:0;max-width:100%;height:100%;object-fit:contain;border-radius:2px'
    imgEl.loading = 'lazy'
    mediaEl.innerHTML = ''
    mediaEl.appendChild(imgEl)
  }
}

// ── Update NH Categories in Lightbox ────────────────────────────

function updateNhCategories(lb: LbInstance, tbc: Record<string, string[]>): void {
  if (!lb._getCatListFn) return
  const curCatList = lb._getCatListFn()
  const existingNames: Record<string, boolean> = {}
  curCatList.forEach((c: CsCatItem) => { existingNames[c.name] = true })

  let hasNew = false
  for (const cat in tbc) {
    if (!existingNames[cat]) { existingNames[cat] = true; hasNew = true }
  }
  if (!hasNew) return

  const mergedColors: Record<string, string> = {}
  for (const c in catColors.value) mergedColors[c] = catColors.value[c]
  const updatedCatList = Object.keys(existingNames).map(n => ({
    name: n,
    color: mergedColors[n] || FALLBACK_CAT_COLORS[n] || '#888',
  }))
  lb._getCatListFn = () => updatedCatList

  const mergedTagToCat: Record<string, string> = {}
  for (const r of allResults.value) {
    const rbc = r.tags_by_category || {}
    for (const rc in rbc) rbc[rc].forEach((t: string) => { mergedTagToCat[t] = rc })
  }
  for (const cat in tbc) tbc[cat].forEach((t: string) => { mergedTagToCat[t] = cat })
  lb._getTagCategoryNameFn = (tag: string) => mergedTagToCat[tag] || ''
}

// ── Render Metadata ─────────────────────────────────────────────

function renderMetadata(lb: LbInstance, file: CsLightboxItem): void {
  setTimeout(() => {
    const panel = lb._el('Panel')
    const header = panel && panel.querySelector('.lb-header')
    if (!header) return

    const existing = header.querySelector('.lb-meta-card')
    if (existing) existing.remove()

    const author = file._author
    const avatarUrl = file._avatarUrl
    const date = file._createdAt
    if (!author && !date) return

    const div = document.createElement('div')
    div.className = 'lb-meta-card'
    if (avatarUrl) {
      const img = document.createElement('img')
      img.className = 'lb-meta-avatar'
      img.src = avatarUrl
      img.alt = ''
      img.loading = 'lazy'
      div.appendChild(img)
    }
    if (author) {
      const authorDiv = document.createElement('div')
      const authorEl = document.createElement('div')
      authorEl.className = 'lb-meta-author'
      authorEl.textContent = author
      authorDiv.appendChild(authorEl)
      if (date) {
        const d = new Date(date)
        const dateEl = document.createElement('div')
        dateEl.className = 'lb-meta-date'
        dateEl.textContent = !isNaN(d.getTime())
          ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
          : date
        authorDiv.appendChild(dateEl)
      }
      div.appendChild(authorDiv)
    } else if (date) {
      const d2 = new Date(date)
      const dateEl = document.createElement('div')
      dateEl.className = 'lb-meta-date'
      dateEl.textContent = !isNaN(d2.getTime())
        ? d2.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
        : date
      div.appendChild(dateEl)
    }

    const title = header.querySelector('h3')
    if (title) {
      title.insertAdjacentElement('afterend', div)
    } else {
      header.appendChild(div)
    }
  }, 0)
}

// ── Pagination Computed ─────────────────────────────────────────

const showPagination = computed(() => allResults.value.length > 0)

// ── Source Bar Label for Static Sources ─────────────────────────

function getSourceLabelForId(id: string): string {
  const staticSource = STATIC_SOURCES.find(s => s.id === id)
  if (staticSource) return staticSource.label
  return sourceLabels.value[id] || id
}

// ── Init: Read URL params + fetch plugin sources ────────────────

onMounted(async () => {
  await fetchSources()
  initSourceState()

  const params = new URLSearchParams(window.location.search)
  const siteParam = params.get('site')
  const qParam = params.get('q')

  if (siteParam) {
    const state: Record<string, boolean> = {}
    for (const id of allSourceIds.value) state[id] = false
    if (siteParam === 'all') {
      for (const id of allSourceIds.value) state[id] = true
    } else if (siteParam === 'r34,dan') {
      state.r34 = true
      state.dan = true
    } else if (allSourceIds.value.includes(siteParam)) {
      state[siteParam] = true
    }
    sourceState.value = state
    syncSelectedSites()
  }

  if (qParam) {
    searchInput.value = qParam
    doSearch(qParam)
  }
})

onMounted(() => {
  document.addEventListener('jr-video-error', onJrVideoError)
})

onUnmounted(() => {
  document.removeEventListener('jr-video-error', onJrVideoError)
})

// Re-init source state when plugin sources change
watch(sources, () => {
  initSourceState()
})

// Reset loaded images set when page items change
watch(pageItems, () => {
  loadedImages.value = new Set()
})

// MasonryWall has :key="pageSize" to force full re-render on page size change
</script>

<template>
  <div class="cs-container">
    <!-- NHentai Warning -->
    <div v-if="nhentaiWarning" class="cs-nh-warning">
      <PhWarning :size="16" weight="fill" />
      <span>Searching NHentai may be slow. Results are fetched page by page.</span>
    </div>

    <!-- Error -->
    <div v-if="error" class="cs-error">
      <span class="text-red-400">Error: {{ error }}</span>
    </div>

    <!-- SearchBar -->
    <ContentSearchSearchBar
      v-model:search-input="searchInput"
      @search="doSearch"
    />

    <!-- SourceBar -->
    <ContentSearchSourceBar
      :static-sources="STATIC_SOURCES"
      :plugin-sources="sources"
      :source-state="sourceState"
      :all-checked="allChecked"
      :ai-filter="aiFilter"
      :card-size="cardSize"
      :page-size="pageSize"
      @toggle-all="toggleAllSources"
      @toggle-source="toggleSource"
      @ai-filter="onAiFilter"
      @card-size="onCardSize"
      @page-size="onPageSizeChange"
    />

    <!-- Loading -->
    <div v-if="loading" class="cs-loading">
      <span class="fetch-spinner"></span>
      <span>Loading...</span>
    </div>

    <!-- Pagination Top -->
    <ContentSearchPagination
      position="top"
      :show="showPagination"
      :current-page="currentPage"
      :total-pages="totalPages"
      @page="goToPage"
    />

    <!-- Empty state -->
    <div v-if="!loading && allResults.length === 0 && query" class="cs-empty">
      No results found for "{{ query }}"
    </div>

    <!-- Results (skeleton while loading, cards otherwise) -->
    <ContentSearchResults
      :loading="loading"
      :skeleton-items="skeletonItems"
      :column-width="CARD_WIDTHS[cardSize]"
      :gap="10"
      :row-major="true"
      :page-items="pageItems"
      :page-size="pageSize"
      :cat-colors="catColors"
      :source-labels="sourceLabels"
      :plugin-source-types="pluginSourceTypes"
      :loaded-images="loadedImages"
      @select-card="showLightbox"
      @img-load="onImgLoad"
    />

    <!-- Pagination Bottom -->
    <ContentSearchPagination
      position="bottom"
      :show="showPagination"
      :current-page="currentPage"
      :total-pages="totalPages"
      @page="goToPage"
    />

    <!-- JR Download Mode Dialog (Wave F): 3+ файлов → «по одному» / «set» -->
    <ContentSearchJrDialog
      v-if="jrDialog"
      :file="jrDialog.file"
      :file-count="jrDialog.fileCount"
      @close="closeJrDialog"
      @confirm="confirmJrDownload"
    />
  </div>
</template>

<style scoped>
/* ── Container ── */
.cs-container {
  max-width: 1200px;
  margin: 0 auto;
  padding: 16px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

/* ── NHentai Warning ── */
.cs-nh-warning {
  background: #f59e0b;
  color: #fff;
  padding: 8px 14px;
  border-radius: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  display: flex;
  align-items: center;
  gap: 8px;
}

/* ── Error ── */
.cs-error {
  padding: 8px 14px;
  border-radius: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  background: rgba(239, 68, 68, 0.1);
}

/* ── Loading ── */
.cs-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px;
  color: var(--text2, #aaa);
  font-size: 14px;
}

/* ── Empty ── */
.cs-empty {
  width: 100%;
  text-align: center;
  padding: 40px 16px;
  color: var(--text2, #888);
  font-size: 14px;
}

/* ── Ultrawide (21:9) ── */
@media (min-width: 1400px) {
  .cs-container {
    max-width: 1400px;
  }
}

@media (min-width: 1800px) {
  .cs-container {
    max-width: 1700px;
  }
}

@media (min-width: 2400px) {
  .cs-container {
    max-width: 2200px;
  }
}
</style>
