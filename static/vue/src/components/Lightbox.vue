<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { PhXCircle } from '@phosphor-icons/vue'
import { animate, useReducedMotion } from 'motion-v'
import { provideMediaUrl, provideShellState } from '../composables/useMediaUrl'
import { useMediaQuery } from '../composables/useMediaQuery'
import { useViewportSize } from '../composables/useViewportSize'
import { hexToRgba } from '../shared/color'
import { esc, parseTags } from '../shared/tags'
import { shellIsAdmin } from '../shared/perms'
import { safeExternalUrl } from '../shared/url'
import { holdViewerReveal, isSfwMasked, releaseViewerReveal, revealFile } from '../shared/sfw'
import {
  useLightboxZoom,
  clampOverlayScale,
  mapSourceRectToOverlay,
  zoomContentUnder,
  zoomPinchTo,
  zoomPanAroundFocal,
  type ZoomPoint,
} from '../composables/useLightboxZoom'
import { useSlideshow } from '../composables/useSlideshow'
import { rememberToolbarRect } from '../shared/viewer/toolbarFlip'

import LightboxShell from './LightboxShell.vue'
import LightboxManga from './LightboxManga.vue'
import LightboxGallery from './LightboxGallery.vue'
import LightboxToolbar from './LightboxToolbar.vue'
import LightboxPanel from './LightboxPanel.vue'
import LightboxMobile from './LightboxMobile.vue'
import SfwPlate from '../shared/sfw/SfwPlate.vue'

