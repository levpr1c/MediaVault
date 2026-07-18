<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import Galleria from 'primevue/galleria'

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
  isOpen?: boolean
  currentIndex?: number
  data?: LightboxFile[]
}>()

const emit = defineEmits<{
  'update:isOpen': [value: boolean]
  'update:currentIndex': [value: number]
  'close': []
}>()

/* ───────── Defaults ───────── */
const _mediaUrlFn = props.mediaUrlFn || ((path: string) => {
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
const zoomMode = ref<'fit' | 'full' | 'scroll'>('fit')
const zoomScale = ref(1)
const panX = ref(0)
const panY = ref(0)
const fullscreen = ref(false)
const deleteMode = ref(false)
const deleteSelected = ref<string[]>([])
const toolbarHidden = ref(false)
const autocompleteItems = ref<{ tag: string; color: string }[]>([])
const showAutocomplete = ref(false)
const tagInputValue = ref('')
const uniqueId = ref(Date.now())

/* ───────── Refs ───────── */
const mediaRef = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const toolbarRef = ref<HTMLElement | null>(null)
const overlayRef = ref<HTMLElement | null>(null)
const tagInputRef = ref<HTMLInputElement | null>(null)
const lbContainerRef = ref<HTMLDivElement | null>(null)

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
let pinchStartDist = 0
let pinchStartScale = 1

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
const zoomPercent = computed(() => Math.round(zoomScale.value * 100) + '%')
const isAdmin = computed(() => (window as any).CONFIG?.isAdmin === true)
const showOpenSource = computed(() => props.tagPanel || !!props.onOpenSource)
const panelWidth = computed(() => {
  const el = lbContainerRef.value?.querySelector('.lightbox-panel')
  return el ? (el as HTMLElement).offsetWidth || 300 : 0
})
const thumbData = computed(() => props.data.length > 1 ? props.data : [])
const hasVideoExt = (path: string) => {
  const ext = (path || '').split('.').pop()?.toLowerCase() || ''
  return ['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext)
}
const mediaUrl = computed(() => currentFile.value ? _mediaUrlFn(currentFile.value.path) : '')
const isVideo = computed(() => currentFile.value ? hasVideoExt(currentFile.value.path) : false)
const ariaLabel = computed(() => currentFile.value ? _nameFn(currentFile.value) : 'Media viewer')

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
  if (!toolbarRef.value) return
  toolbarHidden.value = false
  hideTimer = setTimeout(() => {
    toolbarHidden.value = true
  }, 3200)
}

function cancelHideTimer() {
  if (hideTimer !== null) { clearTimeout(hideTimer); hideTimer = null }
}

/* ───────── Zoom methods ───────── */
function resetZoom(img?: HTMLImageElement | null) {
  zoomMode.value = 'fit'
  zoomScale.value = 1
  panX.value = 0
  panY.value = 0
  dragState = null
  if (mediaRef.value) {
    mediaRef.value.style.alignItems = 'center'
    mediaRef.value.style.justifyContent = 'center'
    mediaRef.value.style.cursor = 'zoom-in'
    mediaRef.value.style.overflow = ''
  }
  if (img) { img.className = 'zoom-fit'; img.style.transform = '' }
}

function setZoomScroll(img: HTMLImageElement) {
  zoomMode.value = 'scroll'
  zoomScale.value = 1
  panX.value = 0
  panY.value = 0
  img.className = 'zoom-scroll'
  img.style.transform = ''
  img.style.transformOrigin = 'center center'
  if (mediaRef.value) {
    mediaRef.value.style.alignItems = 'flex-start'
    mediaRef.value.style.justifyContent = 'center'
    mediaRef.value.style.cursor = 'zoom-in'
  }
}

function toggleZoom() {
  const media = mediaRef.value
  if (!media) return
  const img = media.querySelector('img')
  if (!img) return
  if (zoomMode.value === 'full' || zoomMode.value === 'scroll') {
    resetZoom(img)
  } else {
    zoomMode.value = 'full'
    zoomScale.value = 1
    img.className = 'zoom-full'
    img.style.transform = ''
    media.style.alignItems = 'flex-start'
    media.style.justifyContent = 'flex-start'
    media.style.overflow = 'auto'
    media.style.cursor = 'grab'
    if (img.naturalWidth && img.naturalHeight) {
      const mr = media.getBoundingClientRect()
      media.scrollLeft = Math.max(0, (img.naturalWidth - mr.width) / 2)
      media.scrollTop = Math.max(0, (img.naturalHeight - mr.height) / 2)
    }
  }
}

function zoomFull(factor: number) {
  const media = mediaRef.value
  if (!media) return
  const img = media.querySelector('img')
  if (!img || zoomMode.value !== 'full') { toggleZoom(); return }
  const oldScale = zoomScale.value
  zoomScale.value = Math.max(0.3, oldScale * factor)
  if (zoomScale.value < 0.3) { resetZoom(img); return }
  const mr = media.getBoundingClientRect()
  const cx = mr.width / 2, cy = mr.height / 2
  const ratio = zoomScale.value / oldScale
  media.scrollLeft = (media.scrollLeft + cx) * ratio - cx
  media.scrollTop = (media.scrollTop + cy) * ratio - cy
  img.style.transform = 'scale(' + zoomScale.value + ')'
}

function zoomIn() {
  const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
  if (!img) return
  if (zoomMode.value === 'scroll') {
    zoomScale.value *= 1.4
    img.style.transform = `translate(${panX.value}px, ${panY.value}px) scale(${zoomScale.value})`
  } else if (zoomMode.value === 'full') {
    zoomFull(1.4)
  } else {
    toggleZoom()
  }
}

function zoomOut() {
  const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
  if (!img) return
  if (zoomMode.value === 'scroll') {
    zoomScale.value = Math.max(1, zoomScale.value / 1.4)
    img.style.transform = `translate(${panX.value}px, ${panY.value}px) scale(${zoomScale.value})`
  } else if (zoomMode.value === 'full') {
    zoomFull(1 / 1.4)
  } else {
    resetZoom(img)
  }
}

function toggleScrollMode() {
  const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
  if (!img) return
  if (zoomMode.value === 'scroll') {
    resetZoom(img)
  } else {
    if (mediaRef.value) mediaRef.value.style.overflow = 'auto'
    setZoomScroll(img)
  }
}

/* ───────── Sizing ───────── */
function sizeLb(iw: number, ih: number) {
  if (fullscreen.value || !iw || !ih) return
  const maxW = window.innerWidth * 0.95
  const maxH = window.innerHeight * 0.9
  const box = contentRef.value
  if (!box) return
  const LB_PW = panelWidth.value
  let boxW: number, boxH: number
  if (ih > iw * 1.2) {
    boxH = maxH
    boxW = ih > iw * 2
      ? Math.min(boxH * 4 / 3 + LB_PW, maxW)
      : Math.min(boxH * (iw / ih) + LB_PW, maxW)
  } else {
    boxH = maxH
    boxW = Math.min(boxH * (iw / ih) + LB_PW, maxW)
  }
  const oldW = box.offsetWidth, oldH = box.offsetHeight
  const same = Math.abs(oldW - boxW) <= 2 && Math.abs(oldH - boxH) <= 2
  if (same) {
    box.classList.remove('lb-pulse')
    void box.offsetWidth
    box.classList.add('lb-pulse')
    setTimeout(() => box.classList.remove('lb-pulse'), 300)
  } else {
    box.classList.remove('lb-resize')
    void box.offsetWidth
    box.classList.add('lb-resize')
    box.style.width = boxW + 'px'
    box.style.height = boxH + 'px'
    setTimeout(() => box.classList.remove('lb-resize'), 250)
  }
}

function resetSize() {
  fullscreen.value = false
  const box = contentRef.value
  if (box) {
    box.classList.remove('fullscreen')
    box.style.width = ''
    box.style.height = ''
  }
}

function toggleFullscreen() {
  fullscreen.value = !fullscreen.value
  const box = contentRef.value
  if (!box) return
  box.classList.toggle('fullscreen', fullscreen.value)
  if (!fullscreen.value) sizeAuto()
}

function sizeAuto() {
  const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
  if (img && img.naturalWidth) sizeLb(img.naturalWidth, img.naturalHeight)
}

/* ───────── Navigation ───────── */
function navigatePrev() {
  if (props.currentIndex > 0) {
    const newIndex = props.currentIndex - 1
    emit('update:currentIndex', newIndex)
    resetZoom()
    resetSize()
    if (props.onNavigate) props.onNavigate(-1, props.data[newIndex])
  }
}

function navigateNext() {
  if (props.currentIndex < props.data.length - 1) {
    const newIndex = props.currentIndex + 1
    emit('update:currentIndex', newIndex)
    resetZoom()
    resetSize()
    if (props.onNavigate) props.onNavigate(1, props.data[newIndex])
  }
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
    }).catch(() => {})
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
    }).catch(() => {})
  }
}

