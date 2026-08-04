<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useSearch, type CsResultWithSource, type CsLightboxItem, type CsTaskStatus } from '../hooks/useSearch'
import { useMasonry } from '../composables/useMasonry'

interface CsCatItem {
  name: string
  color: string
}
import { useDownload } from '../hooks/useDownload'
import { usePlugins } from '../hooks/usePlugins'
import type { LightboxFile } from './Lightbox.vue'

/** Lightbox instance API (subset used by content-search) */
interface LbInstance {
  _el: (suffix: string) => HTMLElement | null
  _getCatListFn?: () => Array<{ name: string; color: string }>
  _getTagCategoryNameFn?: (tag: string) => string
}
import {
  PhMagnifyingGlass,
  PhCaretLeft,
  PhCaretRight,
  PhWarning,
  PhGlobe,
  PhImage,
  PhBookOpen,
  PhLightning,
  PhCamera,
  PhPaintBrush,
  PhPawPrint,
  PhChecks,
  PhPuzzlePiece,
} from '@phosphor-icons/vue'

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
type CardSize = 's' | 'm' | 'l'
const cardSize = ref<CardSize>('m')
const CARD_WIDTHS: Record<CardSize, number> = { s: 140, m: 180, l: 280 }

// ── Masonry Grid ───────────────────────────────────────────────

const masonryColumnWidth = computed(() => CARD_WIDTHS[cardSize.value])

const { MasonryWall, masonryColumnWidth: resolvedColumnWidth, gap: masonryGap, rowMajor } = useMasonry({
  columnWidth: masonryColumnWidth,
  rowMajor: true,
  gap: 10,
})

/** Dummy items array for skeleton loading state, reactive to pageSize */
const skeletonItems = computed(() => Array.from({ length: pageSize.value }, (_, i) => i))

// ── Static Source Definitions ───────────────────────────────────

const STATIC_SOURCES = [
  { id: 'r34', label: 'Rule34', checked: true, icon: PhGlobe },
  { id: 'dan', label: 'Danbooru', checked: true, icon: PhImage },
  { id: 'nhentai', label: 'NHentai', checked: false, icon: PhBookOpen },
  { id: 'eh', label: 'E-Hentai', checked: false, icon: PhLightning },
  { id: 'realbooru', label: 'Realbooru', checked: false, icon: PhCamera },
  { id: 'gelbooru', label: 'Gelbooru', checked: false, icon: PhPaintBrush },
  { id: 'e621', label: 'E621', checked: false, icon: PhPawPrint },
  { id: 'jr', label: 'JoyReactor', checked: false, icon: PhGlobe },
]

const FALLBACK_CAT_COLORS: Record<string, string> = {
  artist: '#ff4444',
  character: '#44cc44',
  copyright: '#4488ff',
  general: '#cccccc',
  meta: '#999999',
  language: '#aa66cc',
  category: '#ffaa00',
  uncategorized: '#666666',
}

function getSourceIcon(id: string): typeof PhGlobe {
  const found = STATIC_SOURCES.find(s => s.id === id)
  return found?.icon ?? PhPuzzlePiece
}

const PAGE_SIZES = [30, 60, 90]

// ── Local State ─────────────────────────────────────────────────

const searchInput = ref(query.value)
const autocompleteItems = ref<string[]>([])
const showAutocomplete = ref(false)
const acIndex = ref(-1)
const aiFilter = ref(false)
const loadedImages = ref(new Set<string>())

let autocompleteTimer: ReturnType<typeof setTimeout> | null = null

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

// ── Autocomplete ────────────────────────────────────────────────

async function fetchAutocomplete(q: string): Promise<void> {
  try {
    const res = await fetch('/api/tags/autocomplete?q=' + encodeURIComponent(q))
    if (!res.ok) { hideAutocomplete(); return }
    const tags: string[] = await res.json()
    if (!tags || !tags.length) { hideAutocomplete(); return }
    autocompleteItems.value = tags
    showAutocomplete.value = true
  } catch {
    hideAutocomplete()
  }
}

function hideAutocomplete(): void {
  acIndex.value = -1
  showAutocomplete.value = false
  autocompleteItems.value = []
}

