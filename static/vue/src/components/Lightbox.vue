<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { PhX } from '@phosphor-icons/vue'
import { provideMediaUrl, provideShellState } from '../composables/useMediaUrl'
import { useMediaQuery } from '../composables/useMediaQuery'
import { useViewportSize } from '../composables/useViewportSize'

import LightboxShell from './LightboxShell.vue'
import LightboxManga from './LightboxManga.vue'
import LightboxGallery from './LightboxGallery.vue'
import LightboxToolbar from './LightboxToolbar.vue'
import LightboxPanel from './LightboxPanel.vue'

/* ───────── Types ───────── */
export interface LightboxFile {
  path: string
  name?: string
  tags?: string
  width?: number
  height?: number
  _displayName?: string
  _sourceSite?: string
  _source?: string
  _author?: string
  _createdAt?: string
  _avatarUrl?: string
  [key: string]: unknown
}
export interface CatItem { name: string; color: string }

/** Extra gallery/manga fields set dynamically by ContentSearch */
interface GalleryFileMeta {
  _pageUrls?: string[]
  _pageTypes?: string[]
  _pagePosters?: string[]
  _galleryTitle?: string
  _galleryType?: string
}

/* ───────── Props (ALL 33 — API compat with main.ts) ───────── */
const props = defineProps<{
  prefix?: string
  tagPanel?: boolean
  arrowNav?: boolean
  mediaUrlFn?: (path: string) => string
  nameFn?: (f: LightboxFile) => string
  onSaveTags?: ((path: string, tags: string) => Promise<{ ok?: boolean }>) | null
  onSearchByTag?: ((tag: string) => void) | null
  onRefreshItem?: ((path: string, tags: string) => void) | null
  onNavigate?: ((dir: number, file: LightboxFile) => void) | null
  onClose?: (() => void) | null
  readonly?: boolean
  onDownload?: ((file: LightboxFile) => void) | null
  onTagClick?: ((tag: string) => void) | null
  downloadLabelFn?: ((file: LightboxFile) => string) | null
  hexToRgba?: (hex: string, a: number) => string
  getVisualOrderFn?: () => string[]
  getFilteredDataFn?: () => LightboxFile[]
  getCatListFn?: () => CatItem[]
  getTagCategoryNameFn?: (tag: string) => string
  galleryRefreshFn?: ((path: string, tags: string) => void) | null
  gallerySetSearchFn?: ((tag: string) => void) | null
  galleryApplyFilterFn?: (() => void) | null
  onOpenSource?: ((file: LightboxFile) => string | null) | null
  onMangaZoom?: ((pages: string[], curSpread: number, totalSpreads: number) => void) | null
  slideshowInterval?: number
  zoomMode?: boolean
  isOpen?: boolean
  currentIndex: number
  data: LightboxFile[]
}>()

const emit = defineEmits<{
  'update:isOpen': [value: boolean]
  'update:currentIndex': [value: number]
  'close': []
}>()