function onTagChipClick(tag: string) {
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
  const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
  if (img) {
    resetZoom(img)
    if (img.naturalWidth) sizeLb(img.naturalWidth, img.naturalHeight)
  }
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

/* ───────── Overlay click ───────── */
function onOverlayClick(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (target === overlayRef.value || target.closest('.sl-overlay-bg')) {
    if (Date.now() - lastDragTime > 200) doClose()
  }
}

/* ───────── Open / Close ───────── */
function doOpen(index: number) {
  resetZoom()
  resetSize()
  deleteMode.value = false
  deleteSelected.value = []
  toolbarHidden.value = false
  cancelHideTimer()
  try { history.pushState({ lightbox: true }, '') } catch (_e) { /* noop */ }
  nextTick(() => {
    const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
    if (img && img.naturalHeight > img.naturalWidth * 2.5) {
      setZoomScroll(img)
    }
    resetHideTimer()
  })
}

function doClose() {
  const media = mediaRef.value
  if (media) {
    const video = media.querySelector('video')
    if (video) { video.pause(); video.src = '' }
  }
  cancelHideTimer()
  deleteMode.value = false
  deleteSelected.value = []
  autocompleteItems.value = []
  showAutocomplete.value = false
  emit('update:isOpen', false)
  emit('close')
  if (props.onClose) props.onClose()
}

/* ───────── Media rendering ───────── */
function onMediaLoad(e: Event) {
  const img = e.target as HTMLImageElement
  if (img.naturalWidth) sizeLb(img.naturalWidth, img.naturalHeight)
  if (img.naturalHeight > img.naturalWidth * 2.5) {
    setZoomScroll(img)
  }
  resetHideTimer()
}

function onVideoError() {
  const media = mediaRef.value
  if (!media) return
  const video = media.querySelector('video')
  if (video) {
    video.style.display = 'none'
    const errDiv = document.createElement('div')
    errDiv.style.cssText = 'display:flex;align-items:center;justify-content:center;color:#aaa;font-size:14px;padding:40px;gap:8px'
    errDiv.innerHTML = '<span style="font-size:20px">\u26A0</span> Failed to load video'
    media.appendChild(errDiv)
    sizeLb(400, 200)
    resetHideTimer()
  }
}

function onMediaClick(e: MouseEvent) {
  const img = e.target as HTMLImageElement
  if (img.tagName === 'IMG' && img.classList.contains('zoom-fit') && (!dragState || !dragState.grabbed)) {
    toggleZoom()
  }
}

/* ───────── Drag-to-pan ───────── */
function onMediaMouseDown(e: MouseEvent) {
  if (zoomMode.value === 'fit' || e.button !== 0) return
  const img = e.target as HTMLElement
  if (img.tagName !== 'IMG') return
  dragState = {
    startX: e.clientX, startY: e.clientY,
    scrollLeft: mediaRef.value?.scrollLeft || 0,
    scrollTop: mediaRef.value?.scrollTop || 0,
    startPanX: panX.value, startPanY: panY.value,
    grabbed: false,
  }
  if (mediaRef.value) mediaRef.value.style.cursor = 'grabbing'
}

function onMediaMouseMove(e: MouseEvent) {
  if (!dragState) return
  const dx = e.clientX - dragState.startX
  const dy = e.clientY - dragState.startY
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) { dragState.grabbed = true; lastDragTime = Date.now() }
  if (!dragState.grabbed) return
  e.preventDefault()
  if (zoomMode.value === 'scroll') {
    panX.value = dragState.startPanX + dx
    panY.value = dragState.startPanY + dy
    const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
    if (img) img.style.transform = `translate(${panX.value}px, ${panY.value}px) scale(${zoomScale.value})`
  } else if (mediaRef.value) {
    mediaRef.value.scrollLeft = dragState.scrollLeft - dx
    mediaRef.value.scrollTop = dragState.scrollTop - dy
  }
}