function onSearchInput(e: Event): void {
  const val = (e.target as HTMLInputElement).value
  searchInput.value = val
  acIndex.value = -1
  if (autocompleteTimer) clearTimeout(autocompleteTimer)
  if (val.trim().length < 2) { hideAutocomplete(); return }
  autocompleteTimer = setTimeout(() => { fetchAutocomplete(val.trim()) }, 150)
}

function onSearchFocus(): void {
  const q = searchInput.value.trim()
  if (q.length >= 2) fetchAutocomplete(q)
}

function onSearchBlur(): void {
  setTimeout(hideAutocomplete, 200)
}

function onSearchKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
    if (acIndex.value >= 0 && autocompleteItems.value[acIndex.value]) {
      selectAutocomplete(autocompleteItems.value[acIndex.value])
      return
    }
    hideAutocomplete()
    const q = searchInput.value.trim()
    if (q) doSearch(q)
    return
  }
  if (e.key === 'Escape') {
    hideAutocomplete()
    return
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const len = autocompleteItems.value.length
    if (!len) return
    if (e.key === 'ArrowDown') {
      acIndex.value = (acIndex.value + 1) % len
    } else {
      acIndex.value = acIndex.value <= 0 ? len - 1 : acIndex.value - 1
    }
  }
}

function selectAutocomplete(tag: string): void {
  searchInput.value = tag
  hideAutocomplete()
  doSearch(tag)
}

function onSearchButtonClick(): void {
  hideAutocomplete()
  const q = searchInput.value.trim()
  if (q) doSearch(q)
}

// ── Search ──────────────────────────────────────────────────────

function doSearch(q: string): void {
  search(q, aiFilter.value)
}

function onAiFilterChange(): void {
  const q = searchInput.value.trim()
  if (q) doSearch(q)
}

function onPageSizeChange(size: number): void {
  setPageSize(size)
  // Reset hasMore and refetch because pageSize change may need more results
  if (query.value.trim()) {
    hasMore.value = true
    search(query.value, aiFilter.value)
  }
}

// ── Card Helpers ────────────────────────────────────────────────

function getPreviewUrl(r: CsResultWithSource): string {
  if (r._source === 'nhentai') {
    return r.file_url || r.thumbnail || (r.mid ? 'https://t.nhentai.net/galleries/' + r.mid + '/thumb.jpg' : '')
  }
  if (r._source === 'eh') {
    return r.thumbnail || r.preview_url || ''
  }
  if ((pluginSourceTypes.value[r._source] === 'gallery') && r.file_previews && r.file_previews.length > 0) {
    return r.file_previews[0].preview_url || r.file_previews[0].url || ''
  }
  // For video posts, use preview_url/thumbnail (not the video file_url)
  if (isVideoUrl(r.file_url || '')) {
    return r.preview_url || r.thumbnail || r.sample_url || ''
  }
  // For image posts: preview_url → sample_url → thumbnail → file_url
  return r.preview_url || r.sample_url || r.thumbnail || r.file_url || ''
}

function getTruncatedTags(r: CsResultWithSource): string {
  const tagsStr = Array.isArray(r.tags) ? r.tags.join(', ') : (r.tags || '')
  return tagsStr.length > 80 ? tagsStr.slice(0, 80) + '...' : tagsStr || 'no tags'
}

/* ── Colored tag chips ────────────────────────────────────────── */