/* ───────── Types ───────── */
export interface LightboxFile {
  path: string
  name?: string
  tags?: string
  width?: number
  height?: number
  /**
   * `files.content_rating` as the caller's payload spells it — `'general' |
   * 'sensitive' | 'questionable' | 'explicit'`, or `null` for "not classified".
   * Present when the viewer was opened from the gallery (`GET /api/gallery`
   * ships it per row); absent on legacy pages, whose rows have no such column,
   * and absent means the plate stays (`shared/sfw` fails closed).
   */
  rating?: string | null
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
  /** Render in place instead of teleporting to body; skips history push/back.
   *  Used when mounted inside another top-layer dialog (UploadModal preview). */
  inline?: boolean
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
/* NO CACHE-BUSTER SUFFIX. `?cb=<window.CONFIG.cacheBuster>` died with
 * `templates/base.html` (2026-11-15): that block was the only writer of
 * `window.CONFIG`, so on every SPA page the value was `undefined` and the
 * branch never fired — the suffix was already absent from every URL the live
 * gallery and content-mgmt produced. Media bytes do not depend on tags, so
 * there is nothing a buster would bust; keeping a dead read here made the URL
 * shape look conditional when it never was. */
const _mediaUrlFn = props.mediaUrlFn || ((path: string) => {
  if (!path || !path.trim()) return ''
  if (path.startsWith('/api/')) return path
  if (path.startsWith('http://') || path.startsWith('https://')) return path
  return '/api/media?path=' + encodeURIComponent(path)
})
const _nameFn = props.nameFn || ((f: LightboxFile) => f.name || f.path.split('/').pop() || '')
const _hexToRgba = props.hexToRgba || hexToRgba
const _getVisualOrderFn = props.getVisualOrderFn || (() => [] as string[])
const _getFilteredDataFn = props.getFilteredDataFn || (() => [] as LightboxFile[])
const _getCatListFn = props.getCatListFn || (() => [] as CatItem[])
const _getTagCategoryNameFn = props.getTagCategoryNameFn || (() => '')

/* ─── Type-cast wrappers for sub-components ─── */
const toolbarDownloadLabelFn = props.downloadLabelFn as ((file: Record<string, unknown>) => string) | null
/**
 * Wrapper to satisfy LightboxPanel's expected onDownload prop type.
 *
 * A COMPUTED, not a setup-time const. The singleton in `lightbox/mount.ts`
 * mounts this component ONCE, with `onDownload: null` (nothing is open yet);
 * `window.Lb.open(index, data, { onDownload })` writes the callback into the
 * reactive state afterwards. A captured `props.onDownload` therefore stayed
 * `undefined` for the app's whole lifetime — the photo pane never rendered its
 * download control in ANY singleton caller, mobile search included. Reading
 * through the reactive prop makes the control appear on the same tick the
 * opener supplies the callback (owner report 2026-12-06).
 */
const panelOnDownload = computed(() => props.onDownload ?? undefined)

/* ───────── Provide (root-level) ───────── */
provideMediaUrl(_mediaUrlFn)

/* currentFile and positionText must be defined before mode / pageUrls etc. */
const currentFile = computed<LightboxFile | null>(() => {
  if (props.currentIndex >= 0 && props.currentIndex < props.data.length) {
    return props.data[props.currentIndex]
  }
  return null
})

/**
 * ───────── SFW MODE ─────────
 * The shared client-side preference (`src/shared/sfw`). When it is on and the
 * CURRENT file has not been revealed, THE PHOTOGRAPH is blurred and a plate
 * offers the action that lifts it.
 *
 * WHAT IS NOT MASKED: every tag, category label, filename and count in the
 * panel. `2026-11-10` the owner reported the opposite — «теги НЕ НАДО БЛЮРИТЬ В
 * ЛАЙТБОКСЕ И НА КАРТОЧКАХ, только фото при вкл sfw мод» — after finding his own
 * tag sidebar unreadable and having to retype a tag to read it. The blur came
 * from the ROOT-keyed rule this file used to carry
 * (`[data-sfw-mask='true'] .tag-chip`), which hit every chip in
 * `LightboxPanel.vue` without any component asking for it. The rule is gone and
 * `__tests__/SfwMode.test.ts` asserts its absence.
 *
 * THE SURFACE IS SHARED, AND THAT IS DELIBERATE. One reveal belongs to the
 * FILE (`shared/sfw`): «нажал на фотку, она показалась и она в лайтбоксе
 * мобильном видна нормас, и также наоборот, если в лайтбоксе раскрыл» (owner,
 * 2026-11-29). So a tile revealed on the wall opens here already uncovered, and
 * a plate pressed here leaves that tile uncovered when the viewer closes.
 * Opening the viewer reveals nothing by itself — only the plate does (and the
 * mobile viewer draws inside this same plate, so the phone gets one answer too).
 *
 * The lightbox build has no Pinia and no i18n, which is why the state is a
 * module ref and the copy comes from `<html lang>` (see `SfwPlate.vue`).
 *
 * THE RATING RIDES IN THE PAYLOAD, AND ONLY `explicit` PLATES. `GET /api/gallery`
 * ships `files.content_rating` per row, so a viewer opened from the gallery knows
 * what this file is rated: `general`, `sensitive` and `questionable` open with no
 * plate at all (`«откровенно sfw арты имеют блюр»`, owner, 2026-11-10 — those two
 * middle bands ARE the art he meant), and only `explicit` plus a row with no
 * rating keeps the mask. The decision lives in `shared/sfw` —
 * `isSfwMasked`'s third argument — not here, so every surface asks the same
 * question. A row with no `rating` (legacy pages, remote search results) keeps
 * the plate: absent is not safe.
 *
 * Blur is CSS over bytes that are already loaded; nothing about `mediaUrl` or
 * the API changes.
 */
const sfwMasked = computed<boolean>(() =>
  isSfwMasked(currentFile.value?.path, 'lightbox', currentFile.value?.rating),
)

function revealCurrent(): void {
  const path = currentFile.value?.path
  if (!path) return
  revealFile(path, 'lightbox')
  /**
   * REVEALING IS A VISUAL ACT AND MUST STAY ONE. The plate's «ОК» lifts the
   * blur; it does NOT touch `videoVolume` / `muted` / the element's volume, so
   * a masked video that gets revealed is shown WITH THE SOUND STILL OFF — the
   * reader asked to see it, not to hear it. What it does instead is point at
   * the control that would make it audible: the toolbar's mute button pulses
   * on the frame the picture appears (`hintMuteButton`), because that moment is
   * exactly when the reader expects audio and there is none.
   */
  if (isVideo.value) hintMuteButton()
}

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
let dragStartX = 0
let dragStartY = 0
let dragStarted = false
const videoKey = ref(0)
const toolbarHidden = ref(false)
const mediaLoaded = ref(false)
const imgLoadedSet = reactive(new Set<number>())
const isOpenReady = ref(false)
/**
 * ───────── THE PHOTO SWAP, AND WHY IT IS ONLY A FADE ─────────
 * `navFading` is the OUTGOING photo's state: it is set the instant a navigation
 * starts and cleared the instant the incoming bytes are ready, so the column
 * dims out and comes back. It used to carry a horizontal slide as well
 * (`slide-next` / `slide-prev` translated the whole media column ±30px, and
 * `applySlideIn()` re-applied a `transition: none` + forced reflow + inline-style
 * dance on every load). The owner's verdict on that combination: «анимация
 * переключения фото в лайтбоксе очень дёрнутая, я хочу что то плавное, но
 * быстрое». The slide, its ref and the reflow trick are gone.
 *
 * What is left is one 140ms opacity ramp, plus a 0.6% scale on the PIXEL layer
 * only (`.lb-img-wrap img`), declared in this file's stylesheet and gated by
 * `prefers-reduced-motion`. Three properties of the result are load-bearing:
 *
 *   · IT NEVER DELAYS THE INCOMING PHOTO. Nothing waits for the old one to
 *     finish leaving: `navFading` is cleared in `onMediaLoad`, i.e. on `load` /
 *     `loadeddata`, and the picture's own ramp starts on that same tick. Cached
 *     and cold bytes behave the same way — a photograph appears the moment it
 *     can be painted.
 *   · IT ANIMATES OPACITY AND NOTHING ELSE THAT COSTS LAYOUT. No width, no
 *     transform on the container (which would drag the toolbar with it), no
 *     bounce, and no easing curve that overshoots.
 *   · IT IS SHORT. 140ms sits inside the 120-180ms the owner asked for;
 *     `prefers-reduced-motion: reduce` makes it a hard swap.
 */
const navFading = ref(false)
/** Direction of the last file navigation (`-1` prev, `1` next) — drives the
 *  direction-aware photo swap keyframes; `0` until the first navigation/open. */
const navDir = ref<-1 | 0 | 1>(0)
const showShortcutsHelp = ref(false)
let contentRO: ResizeObserver | null = null


/* ─── Refs ─── */
const contentRef = ref<HTMLElement | null>(null)
const overlayRef = ref<HTMLElement | null>(null)
const mediaRef = ref<HTMLElement | null>(null)
const mangaRef = ref<{ prevSpread: () => void; nextSpread: () => void } | null>(null)

/* ─── Video state ─── */
/**
 * ───────── SOUND IS OFF UNTIL THE READER ASKS FOR IT ─────────
 * The owner's rule: a video must NEVER open with sound. The single source of
 * truth for that is `videoVolume`, and 0 is its INITIAL value, so the very
 * first video of a session is silent (`muted` is bound off the same ref, see
 * the `<video>` in the template). "Muted" is not a separate boolean that could
 * drift from the slider: the toolbar derives its speaker icon from
 * `videoVolume === 0`, so icon, slider and the element cannot disagree.
 *
 * THE RESET IS PER FILE, not per component. `resetVideoAudio()` sets the ref
 * back to 0 and is called from every entrance to a different file — the
 * `isOpen` watcher for an open, the `currentIndex` watcher for a navigation —
 * so an unmute in file A cannot leak into file B. `videoKey` (bumped on the
 * same navigation watcher) remounts the element, so the fresh one is born with
 * `muted` already true instead of catching it a frame later.
 *
 * The preference for LOUDNESS (`prevVolume`, in the toolbar) survives; the
 * decision to be MUTED does not. Unmuting is only ever a reader press.
 */
const videoPlaying = ref(false)
const videoCurrentTime = ref(0)
const videoDuration = ref(0)
const videoVolume = ref(0)
const videoElement = ref<HTMLVideoElement | null>(null)
const isVideoFullscreen = ref(false)
/** Incremented to ask `LightboxToolbar` to pulse its mute button once. */
const muteHintTick = ref(0)
/** The first open of the whole session explains itself once; silence after. */
let muteHintShown = false

/* ─── Drag state (zoom overlay) ─── */
let lastDragTime = 0

/* ─── Overlay touch state ─── */
let overlayPinchStartDist = 0
let overlayPinchStartScale = 1
let overlayTouchMoved = false
let overlayPinchAnchor = { x: 0, y: 0 }
/** Timestamp of the last touch event on the overlay, for suppressing the
 *  synthetic mouse events browsers emit after a touch gesture. */
let overlayLastTouchAt = -Infinity
/** Last pointer position over the overlay, relative to viewport centre. Used
 *  by +/- buttons and keyboard zoom to zoom around the reader's cursor. */
const lastOverlayFocal = ref<ZoomPoint | null>(null)

/* ─── Normal-mode (unzoomed) pinch state ─── */
let mediaPinchStartDist = 0
let mediaPinchEntered = false
let mediaPinchStartMid: ZoomPoint = { x: 0, y: 0 }
let mediaPinchSourceRect: DOMRect | null = null
let mediaPinchNaturalWidth = 0
let mediaPinchNaturalHeight = 0
let mediaPinchAnchor: ZoomPoint = { x: 0, y: 0 }

/* ─── Timer state ─── */
let hideTimer: ReturnType<typeof setTimeout> | null = null
let resizeRAF: number | null = null

/* ───────── Computed ───────── */
/* FROM THE DOM, NOT FROM `window.CONFIG`. Both SPA mounts that mount this
 * viewer carry `data-role` on the mount element (`templates/mediavault.html:23`
 * `#app`, `templates/content-mgmt.html:16` `#app`), rendered server-side before
 * the bundle runs — that is the surface that actually knows who is asking.
 * `window.CONFIG.isAdmin` was never true here: its only writer was the
 * `#mv-boot-config` block in the deleted `templates/base.html` (2026-11-15), and
 * SPA pages never
 * loaded `dist/lightbox.js` anyway — so the admin-only tag controls ("delete
 * tag", the tag input) were hidden from admins on BOTH pages. Read the role
 * instead: `god`/`admin` is the same pair `settings.html` publishes as
 * `data-is-admin`. Non-reactive on purpose, like the old read: the attribute is
 * in the markup before the first render and a shell re-render rebuilds the app. */
const isAdmin = computed(() => shellIsAdmin())
const showOpenSource = computed(() => props.tagPanel || !!props.onOpenSource)
const hasVideoExt = (path: string) => {
  const ext = (path || '').split('.').pop()?.toLowerCase() || ''
  return ['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext)
}
const mediaUrl = computed(() => currentFile.value ? _mediaUrlFn(currentFile.value.path) : '')
const isVideo = computed(() => currentFile.value ? hasVideoExt(currentFile.value.path) : false)

/* Волна F1: reactive viewport size (ResizeObserver на documentElement) —
   заменяет innerWidth/innerHeight в sizeLb/initSizeBox. */
const viewport = useViewportSize()

/* ───────── Zoom state + methods (useLightboxZoom) ───────── */
const {
  isZoomed, overlayScale, overlayX, overlayY, isDragging, isPinching,
  flipActive, flipNoTransition, overlayExiting,
  toolbarPos, pulseActive, zoomPercent, overlayTransform,
  resetZoom, exitZoom, toggleZoom, zoomIn, zoomOut, resetZoomToOriginal,
  enterZoomAt, setOverlayTransform, setOverlayPinching,
} = useLightboxZoom({
  mediaRef, isVideo, sizeLb, scheduleToolbarPos,
  getViewport: () => ({ width: viewport.width.value, height: viewport.height.value }),
})
const { slideshowActive, stopSlideshow, toggleSlideshow, scheduleSlideshowNext } =
  useSlideshow({ isOpen: () => props.isOpen, navigateNext, intervalMs: props.slideshowInterval || 3000 })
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
/**
 * ───────── THE MOBILE VIEWER'S BREAKPOINT (2026-11-25) ───────────────────────
 * A PHONE OR A TABLET, not "a narrow window": the pointer tells us the device
 * (`pointer: coarse` is the PRIMARY pointer — a touch laptop with a trackpad
 * stays desktop), and the width catches the small-screen case where a mouse may
 * still be the primary pointer. A narrow desktop window gets the mobile viewer
 * too, and it stays usable there: taps work, drags are reserved for touch.
 *
 * `form-factor-adaptation` says exactly this: keep media queries for "what a
 * container can't know: the input device". Everything the layout needs to know
 * about SIZE stays in CSS. This query only decides WHICH viewer is mounted, so
 * the desktop markup, its keyboard map and its FLIP zoom stay byte-identical.
 *
 * The default is resolved at setup time — not after `onMounted` — so a phone
 * does not paint the desktop chrome for one frame before flipping.
 */
const MOBILE_VIEWER_QUERY = '(max-width: 599.98px), (pointer: coarse)'
const isMobileViewer = useMediaQuery(
  MOBILE_VIEWER_QUERY,
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_VIEWER_QUERY).matches
    : false,
)
const multiItems = computed<LightboxFile[]>(() => {
  if (!currentFile.value) return []
  if (!isMultiPage.value) return [currentFile.value]
  if (isMobileView.value) return [currentFile.value]
  return [currentFile.value, props.data[props.currentIndex + 1]].filter(Boolean) as LightboxFile[]
})
const ariaLabel = computed(() => currentFile.value ? _nameFn(currentFile.value) : 'Media viewer')
const currentTagsByCategory = computed<Record<string, string[]> | undefined>(() => {
  const f = currentFile.value as (LightboxFile & { _tagsByCategory?: Record<string, string[]> }) | null
  return f?._tagsByCategory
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





/* ───────── Toolbar auto-hide ───────── */
function resetHideTimer() {
  toolbarHidden.value = false
  cancelHideTimer()
  hideTimer = setTimeout(() => { toolbarHidden.value = true }, 2000)
}
function cancelHideTimer() {
  if (hideTimer !== null) { clearTimeout(hideTimer); hideTimer = null }
}






/* ───────── Sizing ───────── */
/** Height/width ratio above which the default viewer width-fits the stage
 *  with vertical scroll instead of height-fitting (which degrades into an
 *  unreadable strip). Pinned by tests on both sides of the boundary. */
const TALL_FIT_RATIO = 3
/** Loading placeholder aspect (default mode with unknown dimensions). */
const PLACEHOLDER_W = 16
const PLACEHOLDER_H = 9
/** Frame morph: calm/fast, matching the lightbox FLIP language. Motion-v
 *  durations are in seconds. */
const BOX_MORPH_DURATION = 0.24
const BOX_MORPH_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]
/** True while the open default-mode file uses the tall width-fit layout. */
const tallFit = ref(false)
const reduceMotion = useReducedMotion()
let boxMorph: { stop?: () => void; cancel?: () => void } | null = null
let lastBoxSize: { w: number; h: number } | null = null

function stopBoxMorph(): void {
  const current = boxMorph
  boxMorph = null
  if (!current) return
  try { current.stop?.() } catch { /* already stopped */ }
  try { current.cancel?.() } catch { /* already cancelled */ }
}

function readVisualBoxSize(box: HTMLElement): { w: number; h: number } | null {
  const rect = box.getBoundingClientRect?.()
  if (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0) {
    return { w: rect.width, h: rect.height }
  }
  const w = parseFloat(box.style.width)
  const h = parseFloat(box.style.height)
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { w, h }
  return null
}

/** Write the target box and morph the FRAME visually with motion-v. Inline
 *  width/height always hold the target from the first frame (tests and layout
 *  read them); the animation only interpolates the visual size and cancels any
 *  in-flight morph, starting from the current interpolated size. */
function commitContentBox(box: HTMLElement, boxW: number, boxH: number): void {
  if (!Number.isFinite(boxW) || !Number.isFinite(boxH) || boxW <= 0 || boxH <= 0) return
  const sameTarget = !!lastBoxSize
    && Math.abs(lastBoxSize.w - boxW) <= 0.5
    && Math.abs(lastBoxSize.h - boxH) <= 0.5
  if (sameTarget) return

  // Capture the CURRENT visual size (mid-morph if an animation is running)
  // before stopping/cancelling it, so a rapid switch retargets from where the
  // frame actually is instead of snapping or accumulating an oversized box.
  const visual = readVisualBoxSize(box) ?? lastBoxSize
  stopBoxMorph()
  box.style.width = boxW + 'px'
  box.style.height = boxH + 'px'
  lastBoxSize = { w: boxW, h: boxH }
  if (reduceMotion.value || !visual) return
  const dx = Math.abs(visual.w - boxW)
  const dy = Math.abs(visual.h - boxH)
  if (dx <= 0.5 && dy <= 0.5) return
  try {
    boxMorph = animate(
      box,
      {
        width: [`${visual.w}px`, `${boxW}px`],
        height: [`${visual.h}px`, `${boxH}px`],
      },
      { duration: BOX_MORPH_DURATION, ease: BOX_MORPH_EASE },
    ) as unknown as { stop?: () => void; cancel?: () => void }
  } catch {
    boxMorph = null
  }
}

/** Stable 16:9 placeholder size that fills the stage like a real photo. */
function placeholderDimensions(): { w: number; h: number } {
  const maxH = Math.max(1, viewport.height.value * 0.9)
  const maxW = Math.max(1, viewport.width.value * 0.95 - (props.tagPanel ? 320 : 0))
  const pad = 1.28
  const k = Math.max(1, Math.min(maxH / (PLACEHOLDER_H * pad), maxW / (PLACEHOLDER_W * pad)))
  return { w: PLACEHOLDER_W * k, h: PLACEHOLDER_H * k }
}
function applyPlaceholderSize(): void {
  const ph = placeholderDimensions()
  sizeLb(ph.w, ph.h)
}

function initSizeBox() {
  if (mode.value === 'manga' || mode.value === 'gallery') {
    const box = contentRef.value
    if (!box) return
    const maxW = viewport.width.value * 0.95
    const maxH = viewport.height.value * 0.9
    commitContentBox(box, maxW, maxH)
  }
}
function sizeLb(iw: number, ih: number) {
  // Single decision point for the tall layout (pre-size, on-load, resize,
  // zoom-reset all flow through here): default-mode files taller than
  // TALL_FIT_RATIO render width-fit with stage scroll (see .lb-tall rules).
  tallFit.value = !!iw && !!ih && ih / iw > TALL_FIT_RATIO && mode.value === 'default'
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
  // Ultra-tall guard: .zoom-canvas keeps 4vw of padding on each side
  // (viewport units). When the fitted photo is narrower than that gutter
  // (extreme tall ratios like 1:19), the canvas content box collapses to 0
  // and the decoded image renders 0x0. Floor the photo width so the media
  // area always fits the gutter plus a visible strip. Aspect-agnostic and
  // a no-op for normal ratios (their photoW is far above the floor).
  const gutterPx = viewport.width.value * 0.08
  const minPhotoW = Math.min(maxW, (gutterPx + 24) / (1 + PAD * 2))
  if (photoW < minPhotoW) { photoW = minPhotoW; photoH = photoW / aspect }
  let boxW = photoW * (1 + PAD * 2) + (props.tagPanel ? 320 : 0)
  let boxH = Math.min(maxH, photoH * (1 + PAD * 2))
  if (tallFit.value) {
    // Ultra-tall: height-fit would be an unreadable strip — size the box to
    // the stage width instead (clamped to the viewport) and let the media
    // area scroll vertically at full height (see .lb-tall rules).
    boxW = Math.min(maxW + (props.tagPanel ? 320 : 0), viewport.width.value * 0.95)
    boxH = maxH
  }
  if (!isDesktop.value && props.tagPanel) {
    const panel = box.querySelector('.lb-metadata') as HTMLElement | null
    if (panel) boxH = Math.min(maxH, boxH + panel.offsetHeight)
  }
  commitContentBox(box, boxW, boxH)
  scheduleToolbarPos()
}
/** Pre-size the container to the content aspect immediately:
 *  - data dimensions present → use them directly;
 *  - manga/gallery → spread aspect (sum of two page widths / max height);
 *  - default mode with unknown dimensions → stable 16:9 loading frame. */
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
    if (!f) return
    if (f.width && f.height) {
      sizeLb(f.width, f.height)
      return
    }
    const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLImageElement | null
    if (img && img.naturalWidth && img.naturalHeight) {
      sizeLb(img.naturalWidth, img.naturalHeight)
      return
    }
    applyPlaceholderSize()
  }
}
function sizeAuto() {
  if (isZoomed.value) return
  const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
  if (img && img.naturalWidth && img.naturalHeight) sizeLb(img.naturalWidth, img.naturalHeight)
  else if (mode.value === 'default') applyPreSize()
}