function onMediaMouseUp() {
  if (!dragState) return
  const grabbed = dragState.grabbed
  dragState = null
  if (!grabbed && zoomMode.value !== 'fit') toggleZoom()
  if (mediaRef.value) mediaRef.value.style.cursor = zoomMode.value === 'fit' ? 'zoom-in' : 'grab'
}

function onMediaMouseLeave() {
  if (!dragState) return
  dragState = null
  if (mediaRef.value) mediaRef.value.style.cursor = zoomMode.value === 'fit' ? 'zoom-in' : 'grab'
}

/* ───────── Touch events ───────── */
function onTouchStart(e: TouchEvent) {
  resetHideTimer()
  if (e.touches.length === 2) {
    const dx = e.touches[0].screenX - e.touches[1].screenX
    const dy = e.touches[0].screenY - e.touches[1].screenY
    pinchStartDist = Math.sqrt(dx * dx + dy * dy)
    pinchStartScale = zoomScale.value || 1
  } else if (e.touches.length === 1) {
    const t = e.changedTouches[0]
    touchStartX = t.screenX
    touchStartY = t.screenY
    touchStartTime = Date.now()
  }
}

function onTouchMove(e: TouchEvent) {
  if (e.touches.length === 2 && pinchStartDist > 0) {
    e.preventDefault()
    const dx = e.touches[0].screenX - e.touches[1].screenX
    const dy = e.touches[0].screenY - e.touches[1].screenY
    const dist = Math.sqrt(dx * dx + dy * dy)
    const ratio = dist / pinchStartDist
    const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
    if (!img) return
    if (zoomMode.value === 'fit') { toggleZoom(); pinchStartScale = 1 }
    const newScale = Math.max(0.3, pinchStartScale * ratio)
    zoomScale.value = newScale
    if (zoomMode.value === 'full') {
      img.style.transform = 'scale(' + newScale + ')'
    } else {
      img.style.transform = `translate(${panX.value}px, ${panY.value}px) scale(${newScale})`
    }
  }
}

