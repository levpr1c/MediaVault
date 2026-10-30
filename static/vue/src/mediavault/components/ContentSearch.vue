<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useSearch, type CsResultWithSource, type CsLightboxItem, type CsTaskStatus } from '../hooks/useSearch'
import { useDownload, downloadSummary } from '../hooks/useDownload'
import { usePlugins } from '../hooks/usePlugins'
import { canServerDownload, deviceDownloadEnabled, readShellAuth, useDownloadGates } from '../utils/shellAuth'
import type { LightboxFile } from '../../components/Lightbox.vue'
import { PhWarning } from '@phosphor-icons/vue'
import { useNotify, NotifyHost } from '../../shared/notify'

import {
  STATIC_SOURCES,
  CARD_WIDTHS,
  type CardSize,
  type JrDownloadMode,
} from '../views/search/ContentSearchShared'
import { FALLBACK_CAT_COLORS } from '../../shared/color'
import { proxiedCdnUrl } from '../../shared/cdnProxy'
import ContentSearchSearchBar from './ContentSearchSearchBar.vue'
import ContentSearchSourceBar from './ContentSearchSourceBar.vue'
import ContentSearchResults from './ContentSearchResults.vue'
import ContentSearchPagination from './ContentSearchPagination.vue'
import ContentSearchJrDialog from './ContentSearchJrDialog.vue'

const { notify } = useNotify()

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
  query, allResults, currentPage, pageSize, loading,
  catColors, nhentaiWarning, error,
  totalPages, pageItems,
  search, goToPage, setPageSize, setSelectedSites,
} = useSearch()

const { downloadR34Dan, downloadNhentai, downloadPlugin } = useDownload()

const {
  sources, sourceTypes: pluginSourceTypes, sourceLabels, siteLabels, fetchSources,
} = usePlugins()

// ── Card Size ──────────────────────────────────────────────────

const cardSize = ref<CardSize>('m')

// ── Local State ─────────────────────────────────────────────────

const searchInput = ref(query.value)
const aiFilter = ref(false)
const loadedImages = ref(new Set<string>())

// ── Page-transition animation state ─────────────────────────────
// Keep painting the previous page while the next one loads, so the grid
// never collapses to empty and the leave→enter animation has something
// to act on.
const shownItems = ref<CsResultWithSource[]>([])
const shownPage = ref(1)
const leaving = ref(false)
const entering = ref(false)
const blurring = ref(false)
const animVariant = ref<'left' | 'right'>(Math.random() < 0.5 ? 'left' : 'right')
let transitionStart = 0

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
  // Page size only changes how the SAME cached API blocks are sliced, so this
  // is instant and costs no request unless the new page reaches past what we
  // have. The hypothetical page count follows the server total, which is why
  // 30 → 90 no longer collapses it.
  setPageSize(size)
  if (query.value.trim()) void goToPage(currentPage.value)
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
  return proxiedCdnUrl(path)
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

// ── W5-7 download matrix (search row + lightbox item) ─────────────
// Role: #app dataset (sole source, shellAuth idiom). Preset + serverRoles:
// one cached GET /api/settings (defaults = preset ON all, server
// moderator/admin/god). Backend stays the real gate for server-fetch;
// /api/media stays require_auth (D1: device anchor is UX-only gating).
const shell = readShellAuth()
const gates = useDownloadGates()

/** Server-fetch one item (the former onDownload switch, now reusable). */
function serverDownloadItem(item: LightboxFile): void {
  const f = item as unknown as CsLightboxItem
  if (f._source === 'r34' || f._source === 'dan') {
    downloadR34Dan(f)
  } else if (f._source === 'nhentai') {
    downloadNhentai(f)
  } else if (f._source === 'jr') {
    downloadJoyreactor(f)
  } else {
    downloadPlugin(f)
  }
}