function onMediaLoad(e: Event) {
  mediaLoaded.value = true
  const target = e.target as (HTMLImageElement | HTMLVideoElement)
  const w = 'naturalWidth' in target ? target.naturalWidth : ('videoWidth' in target ? target.videoWidth : 0)
  const h = 'naturalHeight' in target ? target.naturalHeight : ('videoHeight' in target ? target.videoHeight : 0)
  if (w && !isZoomed.value) sizeLb(w, h)
  // The incoming photo is ready: bring the column back on the same tick, so the
  // fade-in and the image's own 140ms ramp start together. See "THE PHOTO SWAP"
  // above for why nothing here waits for the outgoing one.
  navFading.value = false
  nextTick(() => {
    overlayRef.value?.classList.remove('initial-open')
    requestAnimationFrame(() => {
      updateToolbarPos()
      toolbarHidden.value = false
      resetHideTimer()
    })
  })
}
/* Video's `loadeddata`: the size handler, PLUS the mute state is re-asserted on
 * the element that just became playable. Autoplay can start before a ref is
 * populated, so the declarative `:muted` binding is not the only belt here. */
function onVideoLoaded(e: Event): void {
  onMediaLoad(e)
  applyVideoAudio()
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
    navDir.value = -1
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
    navDir.value = 1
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
  zoomIn(lastOverlayFocal.value)
}
function onShellZoomOut() {
  zoomOut(lastOverlayFocal.value)
}
function onToolbarZoomIn() {
  zoomIn(lastOverlayFocal.value)
}
function onToolbarZoomOut() {
  zoomOut(lastOverlayFocal.value)
}
/**
 * Keyboard panning while zoomed — the recovered arrow/WASD map.
 *
 * The step is divided by the CURRENT scale so one keypress moves the picture
 * the same number of SCREEN pixels whatever the zoom. Signs are the recovered
 * ones, not invented: `overlayX += step` moves the canvas right, i.e. reveals
 * what is off the LEFT edge, which is what `ArrowLeft` means to a reader.
 */
function onShellZoomPan(direction: 'left' | 'right' | 'up' | 'down', step: number): void {
  const delta = step / (overlayScale.value || 1)
  if (direction === 'left') overlayX.value += delta
  else if (direction === 'right') overlayX.value -= delta
  else if (direction === 'up') overlayY.value += delta
  else overlayY.value -= delta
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
  if (props.currentIndex > 0) {
    stopVideoPlayback()
    navDir.value = -1
    navFading.value = true
  }
  emit('update:currentIndex', 0)
}
function goLast() {
  if (props.currentIndex < props.data.length - 1) {
    stopVideoPlayback()
    navDir.value = 1
    navFading.value = true
  }
  emit('update:currentIndex', props.data.length - 1)
}

/* ───────── Mobile viewer bridge (2026-11-25) ─────────
 * The phone viewer pages itself (native scroll-snap) and owns its own pinch
 * zoom, so the only things it needs from this file are: the SAME navigation
 * pipeline every other surface uses (so `onNavigate` fires and the wall keeps
 * up), the SAME close path, and a way for the `zoomMode` prop to reach it. */
const mobileRef = ref<{
  resetZoom: () => void
  zoomAtCenter: () => void
  isZoomed: boolean
  /** The phone viewer's own transport; Space travels through here. */
  togglePlay: () => void
} | null>(null)

function onMobileIndex(next: number): void {
  if (next === props.currentIndex || next < 0 || next >= props.data.length) return
  if (slideshowActive.value) scheduleSlideshowNext()
  stopVideoPlayback()
  // No `navFading` here: the phone viewer's own pager owns the transition, and a
  // fade flag set on mobile would never be cleared by `onMediaLoad` (that
  // listener belongs to the desktop media column) — it would dim the photo the
  // moment the window is widened into the desktop branch.
  const dir = next > props.currentIndex ? 1 : -1
  emit('update:currentIndex', next)
  if (props.onNavigate) props.onNavigate(dir, props.data[next])
}

/* ───────── Type-ahead: spelling a tag ON the picture (2026-11-22) ─────────
 * The owner, verbatim: «Я открыл лайтбокс и могу написать, к примеру, „Наруто“,
 * и у меня выделится тег Наруто, который тут есть… по центру фотографии, именно
 * по центру — это важно. Текст с тенью, с обводкой, но под ним нету никакой
 * сплошной штуки».
 *
 * THE BUFFER IS A STRING AND NOTHING ELSE. It is the only state this file adds:
 * matching, "which chip is the best match" and "scroll it into view" all belong
 * to `LightboxPanel`, which is the component that actually renders the chips —
 * deriving them twice would let the overlay promise a tag the panel cannot
 * highlight (it drops the derived `W:H` aspect token, for one). This file draws
 * the text and asks the panel to commit, through `applyTypeMatch()`.
 *
 * WHY THE TEXT LIVES INSIDE `.lightbox-media` AND NOT IN THE OVERLAY: the ask is
 * "the centre of the PHOTO", and the photo's column is that element. Centring in
 * the overlay would shift the word into the tag panel on the right.
 */
const typeBuffer = ref('')
/** The buffer is fading out before it is cleared — see `armTypeIdle`. */
const typeLeaving = ref(false)
const panelRef = ref<{ applyTypeMatch?: () => boolean } | null>(null)

/** Past any real tag, and short enough that a stuck key cannot grow forever. */
const TYPE_BUFFER_LIMIT = 32

/**
 * HOW LONG THE WORD STAYS AFTER THE LAST KEYSTROKE (owner, 2026-11-23: «ещё спустя
 * 3 сек пускай текст уходит»).
 *
 * A reader who typed `cinus` and stopped was left staring at the word until they
 * pressed Esc — the layer has no background, so it does not read as a control that
 * is waiting for them, it reads as a defect. It now retires by itself: the word
 * fades, the panel's match highlight goes with it, and the wall is clean again.
 *
 * The fade is deliberately shorter than the idle window and it sits on `opacity`
 * only (`lb-typeahead--leaving`): the layer is centred over a photograph and a
 * transform here would slide the word across the picture.
 */
const TYPE_IDLE_MS = 3000
const TYPE_FADE_MS = 220
let typeTimer: ReturnType<typeof setTimeout> | null = null

function disarmTypeIdle(): void {
  if (typeTimer !== null) {
    clearTimeout(typeTimer)
    typeTimer = null
  }
}

/**
 * Restart the countdown. Called on every EDIT of the buffer, never on a commit:
 * a committed word is already gone, and re-arming there would fade an empty layer.
 */
function armTypeIdle(): void {
  disarmTypeIdle()
  typeLeaving.value = false
  if (typeBuffer.value === '') return
  typeTimer = setTimeout(() => {
    typeLeaving.value = true
    typeTimer = setTimeout(() => {
      typeTimer = null
      typeBuffer.value = ''
      typeLeaving.value = false
    }, TYPE_FADE_MS)
  }, TYPE_IDLE_MS)
}

function onTypeAppend(char: string): void {
  // Typing is a DESKTOP affordance (owner, 2026-11-22): a phone has no keyboard,
  // and the mobile viewer draws no buffer — so the mobile path must not collect
  // one either, or a stray hardware key would leave an invisible word that
  // swallows the next Escape.
  if (isMobileViewer.value) return
  if (typeBuffer.value.length >= TYPE_BUFFER_LIMIT) return
  typeBuffer.value += char
  armTypeIdle()
}
function onTypeBackspace(): void {
  if (isMobileViewer.value) return
  typeBuffer.value = typeBuffer.value.slice(0, -1)
  armTypeIdle()
}
function onTypeClear(): void {
  disarmTypeIdle()
  typeLeaving.value = false
  typeBuffer.value = ''
}
/** Enter: apply the panel's best match, then forget the word either way. */
function onTypeCommit(): void {
  if (isMobileViewer.value) return
  panelRef.value?.applyTypeMatch?.()
  disarmTypeIdle()
  typeLeaving.value = false
  typeBuffer.value = ''
}

/**
 * Fullscreen, from the toolbar. This is the door the owner's keyboard gate
 * needed: until 2026-11-22 `document.fullscreenElement` could only be reached
 * from the video toolbar or from `LightboxGallery`'s single-image mode, so a
 * plain photo had NO way into the fullscreen viewer and the gated map would have
 * been unreachable for it. The whole overlay is the fullscreen element (not the
 * `<img>`), so the tag panel stays on screen with the picture.
 */
async function toggleDocFullscreen(): Promise<void> {
  if (document.fullscreenElement) {
    try { await document.exitFullscreen() } catch { /* already gone */ }
  } else {
    const el = overlayRef.value
    // happy-dom and older engines have no `requestFullscreen` at all.
    if (!el || typeof el.requestFullscreen !== 'function') return
    try { await el.requestFullscreen() } catch { /* refused: no user gesture */ }
  }
  onDocumentFullscreenChange()
}

/* ───────── Slideshow ───────── */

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
  // The phone viewer owns its own `<video>` (the desktop media column is not
  // mounted there), so Space and the shared bridge reach it through the ref.
  if (isMobileViewer.value) {
    mobileRef.value?.togglePlay?.()
    return
  }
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
  const next = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
  videoVolume.value = next
  applyVideoAudio()
}

/**
 * Push `videoVolume` onto the live element. `muted` is what actually silences
 * output; `volume` is kept equal to the ref so the toolbar's slider and the
 * element never disagree. Both are written, in that order: a play() started
 * while muted stays muted even if a stale `volume` would have been audible.
 */
function applyVideoAudio() {
  const v = videoElement.value ?? (mediaRef.value?.querySelector('video') as HTMLVideoElement | null)
  if (!v) return
  v.muted = videoVolume.value === 0
  v.volume = videoVolume.value
}

/** Called on every file change: sound off again, whatever happened before. */
function resetVideoAudio() {
  videoVolume.value = 0
  applyVideoAudio()
  nextTick(applyVideoAudio)
}