function onTouchEnd(e: TouchEvent) {
  pinchStartDist = 0
  const dt = Date.now() - touchStartTime
  if (dt > 400) return
  const t = e.changedTouches[0]
  const dx = t.screenX - touchStartX
  const dy = t.screenY - touchStartY
  if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return
  if (dx < 0) navigateNext(); else navigatePrev()
}

/* ───────── Keyboard ───────── */
function onKeydown(e: KeyboardEvent) {
  if (!props.isOpen) return
  if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') {
    if (e.key === 'Enter' && (e.target as HTMLElement).id === _id('TagInput')) {
      addTagFromInput()
    }
    return
  }
  if (e.key === 'Escape') { doClose(); return }
  if (e.key === 'ArrowLeft') { e.preventDefault(); navigatePrev() }
  if (e.key === 'ArrowRight') { e.preventDefault(); navigateNext() }
  if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFullscreen() }
  if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomIn() }
  if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomOut() }
  if (e.key === 'Home') { e.preventDefault(); if (props.data.length > 0) { emit('update:currentIndex', 0); resetZoom(); resetSize() } }
  if (e.key === 'End') { e.preventDefault(); if (props.data.length > 0) { emit('update:currentIndex', props.data.length - 1); resetZoom(); resetSize() } }
}

/* ───────── Wheel zoom ───────── */
function onWheel(e: WheelEvent) {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault()
    if (e.deltaY < 0) zoomIn(); else zoomOut()
  }
}