/** Device download one item: direct anchor to the file URL (no backend fetch). */
function deviceDownloadItem(item: LightboxFile): void {
  const url = item.path
  if (!url) return
  // Guard against relative/empty URLs that would trigger
  // "Request URL is missing an http/https protocol".
  const href = /^https?:\/\//i.test(url) || url.startsWith('/') ? url : '/' + url
  const a = document.createElement('a')
  a.href = href
  a.download = (item.name || 'download').split('/').pop() || 'download'
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

// ── Lightbox Integration ────────────────────────────────────────

function showLightbox(index: number): void {
  const { catList, tagToCat } = buildCategoryMaps()
  // Only the current page is downloaded, so the lightbox navigates within it.
  // (Previously this indexed into the flat allResults array, which no longer
  // corresponds to a page — pages are now fetched sparsely.)
  const items = (shownItems.value.length ? shownItems.value : pageItems.value).map(r => resultToLightboxItem(r))
  const lbIndex = Math.max(0, Math.min(index, items.length - 1))

  // W5-7: permitted roles get the server onDownload; everyone else gets a
  // device onDownload (direct anchor) iff the preset shows it. LightboxPanel
  // renders from onDownload presence alone — no lightbox changes (D-G2-LEAVE).
  const serverAllowed = canServerDownload(shell.role, shell.permissions, gates.value.serverRoles)
  const deviceAllowed = deviceDownloadEnabled(shell.role, gates.value.devicePreset)

  const lbOpts: NonNullable<Parameters<typeof window.Lb.open>[2]> = {
    prefix: 'cs',
    tagPanel: true,
    readonly: true,
    ...(serverAllowed
      ? {
          onDownload: (file) => {
            serverDownloadItem(file)
          },
          downloadLabelFn: (file) => {
            const f = file as unknown as CsLightboxItem
            const site = f._sourceSite || 'unknown'
            return 'Download from ' + site
          },
        }
      : deviceAllowed
        ? {
            onDownload: (file) => {
              deviceDownloadItem(file)
            },
            downloadLabelFn: () => 'Download to this device',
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

// ── Gallery tag preserve (plugin/JR meta carries flat tags only) ─────────
// The search payload already grouped this file (resultToLightboxItem); a
// gallery fetch that overwrites file.tags must not drop the grouping.
// Known tags keep their category, new tags land in `uncategorized` (the
// panel renders that bucket flat) — mirroring the NH path's rebuild.

function preserveTagsByCategory(file: CsLightboxItem, tags: Array<string | { name: string }>): void {
  const known: Record<string, string> = {}
  const old = file._tagsByCategory || {}
  for (const cat of Object.keys(old)) {
    for (const t of old[cat] || []) known[t] = cat
  }
  const names = tags.map((t) => typeof t === 'string' ? t : t.name)
  file.tags = names.join(', ')
  const tbc: Record<string, string[]> = {}
  for (const t of names) {
    const cat = known[t] ?? 'uncategorized'
    const list = tbc[cat]
    if (list) list.push(t)
    else tbc[cat] = [t]
  }
  file._tagsByCategory = tbc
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
          preserveTagsByCategory(file, meta.tags as Array<string | { name: string }>)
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
          preserveTagsByCategory(file, tagItems)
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
          const n = result?.count || 0
          notify(downloadSummary(file, n), 'success')
        })
      }
    })
    .catch(() => {
      notify('Download failed', 'error')
    })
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

const showPagination = computed(() => totalPages.value > 1 || pageItems.value.length > 0)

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

// NOTE: We DO NOT reset loadedImages on page change anymore.
// This was causing skeleton to flash for images that were already loaded.
// The loadedImages Set now persists across pagination to preserve loaded state.
// watch(pageItems, () => {
//   loadedImages.value = new Set()
// })

// ── Page-transition orchestration ──────────────────────────────
// 1) page change → leaving=true, keep shownItems (old page) painted.
watch(currentPage, (n, o) => {
  if (n === o) return
  leaving.value = true
  blurring.value = false
  entering.value = false
  transitionStart = (typeof performance !== 'undefined' ? performance.now() : Date.now())
  // Reset loaded state so the incoming page's photos fade in (enter anim)
  // instead of popping in instantly from the cache.
  loadedImages.value = new Set()
})

// 2) new page data arrives → hold old items for the leave animation,
//    then swap to the new items and clear `leaving`.
watch(pageItems, (next) => {
  if (!next || next.length === 0) return
  if (leaving.value) {
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - transitionStart
    // Phase 1 — shrink wave (350ms). Wait it fully so no card is still
    // mid-shrink when we blur + swap.
    const wait = Math.max(0, 300 - elapsed)
    window.setTimeout(() => {
      // Phase 1b — blur up to peak for the old cards.
      blurring.value = true
      window.setTimeout(() => {
        // Phase 2 — swap at peak blur.
        shownItems.value = [...next]
        shownPage.value = currentPage.value
        leaving.value = false
        blurring.value = false
        // Phase 3 — grow + unblur on the incoming cards.
        entering.value = true
        window.setTimeout(() => { entering.value = false }, 500)
      }, 160)
    }, wait)
  } else {
    shownItems.value = [...next]
    shownPage.value = currentPage.value
  }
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

    <!-- Pagination Top -->
    <ContentSearchPagination
      position="top"
      :show="showPagination"
      :current-page="currentPage"
      :total-pages="totalPages"
      @page="goToPage"
    />

    <!-- Empty state -->
    <div v-if="!loading && pageItems.length === 0 && query" class="cs-empty">
      No results found for "{{ query }}"
    </div>

    <!-- Results (each card manages its own skeleton; navigation is paginated) -->
    <ContentSearchResults
      :loading="loading"
      :column-width="CARD_WIDTHS[cardSize]"
      :gap="10"
      :row-major="true"
      :page-items="shownItems"
      :page-size="pageSize"
      :current-page="shownPage"
      :leaving="leaving"
      :entering="entering"
      :blurring="blurring"
      :anim-variant="animVariant"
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
    <NotifyHost />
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
