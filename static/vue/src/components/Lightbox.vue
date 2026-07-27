<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import {
  PhX, PhCaretLeft, PhCaretRight, PhDownloadSimple,
  PhMagnifyingGlassPlus, PhMinus, PhPlus,
  PhRectangle, PhArrowSquareOut,
  PhSpeakerSimpleHigh, PhCornersIn, PhCornersOut,
  PhPause, PhPlay
} from '@phosphor-icons/vue'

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
  [key: string]: unknown
}
export interface CatItem { name: string; color: string }

/* ───────── Props ───────── */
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
  onRenderMedia?: ((file: LightboxFile, mediaEl: HTMLElement, instance: unknown) => boolean | void) | null
  onOpenSource?: ((file: LightboxFile) => string | null) | null
  slideshowInterval?: number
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

/* Proxy-url fallback for external (http) URLs.
   1. Try /api/media?path=<url> (proxy) first.
   2. If proxy returns non-2xx → fall back to the direct URL on next render.
   Uses a reactive Map so Vue re-renders when probe results arrive.        */
const _proxyUrlStatus = reactive(new Map<string, boolean>()) // path → proxyOk

const _mediaUrlFn = props.mediaUrlFn || ((path: string) => {
  if (!path || !path.trim()) return ''
  /* Local paths — unchanged behaviour, always proxy */
  if (!path.startsWith('http://') && !path.startsWith('https://')) {
    const b = (window as any).CONFIG?.cacheBuster
    return '/api/media?path=' + encodeURIComponent(path) + (b ? '&cb=' + b : '')
  }

  /* External URLs — return direct URL if proxy already known to fail */
  if (_proxyUrlStatus.get(path) === false) {
    return path
  }

  /* Build proxy URL (used by default) */
  const b = (window as any).CONFIG?.cacheBuster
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

/* ───────── Internal state ───────── */
const isZoomed = ref(false)
const overlayScale = ref(1)
const overlayX = ref(0)
const overlayY = ref(0)
const isDragging = ref(false)
let dragStartX = 0
let dragStartY = 0
let dragStarted = false
const deleteMode = ref(false)
const deleteSelected = ref<string[]>([])
const toolbarHidden = ref(false)
const autocompleteItems = ref<{ tag: string; color: string }[]>([])
const showAutocomplete = ref(false)
const tagInputValue = ref('')
const uniqueId = ref(Date.now())
const isOpenReady = ref(false)
const navFading = ref(false)
const pulseActive = ref(false)
const slideDirection = ref(0) // 0=none, 1=next, -1=prev
const mediaLoaded = ref(false)
const renderMediaHandled = ref(false)
const imgLoadedSet = reactive(new Set<number>())
const slideshowActive = ref(false)
const showShortcutsHelp = ref(false)
let slideshowTimer: ReturnType<typeof setTimeout> | null = null
const toolbarPos = ref<Record<string, string>>({ bottom: '20px', left: '50%', transform: 'translateX(-50%)' })
let contentRO: ResizeObserver | null = null

/* ───────── FLIP zoom state ───────── */
const flipActive = ref(false)
const flipNoTransition = ref(false)
const flipSourceRect = ref<DOMRect | null>(null)
const flipTargetRect = ref<DOMRect | null>(null)
const overlayExiting = ref(false)

/* ───────── Refs ───────── */
const mediaRef = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const toolbarRef = ref<HTMLElement | null>(null)
const overlayRef = ref<HTMLElement | null>(null)
const tagInputRef = ref<HTMLInputElement | null>(null)
const lbContainerRef = ref<HTMLDivElement | null>(null)

/* ───────── Video state ───────── */
const videoPlaying = ref(false)
const videoCurrentTime = ref(0)
const videoDuration = ref(0)
const videoVolume = ref(1)
const videoElement = ref<HTMLVideoElement | null>(null)
const isVideoFullscreen = ref(false)

/* ───────── Drag state ───────── */
let dragState: {
  startX: number; startY: number
  scrollLeft: number; scrollTop: number
  startPanX: number; startPanY: number
  grabbed: boolean
} | null = null
let lastDragTime = 0

/* ───────── Touch state ───────── */
let touchStartX = 0
let touchStartY = 0
let touchStartTime = 0
let lastTapTime = 0
let pinchStartDist = 0
let pinchStartScale = 1

/* ───────── Overlay touch state ───────── */
let overlayTouchStartX = 0
let overlayTouchStartY = 0
let overlayPinchStartDist = 0
let overlayPinchStartScale = 1
let overlayTouchMoved = false

/* ───────── Timer state ───────── */
let hideTimer: ReturnType<typeof setTimeout> | null = null
let resizeRAF: number | null = null

/* ───────── Computed ───────── */
const p = computed(() => props.prefix || 'lb')
const currentFile = computed<LightboxFile | null>(() => {
  if (props.currentIndex >= 0 && props.currentIndex < props.data.length) {
    return props.data[props.currentIndex]
  }
  return null
})
const positionText = computed(() => {
  if (props.currentIndex < 0) return ''
  return `${props.currentIndex + 1} / ${props.data.length}`
})
const zoomPercent = computed(() => {
  if (isZoomed.value) return Math.round(overlayScale.value * 100) + '%'
  return '100%'
})
const isAdmin = computed(() => (window as any).CONFIG?.isAdmin === true)
const showOpenSource = computed(() => props.tagPanel || !!props.onOpenSource)
const panelWidth = computed(() => {
  if (!props.tagPanel) return 0
  const el = contentRef.value?.querySelector('.lightbox-panel')
  return el ? (el as HTMLElement).offsetWidth || 300 : 300
})
const hasVideoExt = (path: string) => {
  const ext = (path || '').split('.').pop()?.toLowerCase() || ''
  return ['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext)
}
const mediaUrl = computed(() => currentFile.value ? _mediaUrlFn(currentFile.value.path) : '')
const isVideo = computed(() => currentFile.value ? hasVideoExt(currentFile.value.path) : false)
const isMultiPage = computed(() => false)
const multiItems = computed<LightboxFile[]>(() => {
  if (!currentFile.value) return []
  if (!isMultiPage.value) return [currentFile.value]
  if (typeof window !== 'undefined' && window.innerWidth <= 768) return [currentFile.value]
  return [currentFile.value, props.data[props.currentIndex + 1]].filter(Boolean) as LightboxFile[]
})
const ariaLabel = computed(() => currentFile.value ? _nameFn(currentFile.value) : 'Media viewer')
const isDesktop = computed(() => typeof window !== 'undefined' && window.innerWidth > 768)

const toolbarZoomClass = computed(() => ({
  'lb-toolbar-hidden': toolbarHidden.value || !mediaLoaded.value,
  'lb-video-toolbar': isVideo.value,
  'lb-zoom-toolbar': isZoomed.value
}))

/* ───────── Slideshow computed ───────── */
const _slideshowInterval = computed(() => props.slideshowInterval || 3000)

/* ───────── Tag panel computed ───────── */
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

/* ───────── ID helpers ───────── */
function _id(name: string) {
  return p.value + name.charAt(0).toUpperCase() + name.slice(1)
}

/* ───────── onRenderMedia bridge ───────── */
const lbInstance = {
  _renderContent(force?: boolean) {
    if (force) {
      // Guard: if manga viewer already exists in DOM, skip re-render to prevent
      // Vue insertBefore crash (buildMangaViewer replaces innerHTML → Vue loses DOM refs)
      if (document.getElementById(p.value + 'MangaViewer')) return
      renderMediaHandled.value = false
      nextTick(() => tryRenderMedia())
    }
  },
  _id(suffix: string) { return p.value + suffix },
  _el(suffix: string) { return document.getElementById(p.value + suffix) },
  _sizeLb(w: number, h: number) { sizeLb(w, h) }
}

function tryRenderMedia() {
  if (!props.onRenderMedia || !currentFile.value || isVideo.value) return
  const el = mediaRef.value
  if (!el) return
  const result = props.onRenderMedia(currentFile.value, el, lbInstance)
  if (result === true) {
    renderMediaHandled.value = true
  } else if (result === false) {
    // result === false means "fetching async data" (NHentai/plugin gallery).
    // Keep renderMediaHandled = false so the default <img> canvas stays visible
    // as a loading placeholder. Do NOT aggressively reset it here.
    renderMediaHandled.value = false
  }
  // When result === undefined (no onRenderMedia match), leave renderMediaHandled as-is
}

/* ───────── Utility ───────── */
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
  cancelHideTimer()
  hideTimer = setTimeout(() => {
    toolbarHidden.value = true
  }, 2000)
}

function cancelHideTimer() {
  if (hideTimer !== null) { clearTimeout(hideTimer); hideTimer = null }
}

/* ───────── Zoom methods ───────── */
function resetZoom() {
  isZoomed.value = false
  overlayScale.value = 1
  dragState = null
  if (mediaRef.value) {
    mediaRef.value.style.alignItems = 'center'
    mediaRef.value.style.justifyContent = 'center'
    mediaRef.value.style.cursor = 'zoom-in'
    mediaRef.value.style.overflow = ''
  }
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
    // Animate toolbar back below content
    nextTick(scheduleToolbarPos)
  }, 200)
}