/** Ask the toolbar's mute button to blink + pulse once (reduced-motion aware). */
function hintMuteButton() {
  muteHintTick.value++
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
    // Адрес приезжает из удалённого источника (HentaiChan отдаёт r.url, скрапер
    // склеивает его через urljoin) — поэтому схему проверяет то же правило, что и
    // на стене: только absolute http(s). Иначе window.open становится навигацией
    // по javascript: в нашем origin.
    const url = safeExternalUrl(props.onOpenSource(f) ?? '')
    if (url === '') return null
    window.open(url, '_blank', 'noopener,noreferrer')
    return url
  }
  if (props.tagPanel && f.path) {
    const paths = _getVisualOrderFn()
    const orderParam = paths.length > 1 ? '&order=' + encodeURIComponent(paths.join('|')).slice(0, 8000) : ''
    const url = '/api/media?path=' + encodeURIComponent(f.path) + orderParam
    window.open(url, '_blank', 'noopener,noreferrer')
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
  if (isMobileViewer.value && mobileRef.value?.isZoomed) {
    mobileRef.value.resetZoom()
    return
  }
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
  // The help sheet belongs to the viewer it was opened over: closing the viewer
  // with it up must not leave it standing over the next photo. (The component
  // is NOT unmounted on close — `mount.ts` only flips `isOpen` — so this state
  // outlived a close/open cycle until 2026-11-25.)
  showShortcutsHelp.value = false
  toolbarHidden.value = true
  // Every open starts silent, including a re-open of the same file.
  resetVideoAudio()
  if (!isOpenReady.value) { isOpenReady.value = false; nextTick(() => { isOpenReady.value = true }) }
  cancelHideTimer()
  if (!props.inline) { try { history.pushState({ lightbox: true }, '') } catch { /* noop */ } }
  const overlay = overlayRef.value
  if (overlay) {
    overlay.classList.add('initial-open')
    if (currentFile.value?.path) {
      const thumbEl = document.querySelector(`.gallery-item[data-path="${currentFile.value.path}"]`)
      if (thumbEl) overlay.classList.add('lb-zoom-from-thumb')
      else overlay.classList.remove('lb-zoom-from-thumb')
    }
  }
  const firstVideoOfSession = isVideo.value && !muteHintShown
  if (firstVideoOfSession) muteHintShown = true
  nextTick(() => {
    if (mode.value === 'manga' || mode.value === 'gallery') initSizeBox()
    else applyPreSize()
    preloadImages()
    // Bell the element up with the reset state even if `loadeddata` is late
    // (autoplay can start before the ref is populated).
    applyVideoAudio()
    // nextTick is what makes the one-time hint land: the toolbar mounts with
    // the overlay, so a tick bumped earlier would be seen by nobody.
    if (firstVideoOfSession) hintMuteButton()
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
      if (!props.inline) { try { history.back() } catch { /* noop */ } }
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
  toolbarPos.value = { bottom: '8px', left: '50%', translate: '-50% 0' }
}
function scheduleToolbarPos() { updateToolbarPos() }

/* ───────── Root ctrl+wheel guard (trackpad pinch outside the media) ─────────
 * Plain wheel is untouched (panel/tall-media scroll). Ctrl/meta+wheel is the
 * browser's page-zoom chord: over media the photo handler takes it; over the
 * rest of the desktop overlay we still stop the page from zooming. */
function onLightboxWheel(e: WheelEvent) {
  if (!e.ctrlKey && !e.metaKey) return
  if (isMobileViewer.value) return
  const target = e.target as HTMLElement | null
  const onPhotoMedia = !!target
    && !!mediaRef.value
    && mediaRef.value.contains(target)
    && !target.closest('.lightbox-toolbar')
  if (onPhotoMedia && !isVideo.value && !isZoomed.value) return
  e.preventDefault()
}

/* ───────── Overlay click ───────── */
function onOverlayClick(e: MouseEvent) {
  if (isZoomed.value) return
  const target = e.target as HTMLElement
  if (target === overlayRef.value || target === e.currentTarget || target.closest('.sl-overlay-bg')) {
    if (Date.now() - lastDragTime > 200) doClose()
  }
}

/* ───────── Pinch geometry helpers (desktop touch + trackpad) ───────── */
function fingerDistance(a: { clientX: number; clientY: number }, b: { clientX: number; clientY: number }): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}
function fingerMid(a: { clientX: number; clientY: number }, b: { clientX: number; clientY: number }): ZoomPoint {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }
}
function viewportCenter(): ZoomPoint {
  return { x: viewport.width.value / 2, y: viewport.height.value / 2 }
}
function focalFromClient(clientX: number, clientY: number): ZoomPoint {
  const center = viewportCenter()
  return { x: clientX - center.x, y: clientY - center.y }
}
function touchPair(e: TouchEvent): { a: { clientX: number; clientY: number }; b: { clientX: number; clientY: number } } | null {
  if (!e.touches || e.touches.length < 2) return null
  const a = e.touches[0]
  const b = e.touches[1]
  if (!a || !b) return null
  return { a, b }
}
function touchRecently(): boolean {
  return Date.now() - overlayLastTouchAt < 400
}

/* ───────── Normal-mode pinch (touchscreen laptop) ─────────
 * Two fingers on an UNZOOMED photo open the zoom overlay and scale around the
 * fingers' midpoint instead of letting the browser zoom the page. The entry
 * transform is mapped from the photo's actual screen rect (including the tag
 * panel / media-column offset) into the viewport-centred overlay canvas, so the
 * photo does not jump to the viewport centre and the point under the fingers
 * stays under them. */
function onMediaTouchStart(e: TouchEvent) {
  if (isZoomed.value) return
  if (e.touches.length !== 2) return
  const target = e.target as HTMLElement | null
  if (target?.closest?.('.lightbox-toolbar, button, input, a, .lightbox-close')) return
  const pair = touchPair(e)
  if (!pair) return
  // Even a video gets the page pinch blocked; only photos enter the photo zoom.
  if (isVideo.value) { e.preventDefault(); return }
  const dist = fingerDistance(pair.a, pair.b)
  if (!(dist > 0)) return
  const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLImageElement | null
  mediaPinchStartDist = dist
  mediaPinchStartMid = fingerMid(pair.a, pair.b)
  mediaPinchSourceRect = img ? img.getBoundingClientRect() : null
  mediaPinchNaturalWidth = img?.naturalWidth ?? 0
  mediaPinchNaturalHeight = img?.naturalHeight ?? 0
  mediaPinchAnchor = { x: 0, y: 0 }
  mediaPinchEntered = false
  e.preventDefault()
}
function onMediaTouchMove(e: TouchEvent) {
  if (!mediaPinchStartDist) return
  const pair = touchPair(e)
  if (!pair) return
  const dist = fingerDistance(pair.a, pair.b)
  if (!(dist > 0)) return
  const rawRatio = dist / mediaPinchStartDist
  const currentMid = fingerMid(pair.a, pair.b)
  if (!mediaPinchEntered && !isZoomed.value) {
    if (Math.abs(rawRatio - 1) < 0.03) return
    e.preventDefault()
    const mapped = mapSourceRectToOverlay({
      sourceRect: mediaPinchSourceRect,
      naturalWidth: mediaPinchNaturalWidth,
      naturalHeight: mediaPinchNaturalHeight,
      viewport: { width: viewport.width.value, height: viewport.height.value },
      anchorScreen: mediaPinchStartMid,
      currentScreen: currentMid,
      ratio: rawRatio,
    })
    if (mapped) {
      mediaPinchAnchor = mapped.anchor
      mediaPinchEntered = true
      lastOverlayFocal.value = focalFromClient(currentMid.x, currentMid.y)
      enterZoomAt({ sourceRect: mediaPinchSourceRect, scale: mapped.scale, x: mapped.x, y: mapped.y })
      setOverlayPinching(true)
      return
    }
    // Layout-less DOM fallback: treat the photo as centred fit in the overlay.
    const center = viewportCenter()
    mediaPinchAnchor = { x: mediaPinchStartMid.x - center.x, y: mediaPinchStartMid.y - center.y }
    mediaPinchEntered = true
    const focal = { x: currentMid.x - center.x, y: currentMid.y - center.y }
    const scale = clampOverlayScale(rawRatio)
    const pan = zoomPinchTo(mediaPinchAnchor, focal, scale)
    lastOverlayFocal.value = focal
    enterZoomAt({ sourceRect: mediaPinchSourceRect, scale, x: pan.x, y: pan.y })
    setOverlayPinching(true)
    return
  }
  if (!mediaPinchEntered) return
  e.preventDefault()
  const focal = focalFromClient(currentMid.x, currentMid.y)
  const scale = clampOverlayScale(rawRatio)
  const pan = zoomPinchTo(mediaPinchAnchor, focal, scale)
  lastOverlayFocal.value = focal
  setOverlayPinching(true)
  setOverlayTransform(scale, pan.x, pan.y)
}
function onMediaTouchEnd(e: TouchEvent) {
  if (e.touches.length >= 2) return
  if (mediaPinchEntered) setOverlayPinching(false)
  mediaPinchStartDist = 0
  mediaPinchEntered = false
}
function onMediaTouchCancel(e: TouchEvent) {
  onMediaTouchEnd(e)
}
/** Trackpad/touchscreen ctrl+wheel pinch on the unzoomed photo: zoom the photo
 *  around the cursor and stop the browser's page zoom. Plain wheel is left
 *  alone (tall-image scroll and normal page behaviour). */
function onMediaWheel(e: WheelEvent) {
  if (!e.ctrlKey && !e.metaKey) return
  if (isVideo.value || isZoomed.value) return
  const target = e.target as HTMLElement | null
  if (target?.closest?.('.lightbox-toolbar, .lb-metadata')) return
  if (!Number.isFinite(e.deltaY) || e.deltaY === 0) return
  e.preventDefault()
  const factor = e.deltaY < 0 ? 1.1 : 0.9
  const center = viewportCenter()
  const px = Number.isFinite(e.clientX) ? e.clientX : center.x
  const py = Number.isFinite(e.clientY) ? e.clientY : center.y
  const focal = focalFromClient(px, py)
  lastOverlayFocal.value = focal
  const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLImageElement | null
  const sourceRect = img ? img.getBoundingClientRect() : null
  const mapped = mapSourceRectToOverlay({
    sourceRect,
    naturalWidth: img?.naturalWidth ?? 0,
    naturalHeight: img?.naturalHeight ?? 0,
    viewport: { width: viewport.width.value, height: viewport.height.value },
    anchorScreen: { x: px, y: py },
    currentScreen: { x: px, y: py },
    ratio: factor,
  })
  if (mapped) {
    enterZoomAt({ sourceRect, scale: mapped.scale, x: mapped.x, y: mapped.y })
    return
  }
  const scale = clampOverlayScale(factor)
  const pan = zoomPinchTo(focal, focal, scale)
  enterZoomAt({ sourceRect, scale, x: pan.x, y: pan.y })
}

/* ───────── Overlay drag & wheel (zoom mode) ───────── */
function onOverlayMouseDown(e: MouseEvent) {
  if (touchRecently()) return
  if (e.button !== 0) return
  isDragging.value = true
  dragStarted = false
  dragStartX = e.clientX
  dragStartY = e.clientY
  e.preventDefault()
}
function onOverlayMouseMove(e: MouseEvent) {
  if (touchRecently()) return
  resetHideTimer()
  if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
    lastOverlayFocal.value = focalFromClient(e.clientX, e.clientY)
  }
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
  if (touchRecently()) return
  isDragging.value = false
  if (!dragStarted) exitZoom()
}
function onOverlayWheel(e: WheelEvent) {
  e.preventDefault()
  const factor = e.deltaY > 0 ? 0.9 : 1.1
  const oldScale = overlayScale.value
  const newScale = clampOverlayScale(oldScale * factor)
  const center = viewportCenter()
  const clientX = Number.isFinite(e.clientX) ? e.clientX : center.x
  const clientY = Number.isFinite(e.clientY) ? e.clientY : center.y
  const focal = focalFromClient(clientX, clientY)
  lastOverlayFocal.value = focal
  const pan = zoomPanAroundFocal(overlayX.value, overlayY.value, oldScale, focal, newScale)
  overlayX.value = pan.x
  overlayY.value = pan.y
  overlayScale.value = newScale
}