/* ───────── Thumbnail change ───────── */
function onThumbChange(idx: number) {
  emit('update:currentIndex', idx)
  resetZoom()
  resetSize()
}

/* ───────── Window resize ───────── */
function onResize() {
  if (resizeRAF !== null) cancelAnimationFrame(resizeRAF)
  resizeRAF = requestAnimationFrame(() => {
    if (props.isOpen) sizeAuto()
  })
}

/* ───────── Watch ───────── */
watch(() => props.isOpen, (open) => {
  if (open && props.currentIndex >= 0) doOpen(props.currentIndex)
})

watch(() => props.currentIndex, () => {
  if (props.isOpen) doOpen(props.currentIndex)
})

/* ───────── Lifecycle ───────── */
onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', onResize)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', onResize)
  cancelHideTimer()
  if (resizeRAF !== null) cancelAnimationFrame(resizeRAF)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="isOpen && currentFile"
      :id="p + 'Overlay'"
      ref="overlayRef"
      class="shared-lightbox open"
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
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>

      <!-- Content area -->
      <div ref="contentRef" class="lightbox-content" :class="{ fullscreen }">
        <!-- Media area -->
        <div
          ref="mediaRef"
          :id="p + 'Media'"
          class="lightbox-media"
          @wheel.passive="onWheel"
          @click="onMediaClick"
          @mousedown="onMediaMouseDown"
          @mousemove="onMediaMouseMove"
          @mouseup="onMediaMouseUp"
          @mouseleave="onMediaMouseLeave"
          @touchmove.passive="onTouchMove"
          @touchend.passive="onTouchEnd"
        >
          <!-- Left navigation -->
          <template v-if="arrowNav">
            <button class="lb-arrow left" :id="p + 'ArrowLeft'" title="Previous" @click.stop="navigatePrev">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <button class="lb-arrow right" :id="p + 'ArrowRight'" title="Next" @click.stop="navigateNext">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          </template>
          <template v-else>
            <div class="lb-nav-zone left" :id="p + 'NavLeft'" @click.stop="navigatePrev"></div>
            <div class="lb-nav-zone right" :id="p + 'NavRight'" @click.stop="navigateNext"></div>
          </template>

          <!-- Media content -->
          <video
            v-if="isVideo"
            :src="mediaUrl"
            controls autoplay
            style="max-width:100%;max-height:100%;display:block"
            @error="onVideoError"
          ></video>
          <img
            v-else
            :src="mediaUrl"
            :class="['zoom-fit']"
            :alt="esc(_nameFn(currentFile))"
            @load="onMediaLoad"
          />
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
              {{ downloadLabelFn ? downloadLabelFn(currentFile) : '\u2B07' }}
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

      <!-- Thumbnail strip (PrimeVue Galleria) -->
      <div v-if="thumbData.length" class="lb-thumbnails-strip">
        <Galleria
          :value="thumbData"
          :activeIndex="currentIndex"
          :numVisible="7"
          :circular="true"
          :showItemNavigators="false"
          :showIndicators="false"
          :showThumbnails="true"
          thumbnailsPosition="bottom"
          class="lb-galleria"
          :pt="{
            root: { class: 'lb-galleria-root' },
            content: { class: 'lb-galleria-content' },
            itemsContainer: { class: 'lb-galleria-items' },
            items: { class: 'lb-galleria-items-inner' },
            thumbnails: { class: 'lb-galleria-thumbs' },
            thumbnailsViewport: { class: 'lb-galleria-thumbs-viewport' },
            thumbnailItems: { class: 'lb-galleria-thumbs-items' },
            thumbnailItem: { class: 'lb-galleria-thumb-item' },
            thumbnail: { class: 'lb-galleria-thumb' },
          }"
          @update:activeIndex="onThumbChange"
        >
          <template #item>
            <div></div>
          </template>
          <template #thumbnail="{ item }">
            <img
              :src="_mediaUrlFn(item.path)"
              :alt="esc(_nameFn(item))"
              class="lb-thumb-img"
              loading="lazy"
            />
          </template>
        </Galleria>
      </div>

      <!-- Toolbar -->
      <div
        ref="toolbarRef"
        :id="p + 'Toolbar'"
        class="lightbox-toolbar"
        :class="{ 'lb-toolbar-hidden': toolbarHidden }"
      >
        <button :id="p + 'ZoomOutBtn'" title="Zoom Out" @click="zoomOut">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
        <span class="zoom-level" :id="p + 'ZoomLevel'">{{ zoomPercent }}</span>
        <span class="lb-pos" :id="p + 'Position'">{{ positionText }}</span>
        <button :id="p + 'ZoomInBtn'" title="Zoom In" @click="zoomIn">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/><line x1="12" y1="5" x2="12" y2="19"/></svg>
        </button>
        <button :id="p + 'ZoomResetBtn'" title="Reset Zoom" @click="resetZoomToOriginal">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
        </button>
        <button :id="p + 'ScrollModeBtn'" title="Scroll Mode" @click="toggleScrollMode">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="m8 6 4-4 4 4"/><path d="M12 2v20"/><path d="m8 18 4 4 4-4"/></svg>
        </button>
        <button
          v-if="showOpenSource"
          :id="p + 'OpenSourceBtn'"
          title="Open source"
          @click="openSource"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style>