/* ───────── Defaults ───────── */
const _mediaUrlFn = props.mediaUrlFn || ((path: string) => {
  if (!path || !path.trim()) return ''
  if (path.startsWith('/api/')) return path
  if (path.startsWith('http://') || path.startsWith('https://')) return path
  const b = window.CONFIG?.cacheBuster
  return '/api/media?path=' + encodeURIComponent(path) + (b ? '&cb=' + b : '')
})
const _nameFn = props.nameFn || ((f: LightboxFile) => f.name || f.path.split('/').pop() || '')
const _hexToRgba = props.hexToRgba || ((hex: string, a: number) => {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r},${g},${b},${a})`
})
const _getVisualOrderFn = props.getVisualOrderFn || (() => [] as string[])
const _getFilteredDataFn = props.getFilteredDataFn || (() => [] as LightboxFile[])
const _getCatListFn = props.getCatListFn || (() => [] as CatItem[])
const _getTagCategoryNameFn = props.getTagCategoryNameFn || (() => '')

/* ─── Type-cast wrappers for sub-components ─── */
const toolbarDownloadLabelFn = props.downloadLabelFn as ((file: Record<string, unknown>) => string) | null
/** Wrapper to satisfy LightboxPanel's expected onDownload prop type */
const panelOnDownload = props.onDownload ?? undefined

/* ───────── Provide (root-level) ───────── */
provideMediaUrl(_mediaUrlFn)

/* currentFile and positionText must be defined before mode / pageUrls etc. */
const currentFile = computed<LightboxFile | null>(() => {
  if (props.currentIndex >= 0 && props.currentIndex < props.data.length) {
    return props.data[props.currentIndex]
  }
  return null
})
const positionText = computed(() => {
  // Волна D: manga/gallery — диапазон разворота {start}-{end} / {n} вместо позиции файла
  if (mode.value === 'manga' || mode.value === 'gallery') {
    const total = pageUrls.value.length
    if (total === 0) return ''
    const pageStart = currentSpreadIndex.value * 2 + 1
    const pageEnd = Math.min(pageStart + 1, total)
    return pageStart === pageEnd
      ? `${pageStart} / ${total}`
      : `${pageStart}-${pageEnd} / ${total}`
  }
  if (props.currentIndex < 0) return ''
  return `${props.currentIndex + 1} / ${props.data.length}`
})

const p = computed(() => props.prefix || 'lb')
const mode = computed(() => {
  const f = currentFile.value as (LightboxFile & GalleryFileMeta) | null
  if (f && f._pageUrls && f._pageUrls.length > 0) {
    return f._galleryType === 'spread' ? 'gallery' : 'manga'
  }
  return 'default'
})
const pageUrls = computed<string[]>(() => (currentFile.value as (LightboxFile & GalleryFileMeta) | null)?._pageUrls ?? [])
const pageTypes = computed<string[] | undefined>(() => (currentFile.value as (LightboxFile & GalleryFileMeta) | null)?._pageTypes)
const pagePosters = computed<string[] | undefined>(() => (currentFile.value as (LightboxFile & GalleryFileMeta) | null)?._pagePosters)
const galleryTitle = computed<string | undefined>(() => (currentFile.value as (LightboxFile & GalleryFileMeta) | null)?._galleryTitle)
type PageSize = { width?: number; height?: number }
/** Page dimensions (may arrive async after open) — drives aspect pre-size */
const pageSizes = computed<PageSize[] | null>(() => {
  const f = currentFile.value as (LightboxFile & { _pageSizes?: PageSize[] }) | null
  const s = f?._pageSizes
  return Array.isArray(s) && s.length > 0 ? s : null
})

const isFullscreen = ref(false)
const mangaModeRef = ref(mode.value !== 'default')

function setContainerSize(w: number, h: number): void {
  sizeLb(w, h)
}

provideShellState(p.value, mangaModeRef, setContainerSize, isFullscreen)
watch(mode, (m) => { mangaModeRef.value = m !== 'default' })

/* ───────── Internal state ───────── */
const isZoomed = ref(false)
const overlayScale = ref(1)
const overlayX = ref(0)
const overlayY = ref(0)
const isDragging = ref(false)
let dragStartX = 0
let dragStartY = 0
let dragStarted = false
const videoKey = ref(0)
const toolbarHidden = ref(false)
const mediaLoaded = ref(false)
const imgLoadedSet = reactive(new Set<number>())
const isOpenReady = ref(false)
const navFading = ref(false)
const pulseActive = ref(false)
const slideDirection = ref(0)
const slideshowActive = ref(false)
const showShortcutsHelp = ref(false)
let slideshowTimer: ReturnType<typeof setTimeout> | null = null
const toolbarPos = ref<Record<string, string>>({ bottom: '8px', left: '50%', transform: 'translateX(-50%)' })
let contentRO: ResizeObserver | null = null

/* ─── FLIP zoom state ─── */
const flipActive = ref(false)
const flipNoTransition = ref(false)
const flipSourceRect = ref<DOMRect | null>(null)
const flipTargetRect = ref<DOMRect | null>(null)
const overlayExiting = ref(false)

/* ─── Refs ─── */
const contentRef = ref<HTMLElement | null>(null)
const overlayRef = ref<HTMLElement | null>(null)
const mediaRef = ref<HTMLElement | null>(null)
const mangaRef = ref<{ prevSpread: () => void; nextSpread: () => void } | null>(null)
const lbContainerRef = ref<HTMLDivElement | null>(null)

/* ─── Video state ─── */
const videoPlaying = ref(false)
const videoCurrentTime = ref(0)
const videoDuration = ref(0)
const videoVolume = ref(1)
const videoElement = ref<HTMLVideoElement | null>(null)
const isVideoFullscreen = ref(false)

/* ─── Drag state (zoom overlay) ─── */
let dragState: { startX: number; startY: number; scrollLeft: number; scrollTop: number; startPanX: number; startPanY: number; grabbed: boolean } | null = null
let lastDragTime = 0

/* ─── Touch state ─── */
let touchStartX = 0
let touchStartY = 0
let touchStartTime = 0
let lastTapTime = 0
let pinchStartDist = 0
let pinchStartScale = 1

/* ─── Overlay touch state ─── */
let overlayTouchStartX = 0
let overlayTouchStartY = 0
let overlayPinchStartDist = 0
let overlayPinchStartScale = 1
let overlayTouchMoved = false

/* ─── Timer state ─── */
let hideTimer: ReturnType<typeof setTimeout> | null = null
let resizeRAF: number | null = null

/* ───────── Computed ───────── */
const zoomPercent = computed(() => {
  if (isZoomed.value) return Math.round(overlayScale.value * 100) + '%'
  return '100%'
})
const isAdmin = computed(() => window.CONFIG?.isAdmin === true)
const showOpenSource = computed(() => props.tagPanel || !!props.onOpenSource)
const hasVideoExt = (path: string) => {
  const ext = (path || '').split('.').pop()?.toLowerCase() || ''
  return ['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext)
}
const mediaUrl = computed(() => currentFile.value ? _mediaUrlFn(currentFile.value.path) : '')
const isVideo = computed(() => currentFile.value ? hasVideoExt(currentFile.value.path) : false)
/* Волна B: постер JR видео-поста (ContentSearch кладёт его в _poster —
   показываем, пока битый file_url грузится/падает до фолбэка joyreactor-gallery).
   LightboxFile имеет index signature [key: string]: unknown → _poster это unknown,
   приводим через пересечение типов (strict TS, без any-каста). Пустой _poster → undefined
   (атрибут poster не ставится). */
const videoPoster = computed<string | undefined>(() => {
  const file = currentFile.value
  if (!file) return undefined
  const poster = (file as LightboxFile & { _poster?: string })._poster
  return poster ? _mediaUrlFn(poster) : undefined
})
const isMultiPage = computed(() => false)
/* Волна F1: breakpoint через matchMedia (данные меняются, не только стили) —
   мобильный режим показывает только текущий файл, desktop — соседний в спреде. */
const isMobileView = useMediaQuery('(max-width: 768px)', false)
const isDesktop = computed(() => !isMobileView.value)
/* Волна F1: reactive viewport size (ResizeObserver на documentElement) —
   заменяет innerWidth/innerHeight в sizeLb/initSizeBox. */
const viewport = useViewportSize()
const multiItems = computed<LightboxFile[]>(() => {
  if (!currentFile.value) return []
  if (!isMultiPage.value) return [currentFile.value]
  if (isMobileView.value) return [currentFile.value]
  return [currentFile.value, props.data[props.currentIndex + 1]].filter(Boolean) as LightboxFile[]
})
const ariaLabel = computed(() => currentFile.value ? _nameFn(currentFile.value) : 'Media viewer')
const toolbarZoomClass = computed(() => ({
  'lb-toolbar-hidden': toolbarHidden.value || !mediaLoaded.value,
  'lb-video-toolbar': isVideo.value,
  'lb-zoom-toolbar': isZoomed.value
}))
const _slideshowInterval = computed(() => props.slideshowInterval || 3000)
const currentTagsByCategory = computed<Record<string, string[]> | undefined>(() => {
  const f = currentFile.value as (LightboxFile & { _tagsByCategory?: Record<string, string[]> }) | null
  return f?._tagsByCategory
})
const groupedTags = computed(() => {
  if (!currentFile.value) return { groups: [] as { cat: CatItem; tags: string[] }[], noCat: [] as string[] }
  const tags = parseTags(currentFile.value.tags || '')
  const catList = _getCatListFn()
  const catLookup: Record<string, CatItem> = {}
  catList.forEach(c => { catLookup[c.name] = c })
  const groups: { cat: CatItem; tags: string[] }[] = []
  const groupMap: Record<string, string[]> = {}
  const noCat: string[] = []
  tags.forEach(t => {
    const catName = _getTagCategoryNameFn(t)
    if (catName && catLookup[catName]) {
      if (!groupMap[catName]) { groupMap[catName] = []; groups.push({ cat: catLookup[catName], tags: groupMap[catName] }) }
      groupMap[catName].push(t)
    } else {
      noCat.push(t)
    }
  })
  return { groups, noCat }
})
const spreads = computed(() => {
  const urls = pageUrls.value
  if (!urls.length) return []
  const result: Array<{ pages: Array<{ url: string; type?: string; poster?: string }> }> = []
  for (let i = 0; i < urls.length; i += 2) {
    const items: Array<{ url: string; type?: string; poster?: string }> = [{ url: urls[i], type: pageTypes.value?.[i], poster: pagePosters.value?.[i] }]
    if (i + 1 < urls.length) {
      items.push({ url: urls[i + 1], type: pageTypes.value?.[i + 1], poster: pagePosters.value?.[i + 1] })
    }
    result.push({ pages: items })
  }
  return result
})
const currentSpreadIndex = ref(0)
const currentSpreadPages = computed(() => {
  const spread = spreads.value[currentSpreadIndex.value]
  return spread ? spread.pages : []
})

/* ───────── Helpers ───────── */
function _id(name: string) { return p.value + name.charAt(0).toUpperCase() + name.slice(1) }

function parseTags(str: string): string[] {
  if (!str || !str.trim()) return []
  return str.split(',').map(t => t.trim()).filter(Boolean)
}

function esc(str: string): string {
  if (!str) return ''
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;')
}

/* ───────── Toolbar auto-hide ───────── */
function resetHideTimer() {
  toolbarHidden.value = false
  cancelHideTimer()
  hideTimer = setTimeout(() => { toolbarHidden.value = true }, 2000)
}
function cancelHideTimer() {
  if (hideTimer !== null) { clearTimeout(hideTimer); hideTimer = null }
}

/* ───────── Zoom methods (overlay zoom for non-manga/gallery) ───────── */
function resetZoom() {
  isZoomed.value = false
  overlayScale.value = 1
  dragState = null
}

const overlayTransform = computed(() => {
  let tx = overlayX.value
  let ty = overlayY.value
  let sc = overlayScale.value
  if (flipActive.value && flipSourceRect.value && flipTargetRect.value) {
    const s = flipSourceRect.value
    const t = flipTargetRect.value
    const scaleX = s.width / t.width
    const scaleY = s.height / t.height
    const scl = Math.max(scaleX, scaleY)
    const srcCX = s.left + s.width / 2
    const srcCY = s.top + s.height / 2
    const dstCX = t.left + t.width / 2
    const dstCY = t.top + t.height / 2
    tx = (srcCX - dstCX) / scl
    ty = (srcCY - dstCY) / scl
    sc = scl
  }
  return `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) scale(${sc})`
})

function exitZoom() {
  if (overlayExiting.value) return
  overlayExiting.value = true
  flipActive.value = false
  flipNoTransition.value = false
  setTimeout(() => {
    overlayExiting.value = false
    isZoomed.value = false
    flipSourceRect.value = null
    flipTargetRect.value = null
    overlayScale.value = 1
    overlayX.value = 0
    overlayY.value = 0
    isDragging.value = false
    document.body.style.overflow = ''
  }, 200)
}

function toggleZoom() {
  if (isVideo.value) return
  if (isZoomed.value) { exitZoom(); return }
  const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLElement | null
  if (img) flipSourceRect.value = img.getBoundingClientRect()
  else flipSourceRect.value = null
  isZoomed.value = true
  overlayScale.value = 1
  overlayX.value = 0
  overlayY.value = 0
  document.body.style.overflow = 'hidden'
  toolbarPos.value = { bottom: '8px', left: '50%', transform: 'translateX(-50%)' }
  nextTick(() => {
    if (!flipSourceRect.value) return
    const canvasEl = document.querySelector('.zoom-overlay-canvas') as HTMLElement | null
    if (canvasEl) {
      flipTargetRect.value = canvasEl.getBoundingClientRect()
      flipActive.value = true
      flipNoTransition.value = true
      requestAnimationFrame(() => {
        flipNoTransition.value = false
        void document.body.offsetHeight
        flipActive.value = false
      })
    }
  })
}

function zoomIn() {
  if (isZoomed.value) {
    overlayScale.value = Math.min(10, overlayScale.value * 1.4)
    triggerPulse()
  } else {
    toggleZoom()
  }
}
function zoomOut() {
  if (isZoomed.value) {
    overlayScale.value = Math.max(0.3, overlayScale.value / 1.4)
    if (overlayScale.value <= 0.3) exitZoom()
  } else {
    const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLElement | null
    if (img) flipSourceRect.value = img.getBoundingClientRect()
    else flipSourceRect.value = null
    isZoomed.value = true
    overlayScale.value = 0.7
    overlayX.value = 0
    overlayY.value = 0
    document.body.style.overflow = 'hidden'
    toolbarPos.value = { bottom: '8px', left: '50%', transform: 'translateX(-50%)' }
    nextTick(() => {
      if (!flipSourceRect.value) return
      const canvasEl = document.querySelector('.zoom-overlay-canvas') as HTMLElement | null
      if (canvasEl) {
        flipTargetRect.value = canvasEl.getBoundingClientRect()
        flipActive.value = true
        flipNoTransition.value = true
        requestAnimationFrame(() => {
          flipNoTransition.value = false
          void document.body.offsetHeight
          flipActive.value = false
        })
      }
    })
  }
}
function resetZoomToOriginal() {
  if (isZoomed.value) {
    overlayScale.value = 1
    overlayX.value = 0
    overlayY.value = 0
  } else {
    const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
    if (img && img.naturalWidth) sizeLb(img.naturalWidth, img.naturalHeight)
    nextTick(scheduleToolbarPos)
  }
}
function triggerPulse() {
  pulseActive.value = true
  setTimeout(() => { pulseActive.value = false }, 250)
}

/* ───────── Sizing ───────── */
function initSizeBox() {
  if (mode.value === 'manga' || mode.value === 'gallery') {
    const box = contentRef.value
    if (!box) return
    const maxW = viewport.width.value * 0.95
    const maxH = viewport.height.value * 0.9
    box.style.width = maxW + 'px'
    box.style.height = maxH + 'px'
  }
}
function sizeLb(iw: number, ih: number) {
  if (!iw || !ih) return
  const maxH = viewport.height.value * 0.9
  const maxW = viewport.width.value * 0.95
  const box = contentRef.value
  if (!box) return
  const aspect = iw / ih
  let photoH = Math.min(maxH, ih)
  let photoW = photoH * aspect
  if (photoW > maxW) { photoW = maxW; photoH = photoW / aspect }
  const PAD = 0.14
  let boxW = photoW * (1 + PAD * 2) + (props.tagPanel ? 320 : 0)
  let boxH = Math.min(maxH, photoH * (1 + PAD * 2))
  if (!isDesktop.value && props.tagPanel) {
    const panel = box.querySelector('.lb-metadata') as HTMLElement | null
    if (panel) boxH = Math.min(maxH, boxH + panel.offsetHeight)
  }
  const oldW = box.offsetWidth; const oldH = box.offsetHeight
  const same = Math.abs(oldW - boxW) <= 2 && Math.abs(oldH - boxH) <= 2
  if (!same) { box.style.width = boxW + 'px'; box.style.height = boxH + 'px' }
  scheduleToolbarPos()
}
/** Pre-size the container to the content aspect immediately (no 16:9 box):
 *  manga/gallery → spread aspect (sum of two page widths / max height),
 *  fallback to initSizeBox when page sizes are unknown. */
function applyPreSize() {
  if (mode.value === 'manga' || mode.value === 'gallery') {
    const f = currentFile.value as (LightboxFile & { _pageSizes?: PageSize[] }) | null
    const [p0, p1] = f?._pageSizes || []
    const w = (p0?.width || 0) + (p1?.width || 0)
    const h = Math.max(p0?.height || 0, p1?.height || 0)
    if (w > 0 && h > 0) sizeLb(w, h)
    else initSizeBox()
  } else {
    const f = currentFile.value
    if (f && f.width && f.height) sizeLb(f.width, f.height)
  }
}
function resetSize() {
  const box = contentRef.value
  if (box) { box.style.width = ''; box.style.height = '' }
}
function sizeAuto() {
  if (isZoomed.value) return
  const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
  if (img && img.naturalWidth) sizeLb(img.naturalWidth, img.naturalHeight)
}

function onMediaLoad(e: Event) {
  mediaLoaded.value = true
  const target = e.target as (HTMLImageElement | HTMLVideoElement)
  const w = 'naturalWidth' in target ? target.naturalWidth : ('videoWidth' in target ? target.videoWidth : 0)
  const h = 'naturalHeight' in target ? target.naturalHeight : ('videoHeight' in target ? target.videoHeight : 0)
  if (w && !isZoomed.value) sizeLb(w, h)
  navFading.value = false
  applySlideIn()
  nextTick(() => {
    overlayRef.value?.classList.remove('initial-open')
    requestAnimationFrame(() => {
      updateToolbarPos()
      toolbarHidden.value = false
      resetHideTimer()
    })
  })
}
/* ─── Волна B: manga media events + video/img error fallbacks ─── */
function dispatchJrVideoError(file: LightboxFile): void {
  const target = overlayRef.value ?? document
  target.dispatchEvent(new CustomEvent('jr-video-error', { detail: { gid: (file as LightboxFile & { _gid?: string | number })._gid, file }, bubbles: true }))
}

function onMangaMediaLoaded(): void {
  mediaLoaded.value = true
  navFading.value = false
  // Волна D: счётчик теперь в тулбаре — показываем его после загрузки разворота (как в default-режиме)
  resetHideTimer()
}
function onMangaMediaError(): void {
  mediaLoaded.value = true
  navFading.value = false
}
function onVideoError(): void {
  mediaLoaded.value = false
  navFading.value = false
  const f = currentFile.value
  if (f && f._source === 'jr') dispatchJrVideoError(f)
}
function onImgError(i: number): void {
  imgLoadedSet.add(i)
  navFading.value = false
}
function onZoomOverlayVideoError(): void {
  const f = currentFile.value
  if (f && f._source === 'jr') dispatchJrVideoError(f)
}

function applySlideIn() {
  if (slideDirection.value === 0 || !mediaRef.value) return
  const media = mediaRef.value
  const fromX = slideDirection.value === 1 ? 30 : -30
  slideDirection.value = 0
  nextTick(() => {
    media.style.transition = 'none'
    media.style.opacity = '0'
    media.style.transform = `translateX(${fromX}px)`
    void media.offsetHeight
    media.style.transition = ''
    media.style.opacity = ''
    media.style.transform = ''
  })
}

/* ───────── Navigation ───────── */
function stopVideoPlayback() {
  const media = mediaRef.value
  if (!media) return
  const video = media.querySelector('video')
  if (!video) return
  try { video.pause() } catch { /* ignore */ }
  video.removeAttribute('src')
  video.load()
}

function navigatePrev() {
  if (slideshowActive.value) scheduleSlideshowNext()
  if (props.currentIndex > 0) {
    stopVideoPlayback()
    slideDirection.value = -1
    navFading.value = true
    const newIndex = props.currentIndex - 1
    emit('update:currentIndex', newIndex)
    if (props.onNavigate) props.onNavigate(-1, props.data[newIndex])
  }
}
function navigateNext() {
  if (slideshowActive.value) scheduleSlideshowNext()
  if (props.currentIndex < props.data.length - 1) {
    stopVideoPlayback()
    slideDirection.value = 1
    navFading.value = true
    const newIndex = props.currentIndex + 1
    emit('update:currentIndex', newIndex)
    if (props.onNavigate) props.onNavigate(1, props.data[newIndex])
  }
}

/* ───────── Context-aware handlers for Shell keyboard events ───────── */
function onShellNavigatePrev() {
  if ((mode.value === 'manga' || mode.value === 'gallery') && mangaRef.value) {
    mangaRef.value.prevSpread()
  } else {
    navigatePrev()
  }
}
function onShellNavigateNext() {
  if ((mode.value === 'manga' || mode.value === 'gallery') && mangaRef.value) {
    mangaRef.value.nextSpread()
  } else {
    navigateNext()
  }
}
function onShellZoomIn() {
  zoomIn()
}
function onShellZoomOut() {
  zoomOut()
}
// PgUp/PgDn: file change in ALL modes (manga included). ←/→ still flip
// spreads in manga via onShellNavigatePrev/Next.
function onShellPageUp() {
  navigatePrev()
}
function onShellPageDown() {
  navigateNext()
}
function goFirst() {
  emit('update:currentIndex', 0)
}
function goLast() {
  emit('update:currentIndex', props.data.length - 1)
}

/* ───────── Slideshow ───────── */
function startSlideshow() { slideshowActive.value = true; scheduleSlideshowNext() }
function stopSlideshow() {
  slideshowActive.value = false
  if (slideshowTimer) { clearTimeout(slideshowTimer); slideshowTimer = null }
}
function toggleSlideshow() {
  if (slideshowActive.value) stopSlideshow(); else startSlideshow()
}
function scheduleSlideshowNext() {
  if (slideshowTimer) clearTimeout(slideshowTimer)
  slideshowTimer = setTimeout(() => {
    if (!props.isOpen || !slideshowActive.value) return
    navigateNext()
    scheduleSlideshowNext()
  }, _slideshowInterval.value)
}

/* ───────── Tag operations ───────── */
function addTag(tag: string) {
  if (!currentFile.value) return
  const file = currentFile.value
  const currentTags = parseTags(file.tags || '')
  if (currentTags.includes(tag)) return
  currentTags.push(tag)
  const joined = currentTags.join(',')
  if (props.onSaveTags) {
    props.onSaveTags(file.path, joined).then(data => {
      if (data && data.ok !== false) {
        file.tags = joined
        if (props.galleryRefreshFn) props.galleryRefreshFn(file.path, joined)
      }
    }).catch((e: unknown) => { console.error('Failed to save tag:', e) })
  }
}
function removeTag(tag: string) {
  if (!currentFile.value) return
  const file = currentFile.value
  const newTags = parseTags(file.tags || '').filter(t => t !== tag)
  const joined = newTags.join(',')
  if (props.onSaveTags) {
    props.onSaveTags(file.path, joined).then(data => {
      if (data && data.ok !== false) {
        file.tags = joined
        if (props.galleryRefreshFn) props.galleryRefreshFn(file.path, joined)
      }
    }).catch((e: unknown) => { console.error('Failed to delete tag:', e) })
  }
}

/* ───────── Video controls ───────── */
function toggleVideoPlay() {
  const media = mediaRef.value
  if (!media) return
  const v = media.querySelector('video') as HTMLVideoElement | null
  if (!v) return
  if (v.paused) v.play().catch(() => {}); else v.pause()
}
function toggleVideoFullscreen() {
  const video = videoElement.value
  if (!video) return
  if (document.fullscreenElement) document.exitFullscreen()
  else video.requestFullscreen()
}
function seekVideo(value: number) {
  const video = videoElement.value
  if (video) video.currentTime = value
}
function setVideoVolume(value: number) {
  videoVolume.value = value
  const media = mediaRef.value
  if (!media) return
  const v = media.querySelector('video') as HTMLVideoElement | null
  if (v) v.volume = value
}
function formatTime(s: number): string {
  if (!s || !isFinite(s)) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

/* ───────── Download / Open source ───────── */
function handleDownload(file: LightboxFile) {
  if (props.onDownload) props.onDownload(file)
}
function handleToolbarDownload(file: Record<string, unknown>) {
  return handleDownload(file as LightboxFile)
}
function openSource(file?: LightboxFile): string | null {
  const f = file || currentFile.value
  if (!f) return null
  if (props.onOpenSource) {
    const url = props.onOpenSource(f)
    if (url) { window.open(url, '_blank'); return url }
    return null
  }
  if (props.tagPanel && f.path) {
    const paths = _getVisualOrderFn()
    const orderParam = paths.length > 1 ? '&order=' + encodeURIComponent(paths.join('|')).slice(0, 8000) : ''
    const url = '/mediavault/view?path=' + encodeURIComponent(f.path) + orderParam
    window.open(url, '_blank')
    return url
  }
  return null
}

/* ───────── onImgLoad bridge for zoom overlay images ───────── */
function onImgLoad(i: number, e: Event) {
  const img = e.target as HTMLImageElement
  if (!img || !img.isConnected) {
    nextTick(() => {
      const retry = e.target as HTMLImageElement
      if (retry?.isConnected) onMediaLoad(e)
      retry?.setAttribute('loaded', '')
      const wrap = img.closest('.lb-img-wrap')
      wrap?.classList.add('lb-loaded')
    })
    return
  }
  onMediaLoad(e)
  img.setAttribute('loaded', '')
  const wrap = img.closest('.lb-img-wrap')
  wrap?.classList.add('lb-loaded')
}

/* ───────── Shell escape dispatch ───────── */
function onShellEscape() {
  if (showShortcutsHelp.value) { showShortcutsHelp.value = false; return }
  if (isZoomed.value) {
    exitZoom()
    return
  }
  if (document.fullscreenElement) return
  doClose()
}

/* ───────── Open / Close ───────── */
function doOpen(_index: number) {
  resetZoom()
  toolbarHidden.value = true
  if (!isOpenReady.value) { isOpenReady.value = false; nextTick(() => { isOpenReady.value = true }) }
  cancelHideTimer()
  try { history.pushState({ lightbox: true }, '') } catch { /* noop */ }
  const overlay = overlayRef.value
  if (overlay) {
    overlay.classList.add('initial-open')
    if (currentFile.value?.path) {
      const thumbEl = document.querySelector(`.gallery-item[data-path="${currentFile.value.path}"]`)
      if (thumbEl) overlay.classList.add('lb-zoom-from-thumb')
      else overlay.classList.remove('lb-zoom-from-thumb')
    }
  }
  nextTick(() => {
    initSizeBox()
    preloadImages()
    if (contentRO && contentRef.value) {
      contentRO.disconnect()
      contentRO.observe(contentRef.value)
    }
  })
}
function preloadImages() {
  const data = props.data
  if (!data || !data.length) return
  const prev = data[props.currentIndex - 1]
  if (prev?.path) { const img = new Image(); img.src = _mediaUrlFn(prev.path) }
  const next = data[props.currentIndex + 1]
  if (next?.path) { const img = new Image(); img.src = _mediaUrlFn(next.path) }
}
function doClose() {
  document.body.style.overflow = ''
  stopSlideshow()
  exitZoom()
  stopVideoPlayback()
  cancelHideTimer()
  isOpenReady.value = false
  const overlay = overlayRef.value
  if (overlay) {
    overlay.classList.add('closing')
    setTimeout(() => {
      try { history.back() } catch { /* noop */ }
      emit('update:isOpen', false)
      emit('close')
      if (props.onClose) props.onClose()
    }, 200)
  } else {
    emit('update:isOpen', false)
    emit('close')
    if (props.onClose) props.onClose()
  }
}

/* ───────── Toolbar position ───────── */
function updateToolbarPos() {
  toolbarPos.value = { bottom: '8px', left: '50%', transform: 'translateX(-50%)' }
}
function scheduleToolbarPos() { updateToolbarPos() }

/* ───────── Overlay click ───────── */
function onOverlayClick(e: MouseEvent) {
  if (isZoomed.value) return
  const target = e.target as HTMLElement
  if (target === overlayRef.value || target === e.currentTarget || target.closest('.sl-overlay-bg')) {
    if (Date.now() - lastDragTime > 200) doClose()
  }
}

/* ───────── Overlay drag & wheel (zoom mode) ───────── */
function onOverlayMouseDown(e: MouseEvent) {
  if (e.button !== 0) return
  isDragging.value = true
  dragStarted = false
  dragStartX = e.clientX
  dragStartY = e.clientY
  e.preventDefault()
}
function onOverlayMouseMove(e: MouseEvent) {
  resetHideTimer()
  if (!isDragging.value) return
  const dx = e.clientX - dragStartX
  const dy = e.clientY - dragStartY
  if (!dragStarted && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) dragStarted = true
  if (dragStarted) {
    overlayX.value += dx / overlayScale.value
    overlayY.value += dy / overlayScale.value
    dragStartX = e.clientX
    dragStartY = e.clientY
  }
}
function onOverlayMouseUp() {
  isDragging.value = false
  if (!dragStarted) exitZoom()
}
function onOverlayWheel(e: WheelEvent) {
  e.preventDefault()
  const factor = e.deltaY > 0 ? 0.9 : 1.1
  const newScale = Math.max(0.3, Math.min(10, overlayScale.value * factor))
  const img = (e.currentTarget as HTMLElement).querySelector('.zoom-overlay-img') as HTMLElement | null
  if (img) {
    const rect = img.getBoundingClientRect()
    // Zoom to cursor: skip when coordinates are unavailable (headless/layout-less DOM)
    if (Number.isFinite(e.clientX) && Number.isFinite(rect.width)) {
      const mouseX = e.clientX - rect.left - rect.width / 2
      const mouseY = e.clientY - rect.top - rect.height / 2
      overlayX.value = mouseX - (mouseX - overlayX.value) * (newScale / overlayScale.value)
      overlayY.value = mouseY - (mouseY - overlayY.value) * (newScale / overlayScale.value)
    }
  }
  overlayScale.value = newScale
}

/* ───────── Overlay touch (zoom mode) ───────── */
function onOverlayTouchStart(e: TouchEvent) {
  if (e.touches.length === 2) {
    const dx = e.touches[0].clientX - e.touches[1].clientX
    const dy = e.touches[0].clientY - e.touches[1].clientY
    overlayPinchStartDist = Math.sqrt(dx * dx + dy * dy)
    overlayPinchStartScale = overlayScale.value
    overlayTouchMoved = true
  } else if (e.touches.length === 1) {
    overlayTouchStartX = e.touches[0].clientX
    overlayTouchStartY = e.touches[0].clientY
    overlayTouchMoved = false
    isDragging.value = true
    dragStarted = false
    dragStartX = e.touches[0].clientX
    dragStartY = e.touches[0].clientY
  }
}
function onOverlayTouchMove(e: TouchEvent) {
  if (e.touches.length === 2 && overlayPinchStartDist > 0) {
    e.preventDefault()
    const dx = e.touches[0].clientX - e.touches[1].clientX
    const dy = e.touches[0].clientY - e.touches[1].clientY
    const dist = Math.sqrt(dx * dx + dy * dy)
    const ratio = dist / overlayPinchStartDist
    const newScale = Math.max(0.3, Math.min(10, overlayPinchStartScale * ratio))
    const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2
    const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2
    overlayX.value = midX - (midX - overlayX.value) * (newScale / overlayScale.value)
    overlayY.value = midY - (midY - overlayY.value) * (newScale / overlayScale.value)
    overlayScale.value = newScale
  } else if (e.touches.length === 1 && isDragging.value) {
    const dx = e.touches[0].clientX - dragStartX
    const dy = e.touches[0].clientY - dragStartY
    if (!dragStarted && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) { dragStarted = true; overlayTouchMoved = true }
    if (dragStarted) {
      overlayX.value += dx / overlayScale.value
      overlayY.value += dy / overlayScale.value
      dragStartX = e.touches[0].clientX
      dragStartY = e.touches[0].clientY
    }
  }
}
function onOverlayTouchEnd(_e: TouchEvent) {
  isDragging.value = false
  overlayPinchStartDist = 0
  if (!overlayTouchMoved) exitZoom()
}

/* ───────── Window resize ───────── */
function onResize() {
  if (resizeRAF !== null) cancelAnimationFrame(resizeRAF)
  resizeRAF = requestAnimationFrame(() => {
    if (props.isOpen && !isZoomed.value) {
      // manga/gallery: keep the SPREAD aspect — sizeAuto reads the first
      // .manga-page img and would collapse the box to a single photo.
      if (mode.value === 'manga' || mode.value === 'gallery') applyPreSize()
      else sizeAuto()
    }
    if (props.isOpen && !isZoomed.value) updateToolbarPos()
  })
}

/* ───────── Watch ───────── */
watch(() => props.isOpen, (open) => {
  if (!open) { stopVideoPlayback(); return }
  mediaLoaded.value = false
  imgLoadedSet.clear()
  if (props.currentIndex >= 0) doOpen(props.currentIndex)
})
watch(() => props.currentIndex, () => {
  mediaLoaded.value = false
  imgLoadedSet.clear()
  videoKey.value++
  if (props.isOpen) doOpen(props.currentIndex)
})
watch(() => props.tagPanel, () => { nextTick(scheduleToolbarPos) })
watch(() => props.zoomMode, (val) => {
  if (val && props.isOpen && !isZoomed.value) {
    nextTick(() => {
      if (mode.value === 'manga' || mode.value === 'gallery') {
        isZoomed.value = true
      } else {
        toggleZoom()
      }
    })
  }
})
watch(() => currentFile.value, () => {
  currentSpreadIndex.value = 0
  // nextTick: contentRef is only mounted after render (overlay v-if)
  nextTick(applyPreSize)
}, { immediate: true })
// Re-apply when page sizes arrive late (async gallery fetch) or mode flips
watch([pageSizes, mode], () => { applyPreSize() })
// Волна F1: viewport изменился (RO-событие) → пере-считать размер контейнера.
// Дублирует window-resize onResize, но гарантирует сходимость и когда RO
// срабатывает раньше/позже события resize.
watch([viewport.width, viewport.height], () => {
  if (props.isOpen && !isZoomed.value) {
    if (mode.value === 'manga' || mode.value === 'gallery') applyPreSize()
    else sizeAuto()
    updateToolbarPos()
  }
})

/* ───────── Lifecycle ───────── */
function onDocumentFullscreenChange(): void {
  isFullscreen.value = !!document.fullscreenElement
}

onMounted(() => {
  window.addEventListener('resize', onResize)
  contentRO = new ResizeObserver(() => { if (!isZoomed.value) updateToolbarPos() })
})
onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  cancelHideTimer()
  if (slideshowTimer) { clearTimeout(slideshowTimer); slideshowTimer = null }
  if (resizeRAF !== null) cancelAnimationFrame(resizeRAF)
  contentRO?.disconnect()
  contentRO = null
})
</script>

<template>
  <Teleport to="body">
    <!-- Renderless keyboard + fullscreenchange handler -->
    <LightboxShell
      :isOpen="!!(isOpen && !!currentFile)"
      :prefix="p"
      :mode="mode"
      :isVideo
      :isZoomed
      @escape="onShellEscape"
      @navigate-prev="onShellNavigatePrev"
      @navigate-next="onShellNavigateNext"
      @page-up="onShellPageUp"
      @page-down="onShellPageDown"
      @zoom-in="onShellZoomIn"
      @zoom-out="onShellZoomOut"
      @zoom-reset="resetZoomToOriginal"
      @toggle-slideshow="toggleSlideshow"
      @fullscreen-change="onDocumentFullscreenChange"
      @toggle-help="showShortcutsHelp = !showShortcutsHelp"
      @video-toggle-play="toggleVideoPlay"
      @go-first="goFirst"
      @go-last="goLast"
    />
    <div
      v-if="isOpen && currentFile"
      :id="p + 'Overlay'"
      ref="overlayRef"
      class="shared-lightbox"
      :class="{ open: isOpenReady }"
      role="dialog"
      aria-modal="true"
      :aria-label="ariaLabel"
      @click="onOverlayClick"
      @mousemove="resetHideTimer"
    >
      <div class="sl-overlay-bg"></div>

      <!-- Close button -->
      <button :id="p + 'Close'" class="lightbox-close" @click="doClose" aria-label="Close lightbox">
        <PhX :size="20" weight="bold" />
      </button>

      <!-- Content area -->
      <div ref="contentRef" class="lightbox-content" :class="{ 'lb-pulse': pulseActive }">
        <!-- Media area -->
        <div
          ref="mediaRef"
          :id="p + 'Media'"
          class="lightbox-media"
          :class="{ 'nav-fading': navFading, 'slide-next': navFading && slideDirection === 1, 'slide-prev': navFading && slideDirection === -1, 'lb-loading': !mediaLoaded && !isZoomed && mode === 'default' }"
        >
          <LightboxManga
            v-if="mode === 'manga'"
            ref="mangaRef"
            :pageUrls :pageTypes :pagePosters :title="galleryTitle"
            @toggle-zoom="toggleZoom"
            @toggle-help="showShortcutsHelp = !showShortcutsHelp"
            @update:current-spread="currentSpreadIndex = $event"
            @media-loaded="onMangaMediaLoaded"
            @media-error="onMangaMediaError"
          />
          <LightboxGallery v-else-if="mode === 'gallery'" :pageUrls :pageTypes :pagePosters :title="galleryTitle" @page-up="navigatePrev" @page-down="navigateNext" />
          <template v-else>
            <!-- Navigation arrows/zones -->
            <template v-if="arrowNav">
              <button class="lb-arrow left" :id="p + 'ArrowLeft'" title="Previous" @click.stop="navigatePrev">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M15 18l-6-6 6-6"/></svg>
              </button>
              <button class="lb-arrow right" :id="p + 'ArrowRight'" title="Next" @click.stop="navigateNext">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M9 18l6-6-6-6"/></svg>
              </button>
            </template>
            <template v-else>
              <div class="lb-nav-zone left" :id="p + 'NavLeft'" @click.stop="navigatePrev"></div>
              <div class="lb-nav-zone right" :id="p + 'NavRight'" @click.stop="navigateNext"></div>
            </template>

            <!-- Video -->
            <video
              :key="videoKey"
              v-if="isVideo && mediaUrl"
              :src="mediaUrl"
              :poster="videoPoster"
              autoplay
              style="max-width:100%;max-height:100%;display:block;object-fit:contain"
              @loadeddata="onMediaLoad"
              @timeupdate="(e) => { const v = e.target as HTMLVideoElement; videoCurrentTime = v.currentTime; videoDuration = v.duration || 0 }"
              @play="videoPlaying = true"
              @pause="videoPlaying = false"
              @click="toggleVideoPlay"
      @dblclick="toggleVideoFullscreen"
      @keydown.space.prevent="toggleVideoPlay"
      @error="onVideoError"
      ref="videoElement"
            ></video>

            <!-- Image -->
            <div v-if="!isVideo" class="zoom-canvas" :class="{ 'multi-page': isMultiPage && isDesktop }">
              <div v-for="(item, i) in multiItems" :key="i" class="lb-img-wrap">
                <img
                  :src="_mediaUrlFn(item.path)"
                  class="zoom-fit"
                  :alt="esc(_nameFn(item))"
                  @load="onImgLoad(i, $event)"
                  @error="onImgError(i)"
                />
              </div>
            </div>
          </template>
          <!-- Toolbar -->
          <LightboxToolbar
            v-if="!isZoomed"
            :prefix="p"
            :isVideo
            :zoomPercent
            :positionText
            :slideshowActive
            :toolbarPos
            :toolbarHidden
            :mediaLoaded
            :isZoomed
            :showOpenSource
            :videoPlaying
            :isVideoFullscreen
            :videoCurrentTime
            :videoDuration
            :videoVolume
            :currentFile
            :downloadLabelFn="toolbarDownloadLabelFn"
            @zoom-toggle="toggleZoom"
            @zoom-in="zoomIn"
            @zoom-out="zoomOut"
            @zoom-reset="resetZoomToOriginal"
            @slideshow-toggle="toggleSlideshow"
            @download="handleToolbarDownload"
            @open-source="openSource"
            @video-toggle-play="toggleVideoPlay"
            @video-toggle-fullscreen="toggleVideoFullscreen"
            @video-seek="seekVideo"
            @video-volume="setVideoVolume"
          />
        </div>

        <!-- Tag panel -->
        <LightboxPanel
          v-if="tagPanel"
          :file="currentFile"
          :readonly
          :hexToRgba="_hexToRgba"
          :getCatListFn="_getCatListFn"
          :getTagCategoryNameFn="_getTagCategoryNameFn"
          :getFilteredDataFn="_getFilteredDataFn"
          :downloadLabelFn
          :nameFn="_nameFn"
          :onDownload="panelOnDownload"
          :onOpenSource
          :onTagClick
          :onSearchByTag
          :gallerySetSearchFn
          :galleryApplyFilterFn
          :prefix="p"
          :isAdmin
          :tagsByCategory="currentTagsByCategory"
          @add-tag="addTag"
          @remove-tag="removeTag"
          @download="handleDownload"
          @open-source="openSource"
        />
      </div>

      <!-- Zoom overlay (FLIP zoom, unified for all modes) -->
      <div
        v-if="isZoomed"
        class="zoom-overlay"
        :class="{ grabbing: isDragging, exiting: overlayExiting }"
        @click.self="exitZoom"
        @mousemove="onOverlayMouseMove"
        @mouseup="onOverlayMouseUp"
        @wheel.prevent="onOverlayWheel"
        @dblclick.stop="resetZoomToOriginal"
        @contextmenu.prevent
        @touchstart="onOverlayTouchStart"
        @touchmove="onOverlayTouchMove"
        @touchend="onOverlayTouchEnd"
      >
        <div
          v-if="!isVideo"
          class="zoom-overlay-canvas"
          :class="[{ 'multi-page': isMultiPage && isDesktop }, { 'flip-active': flipActive, 'flip-no-transition': flipNoTransition }]"
          :style="{ transform: overlayTransform }"
        >
          <template v-if="mode === 'manga' || mode === 'gallery'">
            <div v-for="(page, i) in currentSpreadPages" :key="i" class="lb-img-wrap">
              <video
                v-if="page.type === 'video'"
                :src="_mediaUrlFn(page.url)"
                :poster="page.poster ? _mediaUrlFn(page.poster) : undefined"
                class="zoom-overlay-img"
                controls
                @mousedown="onOverlayMouseDown"
                @error="onZoomOverlayVideoError"
              />
              <img
                v-else
                :src="_mediaUrlFn(page.url)"
                class="zoom-overlay-img"
                :alt="esc(_nameFn(currentFile!))"
                @load="onImgLoad(i, $event)"
                @error="() => imgLoadedSet.add(i)"
                @mousedown="onOverlayMouseDown"
              />
            </div>
          </template>
          <div v-else v-for="(item, i) in multiItems" :key="i" class="lb-img-wrap">
            <img
              :src="_mediaUrlFn(item.path)"
              class="zoom-overlay-img"
              :alt="esc(_nameFn(item))"
              @load="onImgLoad(i, $event)"
              @error="() => imgLoadedSet.add(i)"
              @mousedown="onOverlayMouseDown"
            />
          </div>
        </div>
      </div>

      <!-- Zoom overlay toolbar -->
      <LightboxToolbar
        v-if="isZoomed"
        :prefix="p"
        :isVideo
        :zoomPercent
        :positionText
        :slideshowActive
        :toolbarPos
        :toolbarHidden
        :mediaLoaded
        :isZoomed
        :showOpenSource
        :videoPlaying
        :isVideoFullscreen
        :videoCurrentTime
        :videoDuration
        :videoVolume
        :currentFile
        :downloadLabelFn="toolbarDownloadLabelFn"
        @zoom-toggle="toggleZoom"
        @zoom-in="zoomIn"
        @zoom-out="zoomOut"
        @zoom-reset="resetZoomToOriginal"
        @slideshow-toggle="toggleSlideshow"
        @download="handleToolbarDownload"
        @open-source="openSource"
        @video-toggle-play="toggleVideoPlay"
        @video-toggle-fullscreen="toggleVideoFullscreen"
        @video-seek="seekVideo"
        @video-volume="setVideoVolume"
      />

      <!-- Keyboard shortcuts help -->
      <div v-if="showShortcutsHelp" class="lb-shortcuts-overlay" @click.self="showShortcutsHelp = false">
        <div class="lb-shortcuts-panel">
          <div class="lb-shortcuts-header">
            <h3>Keyboard Shortcuts</h3>
            <button @click="showShortcutsHelp = false">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 6L6 18M6 6l12 12"/></svg>
            </button>
          </div>
          <div class="lb-shortcuts-grid">
            <div class="lb-shortcut"><kbd>PgUp</kbd><kbd>PgDn</kbd><span>Prev/Next file</span></div>
            <div class="lb-shortcut"><kbd>&larr;</kbd><kbd>&rarr;</kbd><span>Prev/Next spread (manga) / file (gallery/default)</span></div>
            <div class="lb-shortcut"><kbd>Space</kbd><span>Pause video</span></div>
            <div class="lb-shortcut"><kbd>+</kbd> / <kbd>-</kbd><span>Zoom in/out</span></div>
            <div class="lb-shortcut"><kbd>0</kbd><span>Reset zoom</span></div>
            <div class="lb-shortcut"><kbd>S</kbd><span>Toggle slideshow</span></div>
            <div class="lb-shortcut"><kbd>?</kbd><span>Show this help</span></div>
            <div class="lb-shortcut"><kbd>Esc</kbd><span>Close / Exit zoom</span></div>
            <div class="lb-shortcut"><kbd>Home</kbd><span>First item</span></div>
            <div class="lb-shortcut"><kbd>End</kbd><span>Last item</span></div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style>
/* ─── Lightbox styles (non-scoped, injected globally) ─── */
.shared-lightbox{position:fixed;top:0;left:0;width:100%;height:100%;z-index:10001;display:flex;align-items:center;justify-content:center;opacity:0;pointer-events:none;transition:opacity .18s ease,transform .18s ease;transform:scale(.96)}
.shared-lightbox.open{opacity:1;pointer-events:auto;transform:scale(1)}
.shared-lightbox.closing{opacity:0;transform:scale(.96)}
.shared-lightbox.initial-open{transform:none!important;transition:opacity .18s ease!important}
.shared-lightbox .lightbox-close{position:absolute;top:16px;right:16px;z-index:20;background:rgba(0,0,0,.3);border:none;color:#fff;width:36px;height:36px;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px)}
.shared-lightbox .lightbox-close:hover{background:rgba(255,255,255,.2)}
.shared-lightbox .sl-overlay-bg{position:absolute;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.55);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);pointer-events:none}
.shared-lightbox .lightbox-content{flex-shrink:0;display:flex;flex-direction:row;position:relative;max-width:95vw;overflow:hidden;border-radius:12px;background:rgba(32,32,32,0.85);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);box-shadow:0 8px 40px rgba(0,0,0,.5)}
.shared-lightbox .lightbox-content.lb-flex-col{flex-direction:column}
.shared-lightbox .lightbox-content{transition:width .25s ease,height .25s ease}
.shared-lightbox.initial-open .lightbox-content{transition:none}
.shared-lightbox .lightbox-media{flex:1;min-width:0;display:flex;align-items:center;justify-content:center;position:relative;min-height:200px}
.shared-lightbox .lightbox-media video{max-width:100%;max-height:100%;display:block;color-scheme:dark}
.shared-lightbox .lightbox-media img{display:block;user-select:none;-webkit-user-drag:none}
.shared-lightbox .lightbox-media img.zoom-fit{max-width:100%;max-height:100%;object-fit:contain;box-shadow:0 4px 24px rgba(0,0,0,0.4),0 1px 4px rgba(0,0,0,0.2);pointer-events:none}
/* Loading shimmer for lightbox images */
.lb-img-wrap{position:relative;overflow:hidden;background:rgba(255,255,255,0.04);border-radius:4px}
.lb-img-wrap::before{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent 0%,rgba(255,255,255,0.08) 50%,transparent 100%);background-size:200% 100%;animation:lb-shimmer 1.5s infinite;pointer-events:none;z-index:1}
.lb-img-wrap.lb-loaded::before{animation:none;opacity:0}
/* Static pre-load bg hides once the image is loaded (no light glow around non-fullscreen photos) */
.lb-img-wrap.lb-loaded{background:transparent}
@keyframes lb-shimmer{0%{background-position:-200% 0}100%{background-position:200% 0}}
.lb-img-wrap img{opacity:0;transition:opacity .3s ease}
.lb-img-wrap img[loaded]{opacity:1}
.shared-lightbox .lb-metadata{height:100%;overflow-y:auto;width:320px;flex-shrink:0}
.lb-nav-zone{position:absolute;top:0;bottom:0;width:15%;z-index:5;cursor:pointer}
.lb-nav-zone.left{left:0}
.lb-nav-zone.right{right:0}
.lb-arrow{position:absolute;top:50%;z-index:10;transform:translateY(-50%);width:40px;height:40px;border:none;background:rgba(0,0,0,.4);color:#fff;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s,transform .15s;-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);opacity:0}
.shared-lightbox.open .lb-arrow{opacity:1}
.lb-arrow:hover{background:rgba(0,0,0,.7);transform:translateY(-50%) scale(1.1)}
.lb-arrow.left{left:2vw}
.lb-arrow.right{right:2vw}
@media(max-width:768px){.lb-arrow{width:32px;height:32px}.lb-arrow.left{left:1vw}.lb-arrow.right{right:1vw}}
.shared-lightbox .lightbox-toolbar{position:absolute;bottom:8px;left:50%;transform:translateX(-50%);z-index:20;display:flex;justify-content:center;align-items:center;gap:6px;background:rgba(0,0,0,.65);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.15);padding:6px 10px;border-radius:10px;box-shadow:0 4px 20px rgba(0,0,0,.4);transition:opacity .4s ease, width .3s ease, padding .3s ease;flex-shrink:0}
.shared-lightbox .lightbox-toolbar.lb-zoom-toolbar{position:fixed!important;bottom:8px!important;left:50%!important;transform:translateX(-50%)!important;z-index:10002}
.shared-lightbox .zoom-overlay .lightbox-toolbar{position:fixed;bottom:8px;left:50%;transform:translateX(-50%);z-index:10002}
.shared-lightbox .lightbox-toolbar.lb-toolbar-hidden{opacity:0;pointer-events:none}
.shared-lightbox .lightbox-toolbar.lb-video-toolbar{padding:6px 14px;gap:8px;max-width:520px}
.shared-lightbox .lightbox-toolbar button{background:transparent;border:none;color:rgba(255,255,255,.8);width:30px;height:30px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s}
.shared-lightbox .lightbox-toolbar button:hover{background:rgba(255,255,255,.12);color:#fff}
.shared-lightbox .lightbox-toolbar .zoom-level{color:rgba(255,255,255,.5);font-size:11px;min-width:36px;text-align:center;font-variant-numeric:tabular-nums}
.shared-lightbox .lightbox-toolbar .lb-pos{color:rgba(255,255,255,.5);font-size:11px;min-width:80px;text-align:center;font-variant-numeric:tabular-nums}
.shared-lightbox .lb-download-btn{background:var(--surface2,#333);border:1px solid var(--border,#444);border-radius:6px;padding:4px 10px;cursor:pointer;color:var(--text,#eee);font-size:16px;line-height:1;transition:all .15s}
.shared-lightbox .lb-download-btn:hover{background:var(--accent,#4a9eff);color:#fff;border-color:var(--accent,#4a9eff)}
.shared-lightbox .lightbox-content.lb-pulse{animation:lbPulse .25s ease}

.shared-lightbox.lb-zoom-from-thumb .lightbox-content{animation:lbZoomFromThumb .25s cubic-bezier(0.22,1,0.36,1) forwards}
.shared-lightbox:not(.lb-zoom-from-thumb).open .lightbox-content{animation:lbPopIn .18s ease-out forwards}
@keyframes lbZoomFromThumb{from{transform:scale(0.25);opacity:1}to{transform:scale(1);opacity:1}}
@keyframes lbPopIn{from{transform:scale(0.88);opacity:0.4}to{transform:scale(1);opacity:1}}
@keyframes lbPulse{0%{transform:scale(1)}50%{transform:scale(1.005)}100%{transform:scale(1)}}

/* Zoom overlay */
.zoom-overlay{position:fixed;inset:0;z-index:9998;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center;animation:fadeIn .3s ease;cursor:grab}
.zoom-overlay.exiting{animation:zoomOut .2s ease forwards}
.zoom-overlay.grabbing{cursor:grabbing}
@keyframes fadeIn{from{opacity:0}to{opacity:1}}
@keyframes zoomOut{from{opacity:1;transform:scale(1)}to{opacity:0;transform:scale(0.85)}}
.zoom-overlay.grabbing .zoom-overlay-img{cursor:grabbing;transition:none}

@media(max-width:768px){
.shared-lightbox{align-items:flex-start;overflow-y:auto}
.shared-lightbox .lightbox-content{max-width:100vw;border-radius:0;border:none;flex-direction:column}
.shared-lightbox .lightbox-toolbar{font-size:12px;padding:4px 8px}
.shared-lightbox .lightbox-toolbar button{font-size:13px;padding:4px 8px}
.shared-lightbox .lightbox-close{top:8px;right:8px;width:36px;height:36px}
.lb-nav-zone{display:block}
}

/* Multi-page canvas */
.zoom-canvas{flex-shrink:0;display:flex;align-items:center;justify-content:center;gap:4px;width:100%;max-width:100%;height:100%;padding:0 4vw;box-sizing:border-box}
.zoom-canvas.multi-page{flex-direction:row}
.zoom-canvas .zoom-fit{max-width:100%;max-height:100%;object-fit:contain}
.zoom-canvas.multi-page .zoom-fit{max-width:50%}
.lb-img-wrap{height:100%;display:flex;align-items:center;justify-content:center}
.shared-lightbox .lightbox-media{transition:opacity .18s ease,transform .18s ease,background .4s ease,box-shadow .4s ease;position:relative}
.shared-lightbox .lightbox-media.nav-fading{opacity:0}
.shared-lightbox .lightbox-media.nav-fading.slide-next{transform:translateX(-30px)}
.shared-lightbox .lightbox-media.nav-fading.slide-prev{transform:translateX(30px)}
/* Волна C: акцентное свечение области медиа, пока контент не загружен (класс снимается после onMediaLoad → transition гаснет) */
.lightbox-media.lb-loading{background:var(--accent-glow);box-shadow:inset 0 0 80px var(--accent-glow)}
.zoom-overlay-canvas{position:fixed;z-index:9999;top:50%;left:50%;display:flex;gap:4px;align-items:center;justify-content:center;transform-origin:center center;transition:transform .3s cubic-bezier(0.16,1,0.3,1),opacity .3s}
.zoom-overlay-canvas.multi-page{flex-direction:row}
.zoom-overlay-canvas.flip-no-transition{transition:none!important}
.zoom-overlay-canvas .zoom-overlay-img{max-width:50vw;max-height:90vh;object-fit:contain;cursor:grab;user-select:none;-webkit-user-drag:none}


.lb-shortcuts-overlay{position:fixed;inset:0;z-index:10002;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6);backdrop-filter:blur(6px);animation:fadeIn .15s ease}
.lb-shortcuts-panel{background:rgba(40,40,40,.95);border:1px solid rgba(255,255,255,.15);border-radius:12px;padding:20px 24px;min-width:280px;max-width:360px;box-shadow:0 8px 40px rgba(0,0,0,.5);backdrop-filter:blur(12px)}
.lb-shortcuts-header{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}
.lb-shortcuts-header h3{margin:0;font-size:15px;color:#e0e0e0}
.lb-shortcuts-header button{background:none;border:none;color:rgba(255,255,255,.6);cursor:pointer;padding:4px;border-radius:4px;display:flex}
.lb-shortcuts-header button:hover{color:#fff}
.lb-shortcuts-grid{display:flex;flex-direction:column;gap:6px}
.lb-shortcut{display:flex;align-items:center;gap:8px;font-size:13px;color:rgba(255,255,255,.7)}
.lb-shortcut span{flex:1}
.lb-shortcut kbd{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.2);border-radius:4px;padding:2px 7px;font-family:inherit;font-size:12px;color:#e0e0e0;min-width:24px;text-align:center}
</style>