/* ───────── Overlay touch (zoom mode) ─────────
 * Pinch and single-finger pan are handled as one gesture. Focal coordinates
 * are always relative to the VIEWPORT CENTRE (the transform-origin of
 * `.zoom-overlay-canvas`), never an element rect centre: the canvas' current
 * screen centre already includes the pan. A finger lifted from a pinch hands
 * over to panning with the remaining finger. */
function onOverlayTouchStart(e: TouchEvent) {
  overlayLastTouchAt = Date.now()
  const pair = touchPair(e)
  if (pair) {
    e.preventDefault()
    const dist = fingerDistance(pair.a, pair.b)
    if (!(dist > 0)) return
    overlayPinchStartDist = dist
    overlayPinchStartScale = overlayScale.value
    const mid = fingerMid(pair.a, pair.b)
    const focal = focalFromClient(mid.x, mid.y)
    overlayPinchAnchor = zoomContentUnder(overlayX.value, overlayY.value, overlayScale.value, focal)
    overlayTouchMoved = true
    isDragging.value = false
    dragStarted = false
    setOverlayPinching(true)
  } else if (e.touches.length === 1) {
    overlayTouchMoved = false
    isDragging.value = true
    dragStarted = false
    dragStartX = e.touches[0]!.clientX
    dragStartY = e.touches[0]!.clientY
    lastOverlayFocal.value = focalFromClient(dragStartX, dragStartY)
  }
}
function onOverlayTouchMove(e: TouchEvent) {
  overlayLastTouchAt = Date.now()
  const pair = touchPair(e)
  if (pair && overlayPinchStartDist > 0) {
    e.preventDefault()
    const dist = fingerDistance(pair.a, pair.b)
    if (!(dist > 0)) return
    const scale = clampOverlayScale(overlayPinchStartScale * (dist / overlayPinchStartDist))
    const mid = fingerMid(pair.a, pair.b)
    const focal = focalFromClient(mid.x, mid.y)
    const pan = zoomPinchTo(overlayPinchAnchor, focal, scale)
    lastOverlayFocal.value = focal
    setOverlayPinching(true)
    setOverlayTransform(scale, pan.x, pan.y)
    overlayTouchMoved = true
  } else if (e.touches.length === 1 && isDragging.value) {
    const t = e.touches[0]!
    const dx = t.clientX - dragStartX
    const dy = t.clientY - dragStartY
    if (!dragStarted && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) dragStarted = true
    if (dragStarted) {
      e.preventDefault()
      overlayX.value += dx / (overlayScale.value || 1)
      overlayY.value += dy / (overlayScale.value || 1)
      dragStartX = t.clientX
      dragStartY = t.clientY
      lastOverlayFocal.value = focalFromClient(t.clientX, t.clientY)
      overlayTouchMoved = true
    }
  }
}
function onOverlayTouchEnd(e: TouchEvent) {
  overlayLastTouchAt = Date.now()
  if (e.touches.length === 1) {
    // Hand a pinch over to a one-finger pan on the remaining finger.
    overlayPinchStartDist = 0
    setOverlayPinching(false)
    const t = e.touches[0]!
    isDragging.value = true
    dragStarted = true
    dragStartX = t.clientX
    dragStartY = t.clientY
    overlayTouchMoved = true
    return
  }
  if (e.touches.length > 1) return
  isDragging.value = false
  overlayPinchStartDist = 0
  setOverlayPinching(false)
  if (!overlayTouchMoved) exitZoom()
  overlayTouchMoved = false
}
function onOverlayTouchCancel(e: TouchEvent) {
  overlayLastTouchAt = Date.now()
  isDragging.value = false
  overlayPinchStartDist = 0
  overlayTouchMoved = false
  setOverlayPinching(false)
  if (e.touches.length === 0) return
}
function onOverlayClickSelf() {
  if (touchRecently()) return
  exitZoom()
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
  // A word half-spelled is about the file it was typed over; it never survives
  // a close or a navigation.
  typeBuffer.value = ''
  if (!open) {
    stopVideoPlayback()
    navDir.value = 0
    stopBoxMorph()
    lastBoxSize = null
    // A new session gets the one-time explanation again.
    muteHintShown = false
    return
  }
  navDir.value = 0
  stopBoxMorph()
  lastBoxSize = null
  mediaLoaded.value = false
  imgLoadedSet.clear()
  if (props.currentIndex >= 0) doOpen(props.currentIndex)
  /**
   * ── THE DIALOG TAKES THE KEYBOARD ON OPEN (2026-11-25) ────────────────────
   * Focus used to be left wherever the page had it. Opening from the gallery's
   * sidebar search box therefore left the caret in a `type="search"` input, and
   * the shell's text-entry guard did its job — it swallowed EVERY key, so the
   * whole map (arrows, `+`, `-`, Esc) looked broken while the caret sat in a
   * field the reader could not see. `role="dialog" aria-modal="true"` already
   * promised focus ownership; this makes it true. Only on a closed→open
   * transition: navigation re-runs `doOpen` and must never yank focus out of the
   * tag editor the reader is typing in.
   */
  nextTick(() => { overlayRef.value?.focus?.() })
})
watch(() => props.currentIndex, () => {
  typeBuffer.value = ''
  // Drop the previous photo's `loaded` mark BEFORE the new src paints: the
  // outgoing picture fades out on its 140ms ramp and the incoming one replays
  // its direction-aware entrance when `onImgLoad` marks it again.
  mediaRef.value?.querySelectorAll('.lb-img-wrap img[loaded]').forEach((el) => el.removeAttribute('loaded'))
  mediaLoaded.value = false
  imgLoadedSet.clear()
  videoKey.value++
  // Sound off for the NEW file — never inherited from the previous one.
  resetVideoAudio()
  if (props.isOpen) doOpen(props.currentIndex)
})
/**
 * ── THE VIEWER'S HOLD ON THE SHARED SFW REVEAL ─────────────────────────────
 * `shared/sfw` keeps ONE reveal set for the file, tile and viewer alike, so the
 * gallery's "a reveal dies with the item that left the wall" forgetting would
 * otherwise delete the reveal of the very file on screen here. This hold is how
 * the module knows: it defers such a conceal while the path is held and replays
 * it on the next change or on close (`releaseViewerReveal` below). Closed and
 * unmounted both mean "not in view", so both release.
 */
watch(
  () => (props.isOpen ? currentFile.value?.path ?? null : null),
  (path) => holdViewerReveal(path),
  { immediate: true },
)
watch(() => props.tagPanel, () => { nextTick(scheduleToolbarPos) })
/**
 * A word half-spelled cannot survive INTO the zoom overlay: the layer that draws
 * it is hidden there (`v-if="typeBuffer && !isZoomed"`), typing is off while
 * zoomed, and the leftover buffer would swallow the reader's first Escape
 * (Escape clears the buffer before it exits the overlay) — a key that looks
 * broken. Measured in the browser on 2026-11-25: `cin-0`, `+`, `Esc` left the
 * overlay standing. Dropping the buffer on entry costs nothing: the reader
 * cannot continue the word there anyway.
 */