/* ─── Lightbox styles (non-scoped, injected globally) ─── */
.shared-lightbox{position:fixed;top:0;left:0;width:100%;height:100%;z-index:10000;display:flex;align-items:center;justify-content:center;opacity:0;pointer-events:none;transition:opacity .18s ease,transform .18s ease;transform:scale(.96)}
.shared-lightbox.open{opacity:1;pointer-events:auto;transform:scale(1)}
.shared-lightbox.closing{opacity:0;transform:scale(.96)}
.shared-lightbox .lightbox-close{position:absolute;top:16px;right:16px;z-index:20;background:rgba(0,0,0,.3);border:none;color:#fff;width:36px;height:36px;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px)}
.shared-lightbox .lightbox-close:hover{background:rgba(255,255,255,.2)}
.shared-lightbox .sl-overlay-bg{position:absolute;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.55);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.shared-lightbox .lightbox-content{display:flex;position:relative;max-width:95vw;max-height:90vh;border-radius:12px;overflow:hidden;background:rgba(32,32,32,0.85);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);box-shadow:0 8px 40px rgba(0,0,0,.5);transition:width .25s ease,height .25s ease}
.shared-lightbox .lightbox-content.fullscreen{width:100vw!important;height:100vh!important;max-width:100vw;max-height:100vh;border-radius:0}
.shared-lightbox .lightbox-media{flex:1;display:flex;align-items:center;justify-content:center;overflow:hidden;position:relative;min-width:300px;min-height:200px}
.shared-lightbox .lightbox-media video{max-width:100%;max-height:100%;display:block}
.shared-lightbox .lightbox-media img{display:block;user-select:none;-webkit-user-drag:none}
.shared-lightbox .lightbox-media img.zoom-fit{max-width:100%;max-height:100%;object-fit:contain;outline:1px solid rgba(255,255,255,0.08);outline-offset:-1px}
.shared-lightbox .lightbox-media img.zoom-full{position:absolute;top:0;left:0;max-width:none;max-height:none}
.shared-lightbox .lightbox-media img.zoom-scroll{max-width:100%;object-fit:contain;transform-origin:center center}
.lb-nav-zone{position:absolute;top:0;bottom:0;width:35%;z-index:5;cursor:pointer}
.lb-nav-zone.left{left:0}
.lb-nav-zone.right{right:0}
.lb-arrow{position:absolute;top:50%;z-index:10;transform:translateY(-50%);width:40px;height:40px;border:none;background:rgba(0,0,0,.4);color:#fff;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s,transform .15s;backdrop-filter:blur(4px);opacity:0}
.shared-lightbox.open .lb-arrow{opacity:1}
.lb-arrow:hover{background:rgba(0,0,0,.7);transform:translateY(-50%) scale(1.1)}
.lb-arrow.left{left:12px}
.lb-arrow.right{right:12px}
@media(max-width:768px){.lb-arrow{width:32px;height:32px}.lb-arrow.left{left:6px}.lb-arrow.right{right:6px}}
.shared-lightbox .lightbox-toolbar{position:absolute;bottom:16px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:4px;z-index:15;background:rgba(0,0,0,.65);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.15);padding:4px 6px;border-radius:10px;box-shadow:0 2px 12px rgba(0,0,0,.3);transition:opacity .4s ease}
.shared-lightbox .lightbox-toolbar.lb-toolbar-hidden{opacity:0;pointer-events:none}
.shared-lightbox .lightbox-toolbar button{background:transparent;border:none;color:rgba(255,255,255,.8);width:30px;height:30px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s}
.shared-lightbox .lightbox-toolbar button:hover{background:rgba(255,255,255,.12);color:#fff}
.shared-lightbox .lightbox-toolbar .zoom-level{color:rgba(255,255,255,.5);font-size:11px;min-width:36px;text-align:center;font-variant-numeric:tabular-nums}
.shared-lightbox .lightbox-toolbar .lb-pos{color:rgba(255,255,255,.5);font-size:11px;min-width:48px;text-align:center;font-variant-numeric:tabular-nums}
.shared-lightbox .lightbox-panel{width:300px;background:rgba(32,32,32,0.85);padding:16px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;color:#e0e0e0}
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
.shared-lightbox .lightbox-panel .lb-autocomplete-dropdown{position:absolute;top:0;left:0;right:0;background:var(--surface,#222);border:1px solid var(--border,#444);border-radius:4px;z-index:10;max-height:200px;overflow-y:auto}
.shared-lightbox .lightbox-panel .lb-del-bar{display:flex;align-items:center;gap:6px;margin-bottom:8px;padding:6px 0;border-top:1px solid var(--border,#444)}
.shared-lightbox .lightbox-panel .lb-del-count{font-size:12px;color:var(--text2,#888);flex:1}
.shared-lightbox .lightbox-panel .lb-del-confirm{background:#ff4444;color:#fff;border:none;padding:4px 12px;border-radius:4px;cursor:pointer;font-size:12px}
.shared-lightbox .lightbox-panel .lb-del-cancel{background:var(--surface2,#333);color:var(--text,#eee);border:none;padding:4px 12px;border-radius:4px;cursor:pointer;font-size:12px}
.shared-lightbox .lightbox-panel .lb-cat-dot{width:6px;height:6px;border-radius:50%;flex-shrink:0}
.shared-lightbox .lb-download-btn{background:var(--surface2,#333);border:1px solid var(--border,#444);border-radius:6px;padding:4px 10px;cursor:pointer;color:var(--text,#eee);font-size:16px;line-height:1;transition:all .15s}
.shared-lightbox .lb-download-btn:hover{background:var(--accent,#4a9eff);color:#fff;border-color:var(--accent,#4a9eff)}
.shared-lightbox .lightbox-content.lb-pulse{animation:lbPulse .25s ease}
.shared-lightbox .lightbox-content.lb-resize{transition:width .2s ease,height .2s ease}
.shared-lightbox.lb-zoom-from-thumb .lightbox-content{animation:lbZoomFromThumb .25s cubic-bezier(0.22,1,0.36,1) forwards}
.shared-lightbox:not(.lb-zoom-from-thumb).open .lightbox-content{animation:lbPopIn .18s ease-out forwards}
@keyframes lbZoomFromThumb{from{transform:scale(0.25);opacity:0}to{transform:scale(1);opacity:1}}
@keyframes lbPopIn{from{transform:scale(0.88);opacity:0.4}to{transform:scale(1);opacity:1}}
@keyframes lbPulse{0%{transform:scale(1)}50%{transform:scale(1.005)}100%{transform:scale(1)}}
.lb-del-btn{background:none;border:none;color:var(--text2,#888);cursor:pointer;font-size:14px;padding:4px;border-radius:4px;display:flex;opacity:.4;transition:opacity .15s}
.lb-del-btn.active{opacity:1;color:#ff4444}
.lb-del-btn:hover{opacity:1}

/* Thumbnail strip */
.shared-lightbox .lb-thumbnails-strip{position:absolute;bottom:50px;left:50%;transform:translateX(-50%);z-index:14;max-width:90vw}
.shared-lightbox .lb-galleria .lb-galleria-root{background:transparent!important}
.shared-lightbox .lb-galleria .lb-galleria-content{display:none!important}
.shared-lightbox .lb-galleria .lb-galleria-thumbs{display:flex!important;align-items:center;gap:4px;background:rgba(0,0,0,.6);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.15);border-radius:8px;padding:4px}
.shared-lightbox .lb-galleria .lb-galleria-thumbs-viewport{overflow:hidden;flex:1}
.shared-lightbox .lb-galleria .lb-galleria-thumbs-items{display:flex;transition:transform .3s ease}
.shared-lightbox .lb-galleria .lb-galleria-thumb-item{flex:0 0 auto;padding:2px}
.shared-lightbox .lb-galleria .lb-galleria-thumb{display:block;cursor:pointer;border-radius:4px;overflow:hidden;opacity:.5;transition:opacity .15s,transform .15s}
.shared-lightbox .lb-galleria .lb-galleria-thumb:hover{opacity:.8}
.shared-lightbox .lb-galleria .lb-thumb-img{width:48px;height:48px;object-fit:cover;border-radius:4px;display:block}
.shared-lightbox .lb-galleria .lb-galleria-thumb-item[data-p-active="true"] .lb-galleria-thumb{opacity:1;transform:scale(1.1);outline:2px solid rgba(255,255,255,.6)}

@media(max-width:768px){
.shared-lightbox .lightbox-content{max-width:100vw;max-height:100vh;border-radius:0;border:none;flex-direction:column}
.shared-lightbox .lightbox-panel{width:100%;max-height:35vh;padding:12px;border-top:1px solid var(--border,#444)}
.shared-lightbox .lightbox-content.fullscreen .lightbox-panel{flex:0;height:0;min-height:0;overflow:hidden;opacity:0;padding:0;border:none}
.shared-lightbox .lightbox-toolbar{bottom:auto;top:12px;font-size:12px;padding:4px 8px}
.shared-lightbox .lightbox-toolbar button{font-size:13px;padding:4px 8px}
.shared-lightbox .lightbox-close{top:8px;right:8px;width:36px;height:36px}
.shared-lightbox .lb-thumbnails-strip{bottom:44px}
.shared-lightbox .lb-galleria .lb-thumb-img{width:36px;height:36px}
.lb-nav-zone{display:block}
}
</style>