function toggleZoom() {
  if (isVideo.value) return
  if (isZoomed.value) {
    exitZoom()
    return
  }

  // Capture source position from the thumbnail image
  const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLElement | null
  if (img) {
    flipSourceRect.value = img.getBoundingClientRect()
  } else {
    flipSourceRect.value = null
  }

  isZoomed.value = true
  overlayScale.value = 1
  overlayX.value = 0
  overlayY.value = 0
  document.body.style.overflow = 'hidden'
  // Animate toolbar to bottom-center of viewport
  const tbH = toolbarRef.value?.offsetHeight || 40
  toolbarPos.value = { top: (window.innerHeight - tbH - 20) + 'px', left: '50%' }

  // After Vue renders the overlay, capture its position and start FLIP
  nextTick(() => {
    if (!flipSourceRect.value) return
    const canvasEl = document.querySelector('.zoom-overlay-canvas') as HTMLElement | null
    if (canvasEl) {
      const tgt = canvasEl.getBoundingClientRect()
      flipTargetRect.value = tgt
      flipActive.value = true
      flipNoTransition.value = true

      // Force layout, then remove no-transition and flip to animate to final position
      requestAnimationFrame(() => {
        flipNoTransition.value = false
        void document.body.offsetHeight // force reflow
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
    // Open zoom mode with photo scaled down (mirror of zoomIn)
    const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLElement | null
    if (img) {
      flipSourceRect.value = img.getBoundingClientRect()
    } else {
      flipSourceRect.value = null
    }
    isZoomed.value = true
    overlayScale.value = 0.7
    overlayX.value = 0
    overlayY.value = 0
    document.body.style.overflow = 'hidden'
    const tbH = toolbarRef.value?.offsetHeight || 40
    toolbarPos.value = { top: (window.innerHeight - tbH - 20) + 'px', left: '50%' }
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

function triggerPulse() {
  pulseActive.value = true
  setTimeout(() => { pulseActive.value = false }, 250)
}

/* ───────── Sizing ───────── */
function initSizeBox() {
  // Container sizes naturally from content — no forced height override.
  // sizeLb() sets explicit width/height after image loads.
}

function sizeLb(iw: number, ih: number) {
  if (!iw || !ih) return
  const maxH = window.innerHeight * 0.9
  const maxW = window.innerWidth * 0.95 - panelWidth.value
  const box = contentRef.value
  if (!box) return
  const aspect = iw / ih
  // Don't upscale beyond natural image size — keeps small images from
  // looking tiny inside an oversized container on high-res screens
  let photoH = Math.min(maxH, ih)
  let photoW = photoH * aspect
  if (photoW > maxW) {
    photoW = maxW
    photoH = photoW / aspect
  }
  // Container: photo area gets +14% width padding, panel is additional
  let boxW = photoW * 1.28 + panelWidth.value
  let boxH = photoH
  if (!isDesktop.value && props.tagPanel) {
    const panel = box.querySelector('.lightbox-panel') as HTMLElement | null
    if (panel) boxH = photoH + panel.offsetHeight
  }
  const oldW = box.offsetWidth, oldH = box.offsetHeight
  const same = Math.abs(oldW - boxW) <= 2 && Math.abs(oldH - boxH) <= 2
  if (!same) {
    box.style.width = boxW + 'px'
    box.style.height = boxH + 'px'
  }
  scheduleToolbarPos()
}

function resetSize() {
  const box = contentRef.value
  if (box) {
    box.style.width = ''
    box.style.height = ''
  }
}

function sizeAuto() {
  if (isZoomed.value) return
  const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
  if (img && img.naturalWidth) sizeLb(img.naturalWidth, img.naturalHeight)
}

/* ───────── Navigation ───────── */
function cleanupVideoError() {
  const media = mediaRef.value
  if (!media) return
  const allDivs = media.querySelectorAll('div')
  allDivs.forEach(d => {
    if (d.textContent?.includes('Failed to load video')) d.remove()
  })
}

/* ───────── Slideshow ───────── */
function startSlideshow() {
  slideshowActive.value = true
  scheduleSlideshowNext()
}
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

function navigatePrev() {
  if (slideshowActive.value) scheduleSlideshowNext()
  if (props.currentIndex > 0) {
    slideDirection.value = -1
    navFading.value = true
    cleanupVideoError()
    const newIndex = props.currentIndex - 1
    emit('update:currentIndex', newIndex)
    if (props.onNavigate) props.onNavigate(-1, props.data[newIndex])
  }
}

function navigateNext() {
  if (slideshowActive.value) scheduleSlideshowNext()
  if (props.currentIndex < props.data.length - 1) {
    slideDirection.value = 1
    navFading.value = true
    cleanupVideoError()
    const newIndex = props.currentIndex + 1
    emit('update:currentIndex', newIndex)
    if (props.onNavigate) props.onNavigate(1, props.data[newIndex])
  }
}

function applySlideIn() {
  if (slideDirection.value === 0 || !mediaRef.value) return
  const media = mediaRef.value
  const fromX = slideDirection.value === 1 ? 30 : -30
  slideDirection.value = 0
  // FLIP: jump to slide-in start position without transition, then animate to final
  nextTick(() => {
    media.style.transition = 'none'
    media.style.opacity = '0'
    media.style.transform = `translateX(${fromX}px)`
    void media.offsetHeight // force reflow
    media.style.transition = ''
    media.style.opacity = ''
    media.style.transform = ''
  })
}

/* ───────── Tag operations ───────── */
function showAutocompleteDropdown(query: string) {
  if (!props.tagPanel || !currentFile.value) return
  if (!query) { showRelatedTags(); return }
  const q = query.trim().toLowerCase()
  const matches: { tag: string; color: string }[] = []
  const allData = _getFilteredDataFn()
  for (let i = 0; i < allData.length && matches.length < 20; i++) {
    const tags = parseTags(allData[i].tags || '')
    for (const t of tags) {
      if (t.toLowerCase().includes(q) && !matches.find(m => m.tag === t)) {
        const cat = _getTagCategoryNameFn(t)
        matches.push({ tag: t, color: cat || '' })
      }
    }
  }
  matches.sort((a, b) => a.tag.localeCompare(b.tag))
  autocompleteItems.value = matches.slice(0, 10)
  showAutocomplete.value = autocompleteItems.value.length > 0
}

function showRelatedTags() {
  if (!props.tagPanel || props.currentIndex < 0 || !currentFile.value) return
  const fileTags = parseTags(currentFile.value.tags || '')
  const allData = _getFilteredDataFn()
  const tagCounts: Record<string, number> = {}
  for (const item of allData) {
    for (const t of parseTags(item.tags || '')) {
      if (!fileTags.includes(t)) tagCounts[t] = (tagCounts[t] || 0) + 1
    }
  }
  const sorted = Object.keys(tagCounts).sort((a, b) => tagCounts[b] - tagCounts[a]).slice(0, 10)
  autocompleteItems.value = sorted.map(tag => ({ tag, color: _getTagCategoryNameFn(tag) || '' }))
  showAutocomplete.value = autocompleteItems.value.length > 0
}

function addTag(tagStr?: string) {
  if (!props.tagPanel || !currentFile.value) return
  const tag = (tagStr || tagInputValue.value).trim()
  if (!tag) return
  tagInputValue.value = ''
  showAutocomplete.value = false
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

function onTagInputFocus() {
  if (!tagInputValue.value) showRelatedTags()
}

function addTagFromInput() {
  tagInputValue.value = tagInputValue.value.trim()
  addTag()
}

function toggleDeleteMode() {
  deleteMode.value = !deleteMode.value
  if (!deleteMode.value) deleteSelected.value = []
}

function toggleTagDeletion(tag: string) {
  const idx = deleteSelected.value.indexOf(tag)
  if (idx !== -1) deleteSelected.value.splice(idx, 1)
  else deleteSelected.value.push(tag)
}

function deleteSelectedTags() {
  if (!deleteSelected.value.length || !currentFile.value) return
  const file = currentFile.value
  const newTags = parseTags(file.tags || '').filter(t => !deleteSelected.value.includes(t))
  const joined = newTags.join(',')
  if (props.onSaveTags) {
    props.onSaveTags(file.path, joined).then(data => {
      if (data && data.ok !== false) {
        file.tags = joined
        deleteMode.value = false
        deleteSelected.value = []
        if (props.galleryRefreshFn) props.galleryRefreshFn(file.path, joined)
      }
    }).catch((e: unknown) => { console.error('Failed to delete tags:', e) })
  }
}

function onTagChipClick(tag: string) {
  props.onTagClick?.(tag)
  if (deleteMode.value && isAdmin.value && !props.readonly) {
    toggleTagDeletion(tag)
  } else if (props.onSearchByTag) {
    if (props.gallerySetSearchFn) props.gallerySetSearchFn(tag)
    if (props.galleryApplyFilterFn) props.galleryApplyFilterFn()
    doClose()
  }
}

function onAutocompleteSelect(tag: string) {
  tagInputValue.value = tag
  addTag(tag)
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

/* ───────── Video controls ───────── */
function onVideoTimeUpdate(e: Event) {
  const v = e.target as HTMLVideoElement
  videoCurrentTime.value = v.currentTime
  videoDuration.value = v.duration || 0
}

function onVideoPlay() { videoPlaying.value = true }
function onVideoPause() { videoPlaying.value = false }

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
  if (document.fullscreenElement) {
    document.exitFullscreen()
  } else {
    video.requestFullscreen()
  }
}

function seekVideo(e: Event) {
  const video = videoElement.value
  if (video) video.currentTime = parseFloat((e.target as HTMLInputElement).value)
}

function setVideoVolume(e: Event) {
  const val = parseFloat((e.target as HTMLInputElement).value)
  videoVolume.value = val
  const media = mediaRef.value
  if (!media) return
  const v = media.querySelector('video') as HTMLVideoElement | null
  if (v) v.volume = val
}

function formatTime(s: number): string {
  if (!s || !isFinite(s)) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

function openSource() {
  if (!currentFile.value) return
  if (props.onOpenSource) {
    const url = props.onOpenSource(currentFile.value)
    if (url) window.open(url, '_blank')
  } else if (props.tagPanel && currentFile.value.path) {
    const paths = _getVisualOrderFn()
    const orderParam = paths.length > 1 ? '&order=' + encodeURIComponent(paths.join('|')).slice(0, 8000) : ''
    window.open('/mediavault/view?path=' + encodeURIComponent(currentFile.value.path) + orderParam, '_blank')
  }
}

/* ───────── Image preloading ───────── */
function preloadImages() {
  const data = props.data
  if (!data || !data.length) return
  const prev = data[props.currentIndex - 1]
  if (prev?.path) { const img = new Image(); img.src = _mediaUrlFn(prev.path) }
  const next = data[props.currentIndex + 1]
  if (next?.path) { const img = new Image(); img.src = _mediaUrlFn(next.path) }
}

/* ───────── Overlay click ───────── */
function onOverlayClick(e: MouseEvent) {
  if (isZoomed.value) return
  const target = e.target as HTMLElement
  // Close when clicking dark background area (overlay-bg or overlay container itself)
  if (target === overlayRef.value || target === e.currentTarget || target.closest('.sl-overlay-bg')) {
    if (Date.now() - lastDragTime > 200) doClose()
  }
}

/* ───────── Open / Close ───────── */
function doOpen(index: number) {
  if (isZoomed.value) exitZoom()
  resetZoom()
  deleteMode.value = false
  deleteSelected.value = []
  toolbarHidden.value = true
  if (!isOpenReady.value) {
    isOpenReady.value = false
    nextTick(() => { isOpenReady.value = true })
  }
  cancelHideTimer()
  try { history.pushState({ lightbox: true }, '') } catch (_e) { /* noop */ }
  // Add initial-open class to suppress transition on first render
  const overlay = overlayRef.value
  if (overlay) overlay.classList.add('initial-open')
  // Detect thumbnail for zoom-from-thumb animation
  if (overlay && currentFile.value?.path) {
    const thumbEl = document.querySelector(`.gallery-item[data-path="${currentFile.value.path}"]`)
    if (thumbEl) {
      overlay.classList.add('lb-zoom-from-thumb')
    } else {
      overlay.classList.remove('lb-zoom-from-thumb')
    }
  }
  nextTick(() => {
    initSizeBox()
    preloadImages()
    // Toolbar positioning deferred to onMediaLoad — prevents toolbar at page bottom before image loads
    // Observe for future resizes (tag panel toggle, window resize)
    if (contentRO && contentRef.value) {
      contentRO.disconnect()
      contentRO.observe(contentRef.value)
    }
  })
}

function doClose() {
  document.body.style.overflow = ''
  stopSlideshow()
  exitZoom()
  const media = mediaRef.value
  if (media) {
    const video = media.querySelector('video')
    if (video) { try { video.pause() } catch { /* ignore AbortError */ }; video.src = '' }
  }
  cancelHideTimer()
  isOpenReady.value = false
  deleteMode.value = false
  deleteSelected.value = []
  autocompleteItems.value = []
  showAutocomplete.value = false

  const overlay = overlayRef.value
  if (overlay) {
    overlay.classList.add('closing')
    setTimeout(() => {
      try { history.back() } catch { /* history API unavailable in some contexts */ }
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
  const el = mediaRef.value || contentRef.value
  if (!el || isZoomed.value || !mediaLoaded.value) return

  const rect = el.getBoundingClientRect()
  const toolbarH = toolbarRef.value?.offsetHeight ?? 40
  const gap = 8

  if (rect.bottom + gap + toolbarH > window.innerHeight) {
    // Toolbar would overflow viewport — pin to bottom
    toolbarPos.value = {
      bottom: '8px',
      left: '50%',
      transform: 'translateX(-50%)',
    }
  } else {
    // Position centered below the media element
    toolbarPos.value = {
      top: `${rect.bottom + gap}px`,
      left: `${rect.left + rect.width / 2}px`,
      transform: 'translateX(-50%)',
    }
  }
}

/* Debounced re-position: called after layout settles (image load, sizeLb, tag panel) */
let _toolbarPosTimer: ReturnType<typeof setTimeout> | null = null
function scheduleToolbarPos() {
  if (_toolbarPosTimer) clearTimeout(_toolbarPosTimer)
  _toolbarPosTimer = setTimeout(() => {
    _toolbarPosTimer = null
    updateToolbarPos()
  }, 100)
}

/* ───────── Media rendering ───────── */
function onMediaLoad(e: Event) {
  mediaLoaded.value = true
  const img = e.target as HTMLImageElement
  if (img.naturalWidth) sizeLb(img.naturalWidth, img.naturalHeight)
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
function onImgLoad(i: number, e: Event) {
  imgLoadedSet.add(i)
  // Guard: element may have been removed from DOM by renderMediaHandled
  const img = e.target as HTMLImageElement
  if (!img || !img.isConnected) return
  onMediaLoad(e)
}
function onImgError(i: number) {
  imgLoadedSet.add(i)
  const item = multiItems.value[i]
  if (!item) return
  const path = item.path
  if (path && (path.startsWith('http://') || path.startsWith('https://')) && _proxyUrlStatus.get(path) !== false) {
    _proxyUrlStatus.set(path, false)
    nextTick(() => { renderMediaHandled.value = false })
  }
}

function onVideoError() {
  const media = mediaRef.value
  if (!media) return
  const video = media.querySelector('video')
  if (video) {
    // Stop video and audio before showing error message
    video.pause()
    video.removeAttribute('src')
    video.load()
    video.style.display = 'none'
    const errDiv = document.createElement('div')
    errDiv.style.cssText = 'display:flex;align-items:center;justify-content:center;color:#aaa;font-size:14px;padding:40px;gap:8px'
    errDiv.innerHTML = '<span style="font-size:20px">\u26A0</span> Failed to load video'
    media.appendChild(errDiv)
    sizeLb(400, 200)
    mediaLoaded.value = true
    // Try direct URL fallback for external URLs
    const path = currentFile.value?.path
    if (path && (path.startsWith('http://') || path.startsWith('https://')) && _proxyUrlStatus.get(path) !== false) {
      _proxyUrlStatus.set(path, false)
    }
    // Show toolbar after positioning
    nextTick(() => {
      requestAnimationFrame(() => {
        updateToolbarPos()
        toolbarHidden.value = false
        resetHideTimer()
      })
    })
  }
}

function onVideoLoaded(e: Event) {
  const video = e.target as HTMLVideoElement
  videoElement.value = video
  navFading.value = false
  applySlideIn()
  // Catch autoplay AbortError (browser may block unmuted autoplay)
  video.play().catch(() => {})
  // Size lightbox to video dimensions
  if (video.videoWidth && video.videoHeight) sizeLb(video.videoWidth, video.videoHeight)
  nextTick(() => {
    overlayRef.value?.classList.remove('initial-open')
    requestAnimationFrame(() => {
      updateToolbarPos()
      toolbarHidden.value = false
      resetHideTimer()
    })
  })
}

function onMediaClick(e: MouseEvent) {
  const img = e.target as HTMLImageElement
  if (img.tagName === 'IMG' && img.classList.contains('zoom-fit')) {
    toggleZoom()
  }
}

/* ───────── Drag-to-pan (simplified — overlay zoom only) ───────── */
function onMediaMouseDown(_e: MouseEvent) {
  /* drag-to-pan removed — overlay zoom handles interaction */
}

function onMediaMouseMove(_e: MouseEvent) {
  /* drag-to-pan removed */
}

function onMediaMouseUp() {
  dragState = null
}

function onMediaMouseLeave() {
  dragState = null
}

/* ───────── Touch events ───────── */
function onTouchStart(e: TouchEvent) {
  resetHideTimer()
  if (e.touches.length === 2) {
    const dx = e.touches[0].screenX - e.touches[1].screenX
    const dy = e.touches[0].screenY - e.touches[1].screenY
    pinchStartDist = Math.sqrt(dx * dx + dy * dy)
    pinchStartScale = isZoomed.value ? overlayScale.value : 1
  } else if (e.touches.length === 1) {
    const t = e.changedTouches[0]
    touchStartX = t.screenX
    touchStartY = t.screenY
    touchStartTime = Date.now()
  }
}

function onTouchMove(e: TouchEvent) {
  if (e.touches.length === 2 && pinchStartDist > 0 && isZoomed.value) {
    e.preventDefault()
    const dx = e.touches[0].screenX - e.touches[1].screenX
    const dy = e.touches[0].screenY - e.touches[1].screenY
    const dist = Math.sqrt(dx * dx + dy * dy)
    const ratio = dist / pinchStartDist
    const newScale = Math.max(0.5, Math.min(5, pinchStartScale * ratio))
    overlayScale.value = newScale
  }
}

function onTouchEnd(e: TouchEvent) {
  pinchStartDist = 0
  const dt = Date.now() - touchStartTime
  if (dt > 400) return
  const t = e.changedTouches[0]
  const dx = t.screenX - touchStartX
  const dy = t.screenY - touchStartY
  // Double-tap detection (tap = dt < 300 and movement < 10px)
  const dist = Math.sqrt(dx * dx + dy * dy)
  if (dt < 300 && dist < 10) {
    if (Date.now() - lastTapTime < 300) {
      e.preventDefault()
      if (isZoomed.value) { exitZoom() } else { toggleZoom() }
    }
    lastTapTime = Date.now()
    return
  }
  if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return
  if (dx < 0) navigateNext(); else navigatePrev()
}

/* ───────── Keyboard ───────── */
function onKeydown(e: KeyboardEvent) {
  if (!props.isOpen) return
  if (showShortcutsHelp.value) {
    if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); showShortcutsHelp.value = false; return }
    e.preventDefault(); return
  }
  if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') {
    if (e.key === 'Enter' && (e.target as HTMLElement).id === _id('TagInput')) {
      addTagFromInput()
    }
    return
  }
  if (e.key === 'Escape') {
    if (isZoomed.value) { exitZoom(); return }
    doClose(); return
  }
  // Zoom mode: WASD + arrows = pan, +/- zoom, 0 reset
  if (isZoomed.value) {
    const PAN = 120
    if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') { e.preventDefault(); overlayX.value += PAN / overlayScale.value }
    if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { e.preventDefault(); overlayX.value -= PAN / overlayScale.value }
    if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') { e.preventDefault(); overlayY.value += PAN / overlayScale.value }
    if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') { e.preventDefault(); overlayY.value -= PAN / overlayScale.value }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomIn() }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomOut() }
    if (e.key === '0') { e.preventDefault(); resetZoomToOriginal() }
    return
  }
  // Normal mode: arrows navigate
  if (e.key === '?') { e.preventDefault(); showShortcutsHelp.value = true; return }
  if (e.key === 'ArrowLeft') { e.preventDefault(); navigatePrev() }
  if (e.key === 'ArrowRight') { e.preventDefault(); navigateNext() }
  if (e.key === 'PageUp') { e.preventDefault(); navigatePrev() }
  if (e.key === 'PageDown') { e.preventDefault(); navigateNext() }
  if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomIn() }
  if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomOut() }
  if (e.key === '0') { e.preventDefault(); resetZoomToOriginal() }
  if (e.key === 'Home') { e.preventDefault(); if (props.data.length > 0) { emit('update:currentIndex', 0) } }
  if (e.key === 'End') { e.preventDefault(); if (props.data.length > 0) { emit('update:currentIndex', props.data.length - 1) } }
  if (e.key === 's' || e.key === 'S') { e.preventDefault(); toggleSlideshow() }
}

/* ───────── Wheel zoom ───────── */
function onWheel(e: WheelEvent) {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault()
    if (e.deltaY < 0) zoomIn(); else zoomOut()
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
  if (!dragStarted && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
    dragStarted = true
  }
  if (dragStarted) {
    overlayX.value += dx / overlayScale.value
    overlayY.value += dy / overlayScale.value
    dragStartX = e.clientX
    dragStartY = e.clientY
  }
}

function onOverlayMouseUp() {
  isDragging.value = false
  if (!dragStarted) {
    exitZoom()
  }
}

function onOverlayWheel(e: WheelEvent) {
  e.preventDefault()
  const factor = e.deltaY > 0 ? 0.9 : 1.1
  const newScale = Math.max(0.3, Math.min(10, overlayScale.value * factor))
  const img = (e.currentTarget as HTMLElement).querySelector('.zoom-overlay-img') as HTMLElement | null
  if (img) {
    const rect = img.getBoundingClientRect()
    const mouseX = e.clientX - rect.left - rect.width / 2
    const mouseY = e.clientY - rect.top - rect.height / 2
    overlayX.value = mouseX - (mouseX - overlayX.value) * (newScale / overlayScale.value)
    overlayY.value = mouseY - (mouseY - overlayY.value) * (newScale / overlayScale.value)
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
    if (!dragStarted && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
      dragStarted = true
      overlayTouchMoved = true
    }
    if (dragStarted) {
      overlayX.value += dx / overlayScale.value
      overlayY.value += dy / overlayScale.value
      dragStartX = e.touches[0].clientX
      dragStartY = e.touches[0].clientY
    }
  }
}

function onOverlayTouchEnd(e: TouchEvent) {
  isDragging.value = false
  overlayPinchStartDist = 0
  if (!overlayTouchMoved && e.changedTouches.length === 1) {
    exitZoom()
  }
}

/* ───────── Window resize ───────── */
function onResize() {
  if (resizeRAF !== null) cancelAnimationFrame(resizeRAF)
  resizeRAF = requestAnimationFrame(() => {
    if (props.isOpen && !isZoomed.value) sizeAuto()
    if (props.isOpen) updateToolbarPos()
  })
}

/* ───────── Watch ───────── */
watch(() => props.isOpen, (open) => {
  if (open) {
    mediaLoaded.value = false
    renderMediaHandled.value = false
    imgLoadedSet.clear()
  }
  if (open && props.currentIndex >= 0) doOpen(props.currentIndex)
  if (open && props.onRenderMedia && currentFile.value && !isVideo.value) {
    nextTick(() => tryRenderMedia())
  }
})

watch(() => props.currentIndex, () => {
  renderMediaHandled.value = false
  mediaLoaded.value = false
  imgLoadedSet.clear()
  if (props.isOpen) doOpen(props.currentIndex)
  if (props.onRenderMedia && currentFile.value && !isVideo.value) {
    nextTick(() => tryRenderMedia())
  }
})

// Re-position toolbar when tag panel opens/closes (content height changes)
watch(() => props.tagPanel, () => {
  nextTick(scheduleToolbarPos)
})

/* ───────── Lifecycle ───────── */
function onFullscreenChange() {
  isVideoFullscreen.value = !!document.fullscreenElement
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', onResize)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  contentRO = new ResizeObserver(() => updateToolbarPos())
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  cancelHideTimer()
  if (slideshowTimer) { clearTimeout(slideshowTimer); slideshowTimer = null }
  if (resizeRAF !== null) cancelAnimationFrame(resizeRAF)
  contentRO?.disconnect()
  contentRO = null
})
</script>

<template>
  <Teleport to="body">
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
      @touchstart.passive="onTouchStart"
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
          :class="{ 'nav-fading': navFading, 'slide-next': navFading && slideDirection === 1, 'slide-prev': navFading && slideDirection === -1 }"
          @wheel.passive="onWheel"
          @mousedown="onMediaMouseDown"
          @mousemove="onMediaMouseMove"
          @mouseup="onMediaMouseUp"
          @mouseleave="onMediaMouseLeave"
          @touchmove.passive="onTouchMove"
          @touchend.passive="onTouchEnd"
          @click="onMediaClick"
          @contextmenu.prevent="onMediaClick"
        >
          <!-- Left navigation -->
          <template v-if="arrowNav">
            <button class="lb-arrow left" :id="p + 'ArrowLeft'" title="Previous" @click.stop="navigatePrev">
              <PhCaretLeft :size="20" weight="bold" />
            </button>
            <button class="lb-arrow right" :id="p + 'ArrowRight'" title="Next" @click.stop="navigateNext">
              <PhCaretRight :size="20" weight="bold" />
            </button>
          </template>
          <template v-else>
            <div class="lb-nav-zone left" :id="p + 'NavLeft'" @click.stop="navigatePrev"></div>
            <div class="lb-nav-zone right" :id="p + 'NavRight'" @click.stop="navigateNext"></div>
          </template>

          <!-- Media content -->
          <video
            v-if="isVideo && mediaUrl"
            :src="mediaUrl"
            autoplay
            style="max-width:100%;max-height:100%;display:block;object-fit:contain"
            @error="onVideoError"
            @loadeddata="onVideoLoaded"
            @timeupdate="onVideoTimeUpdate"
            @play="onVideoPlay"
            @pause="onVideoPause"
            @click="toggleVideoPlay"
            @dblclick="toggleVideoFullscreen"
            ref="videoElement"
          ></video>
          <div v-if="!isVideo && !renderMediaHandled" class="zoom-canvas" :class="{ 'multi-page': isMultiPage && isDesktop }">
            <div v-for="(item, i) in multiItems" :key="i" class="lb-img-wrap">
              <div :class="['lb-loading-bar', { loaded: imgLoadedSet.has(i) }]"></div>
              <img
                :src="_mediaUrlFn(item.path)"
                class="zoom-fit"
                :alt="esc(_nameFn(item))"
                @load="onImgLoad(i, $event)"
                @error="onImgError(i)"
              />
            </div>
          </div>

        </div>

        <!-- Tag panel -->
        <div v-if="tagPanel" :id="p + 'Panel'" class="lightbox-panel">
          <div class="lb-header">
            <h3>{{ esc(_nameFn(currentFile)) }}</h3>
            <button
              v-if="isAdmin && !readonly"
              :class="['lb-del-btn', { active: deleteMode }]"
              :title="deleteMode ? 'Exit delete mode' : 'Delete tags'"
              @click="toggleDeleteMode"
            >&#x2715;</button>
          </div>

          <!-- Download button -->
          <div v-if="onDownload && currentFile.path" style="margin-bottom:4px">
            <button :id="p + 'DownloadBtn'" class="lb-download-btn" title="Download" @click="onDownload(currentFile)">
              <PhDownloadSimple :size="18" weight="bold" />
              <span v-if="downloadLabelFn">{{ downloadLabelFn(currentFile) }}</span>
            </button>
          </div>

          <div class="meta">{{ currentFile.width && currentFile.width > 0 ? currentFile.width + '\u00D7' + currentFile.height : '' }}</div>

          <!-- Delete mode warning -->
          <div v-if="deleteMode && isAdmin && !readonly" style="font-size:11px;color:#ff4444;margin-bottom:6px">Select tags to delete</div>

          <!-- Delete bar -->
          <div v-if="deleteMode && isAdmin && !readonly" class="lb-del-bar">
            <span class="lb-del-count">{{ deleteSelected.length }} selected</span>
            <button v-if="deleteSelected.length > 0" class="btn-sm lb-del-confirm" @click="deleteSelectedTags">Delete</button>
            <button class="btn-sm lb-del-cancel" @click="deleteMode = false; deleteSelected = []">Done</button>
          </div>

          <!-- Tag chips -->
          <template v-if="groupedTags.groups.length || groupedTags.noCat.length">
            <div v-for="g in groupedTags.groups" :key="g.cat.name" class="lb-section-grp" style="margin-bottom:10px">
              <div class="lb-section-header" :style="{ color: g.cat.color }">
                <span class="lb-cat-dot" :style="{ background: g.cat.color }"></span>
                {{ g.cat.name }}
              </div>
              <div class="lb-section-tags">
                <span
                  v-for="tag in g.tags"
                  :key="tag"
                  :class="['tag-chip', { sel: deleteSelected.includes(tag) }]"
                  :style="{
                    color: g.cat.color,
                    background: _hexToRgba(g.cat.color, 0.08),
                    WebkitTextStroke: '0.5px ' + g.cat.color,
                    userSelect: deleteMode ? 'none' : 'auto',
                  }"
                  :data-tag="tag"
                  @click="onTagChipClick(tag)"
                >{{ (deleteMode ? (deleteSelected.includes(tag) ? '\u2713 ' : '\u25CB ') : '') + tag }}</span>
              </div>
            </div>
            <div v-if="groupedTags.noCat.length" class="lb-section-grp" style="margin-bottom:8px">
              <span
                v-for="tag in groupedTags.noCat"
                :key="tag"
                :class="['tag-chip', { sel: deleteSelected.includes(tag) }]"
                :style="{ userSelect: deleteMode ? 'none' : 'auto' }"
                :data-tag="tag"
                @click="onTagChipClick(tag)"
              >{{ (deleteMode ? (deleteSelected.includes(tag) ? '\u2713 ' : '\u25CB ') : '') + tag }}</span>
            </div>
          </template>
          <div v-else class="lb-meta-text">No tags</div>

          <!-- Tag input -->
          <div v-if="!readonly && isAdmin" class="lb-input-row">
            <input
              ref="tagInputRef"
              :id="p + 'TagInput'"
              type="text"
              placeholder="Add tag"
              v-model="tagInputValue"
              @input="showAutocompleteDropdown(tagInputValue)"
              @focus="onTagInputFocus"
              @keydown.enter="addTagFromInput"
            />
          </div>

          <!-- Autocomplete -->
          <div :id="p + 'Autocomplete'" class="lb-autocomplete-wrap">
            <div v-if="showAutocomplete && autocompleteItems.length" class="lb-autocomplete-dropdown">
              <div
                v-for="item in autocompleteItems"
                :key="item.tag"
                class="ac-item"
                :data-tag="item.tag"
                :style="item.color ? { color: item.color, borderLeft: '3px solid ' + item.color, paddingLeft: '9px', background: _hexToRgba(item.color, 0.08) } : {}"
                @mousedown.prevent="onAutocompleteSelect(item.tag)"
              >{{ item.tag }}</div>
            </div>
          </div>

        </div>
      </div>

      <!-- Toolbar (floating outside content, below media) -->
      <div
        ref="toolbarRef"
        :id="p + 'Toolbar'"
        class="lightbox-toolbar"
        :class="toolbarZoomClass"
        :style="{ top: toolbarPos.top, left: toolbarPos.left, bottom: toolbarPos.bottom, transform: toolbarPos.transform }"
      >
        <template v-if="!isVideo">
          <button @click="toggleZoom" title="Zoom">
            <PhMagnifyingGlassPlus :size="18" weight="bold" />
          </button>
          <button :id="p + 'ZoomOutBtn'" title="Zoom Out" @click="zoomOut">
            <PhMinus :size="18" weight="bold" />
          </button>
          <span class="zoom-level" :id="p + 'ZoomLevel'">{{ zoomPercent }}</span>
          <span class="lb-pos" :id="p + 'Position'">{{ positionText }}</span>
          <button :id="p + 'ZoomInBtn'" title="Zoom In" @click="zoomIn">
            <PhPlus :size="18" weight="bold" />
          </button>
          <button :id="p + 'ZoomResetBtn'" title="Reset Zoom" @click="resetZoomToOriginal">
            <PhRectangle :size="18" weight="bold" />
          </button>
          <button v-if="showOpenSource" :id="p + 'OpenSourceBtn'" title="Open source" @click="openSource">
            <PhArrowSquareOut :size="18" weight="bold" />
          </button>
          <button @click="toggleSlideshow" :title="slideshowActive ? 'Stop Slideshow' : 'Start Slideshow'">
            <PhPause v-if="slideshowActive" :size="18" weight="bold" />
            <PhPlay v-else :size="18" weight="bold" />
          </button>
        </template>
        <template v-else>
          <button class="lb-video-btn" @click="toggleVideoFullscreen" title="Fullscreen">
            <PhCornersIn v-if="isVideoFullscreen" :size="18" weight="bold" />
            <PhCornersOut v-else :size="18" weight="bold" />
          </button>
          <button class="lb-video-btn" @click="toggleVideoPlay" :title="videoPlaying ? 'Pause' : 'Play'">
            <PhPause v-if="videoPlaying" :size="18" weight="bold" />
            <PhPlay v-else :size="18" weight="bold" />
          </button>
          <span class="zoom-level">{{ formatTime(videoCurrentTime) }} / {{ formatTime(videoDuration) }}</span>
          <input type="range" min="0" :max="videoDuration || 0" step="0.1"
                 :value="videoCurrentTime" @input="seekVideo"
                 class="lb-video-seek" />
          <div class="lb-video-volume-wrap">
            <PhSpeakerSimpleHigh :size="16" weight="bold" />
            <input type="range" min="0" max="1" step="0.05" :value="videoVolume" @input="setVideoVolume" class="lb-volume-slider" />
          </div>
          <span class="lb-pos" :id="p + 'Position'">{{ positionText }}</span>
          <button v-if="showOpenSource" :id="p + 'OpenSourceBtn'" title="Open source" @click="openSource">
            <PhArrowSquareOut :size="18" weight="bold" />
          </button>
        </template>
      </div>

      <!-- Zoom overlay -->
      <div
        v-if="isZoomed"
        class="zoom-overlay"
        :class="{ grabbing: isDragging, exiting: overlayExiting }"
        @click.self="exitZoom"
        @mousemove="onOverlayMouseMove"
        @mouseup="onOverlayMouseUp"
        @wheel.prevent="onOverlayWheel"
        @dblclick.stop="exitZoom"
        @contextmenu.prevent
        @touchstart="onOverlayTouchStart"
        @touchmove="onOverlayTouchMove"
        @touchend="onOverlayTouchEnd"
      >
        <div v-if="!isVideo" class="zoom-overlay-canvas" :class="[{ 'multi-page': isMultiPage && isDesktop }, { 'flip-active': flipActive, 'flip-no-transition': flipNoTransition }]"
          :style="{ transform: overlayTransform }">
          <div v-for="(item, i) in multiItems" :key="i" class="lb-img-wrap">
            <div :class="['lb-loading-bar', { loaded: imgLoadedSet.has(i) }]"></div>
            <img
              :src="_mediaUrlFn(item.path)"
              class="zoom-overlay-img"
              :alt="esc(_nameFn(item))"
              @load="onImgLoad(i, $event)"
              @error="onImgError(i)"
              @mousedown="onOverlayMouseDown"
            />
          </div>
        </div>

      </div>

      <!-- Keyboard shortcuts help -->
      <div v-if="showShortcutsHelp" class="lb-shortcuts-overlay" @click.self="showShortcutsHelp = false">
        <div class="lb-shortcuts-panel">
          <div class="lb-shortcuts-header">
            <h3>Keyboard Shortcuts</h3>
            <button @click="showShortcutsHelp = false"><PhX :size="18" weight="bold" /></button>
          </div>
          <div class="lb-shortcuts-grid">
            <div class="lb-shortcut"><kbd>←</kbd><kbd>→</kbd><span>Navigate prev/next</span></div>
            <div class="lb-shortcut"><kbd>PgDn</kbd><span>Next manga gallery</span></div>
            <div class="lb-shortcut"><kbd>PgUp</kbd><span>Prev manga gallery</span></div>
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
.shared-lightbox .lightbox-content{flex-shrink:0;display:flex;position:relative;max-width:95vw;border-radius:12px;overflow:hidden;background:rgba(32,32,32,0.85);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);box-shadow:0 8px 40px rgba(0,0,0,.5)}
.shared-lightbox .lightbox-content.lb-flex-col{flex-direction:column}
.shared-lightbox .lightbox-content{transition:width .25s ease,height .25s ease}
.shared-lightbox.initial-open .lightbox-content{transition:none}
.shared-lightbox .lightbox-media{flex:1;flex-shrink:0;display:flex;align-items:center;justify-content:center;overflow:hidden;position:relative;min-width:300px;min-height:200px}
.shared-lightbox .lightbox-media video{max-width:100%;max-height:100%;display:block;color-scheme:dark}
.shared-lightbox .lightbox-media img{display:block;user-select:none;-webkit-user-drag:none}
.shared-lightbox .lightbox-media img.zoom-fit{max-width:100%;max-height:100%;object-fit:contain;box-shadow:0 4px 24px rgba(0,0,0,0.4),0 1px 4px rgba(0,0,0,0.2)}
.lb-nav-zone{position:absolute;top:0;bottom:0;width:15%;z-index:5;cursor:pointer}
.lb-nav-zone.left{left:0}
.lb-nav-zone.right{right:0}
.lb-arrow{position:absolute;top:50%;z-index:10;transform:translateY(-50%);width:40px;height:40px;border:none;background:rgba(0,0,0,.4);color:#fff;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s,transform .15s;-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);opacity:0}
.shared-lightbox.open .lb-arrow{opacity:1}
.lb-arrow:hover{background:rgba(0,0,0,.7);transform:translateY(-50%) scale(1.1)}
.lb-arrow.left{left:2vw}
.lb-arrow.right{right:2vw}
@media(max-width:768px){.lb-arrow{width:32px;height:32px}.lb-arrow.left{left:1vw}.lb-arrow.right{right:1vw}}
.shared-lightbox .lightbox-toolbar{display:flex;justify-content:center;align-items:center;gap:6px;background:rgba(0,0,0,.65);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.15);padding:6px 10px;border-radius:10px;box-shadow:0 4px 20px rgba(0,0,0,.4);transition:opacity .4s ease, top .35s cubic-bezier(0.16,1,0.31,1), left .35s cubic-bezier(0.16,1,0.31,1), transform .35s cubic-bezier(0.16,1,0.31,1), width .3s ease, padding .3s ease;position:fixed;width:280px;transform:translateX(-50%);z-index:10002;flex-shrink:0}
.shared-lightbox .lightbox-toolbar.lb-zoom-toolbar{z-index:10000}
.shared-lightbox .lightbox-toolbar.lb-toolbar-hidden{opacity:0;pointer-events:none}
.shared-lightbox .lightbox-toolbar.lb-video-toolbar{width:420px;padding:6px 14px;gap:8px}
.shared-lightbox .lightbox-toolbar button{background:transparent;border:none;color:rgba(255,255,255,.8);width:30px;height:30px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s}
.shared-lightbox .lightbox-toolbar button:hover{background:rgba(255,255,255,.12);color:#fff}
.shared-lightbox .lightbox-toolbar .zoom-level{color:rgba(255,255,255,.5);font-size:11px;min-width:36px;text-align:center;font-variant-numeric:tabular-nums}
.shared-lightbox .lightbox-toolbar .lb-pos{color:rgba(255,255,255,.5);font-size:11px;min-width:48px;text-align:center;font-variant-numeric:tabular-nums}
.lb-video-btn{background:transparent;border:1px solid rgba(255,255,255,.2);color:#fff;width:28px;height:28px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:background .15s;font-size:13px}
.lb-video-btn:hover{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.3)}
.lb-video-seek{flex:1;min-width:60px;max-width:200px;accent-color:#4a9eff}
.lb-video-volume-wrap{display:flex;align-items:center;gap:4px}
.shared-lightbox .lightbox-panel{width:300px;flex:0 0 300px;min-width:300px;background:rgba(32,32,32,0.85);padding:16px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;color:#e0e0e0}
.shared-lightbox .lightbox-panel h3{font-size:14px;font-weight:600;word-break:break-all;flex:1;margin:0}
.shared-lightbox .lightbox-panel .meta{font-size:12px;color:var(--text2,#888)}
.shared-lightbox .lightbox-panel .tag-chip{display:inline-block;padding:4px 10px;border-radius:6px;font-size:13px;line-height:1.6;cursor:pointer;transition:opacity .15s}
.shared-lightbox .lightbox-panel .tag-chip:hover{opacity:.85}
.shared-lightbox .lightbox-panel .tag-chip.sel{outline:2px solid #ff4444;outline-offset:1px;background:rgba(255,68,68,0.15)}
.shared-lightbox .lightbox-panel input[type="text"]{flex:1;width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid var(--border);border-radius:4px;background:var(--bg);color:var(--text);font-size:13px}
.shared-lightbox .lightbox-panel .lb-section-header{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;margin-bottom:4px;display:flex;align-items:center;gap:4px}
.shared-lightbox .lightbox-panel .lb-section-tags{display:flex;flex-wrap:wrap;gap:4px}
.shared-lightbox .lightbox-panel .lb-section-grp{display:flex;flex-wrap:wrap;gap:4px}
.shared-lightbox .lightbox-panel .lb-meta-text{margin-bottom:10px;font-size:13px;color:var(--text2)}
.shared-lightbox .lightbox-panel .ac-item{padding:6px 10px;font-size:13px;cursor:pointer;transition:background .1s}
.shared-lightbox .lightbox-panel .ac-item:hover{background:rgba(255,255,255,.08)}
.shared-lightbox .lightbox-panel .lb-header{display:flex;align-items:center;gap:8px;margin-bottom:4px}
.shared-lightbox .lightbox-panel .lb-input-row{display:flex;gap:6px}
.shared-lightbox .lightbox-panel .lb-autocomplete-wrap{position:relative}
.shared-lightbox .lightbox-panel .lb-autocomplete-dropdown{position:absolute;bottom:100%;left:0;right:0;margin-bottom:4px;background:var(--surface,#222);border:1px solid var(--border,#444);border-radius:4px;z-index:10;max-height:200px;overflow-y:auto}
.shared-lightbox .lightbox-panel .lb-del-bar{display:flex;align-items:center;gap:6px;margin-bottom:8px;padding:6px 0;border-top:1px solid var(--border,#444)}
.shared-lightbox .lightbox-panel .lb-del-count{font-size:12px;color:var(--text2,#888);flex:1}
.shared-lightbox .lightbox-panel .lb-del-confirm{background:#ff4444;color:#fff;border:none;padding:4px 12px;border-radius:4px;cursor:pointer;font-size:12px}
.shared-lightbox .lightbox-panel .lb-del-cancel{background:var(--surface2,#333);color:var(--text,#eee);border:none;padding:4px 12px;border-radius:4px;cursor:pointer;font-size:12px}
.shared-lightbox .lightbox-panel .lb-cat-dot{width:6px;height:6px;border-radius:50%;flex-shrink:0}
.shared-lightbox .lb-download-btn{background:var(--surface2,#333);border:1px solid var(--border,#444);border-radius:6px;padding:4px 10px;cursor:pointer;color:var(--text,#eee);font-size:16px;line-height:1;transition:all .15s}
.shared-lightbox .lb-download-btn:hover{background:var(--accent,#4a9eff);color:#fff;border-color:var(--accent,#4a9eff)}
.shared-lightbox .lightbox-content.lb-pulse{animation:lbPulse .25s ease}

.shared-lightbox.lb-zoom-from-thumb .lightbox-content{animation:lbZoomFromThumb .25s cubic-bezier(0.22,1,0.36,1) forwards}
.shared-lightbox:not(.lb-zoom-from-thumb).open .lightbox-content{animation:lbPopIn .18s ease-out forwards}
@keyframes lbZoomFromThumb{from{transform:scale(0.25);opacity:0}to{transform:scale(1);opacity:1}}
@keyframes lbPopIn{from{transform:scale(0.88);opacity:0.4}to{transform:scale(1);opacity:1}}
@keyframes lbPulse{0%{transform:scale(1)}50%{transform:scale(1.005)}100%{transform:scale(1)}}
.lb-del-btn{background:none;border:none;color:var(--text2,#888);cursor:pointer;font-size:14px;padding:4px;border-radius:4px;display:flex;opacity:.4;transition:opacity .15s}
.lb-del-btn.active{opacity:1;color:#ff4444}
.lb-del-btn:hover{opacity:1}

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
.shared-lightbox .lightbox-panel{width:100%;max-height:35vh;padding:12px;border-top:1px solid var(--border,#444)}
.shared-lightbox .lightbox-toolbar{font-size:12px;padding:4px 8px}
.shared-lightbox .lightbox-toolbar button{font-size:13px;padding:4px 8px}
.shared-lightbox .lightbox-close{top:8px;right:8px;width:36px;height:36px}
.lb-nav-zone{display:block}
}

/* Multi-page canvas */
.zoom-canvas{flex-shrink:0;display:flex;align-items:center;justify-content:center;gap:4px;width:100%;max-width:100%;max-height:100%;padding:0 4vw;box-sizing:border-box}
.zoom-canvas.multi-page{flex-direction:row}
.zoom-canvas .zoom-fit{max-width:100%;max-height:100%;object-fit:contain}
.zoom-canvas.multi-page .zoom-fit{max-width:50%}
.shared-lightbox .lightbox-media{transition:opacity .18s ease,transform .18s ease;position:relative;overflow:hidden}
.shared-lightbox .lightbox-media.nav-fading{opacity:0}
.shared-lightbox .lightbox-media.nav-fading.slide-next{transform:translateX(-30px)}
.shared-lightbox .lightbox-media.nav-fading.slide-prev{transform:translateX(30px)}
.zoom-overlay-canvas{position:fixed;z-index:9999;top:50%;left:50%;display:flex;gap:4px;align-items:center;justify-content:center;transform-origin:center center;transition:transform .3s cubic-bezier(0.16,1,0.3,1),opacity .3s}
.zoom-overlay-canvas.multi-page{flex-direction:row}
.zoom-overlay-canvas.flip-no-transition{transition:none!important}
.zoom-overlay-canvas .zoom-overlay-img{max-width:50vw;max-height:90vh;object-fit:contain;cursor:grab;user-select:none;-webkit-user-drag:none}

/* Volume slider */
.lb-volume-slider{-webkit-appearance:none;appearance:none;height:3px;border-radius:2px;background:rgba(255,255,255,.2);outline:none;cursor:pointer;vertical-align:middle;transition:background .15s;min-width:0;max-width:80px}
.lb-volume-slider:hover{background:rgba(255,255,255,.3)}
.lb-volume-slider:focus-visible{outline:none;box-shadow:0 0 0 2px rgba(74,158,255,.7);border-radius:3px}
.lb-volume-slider::-webkit-slider-thumb{-webkit-appearance:none;width:10px;height:10px;border-radius:50%;background:#fff;cursor:pointer;transition:transform .1s}
.lb-volume-slider::-webkit-slider-thumb:hover{transform:scale(1.2)}
.lb-volume-slider::-moz-range-thumb{width:10px;height:10px;border-radius:50%;background:#fff;cursor:pointer;border:none;transition:transform .1s}
.lb-volume-slider::-moz-range-thumb:hover{transform:scale(1.2)}
.lb-volume-slider::-moz-range-track{background:rgba(255,255,255,.2);height:3px;border-radius:2px}
.lb-volume-slider::-moz-range-progress{background:rgba(255,255,255,.4);height:3px;border-radius:2px}
.shared-lightbox .lightbox-toolbar .lb-video-seek{flex:1;min-width:60px;max-width:200px}
.shared-lightbox .lightbox-toolbar .lb-video-volume-wrap{display:flex;align-items:center;gap:4px}
.shared-lightbox .lightbox-toolbar .lb-video-btn{background:transparent;border:1px solid rgba(255,255,255,.2);color:#fff;width:28px;height:28px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:background .15s}
.shared-lightbox .lightbox-toolbar .lb-video-btn:hover{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.3)}
.lb-video-seek{-webkit-appearance:none;appearance:none;flex:1;height:3px;min-width:0;max-width:200px;border-radius:2px;background:rgba(255,255,255,.2);outline:none;cursor:pointer;vertical-align:middle;overflow:hidden}
.lb-video-seek:hover{background:rgba(255,255,255,.3)}
.lb-video-seek:focus-visible{outline:none;box-shadow:0 0 0 2px rgba(74,158,255,.7);border-radius:3px}
.lb-video-seek::-webkit-slider-thumb{-webkit-appearance:none;width:10px;height:10px;border-radius:50%;background:#fff;cursor:pointer;transition:transform .1s}
.lb-video-seek::-webkit-slider-thumb:hover{transform:scale(1.2)}
.lb-video-seek::-moz-range-thumb{width:10px;height:10px;border-radius:50%;background:#fff;border:none;cursor:pointer;transition:transform .1s}
.lb-video-seek::-moz-range-thumb:hover{transform:scale(1.2)}

/* Loading progress bar */
.lb-img-wrap{position:relative;display:inline-block}
.lb-loading-bar{position:absolute;top:0;left:0;right:0;height:3px;z-index:10;overflow:hidden;border-radius:0 0 2px 2px}
.lb-loading-bar::after{content:'';position:absolute;top:0;left:-50%;height:100%;width:50%;background:linear-gradient(90deg,transparent,var(--accent,#4a9eff),#a78bfa,transparent);animation:lbLoadBar 1.2s infinite ease-in-out}
@keyframes lbLoadBar{0%{left:-50%}100%{left:100%}}
.lb-loading-bar.loaded{opacity:0;transition:opacity .3s}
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