watch(isZoomed, (zoomedNow) => {
  if (zoomedNow) onTypeClear()
  else lastOverlayFocal.value = null
  // `sync`: capture the outgoing toolbar's box at the exact moment zoom state
  // flips, BEFORE Vue patches the v-if branches (on exit the new normal
  // toolbar mounts before the zoom one unmounts, so a pre/post watcher can
  // miss the old DOM ordering). The incoming toolbar consumes the rect in
  // onMounted for its FLIP in BOTH directions.
  const el = document.getElementById(p.value + 'Toolbar')
  if (el) rememberToolbarRect(p.value, el.getBoundingClientRect())
}, { flush: 'sync' })
watch(() => props.zoomMode, (val) => {
  if (val && props.isOpen && !isZoomed.value) {
    nextTick(() => {
      if (mode.value === 'manga' || mode.value === 'gallery') {
        isZoomed.value = true
      } else if (isMobileViewer.value) {
        // The phone viewer's own zoom layer, not the desktop FLIP overlay.
        mobileRef.value?.zoomAtCenter()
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
let lastFullscreenState: boolean | null = null

function onDocumentFullscreenChange(): void {
  const next = !!document.fullscreenElement
  const changed = lastFullscreenState !== null && lastFullscreenState !== next
  lastFullscreenState = next
  isFullscreen.value = next
  /*
   * Re-fit the media box on a real TRANSITION. Entering fullscreen hands the
   * viewer a different viewport, and not every engine reports that as `resize`
   * (headless Firefox does not report it at all when the window size is fixed),
   * so the photo kept the box it was sized for in the window. The first
   * `fullscreenchange` — the one that only initialises the state on mount — is
   * deliberately excluded, because `doOpen`'s own `initSizeBox` does that work.
   */
  if (changed && props.isOpen) onResize()
}

onMounted(() => {
  window.addEventListener('resize', onResize)
  contentRO = new ResizeObserver(() => { if (!isZoomed.value) updateToolbarPos() })
  // The page can ALREADY be in fullscreen when the viewer mounts (the gallery's
  // spread mode fullscreens its image, and a re-open rebuilds this component).
  // `fullscreenchange` has already fired by then, so the initial state has to be
  // read, not only waited for.
  onDocumentFullscreenChange()
})
onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  cancelHideTimer()
  disarmTypeIdle()
  stopSlideshow()
  if (resizeRAF !== null) cancelAnimationFrame(resizeRAF)
  contentRO?.disconnect()
  contentRO = null
  // The viewer is not in view any more: drop the SFW hold so the wall's
  // item-lifecycle forgetting applies again (see `holdViewerReveal` above).
  releaseViewerReveal()
})
</script>

<template>
  <Teleport to="body" :disabled="inline">
    <!-- Renderless keyboard + fullscreenchange handler -->
    <LightboxShell
      :isOpen="!!(isOpen && !!currentFile)"
      :prefix="p"
      :mode="mode"
      :isVideo
      :isZoomed
      :isFullscreen
      :typeBuffer="typeBuffer"
      @escape="onShellEscape"
      @navigate-prev="onShellNavigatePrev"
      @navigate-next="onShellNavigateNext"
      @page-up="onShellPageUp"
      @page-down="onShellPageDown"
      @zoom-in="onShellZoomIn"
      @zoom-out="onShellZoomOut"
      @zoom-reset="resetZoomToOriginal"
      @zoom-pan="onShellZoomPan"
      @toggle-slideshow="toggleSlideshow"
      @toggle-fullscreen="toggleDocFullscreen"
      @fullscreen-change="onDocumentFullscreenChange"
      @toggle-help="showShortcutsHelp = !showShortcutsHelp"
      @video-toggle-play="toggleVideoPlay"
      @go-first="goFirst"
      @go-last="goLast"
      @type-append="onTypeAppend"
      @type-backspace="onTypeBackspace"
      @type-clear="onTypeClear"
      @type-commit="onTypeCommit"
    />
    <div
      v-if="isOpen && currentFile"
      :id="p + 'Overlay'"
      ref="overlayRef"
      class="shared-lightbox"
      :class="{ open: isOpenReady, 'lb-mobile': isMobileViewer, 'lb-zoomed': isZoomed, 'lb-inline': inline }"
      :data-sfw-mask="sfwMasked ? 'true' : 'false'"
      role="dialog"
      aria-modal="true"
      :aria-label="ariaLabel"
      tabindex="-1"
      @click="onOverlayClick"
      @mousemove="resetHideTimer"
      @wheel="onLightboxWheel"
    >
      <div class="sl-overlay-bg"></div>

      <!-- Close button -->
      <button
        :id="p + 'Close'"
        type="button"
        class="lightbox-close"
        @click="doClose"
        aria-label="Close lightbox"
        title="Close (Esc)"
      >
        <PhXCircle :size="28" weight="regular" />
      </button>

      <!--
        ── THE DESKTOP VIEWER (unchanged) ─────────────────────────────────────
        Everything from here to the zoom overlay toolbar is the desktop surface,
        byte-identical to before 2026-11-25. It is wrapped — not rewritten — so
        the phone can mount its own viewer instead; a mouse/trackpad device that
        matches the 600px window query still gets exactly this.
      -->
      <template v-if="!isMobileViewer">
      <!-- Content area -->
      <div ref="contentRef" class="lightbox-content" :class="{ 'lb-pulse': pulseActive, 'lb-tall': tallFit }">
        <!-- Media area -->
        <div
          ref="mediaRef"
          :id="p + 'Media'"
          class="lightbox-media"
          :class="{
            'nav-fading': navFading,
            'nav-next': navDir === 1,
            'nav-prev': navDir === -1,
            'lb-loading': !mediaLoaded && !isZoomed && mode === 'default',
          }"
          @touchstart="onMediaTouchStart"
          @touchmove="onMediaTouchMove"
          @touchend="onMediaTouchEnd"
          @touchcancel="onMediaTouchCancel"
          @wheel="onMediaWheel"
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
              :muted="videoVolume === 0"
              style="max-width:100%;max-height:100%;display:block;object-fit:contain"
              @loadeddata="onVideoLoaded"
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
          <!--
            ── TYPE-AHEAD, DRAWN ON THE PICTURE (2026-11-22) ────────────────
            No plate, no pill, no background: the owner was explicit («под ним
            нету никакой сплошной штуки — просто текст немного выделялся»), so
            the whole layer is a pointer-events-free grid cell and the legibility
            comes from the ink recipe in this file's stylesheet. It is inside
            `.lightbox-media` — the PHOTO's column — so `place-items: center`
            puts it at the centre of the photograph rather than at the centre of
            the overlay (which is shifted right by the tag panel).
          -->
          <div
            v-if="typeBuffer && !isZoomed"
            class="lb-typeahead"
            :class="{ 'lb-typeahead--leaving': typeLeaving }"
            data-testid="lightbox-typeahead"
            aria-live="polite"
          >
            <span class="lb-typeahead__text">{{ typeBuffer }}</span>
          </div>
          <!-- Toolbar -->
          <LightboxToolbar
            v-if="!isZoomed"
            :prefix="p"
            :isVideo
            :isFullscreen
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
            :muteHintTick
            :currentFile
            :downloadLabelFn="toolbarDownloadLabelFn"
            @zoom-toggle="toggleZoom"
            @zoom-in="onToolbarZoomIn"
            @zoom-out="onToolbarZoomOut"
            @zoom-reset="resetZoomToOriginal"
            @slideshow-toggle="toggleSlideshow"
            @fullscreen-toggle="toggleDocFullscreen"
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
          ref="panelRef"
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
          :typeQuery="typeBuffer"
          :prefix="p"
          :isAdmin
          :tagsByCategory="currentTagsByCategory"
          @add-tag="addTag"
          @remove-tag="removeTag"
          @download="handleDownload"
          @open-source="openSource"
        />
      </div>

      </template>

      <!--
        ── THE PHONE VIEWER ───────────────────────────────────────────────────
        One photo per screen, native scroll-snap paging, a peeking sheet, pinch
        around the midpoint, double-tap at the tap point and swipe-down dismiss.
        See `LightboxMobile.vue` for the gesture contract.

        The tag panel is NOT re-implemented: it travels into the sheet through
        the `panel` slot, so the identical component (and every `data-testid` it
        carries) exists on the phone, wired to the identical handlers. Manga and
        gallery spreads travel through `spread` for the same reason.
      -->
      <LightboxMobile
        v-else
        ref="mobileRef"
        :files="data"
        :index="currentIndex"
        :mode="mode"
        :position-text="positionText"
        :current-file="currentFile"
        :name-fn="_nameFn"
        :media-url-fn="_mediaUrlFn"
        :can-download="!!panelOnDownload"
        :can-open-source="showOpenSource"
        :is-video="isVideo"
        @update:index="onMobileIndex"
        @close="doClose"
        @download="handleDownload"
        @open-source="openSource"
        @video-toggle-play="toggleVideoPlay"
      >
        <template v-if="mode === 'manga'" #spread>
          <LightboxManga
            ref="mangaRef"
            :pageUrls :pageTypes :pagePosters :title="galleryTitle"
            @toggle-zoom="toggleZoom"
            @toggle-help="showShortcutsHelp = !showShortcutsHelp"
            @update:current-spread="currentSpreadIndex = $event"
            @media-loaded="onMangaMediaLoaded"
            @media-error="onMangaMediaError"
          />
        </template>
        <template v-else-if="mode === 'gallery'" #spread>
          <LightboxGallery
            :pageUrls :pageTypes :pagePosters :title="galleryTitle"
            @page-up="navigatePrev"
            @page-down="navigateNext"
          />
        </template>
        <template v-if="tagPanel" #panel>
          <LightboxPanel
            ref="panelRef"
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
            :typeQuery="typeBuffer"
            :prefix="p"
            :isAdmin
            :tagsByCategory="currentTagsByCategory"
            @add-tag="addTag"
            @remove-tag="removeTag"
            @download="handleDownload"
            @open-source="openSource"
          />
        </template>
      </LightboxMobile>

      <!-- Zoom overlay (FLIP zoom, unified for all modes) -->
      <div
        v-if="isZoomed"
        class="zoom-overlay"
        :class="{ grabbing: isDragging, exiting: overlayExiting }"
        @click.self="onOverlayClickSelf"
        @mousemove="onOverlayMouseMove"
        @mouseup="onOverlayMouseUp"
        @wheel.prevent="onOverlayWheel"
        @dblclick.stop="resetZoomToOriginal"
        @contextmenu.prevent
        @touchstart="onOverlayTouchStart"
        @touchmove="onOverlayTouchMove"
        @touchend="onOverlayTouchEnd"
        @touchcancel="onOverlayTouchCancel"
      >
        <div
          v-if="!isVideo"
          class="zoom-overlay-canvas"
          :class="[
            { 'multi-page': isMultiPage && isDesktop },
            { 'flip-active': flipActive, 'flip-no-transition': flipNoTransition },
            { 'pinch-active': isPinching, 'drag-active': isDragging },
          ]"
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
                muted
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
        :isFullscreen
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
        :muteHintTick
        :currentFile
        :downloadLabelFn="toolbarDownloadLabelFn"
        @zoom-toggle="toggleZoom"
        @zoom-in="onToolbarZoomIn"
        @zoom-out="onToolbarZoomOut"
        @zoom-reset="resetZoomToOriginal"
        @slideshow-toggle="toggleSlideshow"
        @fullscreen-toggle="toggleDocFullscreen"
        @download="handleToolbarDownload"
        @open-source="openSource"
        @video-toggle-play="toggleVideoPlay"
        @video-toggle-fullscreen="toggleVideoFullscreen"
        @video-seek="seekVideo"
        @video-volume="setVideoVolume"
      />

      <!--
        SFW PLATE. One plate for the whole overlay, not one per media branch:
        it is above the zoom layer too (`z-index` 10000 against 9998/9999), so a
        reader who zooms while masked still gets the confirm button instead of a
        blurred dead end — the zoom overlay covers the media area it was mounted
        in, and a plate inside `.lightbox-media` would be under it.

        `pointer-events: none` on the layer and `auto` on the card is what keeps
        the close button, the arrows and the toolbar clickable around it. The
        padding class centres the CARD over the media column rather than over the
        media+tag-panel row, and drops that offset for the mobile stack and for
        zoom (where the media is viewport-centred again).

        The plate IS the button: the media behind it does not press — a click on
        the photograph is not a second, invisible reveal path — so there is
        exactly one control that says «Показать фото» and `LightboxShell`'s Tab
        trap reaches it.
      -->
      <div
        v-if="sfwMasked"
        class="lb-sfw-layer"
        :class="{ 'lb-sfw-layer--panel': tagPanel && isDesktop && !isZoomed && !isMobileViewer }"
        data-testid="lightbox-sfw"
      >
        <SfwPlate @reveal="revealCurrent" />
      </div>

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
            <div class="lb-shortcut"><kbd>&larr;</kbd><kbd>&rarr;</kbd><span>Prev/Next spread (manga) / file (gallery/default); pans while zoomed</span></div>
            <div class="lb-shortcut"><kbd>Space</kbd><span>Pause video</span></div>
            <div class="lb-shortcut"><kbd>+</kbd> / <kbd>-</kbd><span>Zoom in/out</span></div>
            <div class="lb-shortcut"><kbd>0</kbd><span>Reset zoom</span></div>
            <div class="lb-shortcut"><kbd>A</kbd>&ndash;<kbd>Z</kbd><kbd>0</kbd>&ndash;<kbd>9</kbd><span>Type a tag: the word appears on the photo, matching tags light up, Enter marks the best one</span></div>
            <div class="lb-shortcut"><kbd>?</kbd><span>Show this help</span></div>
            <div class="lb-shortcut"><kbd>Shift</kbd>+<kbd>F</kbd><span>Fullscreen</span></div>
            <div class="lb-shortcut"><kbd>Esc</kbd><span>Clear the word / Exit zoom / Close</span></div>
            <div class="lb-shortcut"><kbd>Home</kbd><span>First item</span></div>
            <div class="lb-shortcut"><kbd>End</kbd><span>Last item</span></div>
          </div>
          <p class="lb-shortcuts-note">
            These keys work both in the window and in fullscreen. Bare letters
            type a tag, which is why fullscreen is Shift+F.
          </p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style>
/* ─── Lightbox styles (non-scoped, injected globally) ─── */
.shared-lightbox{position:fixed;top:0;left:0;width:100%;height:100%;z-index:10001;display:flex;align-items:center;justify-content:center;opacity:0;pointer-events:none;transition:opacity .18s ease,transform .18s ease;transform:scale(.96)}
/* Desktop viewer: pinch-zoom is ours (two-finger pinch enters the photo zoom).
   `pan-y` still lets tall media and the tag panel scroll vertically; the mobile
   viewer keeps its own per-element touch-action contract. */
.shared-lightbox:not(.lb-mobile){touch-action:pan-y}
.shared-lightbox .lb-metadata{touch-action:pan-y}
.shared-lightbox.open{opacity:1;pointer-events:auto;transform:scale(1)}
.shared-lightbox.closing{opacity:0;transform:scale(.96)}
/* The dialog is focusable (`tabindex="-1"`) so opening it takes the keyboard
   away from whatever text field the page had focused — see the isOpen watcher.
   It is not a Tab stop and it must not draw a ring when focused. */
.shared-lightbox:focus{outline:none}
.shared-lightbox button,.shared-lightbox input,.shared-lightbox select,.shared-lightbox textarea{font-family:var(--ob-lb-ui-font,initial)}
.shared-lightbox.initial-open{transform:none!important;transition:opacity .18s ease!important}
.shared-lightbox .lightbox-close{position:absolute;top:16px;right:16px;z-index:20;width:40px;height:40px;padding:0;border-radius:50%;border:1px solid var(--ob-lb-toolbar-border,rgba(255,255,255,.14));background:var(--ob-well,rgba(0,0,0,.5));color:var(--ob-muted,rgba(255,255,255,.82));cursor:pointer;display:flex;align-items:center;justify-content:center;-webkit-backdrop-filter:var(--ob-lb-backdrop,blur(8px));backdrop-filter:var(--ob-lb-backdrop,blur(8px));transition:background .16s ease,color .16s ease,border-color .16s ease,transform .16s ease}
.shared-lightbox .lightbox-close:hover{background:var(--ob-raise,rgba(255,255,255,.14));color:var(--ob-ink-bright,#fff);border-color:var(--ob-rule,rgba(255,255,255,.28));transform:scale(1.04)}
.shared-lightbox .lightbox-close:active{transform:scale(.96)}
.shared-lightbox .lightbox-close:focus-visible{outline:2px solid var(--ob-accent,#6366f1);outline-offset:2px}
.shared-lightbox .sl-overlay-bg{position:absolute;top:0;left:0;width:100%;height:100%;background:var(--ob-scrim,rgba(0,0,0,.55));backdrop-filter:var(--ob-lb-backdrop,blur(10px));-webkit-backdrop-filter:var(--ob-lb-backdrop,blur(10px));pointer-events:none}
.shared-lightbox .lightbox-content{flex-shrink:0;display:flex;flex-direction:row;position:relative;max-width:95vw;overflow:hidden;border-radius:12px;border:var(--ob-lb-border,none);background:var(--ob-well,rgba(32,32,32,0.85));backdrop-filter:var(--ob-lb-backdrop,blur(16px));-webkit-backdrop-filter:var(--ob-lb-backdrop,blur(16px));box-shadow:var(--ob-lb-shadow,0 8px 40px rgba(0,0,0,.5))}
.shared-lightbox .lightbox-content.lb-flex-col{flex-direction:column}
/* Frame size is morphed with motion-v (commitContentBox); no CSS width/height transition to double-ease it. */
.shared-lightbox .lightbox-media{flex:1;min-width:0;display:flex;align-items:center;justify-content:center;position:relative;min-height:200px;touch-action:pan-y}
.shared-lightbox .lightbox-media video{max-width:100%;max-height:100%;display:block;color-scheme:dark}
.shared-lightbox .lightbox-media img{display:block;user-select:none;-webkit-user-drag:none}
.shared-lightbox .lightbox-media img.zoom-fit{max-width:100%;max-height:100%;object-fit:contain;box-shadow:0 4px 24px rgba(0,0,0,0.4),0 1px 4px rgba(0,0,0,0.2);pointer-events:none}
/* ─── THE TYPE-AHEAD WORD, DRAWN ON THE PHOTOGRAPH (2026-11-22) ───────────────
   No plate of any kind: the owner's words were «под ним нету никакой сплошной
   штуки — просто текст немного выделялся», so this layer is a bare grid cell
   (`inset:0; place-items:center`) that cannot be clicked and cannot block the
   picture. `inset:0` on `.lightbox-media` is what makes the word sit at the
   CENTRE OF THE PHOTO rather than at the centre of the overlay — the overlay is
   shifted right by the 320px tag panel, the photo's column is not.
   THE INK HAS TO SURVIVE A WHITE PHOTO *AND* A BLACK ONE:
     · the fill is pure white — maximal contrast on a dark frame;
     · `-webkit-text-stroke` at 1.5px / 62% black draws a rim that is half
       INSIDE the glyph, so the letter keeps a white core and gains a dark edge
       — that rim is what preserves it over snow, a white sky or a light wall;
     · three shadows, each doing a different job: `0 1px 2px .92` for a crisp
       edge at small sizes, `0 2px 10px .72` to hold that read when the word is
       scaled up, and a wide `0 0 22px .55` halo to lift it off busy mid-tone
       detail. No `background`, no `backdrop-filter`. */
.lb-typeahead{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;z-index:12;padding:24px;transition:opacity 220ms ease-out}
/* Уходит само через 3 с после последнего нажатия (`armTypeIdle`): только
   прозрачность — слово стоит по центру ФОТОГРАФИИ, и любое движение здесь
   поехало бы по картинке. */
.lb-typeahead--leaving{opacity:0}
.lb-typeahead__text{max-width:100%;font-family:var(--font-display,Unbounded,'Medeo Sans',system-ui,sans-serif);font-size:clamp(28px,4.6vw,64px);font-weight:600;line-height:1.12;letter-spacing:.01em;text-align:center;overflow-wrap:anywhere;color:#fff;-webkit-text-stroke:1.5px rgba(0,0,0,.62);paint-order:stroke fill;stroke-linejoin:round;text-shadow:0 1px 2px rgba(0,0,0,.92),0 2px 10px rgba(0,0,0,.72),0 0 22px rgba(0,0,0,.55)}
/* Loading shimmer for lightbox images */
.lb-img-wrap{position:relative;overflow:hidden;background:rgba(255,255,255,0.04);border-radius:4px}
.lb-img-wrap::before{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent 0%,rgba(255,255,255,0.08) 50%,transparent 100%);background-size:200% 100%;animation:lb-shimmer 1.5s infinite;pointer-events:none;z-index:1}
.lb-img-wrap.lb-loaded::before{animation:none;opacity:0}
/* Static pre-load bg hides once the image is loaded (no light glow around non-fullscreen photos) */
.lb-img-wrap.lb-loaded{background:transparent}
@keyframes lb-shimmer{0%{background-position:-200% 0}100%{background-position:200% 0}}
/* The pixel layer's own entrance: the photograph fades in and rises 0.6% of its
   own size (a few px at full-screen width) as soon as `onImgLoad` marks it. The
   scale lives HERE, on the image, and never on `.lightbox-media` — a transform on
   the column would move the toolbar and the arrows with the picture.
   140ms matches `.lightbox-media`'s ramp, so the swap reads as one beat; the
   reduced-motion gate at the foot of this file turns it into a hard cut. */
.lb-img-wrap img{opacity:0;transform:scale(.994);transition:opacity 140ms ease-out,transform 140ms ease-out}
.lb-img-wrap img[loaded]{opacity:1;transform:none}
.shared-lightbox .lb-metadata{height:100%;overflow-y:auto;width:320px;flex-shrink:0}
.lb-nav-zone{position:absolute;top:0;bottom:0;width:15%;z-index:5;cursor:pointer}
.lb-nav-zone.left{left:0}
.lb-nav-zone.right{right:0}
.lb-arrow{position:absolute;top:50%;z-index:10;transform:translateY(-50%);width:40px;height:40px;border:var(--ob-lb-border,none);background:var(--ob-well,rgba(0,0,0,.4));color:var(--ob-ink,#fff);border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s,transform .15s;-webkit-backdrop-filter:var(--ob-lb-backdrop,blur(4px));backdrop-filter:var(--ob-lb-backdrop,blur(4px));opacity:0}
.shared-lightbox.open .lb-arrow{opacity:1}
.lb-arrow:hover{background:var(--ob-rule,rgba(0,0,0,.7));transform:translateY(-50%) scale(1.1)}
.lb-arrow.left{left:2vw}
.lb-arrow.right{right:2vw}
@media(max-width:768px){.lb-arrow{width:32px;height:32px}.lb-arrow.left{left:1vw}.lb-arrow.right{right:1vw}}
.shared-lightbox .lightbox-toolbar{position:absolute;bottom:8px;left:50%;translate:-50% 0;z-index:20;display:flex;justify-content:center;align-items:center;gap:6px;background:var(--ob-well,rgba(0,0,0,.65));backdrop-filter:var(--ob-lb-backdrop,blur(12px));-webkit-backdrop-filter:var(--ob-lb-backdrop,blur(12px));border:var(--ob-lb-toolbar-border,1px solid rgba(255,255,255,.15));padding:6px 10px;border-radius:10px;box-shadow:var(--ob-lb-shadow,0 4px 20px rgba(0,0,0,.4));transition:opacity .4s ease;flex-shrink:0}
.shared-lightbox .lightbox-toolbar.lb-zoom-toolbar{position:fixed!important;bottom:8px!important;left:50%!important;translate:-50% 0!important;z-index:10002}
.shared-lightbox .zoom-overlay .lightbox-toolbar{position:fixed;bottom:8px;left:50%;translate:-50% 0;z-index:10002}
.shared-lightbox .lightbox-toolbar.lb-toolbar-hidden{opacity:0;pointer-events:none}
.shared-lightbox .lightbox-toolbar.lb-video-toolbar{padding:6px 14px;gap:8px;max-width:520px}
.shared-lightbox .lightbox-toolbar button{background:transparent;border:none;color:var(--ob-muted,rgba(255,255,255,.8));width:30px;height:30px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s}
.shared-lightbox .lightbox-toolbar button:hover{background:var(--ob-raise,rgba(255,255,255,.12));color:var(--ob-ink-bright,#fff)}
.shared-lightbox .lightbox-toolbar .zoom-level{color:var(--ob-muted,rgba(255,255,255,.5));font-size:11px;min-width:36px;text-align:center;font-variant-numeric:tabular-nums}
.shared-lightbox .lightbox-toolbar .lb-pos{color:var(--ob-muted,rgba(255,255,255,.5));font-size:11px;min-width:80px;text-align:center;font-variant-numeric:tabular-nums}
.shared-lightbox .lb-download-btn{background:var(--ob-raise,var(--surface2,#333));border:1px solid var(--ob-rule,var(--border,#444));border-radius:6px;padding:4px 10px;cursor:pointer;color:var(--ob-ink,var(--text,#eee));font-size:16px;line-height:1;transition:background .15s,border-color .15s,color .15s}
.shared-lightbox .lb-download-btn:hover{background:var(--ob-accent,var(--accent,#4a9eff));color:var(--ob-accent-ink,#fff);border-color:var(--ob-accent,var(--accent,#4a9eff))}
.shared-lightbox .lightbox-content.lb-pulse{animation:lbPulse .25s ease}

.shared-lightbox.lb-zoom-from-thumb .lightbox-content{animation:lbZoomFromThumb .25s cubic-bezier(0.22,1,0.36,1) forwards}
.shared-lightbox:not(.lb-zoom-from-thumb).open .lightbox-content{animation:lbPopIn .18s ease-out forwards}
@keyframes lbZoomFromThumb{from{transform:scale(0.25);opacity:1}to{transform:scale(1);opacity:1}}
@keyframes lbPopIn{from{transform:scale(0.88);opacity:0.4}to{transform:scale(1);opacity:1}}
@keyframes lbPulse{0%{transform:scale(1)}50%{transform:scale(1.005)}100%{transform:scale(1)}}

/* Zoom overlay */
.zoom-overlay{position:fixed;inset:0;z-index:9998;background:var(--ob-scrim-strong,rgba(0,0,0,0.85));display:flex;align-items:center;justify-content:center;animation:fadeIn .3s ease;cursor:grab;touch-action:none;overscroll-behavior:contain}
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
.shared-lightbox .lightbox-close{top:8px;right:8px;width:40px;height:40px}
.lb-nav-zone{display:block}
}

/* Multi-page canvas */
.zoom-canvas{flex-shrink:0;display:flex;align-items:center;justify-content:center;gap:4px;width:100%;max-width:100%;height:100%;padding:0 4vw;box-sizing:border-box}
.zoom-canvas.multi-page{flex-direction:row}
.zoom-canvas .zoom-fit{max-width:100%;max-height:100%;object-fit:contain}
.zoom-canvas.multi-page .zoom-fit{max-width:50%}
/* Ultra-tall width-fit (sizeLb tallFit): image renders at stage width with
   native vertical scroll instead of an unreadable height-fit strip.
   flex-start alignment is load-bearing: centered flex content taller than
   its scroll container clips the top unreachable. Scoped to .lb-tall only —
   normal and panorama aspects keep the contain-fit rules above. */
.shared-lightbox .lightbox-content.lb-tall .lightbox-media{overflow-y:auto;align-items:flex-start}
.shared-lightbox .lightbox-content.lb-tall .zoom-canvas{display:block;height:auto}
.shared-lightbox .lightbox-content.lb-tall .lb-img-wrap{width:100%;height:auto}
.shared-lightbox .lightbox-content.lb-tall .zoom-canvas .zoom-fit{width:100%;height:auto;max-height:none;object-fit:contain}
.lb-img-wrap{height:100%;display:flex;align-items:center;justify-content:center}
/* ─── THE PHOTO SWAP ───
   140ms, opacity only, and the incoming photograph is never held back: see "THE
   PHOTO SWAP" above `navFading`. `transform` is listed so the `background` /
   `box-shadow` legs of the load glow keep their own slower beat, but nothing on
   this element is ever translated — the old ±30px slide dragged the toolbar with
   the picture and is gone.
   `background`/`box-shadow` stay at 400ms: that is the `lb-loading` glow, not a
   navigation, and shortening it would flicker. */
.shared-lightbox .lightbox-media{transition:opacity 140ms ease-out,background .4s ease,box-shadow .4s ease;position:relative}
.shared-lightbox .lightbox-media.nav-fading{opacity:0}
/* Волна C: акцентное свечение области медиа, пока контент не загружен (класс снимается после onMediaLoad → transition гаснет) */
.lightbox-media.lb-loading{background:var(--ob-accent-wash,var(--accent-glow));box-shadow:inset 0 0 80px var(--ob-accent-wash,var(--accent-glow))}
.zoom-overlay-canvas{position:fixed;z-index:9999;top:50%;left:50%;display:flex;gap:4px;align-items:center;justify-content:center;transform-origin:center center;transition:transform .3s cubic-bezier(0.16,1,0.3,1),opacity .3s}
.zoom-overlay-canvas.multi-page{flex-direction:row}
.zoom-overlay-canvas.flip-no-transition,.zoom-overlay-canvas.pinch-active,.zoom-overlay-canvas.drag-active{transition:none!important}
.zoom-overlay-canvas .zoom-overlay-img{max-width:50vw;max-height:90vh;object-fit:contain;cursor:grab;user-select:none;-webkit-user-drag:none}


.lb-shortcuts-overlay{position:fixed;inset:0;z-index:10002;display:flex;align-items:center;justify-content:center;background:var(--ob-scrim,rgba(0,0,0,.6));backdrop-filter:var(--ob-lb-backdrop,blur(6px));animation:fadeIn .15s ease}
.lb-shortcuts-panel{background:var(--ob-well,rgba(40,40,40,.95));border:var(--ob-lb-toolbar-border,1px solid rgba(255,255,255,.15));border-radius:12px;padding:20px 24px;min-width:280px;max-width:360px;box-shadow:var(--ob-lb-shadow,0 8px 40px rgba(0,0,0,.5));backdrop-filter:var(--ob-lb-backdrop,blur(12px))}
.lb-shortcuts-header{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}
.lb-shortcuts-header h3{margin:0;font-family:var(--ob-lb-title-font,inherit);letter-spacing:var(--ob-lb-tracking,normal);text-transform:var(--ob-lb-transform,none);font-size:var(--ob-lb-title-size,15px);color:var(--ob-ink,#e0e0e0)}
.lb-shortcuts-header button{background:none;border:none;color:var(--ob-muted,rgba(255,255,255,.6));cursor:pointer;padding:4px;border-radius:4px;display:flex}
.lb-shortcuts-header button:hover{color:var(--ob-ink-bright,#fff)}
.lb-shortcuts-grid{display:flex;flex-direction:column;gap:6px}
/* The one line that says WHEN the map is live (owner, 2026-11-22: the map is
   fullscreen-only). Quiet: it is a footnote, not a key row. */
.lb-shortcuts-note{margin:12px 0 0;font-size:11px;line-height:1.5;color:var(--ob-muted,rgba(255,255,255,.5))}
.lb-shortcut{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ob-ink,rgba(255,255,255,.7))}
.lb-shortcut span{flex:1}
.lb-shortcut kbd{background:var(--ob-raise,rgba(255,255,255,.1));border:1px solid var(--ob-rule,rgba(255,255,255,.2));border-radius:4px;padding:2px 7px;font-family:inherit;font-size:12px;color:var(--ob-ink,#e0e0e0);min-width:24px;text-align:center}

/* ─── SFW mask (purely client-side) ───
   Blur is applied to the MEDIA nodes that are already loaded, and to NOTHING
   ELSE. The API payload, the URLs and the decode path are untouched: this hides
   what is in the DOM, it does not fetch different bytes.

   ── THE TAG BLUR IS GONE, AND IT MUST NOT COME BACK ────────────────────────
   This block used to carry `.shared-lightbox[data-sfw-mask='true'] .tag-chip
   {filter:blur(6px);user-select:none}`. Note the selector: it keyed on the ROOT
   attribute, not on a class the panel asked for, so it frosted EVERY chip in
   `LightboxPanel.vue` — the tags, their `user-select` too — while the photo was
   masked, and nothing in the panel could opt out. The owner found his own tag
   sidebar unreadable and had to retype a tag into a search box to read it:
   «теги НЕ НАДО БЛЮРИТЬ В ЛАЙТБОКСЕ И НА КАРТОЧКАХ, только фото при вкл sfw
   мод» (2026-11-10). So the mask is scoped to the two node families that ARE
   the photograph — the media column's `img`/`video` and the zoom overlay's — and
   the panel's labels, filenames and counts stay legible and selectable.
   `__tests__/SfwMode.test.ts` asserts the chip rule's ABSENCE.

   Anything blurred here is a PIXEL surface. If you ever need to mask a third
   thing, name it as a descendant of `.lightbox-media` / `.zoom-overlay`; do not
   add a root-keyed selector for a class that lives in another component. */
.shared-lightbox[data-sfw-mask='true'] .lightbox-media img,
.shared-lightbox[data-sfw-mask='true'] .lightbox-media video,
.shared-lightbox[data-sfw-mask='true'] .zoom-overlay img,
.shared-lightbox[data-sfw-mask='true'] .zoom-overlay video,
.shared-lightbox[data-sfw-mask='true'] .lbm-slide img,
.shared-lightbox[data-sfw-mask='true'] .lbm-slide video,
.shared-lightbox[data-sfw-mask='true'] .lbm-spread img,
.shared-lightbox[data-sfw-mask='true'] .lbm-spread video{filter:blur(26px) saturate(.8)}

/* The mask's blur ARRIVES AND LEAVES on one short ramp instead of popping. The
   base selectors carry no `[data-sfw-mask]`, and that is the whole mechanism:
   CSS reads the transition from the AFTER-change style, so a transition declared
   only on the masked state would animate the blur in and snap it out again the
   moment the mask lifts.

   The image leg restates the load fade's 140ms opacity + transform because
   `.lb-img-wrap img` (top of this sheet) owns the photo swap, and a shorter
   property list here would silently replace it — the picture would pop in on
   decode exactly where it fades. 180ms matches the plate's own entrance
   (`SfwPlate.vue`), so the stamp arrives and the blur leaves on one beat. */
.shared-lightbox .lightbox-media img{transition:filter 180ms ease-out,opacity 140ms ease-out,transform 140ms ease-out}
.shared-lightbox .lightbox-media video,
.shared-lightbox .zoom-overlay img,
.shared-lightbox .zoom-overlay video{transition:filter 180ms ease-out}

/* ─── DIRECTION-AWARE PHOTO SWAP ───
   The pinned 140ms fade on `.lightbox-media` / `.lb-img-wrap img` stays as the
   load contract; these keyframes add the visible part of a page turn: the
   outgoing picture slides/fades a few px in the travel direction and the
   incoming one enters from the opposite side with a small scale, over ~240ms.
   Only `.zoom-canvas` (the picture layer) moves — never `.lightbox-media`, so
   the toolbar/arrows stay put. `prefers-reduced-motion` neutralises all of it. */
@keyframes lb-swap-out-next{from{opacity:1;transform:translateX(0) scale(1)}to{opacity:0;transform:translateX(-14px) scale(.985)}}
@keyframes lb-swap-out-prev{from{opacity:1;transform:translateX(0) scale(1)}to{opacity:0;transform:translateX(14px) scale(.985)}}
@keyframes lb-swap-in-next{from{opacity:0;transform:translateX(16px) scale(.982)}to{opacity:1;transform:none}}
@keyframes lb-swap-in-prev{from{opacity:0;transform:translateX(-16px) scale(.982)}to{opacity:1;transform:none}}
.shared-lightbox .lightbox-media.nav-fading.nav-next .zoom-canvas{animation:lb-swap-out-next 160ms cubic-bezier(0.4,0,1,1) forwards}
.shared-lightbox .lightbox-media.nav-fading.nav-prev .zoom-canvas{animation:lb-swap-out-prev 160ms cubic-bezier(0.4,0,1,1) forwards}
.shared-lightbox .lightbox-media.nav-next .lb-img-wrap img[loaded]{animation:lb-swap-in-next 240ms cubic-bezier(0.22,1,0.36,1)}
.shared-lightbox .lightbox-media.nav-prev .lb-img-wrap img[loaded]{animation:lb-swap-in-prev 240ms cubic-bezier(0.22,1,0.36,1)}
.shared-lightbox .lightbox-media.nav-next .manga-spread,
.shared-lightbox .lightbox-media.nav-next .gal-single-img.is-loaded{animation:lb-swap-in-next 240ms cubic-bezier(0.22,1,0.36,1)}
.shared-lightbox .lightbox-media.nav-prev .manga-spread,
.shared-lightbox .lightbox-media.nav-prev .gal-single-img.is-loaded{animation:lb-swap-in-prev 240ms cubic-bezier(0.22,1,0.36,1)}

@media (prefers-reduced-motion: reduce){
  /* A hard swap: no blur ramp, no photo fade, no scale. The mask itself still
     applies — this gate kills the motion, never the mode. */
  .shared-lightbox .lightbox-media img,
  .shared-lightbox .lightbox-media video,
  .shared-lightbox .zoom-overlay img,
  .shared-lightbox .zoom-overlay video{transition:none}

  .lb-img-wrap img{transition:none}
  /* The type-ahead retires by itself after 3 s; with no motion asked for, it goes
     in one frame rather than fading. */
  .lb-typeahead{transition:none}
  .shared-lightbox .lightbox-close{transition:none}
  .shared-lightbox .lightbox-close:hover,.shared-lightbox .lightbox-close:active{transform:none}
  .shared-lightbox .lightbox-content{transition:none}
  .shared-lightbox .lightbox-media{transition:background .4s ease,box-shadow .4s ease}
  .shared-lightbox .lightbox-media.nav-fading{opacity:0}
  .shared-lightbox .lightbox-media.nav-fading .zoom-canvas,
  .shared-lightbox .lightbox-media.nav-next .lb-img-wrap img[loaded],
  .shared-lightbox .lightbox-media.nav-prev .lb-img-wrap img[loaded],
  .shared-lightbox .lightbox-media.nav-next .manga-spread,
  .shared-lightbox .lightbox-media.nav-prev .manga-spread,
  .shared-lightbox .lightbox-media.nav-next .gal-single-img.is-loaded,
  .shared-lightbox .lightbox-media.nav-prev .gal-single-img.is-loaded{animation:none!important}
}

/* The plate layer: transparent to clicks except for its own card, above the zoom
   overlay (9998/9999) and below the shortcuts sheet (10002). */
.lb-sfw-layer{position:fixed;inset:0;z-index:10000;display:grid;place-items:center;pointer-events:none}
.lb-sfw-layer--panel{padding-right:320px}
.lb-sfw-layer .sfw-plate{pointer-events:auto}
</style>