/** hex (#rrggbb / #rgb) → rgba string, рецепт LightboxPanel.vue:50-55 + поддержка 3-значного hex */
function _hexToRgba(hex: string, a: number): string {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${a})`
}

/**
 * Inline-стиль цветного чипа категории (Б7а): background rgba(color, 0.08) +
 * WebkitTextStroke 0.5px color + color — как в LightboxPanel.vue (без border).
 * Uncategorized — нейтральный (без инлайн-стиля).
 */
function chipStyle(cat: string): Record<string, string> | undefined {
  if (cat === 'uncategorized') return undefined
  const color = catColors.value[cat] || FALLBACK_CAT_COLORS[cat] || '#888'
  return {
    color,
    background: _hexToRgba(color, 0.08),
    WebkitTextStroke: '0.5px ' + color,
  }
}

function getSourceLabel(r: CsResultWithSource): string {
  return sourceLabels.value[r._source] || r._source
}

function isGallerySource(r: CsResultWithSource): boolean {
  return pluginSourceTypes.value[r._source] === 'gallery'
}

function isVideoUrl(url: string): boolean {
  if (!url) return false
  return /\.(mp4|webm|mov|avi|mkv)(\?|$)/i.test(url)
}

function hasVideo(r: CsResultWithSource): boolean {
  if (r.file_previews && r.file_previews.some(fp => fp.type === 'video')) return true
  return isVideoUrl(r.file_url || '')
}

function getAiDegree(r: CsResultWithSource): 'generated' | 'assisted' | 'both' | null {
  const cats = r.tags_by_category || {}
  const allTags: string[] = []
  for (const cat of Object.values(cats)) {
    if (Array.isArray(cat)) allTags.push(...cat.map((t: string) => t.toLowerCase().replace(/[- ]/g, '_')))
  }
  const hasGenerated = allTags.some(t => ['ai_generated', 'deepfake'].includes(t))
  const hasAssisted = allTags.some(t => ['ai_assisted', 'ai_art'].includes(t))
  if (hasGenerated && hasAssisted) return 'both'
  if (hasGenerated) return 'generated'
  if (hasAssisted) return 'assisted'
  return null
}

function getFileCount(r: CsResultWithSource): number {
  return r.file_count || (r.file_previews ? r.file_previews.length : 1)
}

function getMoreCount(r: CsResultWithSource): number {
  if (!r.file_previews || pluginSourceTypes.value[r._source] !== 'gallery') return 0
  return r.file_previews.length - 1
}

// ── Build Lightbox Items ────────────────────────────────────────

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

  const lbOpts: NonNullable<Parameters<typeof window.Lb.open>[2]> = {
    prefix: 'cs',
    tagPanel: true,
    readonly: true,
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
    onOpenSource: (file) => {
      const f = file as unknown as CsLightboxItem
      return f._sourceUrl || null
    },
    downloadLabelFn: (file) => {
      const f = file as unknown as CsLightboxItem
      const site = f._sourceSite || 'unknown'
      return '\u2B07 Download from ' + site
    },
    getCatListFn: () => catList,
    getTagCategoryNameFn: (tag: string) => tagToCat[tag] || '',
  }

  window.Lb.open(lbIndex, items, lbOpts)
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

type JrDownloadMode = 'files' | 'set'

interface JrDialogState {
  file: CsLightboxItem
  fileCount: number
}

const jrDialog = ref<JrDialogState | null>(null)
const jrDialogEl = ref<HTMLElement | null>(null)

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
  void nextTick(() => jrDialogEl.value?.focus())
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

const paginationPages = computed(() => {
  const tp = totalPages.value
  const cp = currentPage.value
  const maxVisible = 7
  const pages: Array<{ type: 'page' | 'ellipsis'; value: number }> = []

  let start = 1
  let end = tp
  if (tp > maxVisible) {
    const half = Math.floor(maxVisible / 2)
    if (cp <= half + 1) { end = maxVisible }
    else if (cp >= tp - half) { start = tp - maxVisible + 1 }
    else { start = cp - half; end = cp + half }
  }

  if (start > 1) {
    pages.push({ type: 'page', value: 1 })
    if (start > 2) pages.push({ type: 'ellipsis', value: -1 })
  }
  for (let i = start; i <= end; i++) {
    pages.push({ type: 'page', value: i })
  }
  if (end < tp) {
    if (end < tp - 1) pages.push({ type: 'ellipsis', value: -1 })
    pages.push({ type: 'page', value: tp })
  }
  return pages
})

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

// Click outside autocomplete → close
function onDocumentClick(e: MouseEvent): void {
  const wrap = document.querySelector('.cs-input-wrap')
  if (wrap && !wrap.contains(e.target as Node)) {
    hideAutocomplete()
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onDocumentClick)
  document.addEventListener('jr-video-error', onJrVideoError)
})

onUnmounted(() => {
  document.removeEventListener('mousedown', onDocumentClick)
  document.removeEventListener('jr-video-error', onJrVideoError)
  if (autocompleteTimer) clearTimeout(autocompleteTimer)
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
    <div class="cs-search-box">
      <div class="cs-input-wrap">
        <input
          type="text"
          class="cs-input"
          placeholder="Search tags... (e.g. score:>500 wings)"
          :value="searchInput"
          autocomplete="off"
          @input="onSearchInput"
          @keydown="onSearchKeydown"
          @focus="onSearchFocus"
          @blur="onSearchBlur"
        />
        <!-- Autocomplete Dropdown -->
        <div v-if="showAutocomplete && autocompleteItems.length" class="cs-autocomplete">
          <div
            v-for="(item, i) in autocompleteItems"
            :key="item"
            class="cs-autocomplete-item"
            :class="{ 'cs-autocomplete-highlight': i === acIndex }"
            @mousedown.prevent="selectAutocomplete(item)"
          >
            {{ item }}
          </div>
        </div>
      </div>
      <button class="cs-search-btn" @click="onSearchButtonClick">
        <PhMagnifyingGlass :size="16" weight="bold" />
        <span>Search</span>
      </button>
    </div>

    <!-- SourceBar -->
    <div class="cs-sources">
      <!-- Check all toggle -->
      <button
        class="cs-source-pill"
        :class="{ active: allChecked }"
        @click="toggleAllSources"
      >
        <PhChecks :size="14" weight="bold" />
        <span>All</span>
      </button>

      <!-- Static sources -->
      <button
        v-for="s in STATIC_SOURCES"
        :key="s.id"
        class="cs-source-pill"
        :class="{ active: sourceState[s.id] }"
        @click="toggleSource(s.id)"
      >
        <component :is="s.icon" :size="14" weight="bold" />
        <span>{{ s.label }}</span>
      </button>

      <!-- Plugin sources -->
      <button
        v-for="ps in sources"
        :key="ps.id"
        class="cs-source-pill"
        :class="{ active: sourceState[ps.id] }"
        @click="toggleSource(ps.id)"
      >
        <PhPuzzlePiece :size="14" weight="bold" />
        <span>{{ ps.label || ps.id }}</span>
      </button>

      <!-- AI filter toggle (R34 only) -->
      <label class="cs-ai-toggle" title="Exclude AI-generated content from all sites">
        <input
          type="checkbox"
          class="cs-ai-toggle-input"
          :checked="aiFilter"
          @change="aiFilter = !aiFilter; onAiFilterChange()"
        />
        <span class="cs-ai-toggle-track">
          <span class="cs-ai-toggle-thumb"></span>
        </span>
        <span class="cs-ai-toggle-lbl">AI Filter</span>
      </label>

      <span class="cs-sources-sep"></span>

      <!-- Card size buttons -->
      <div class="cs-top-card-size">
        <button
          v-for="size in (['s', 'm', 'l'] as const)"
          :key="size"
          class="cs-page-size-btn"
          :class="{ active: cardSize === size }"
          @click="cardSize = size"
        >
          {{ size.toUpperCase() }}
        </button>
      </div>

      <span class="cs-sources-sep"></span>

      <!-- Page size buttons -->
      <div class="cs-top-page-size">
        <button
          v-for="size in PAGE_SIZES"
          :key="size"
          class="cs-page-size-btn"
          :class="{ active: pageSize === size }"
          @click="onPageSizeChange(size)"
        >
          {{ size }}
        </button>
      </div>
    </div>

    <!-- Loading -->
    <div v-if="loading" class="cs-loading">
      <span class="fetch-spinner"></span>
      <span>Loading...</span>
    </div>

    <!-- Pagination Top -->
    <div v-if="showPagination" class="cs-pagination-bar">
      <button
        class="cs-page-prev-next"
        :disabled="currentPage <= 1"
        @click="goToPage(currentPage - 1)"
      >
        <PhCaretLeft :size="14" weight="bold" />
        <span>Prev</span>
      </button>
      <span class="cs-page-numbers">
        <template v-for="p in paginationPages" :key="p.type + p.value">
          <span v-if="p.type === 'ellipsis'" class="cs-page-num-ellipsis">...</span>
          <button
            v-else
            class="cs-page-num"
            :class="{ active: p.value === currentPage }"
            @click="goToPage(p.value)"
          >
            {{ p.value }}
          </button>
        </template>
      </span>
      <button
        class="cs-page-prev-next"
        :disabled="currentPage >= totalPages"
        @click="goToPage(currentPage + 1)"
      >
        <span>Next</span>
        <PhCaretRight :size="14" weight="bold" />
      </button>
    </div>

    <!-- Empty state -->
    <div v-if="!loading && allResults.length === 0 && query" class="cs-empty">
      No results found for "{{ query }}"
    </div>

    <!-- Loading skeleton -->
    <MasonryWall
      v-if="loading"
      :items="skeletonItems"
      :column-width="resolvedColumnWidth"
      :gap="masonryGap"
      :row-major="rowMajor"
    >
      <template #default>
        <div class="cs-skeleton">
          <div class="cs-skeleton-thumb"></div>
          <div class="cs-skeleton-body">
            <div class="cs-skeleton-line"></div>
            <div class="cs-skeleton-line"></div>
          </div>
        </div>
      </template>
    </MasonryWall>

    <!-- Result cards (row-major masonry) -->
    <MasonryWall
      v-if="!loading && pageItems.length > 0"
      :items="pageItems"
      :column-width="resolvedColumnWidth"
      :gap="masonryGap"
      :row-major="rowMajor"
      :key="'results-' + pageSize"
    >
      <template #default="{ item, index }">
        <div
          class="cs-card"
          :data-gid="isGallerySource(item) ? item.id : undefined"
          @click="showLightbox(index)"
        >
          <div class="cs-card-thumb">
            <div
              v-if="getPreviewUrl(item)"
              :class="['cs-card-skeleton', { loaded: loadedImages.has(String(item.id)) }]"
            ></div>
            <img
              v-if="getPreviewUrl(item)"
              :src="getPreviewUrl(item)"
              alt=""
              loading="lazy"
              @load="loadedImages.add(String(item.id))"
              @error="(e: Event) => { (e.target as HTMLImageElement).style.display = 'none' }"
            />
            <span v-if="!isGallerySource(item) && getFileCount(item) > 1" class="cs-fc-badge">
              {{ getFileCount(item) }} files
            </span>
            <span v-if="getAiDegree(item)" :class="['cs-ai-badge', 'cs-ai-badge--' + getAiDegree(item)]">
              AI
            </span>
            <span v-if="hasVideo(item)" class="cs-vid-badge">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                <polygon points="5,3 19,12 5,21" />
              </svg>
            </span>
          </div>
          <div class="cs-card-body">
            <div class="cs-card-content">
              <div class="cs-card-name">
                #{{ item.id }} · {{ getSourceLabel(item) }}
              </div>
              <div v-if="item.tags_by_category && Object.keys(item.tags_by_category).length" class="cs-card-tags">
                <div v-for="(tags, cat) in item.tags_by_category" :key="cat" class="cs-tag-group">
                  <span class="cs-tag-group-label" :style="{ color: catColors[cat] || FALLBACK_CAT_COLORS[cat] || '#888' }">
                    {{ cat }}
                  </span>
                  <span v-for="tag in tags.slice(0, 3)" :key="tag" class="cs-tag-chip" :style="chipStyle(cat)">{{ tag }}</span>
                  <span v-if="tags.length > 3" class="cs-tag-more">+{{ tags.length - 3 }}</span>
                </div>
              </div>
              <div v-else class="cs-card-tags">
                <span class="cs-tag-chip">{{ getTruncatedTags(item) }}</span>
              </div>
            </div>
            <div v-if="getMoreCount(item) > 0" class="cs-more-files">
              +{{ getMoreCount(item) }} more files
            </div>
          </div>
        </div>
      </template>
    </MasonryWall>

    <!-- Pagination Bottom -->
    <div v-if="showPagination" class="cs-pagination-bar cs-pagination-bar-bottom">
      <button
        class="cs-page-prev-next"
        :disabled="currentPage <= 1"
        @click="goToPage(currentPage - 1)"
      >
        <PhCaretLeft :size="14" weight="bold" />
        <span>Prev</span>
      </button>
      <span class="cs-page-numbers">
        <template v-for="p in paginationPages" :key="'b-' + p.type + p.value">
          <span v-if="p.type === 'ellipsis'" class="cs-page-num-ellipsis">...</span>
          <button
            v-else
            class="cs-page-num"
            :class="{ active: p.value === currentPage }"
            @click="goToPage(p.value)"
          >
            {{ p.value }}
          </button>
        </template>
      </span>
      <button
        class="cs-page-prev-next"
        :disabled="currentPage >= totalPages"
        @click="goToPage(currentPage + 1)"
      >
        <span>Next</span>
        <PhCaretRight :size="14" weight="bold" />
      </button>
    </div>

    <!-- JR Download Mode Dialog (Wave F): 3+ файлов → «по одному» / «set» -->
    <Teleport to="body">
      <div v-if="jrDialog" class="cs-jr-overlay" @click.self="closeJrDialog">
        <div
          ref="jrDialogEl"
          class="cs-jr-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="JoyReactor download mode"
          tabindex="-1"
          @keydown.esc.stop="closeJrDialog"
        >
          <div class="cs-jr-dialog-title">
            <PhGlobe :size="16" weight="fill" />
            <span>Скачивание с JoyReactor</span>
          </div>
          <div class="cs-jr-dialog-sub">Файлов в посте: {{ jrDialog.fileCount }}</div>
          <div class="cs-jr-dialog-actions">
            <button class="cs-jr-dialog-btn" @click="confirmJrDownload('files')">
              Скачать по одному (без папки)
            </button>
            <button class="cs-jr-dialog-btn cs-jr-dialog-btn--primary" @click="confirmJrDownload('set')">
              Скачать как set (папка + metadata.json)
            </button>
          </div>
          <button class="cs-jr-dialog-cancel" @click="closeJrDialog">Отмена</button>
        </div>
      </div>
    </Teleport>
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

/* ── SearchBox ── */
.cs-search-box {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.cs-input-wrap {
  position: relative;
  flex: 1;
}

.cs-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: var(--surface, #1a1a1a);
  color: var(--text, #e0e0e0);
  font-size: 14px;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.15s;
}

.cs-input:focus {
  border-color: var(--primary, #6366f1);
  box-shadow: 0 0 0 2px var(--primary-alpha, rgba(99, 102, 241, 0.15));
}

.cs-search-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border: none;
  border-radius: 8px;
  background: var(--primary, #6366f1);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s;
}

.cs-search-btn:hover {
  background: var(--primary-hover, #5558e6);
}

/* ── Autocomplete ── */
.cs-autocomplete {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  z-index: 100;
  background: var(--surface, #1a1a1a);
  border: 1px solid var(--border, #333);
  border-radius: 0 0 8px 8px;
  max-height: 240px;
  overflow-y: auto;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
}

.cs-autocomplete-item {
  padding: 8px 12px;
  font-size: 13px;
  cursor: pointer;
  color: var(--text, #e0e0e0);
  transition: background 0.1s;
}

.cs-autocomplete-item:hover,
.cs-autocomplete-highlight {
  background: var(--surface2, #2a2a2a);
}

/* ── SourceBar ── */
.cs-sources {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin-bottom: 12px;
  font-size: 13px;
}

.cs-source-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 14px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;
}

.cs-source-pill:hover {
  border-color: var(--primary, #6366f1);
  color: var(--text, #e0e0e0);
  box-shadow: 0 0 8px var(--primary-alpha, rgba(99, 102, 241, 0.2));
}

.cs-source-pill.active {
  background: var(--primary, #6366f1);
  border-color: var(--primary, #6366f1);
  color: #fff;
}

/* ── AI Toggle ── */
.cs-ai-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.cs-ai-toggle-input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.cs-ai-toggle-track {
  position: relative;
  width: 40px;
  height: 20px;
  border-radius: 10px;
  background: var(--border, #333);
  transition: background 0.2s;
  flex-shrink: 0;
}

.cs-ai-toggle-input:checked + .cs-ai-toggle-track {
  background: var(--primary, #6366f1);
}

.cs-ai-toggle-thumb {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.2s;
}

.cs-ai-toggle-input:checked + .cs-ai-toggle-track .cs-ai-toggle-thumb {
  transform: translateX(20px);
}

.cs-ai-toggle-lbl {
  color: var(--text2, #aaa);
  font-size: 13px;
}

/* ── Separator ── */
.cs-sources-sep {
  width: 1px;
  height: 16px;
  background: var(--border, #333);
  margin: 0 4px;
}

/* ── Card Size ── */
.cs-top-card-size {
  display: flex;
  gap: 4px;
  align-items: center;
}

/* ── Page Size ── */
.cs-top-page-size {
  display: flex;
  gap: 4px;
}

.cs-page-size-btn {
  padding: 6px 14px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.2s;
}

.cs-page-size-btn:hover {
  border-color: var(--primary, #6366f1);
  color: var(--text, #e0e0e0);
  box-shadow: 0 0 8px var(--primary-alpha, rgba(99, 102, 241, 0.2));
}

.cs-page-size-btn.active {
  background: var(--primary, #6366f1);
  border-color: var(--primary, #6366f1);
  color: #fff;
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

/* ── Pagination ── */
.cs-pagination-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 0;
  margin-bottom: 8px;
}

.cs-pagination-bar-bottom {
  margin-bottom: 0;
  margin-top: 8px;
}

.cs-page-prev-next {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--border, #333);
  border-radius: 6px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}

.cs-page-prev-next:hover:not(:disabled) {
  background: var(--surface2, #2a2a2a);
  color: var(--text, #e0e0e0);
}

.cs-page-prev-next:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.cs-page-numbers {
  display: flex;
  align-items: center;
  gap: 2px;
}

.cs-page-num {
  min-width: 28px;
  padding: 4px 6px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}

.cs-page-num:hover {
  background: var(--surface2, #2a2a2a);
}

.cs-page-num.active {
  background: var(--primary, #6366f1);
  color: #fff;
}

.cs-page-num-ellipsis {
  padding: 0 4px;
  color: var(--text2, #aaa);
  font-size: 12px;
}

/* ── Empty ── */
.cs-empty {
  width: 100%;
  text-align: center;
  padding: 40px 16px;
  color: var(--text2, #888);
  font-size: 14px;
}

/* ── Card ── */
.cs-card {
  break-inside: avoid;
  margin-bottom: 12px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface, #1a1a1a);
  border: 1px solid var(--border, #333);
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.cs-card:hover {
  border-color: var(--primary, #6366f1);
  box-shadow: 0 2px 8px rgba(99, 102, 241, 0.15);
}

.cs-card-thumb {
  position: relative;
  width: 100%;
  min-height: 120px;
  background: var(--surface2, #222);
}

.cs-card-thumb img {
  width: 100%;
  height: auto;
  display: block;
}

.cs-card-skeleton {
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, var(--surface2, #222) 25%, var(--surface3, #333) 50%, var(--surface2, #222) 75%);
  background-size: 200% 100%;
  animation: csShimmer 1.5s infinite;
  border-radius: 4px;
  z-index: 1;
}

.cs-card-skeleton.loaded {
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.3s;
}

@keyframes csShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.cs-fc-badge {
  position: absolute;
  z-index: 2;
  bottom: 6px;
  right: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
}

.cs-vid-badge {
  position: absolute;
  z-index: 2;
  top: 6px;
  right: 6px;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
}

.cs-ai-badge {
  position: absolute;
  z-index: 2;
  top: 6px;
  left: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
  letter-spacing: 0.3px;
}
.cs-ai-badge--generated { background: rgba(239, 68, 68, 0.75); }
.cs-ai-badge--assisted { background: rgba(59, 130, 246, 0.75); }
.cs-ai-badge--both { background: rgba(168, 85, 247, 0.75); }

.cs-card-body {
  padding: 8px 10px;
}

.cs-card-content {
  min-height: 40px;
}

.cs-card-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text, #e0e0e0);
  margin-bottom: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cs-card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.cs-tag-chip {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface2, #2a2a2a);
  color: var(--text2, #aaa);
  /* transparent border — цветные чипы больше не получают инлайн-border (как в
     лайтбоксе: rgba фон 0.08 + WebkitTextStroke 0.5px); border сохранён для
     стабильной высоты чипов между цветными и нейтральными */
  border: 1px solid transparent;
}

.cs-tag-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 4px;
  width: 100%;
}

.cs-tag-group-label {
  font-size: 9px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.3px;
  margin-right: 2px;
  flex-shrink: 0;
}

.cs-tag-more {
  font-size: 9px;
  color: var(--text2, #888);
  padding: 0 2px;
}

.cs-more-files {
  margin-top: 4px;
  font-size: 10px;
  color: var(--text2, #888);
}

/* ── Skeleton ── */
.cs-skeleton {
  break-inside: avoid;
  margin-bottom: 12px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface, #1a1a1a);
  border: 1px solid var(--border, #333);
}

.cs-skeleton-thumb {
  width: 100%;
  height: 200px;
  background: linear-gradient(90deg, var(--surface2, #222) 25%, #2a2a3a 50%, var(--surface2, #222) 75%);
  background-size: 200% 100%;
  animation: cs-shimmer 1.5s infinite;
}

.cs-skeleton-body {
  padding: 10px;
}

.cs-skeleton-line {
  height: 10px;
  border-radius: 4px;
  margin-bottom: 6px;
  background: linear-gradient(90deg, var(--surface2, #222) 25%, #2a2a3a 50%, var(--surface2, #222) 75%);
  background-size: 200% 100%;
  animation: cs-shimmer 1.5s infinite;
}

.cs-skeleton-line:last-child {
  width: 60%;
}

@keyframes cs-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

/* ── JR Download Mode Dialog (Wave F) ── */
.cs-jr-overlay {
  position: fixed;
  inset: 0;
  z-index: 10010;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  animation: csDialogFade 0.15s ease;
}

.cs-jr-dialog {
  width: min(360px, calc(100vw - 32px));
  padding: 20px;
  border: 1px solid var(--border, #333);
  border-radius: 12px;
  background: var(--surface, #1a1a1a);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5);
  outline: none;
  animation: csDialogPop 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}

.cs-jr-dialog:focus-visible {
  box-shadow: 0 0 0 2px var(--primary, #6366f1), 0 8px 32px rgba(0, 0, 0, 0.5);
}

.cs-jr-dialog-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text, #e0e0e0);
  margin-bottom: 4px;
}

.cs-jr-dialog-sub {
  font-size: 12px;
  color: var(--text2, #aaa);
  margin-bottom: 14px;
}

.cs-jr-dialog-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cs-jr-dialog-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 9px 14px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: transparent;
  color: var(--text, #e0e0e0);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s;
}

.cs-jr-dialog-btn:hover {
  border-color: var(--primary, #6366f1);
  box-shadow: 0 0 8px var(--primary-alpha, rgba(99, 102, 241, 0.2));
}

.cs-jr-dialog-btn--primary {
  background: var(--primary, #6366f1);
  border-color: var(--primary, #6366f1);
  color: #fff;
}

.cs-jr-dialog-btn--primary:hover {
  background: var(--primary-hover, #5558e6);
  box-shadow: none;
}

.cs-jr-dialog-cancel {
  margin-top: 12px;
  width: 100%;
  padding: 7px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 12px;
  cursor: pointer;
  transition: color 0.15s;
}

.cs-jr-dialog-cancel:hover {
  color: var(--text, #e0e0e0);
}

@keyframes csDialogFade {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes csDialogPop {
  from { opacity: 0; transform: scale(0.96) translateY(4px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}

/* ── Responsive ── */
@media (max-width: 480px) {
  .cs-sources {
    font-size: 12px;
    gap: 2px 8px;
  }

  .cs-search-box {
    flex-direction: column;
  }

  .cs-search-btn {
    justify-content: center;
  }
}

@media (min-width: 481px) and (max-width: 768px) {
  .cs-sources {
    font-size: 12px;
    gap: 2px 8px;
  }

  .cs-search-box {
    flex-direction: column;
  }

  .cs-search-btn {
    justify-content: center;
  }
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
