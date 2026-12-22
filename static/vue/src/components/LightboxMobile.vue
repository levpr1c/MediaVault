<script setup lang="ts">
/**
 * LightboxMobile — the phone/tablet viewer. Renders ONLY inside the mobile
 * breakpoint; the desktop viewer in `Lightbox.vue` is untouched by design.
 *
 * Owner's gesture model (2026-11-25), verbatim: «Я буду это скроллить: скроллю
 * вверх — показывается информация, скроллю вправо — переключение на следующую
 * картинку». So the vertical axis belongs to the sheet and the horizontal axis
 * to the pager, and they must never fight:
 *
 *   · HORIZONTAL — a native `overflow-x` track with `scroll-snap-type: x
 *     mandatory` and one photo per slide (`carousel` / `natural-interactions`:
 *     "native overflow scrolling gives swiping its physics, snapping makes each
 *     swipe come to rest on an item, with no touch listeners"). The track is
 *     `touch-action: pan-x`, so the browser pages natively and vertical drags
 *     reach our pointer handlers instead of scrolling something.
 *   · VERTICAL — pure pointer events: up reveals the sheet, down collapses it,
 *     and down on a closed sheet at 1× dismisses the viewer (and only at 1×:
 *     while zoomed the same drag pans the photograph).
 *   · PINCH — the midpoint between the fingers is the pivot
 *     (`shared/viewer/mobileFocal.ts`); the pager is frozen the moment a second
 *     finger lands, so the gesture cannot page underneath the zoom.
 *   · DOUBLE TAP — 1× ⇄ 2.5× at the tap point, same focal formula with m = tap.
 *
 * The sheet rests as a HANDLE (`--lbm-peek` = 44px + safe-area, the grabber and
 * nothing else) and the photo keeps its size when it does: the sheet is an
 * overlay, never a layout sibling. The filename, the dimensions, the tags and
 * the actions appear only once the sheet is opened — until 2026-11-29 the resting
 * band was 56px of filename, which the owner reported as space taken away from
 * the picture in landscape and in 9:16.
 *
 * The PICTURE is fitted with `object-fit: contain` inside the stage MINUS the
 * handle (`padding-bottom: var(--lbm-peek)` on `.lbm-photo`), so the handle never
 * sits on top of the photograph and the photograph is never cropped. Measured
 * 2026-11-29 at 390x844 / 844x390 / 360x640; see the lane report.
 *
 * ── VIDEO: A CUSTOM BAR, NOT THE NATIVE ONE ────────────────────────────────
 * The native `<video controls>` UI cannot be used on this surface, and it is not
 * a matter of taste: `onStagePointerDown` takes `setPointerCapture` on the stage
 * for every touch, which retargets the pointer stream away from the UA's
 * shadow-DOM controls, so play/pause/scrub/fullscreen never receive a press; and
 * the UA control strip is laid out at the bottom of the element, i.e. under the
 * sheet's resting band. Both were measured in Firefox on 2026-11-29. So the
 * element keeps the native media pipeline (`playsinline`, `autoplay`, `muted`,
 * no `controls`) and a compact bar — 44px targets, safe-area aware, its own
 * `touch-action` — drives it. The bar stops pointer events from reaching the
 * stage, so a press on a control is a press on a control and a drag anywhere else
 * is still the swipe-down dismissal.
 *
 * `<dialog>` is deliberately NOT used for the sheet. The whole viewer is already
 * the page's modal surface (`role="dialog" aria-modal="true"` on `.shared-lightbox`
 * in `Lightbox.vue`) with its own focus trap in `LightboxShell`; a nested dialog
 * would add a second modality and a second Escape consumer for a disclosure that
 * needs neither. The peek is a real `<button aria-expanded>`; the guide's dialog
 * rule applies to the viewer, which predates this pass and is out of scope here.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  PhArrowSquareOut,
  PhCaretUp,
  PhCornersIn,
  PhCornersOut,
  PhDownloadSimple,
  PhPause,
  PhPlay,
  PhSpeakerSimpleHigh,
  PhSpeakerSimpleSlash,
  PhX,
} from '@phosphor-icons/vue'
import { clampPan, contentUnder, focalTranslate, pinchTo, type PanBox, type Point } from '../shared/viewer/mobileFocal'
import type { LightboxFile } from './Lightbox.vue'

defineOptions({ name: 'LightboxMobile' })

const props = defineProps<{
  files: LightboxFile[]
  index: number
  /** `default` = one photo/video per screen; manga/gallery keep their spread viewers. */
  mode: 'default' | 'manga' | 'gallery'
  positionText: string
  currentFile: LightboxFile | null
  nameFn: (file: LightboxFile) => string
  mediaUrlFn: (path: string) => string
  canDownload: boolean
  canOpenSource: boolean
  /** The parent's per-file `video` decision, so both viewers agree on the flag. */
  isVideo: boolean
}>()

const emit = defineEmits<{
  'update:index': [value: number]
  close: []
  download: [file: LightboxFile]
  'open-source': [file: LightboxFile]
  'video-toggle-play': []
}>()

/* ─── Refs ─── */
const rootRef = ref<HTMLElement | null>(null)
const stageRef = ref<HTMLElement | null>(null)
const trackRef = ref<HTMLElement | null>(null)
const photoRef = ref<HTMLImageElement | null>(null)
const sheetRef = ref<HTMLElement | null>(null)
const peekRef = ref<HTMLElement | null>(null)
const videoRef = ref<HTMLVideoElement | null>(null)

/* ─── Video (the bar drives the element; see the header) ─── */
const videoPlaying = ref(false)
const videoTime = ref(0)
const videoDuration = ref(0)
/** 0 = silent. The owner's rule: every video starts with the sound OFF. */
const videoLevel = ref(0)
const videoMuted = ref(true)
const videoFullscreen = ref(false)

function fmtTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const whole = Math.floor(seconds)
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0')
}
const videoTimeText = computed(() => fmtTime(videoTime.value))
const videoDurationText = computed(() => fmtTime(videoDuration.value))
const videoPlayLabel = computed(() => (videoPlaying.value ? 'Pause' : 'Play'))
const videoMuteLabel = computed(() => (videoMuted.value ? 'Unmute' : 'Mute'))
const videoSeekText = computed(() => `${videoTimeText.value} of ${videoDurationText.value}`)
const videoLevelText = computed(() => Math.round(videoLevel.value * 100) + '%')


/* ─── Zoom (local to this component; the desktop FLIP overlay is not involved) ─── */
const scale = ref(1)
const tx = ref(0)
const ty = ref(0)
const isZoomed = computed(() => scale.value > 1.005)
const zoomBadge = computed(() => (isZoomed.value ? scale.value.toFixed(1) + '×' : ''))

const MAX_SCALE = 5
const DOUBLE_TAP_SCALE = 2.5

const photoStyle = computed<Record<string, string>>((): Record<string, string> => {
  if (!isZoomed.value && tx.value === 0 && ty.value === 0) return {}
  return {
    transform: `translate(${tx.value}px, ${ty.value}px) scale(${scale.value})`,
    transformOrigin: '0 0',
  }
})

/* ─── Sheet ─── */
const sheetExpanded = ref(false)
/** Inline translateY while a drag is in flight; `null` = follow the CSS state. */
const sheetDrag = ref<number | null>(null)
const sheetDragging = ref(false)
/** Vertical drag that dismisses the viewer (only on a closed sheet at 1×). */
const dismissDy = ref(0)
const dismissDragging = ref(false)
let lastVerticalDy = 0

const sheetStyle = computed<Record<string, string>>((): Record<string, string> => {
  if (sheetDrag.value === null) return {}
  return { transform: `translateY(${sheetDrag.value}px)` }
})
const rootStyle = computed<Record<string, string>>((): Record<string, string> => {
  if (dismissDy.value === 0) return {}
  return {
    transform: `translateY(${dismissDy.value}px)`,
    transition: dismissDragging.value ? 'none' : '',
  }
})

function dimsOf(file: LightboxFile | null): string {
  return file && file.width && file.height ? `${file.width} × ${file.height}` : ''
}

function posterFor(file: LightboxFile): string | undefined {
  const poster = (file as LightboxFile & { _poster?: string })._poster
  return poster ? props.mediaUrlFn(poster) : undefined
}
function peekHeight(): number {
  return peekRef.value?.offsetHeight ?? 56
}
function restOffset(): number {
  const sheet = sheetRef.value
  if (!sheet) return 0
  return Math.max(0, sheet.offsetHeight - peekHeight())
}
function toggleSheet(): void {
  sheetExpanded.value = !sheetExpanded.value
}
function onSheetTap(): void {
  if (sheetMoved) return
  toggleSheet()
}

/* ─── Pager ─── */
const paging = computed(() => props.mode === 'default')

/* ─── LONG ("webtoon") FILES: VERTICAL SCROLL, NOT CONTAIN-FIT ──────────────
 * Owner, 2026-12-06: «для длинных файлов сделай просмотр как мангу с норм
 * скролом… 9:21 больше такого соотношения — это манга и делаем скролл».
 * `object-fit: contain` shrinks a 1:4 strip until its width is a few dozen
 * pixels, which is what made long files unreadable. A file taller than 21:9 is
 * therefore rendered at the slide's full width inside its own vertical
 * scroller, top-aligned, exactly how a long manga page is read.
 *
 * The threshold is height / width, NOT the width / height the DB calls
 * "aspect" — a 9:21 page is 21/9 ≈ 2.333 tall per unit wide.
 */
const LONG_IMAGE_RATIO = 21 / 9
function isLongImage(file: LightboxFile | null): boolean {
  if (!file) return false
  const w = Number(file.width) || 0
  const h = Number(file.height) || 0
  if (w <= 0 || h <= 0) return false
  return h / w > LONG_IMAGE_RATIO
}
const isLongCurrent = computed(() => !props.isVideo && isLongImage(props.currentFile))

/** True while a second finger is down: the track must not page under the pinch. */
const pinching = ref(false)
let scrollTimer: ReturnType<typeof setTimeout> | null = null
let syncing = false
let trackRO: ResizeObserver | null = null

function slideWidth(): number {
  return trackRef.value?.clientWidth ?? 0
}

/** Put the track on `props.index` without letting the scroll handler echo back. */
function syncScroll(): void {
  const track = trackRef.value
  const w = slideWidth()
  if (!track || !w) return
  const left = props.index * w
  if (Math.abs(track.scrollLeft - left) < 1) return
  syncing = true
  track.scrollLeft = left
  requestAnimationFrame(() => { syncing = false })
}

function onTrackScroll(): void {
  if (syncing) return
  if (scrollTimer !== null) clearTimeout(scrollTimer)
  // `scrollend` is Baseline but the settled position is all we need, and a
  // 110ms debounce matches the snap's own rest beat in every engine.
  scrollTimer = setTimeout(() => {
    scrollTimer = null
    const track = trackRef.value
    const w = slideWidth()
    if (!track || !w) return
    const i = Math.max(0, Math.min(props.files.length - 1, Math.round(track.scrollLeft / w)))
    if (i !== props.index) emit('update:index', i)
  }, 110)
}

watch(
  () => props.index,
  () => {
    resetZoom()
    resetVideoState()
    nextTick(() => {
      syncScroll()
      bindPhoto()
    })
  },
)

watch(
  () => props.mode,
  () => {
    resetZoom()
    nextTick(syncScroll)
  },
)

/* ─── Photo measurement ─── */
function bindPhoto(): void {
  const track = trackRef.value
  if (!track) { photoRef.value = null; return }
  const slide = track.querySelector<HTMLElement>(`[data-slide="${props.index}"]`)
  photoRef.value = slide?.querySelector<HTMLImageElement>('img.lbm-photo__img') ?? null
}

function bindPhotoEl(i: number, el: unknown): void {
  if (i !== props.index) return
  photoRef.value = el instanceof HTMLImageElement ? el : null
}

/** The laid-out ("contain") box of the CURRENT photo, in stage pixels. */
function measureBox(): PanBox | null {
  const stage = stageRef.value
  const img = photoRef.value
  if (!stage || !img) return null
  const w = img.offsetWidth
  const h = img.offsetHeight
  if (!w || !h) return null
  // `offsetLeft/offsetTop` are LAYOUT values relative to the positioned
  // `.lbm-photo` layer, so they stay correct while the layer is scaled and are
  // the only reading that knows about the handle reserved at the stage's bottom
  // (`padding-bottom`). `getBoundingClientRect()` would report the already
  // transformed box and `(stage - box) / 2` would ignore the padding.
  return { x: img.offsetLeft, y: img.offsetTop, w, h }
}

function clampNow(box: PanBox | null = panBox): void {
  const stage = stageRef.value
  if (!stage || !box) return
  const c = clampPan(box, tx.value, ty.value, scale.value, stage.clientWidth, stage.clientHeight)
  tx.value = c.tx
  ty.value = c.ty
}

function resetZoom(): void {
  scale.value = 1
  tx.value = 0
  ty.value = 0
  panBox = null
  if (paging.value) nextTick(syncScroll)
}

/* ─── Pointer gestures ─── */
type Gesture = 'idle' | 'pending' | 'horizontal' | 'vertical' | 'pan' | 'pinch' | 'sheet'

const pointers = new Map<number, { x: number; y: number }>()
let gesture: Gesture = 'idle'
let origin = { x: 0, y: 0 }
let last = { x: 0, y: 0 }
let stageOrigin = { left: 0, top: 0 }
let pinchStartDist = 0
let pinchStartScale = 1
/** Content point captured at gesture start; pinned under the live midpoint. */
let pinchAnchor: Point = { x: 0, y: 0 }
let panBox: PanBox | null = null
let lastTapAt = 0
let lastTapPoint = { x: 0, y: 0 }
/**
 * A tap candidate survives the gesture TYPE, on purpose. Once the photo is
 * zoomed, a single finger is a PAN — so a double-tap-to-reset that only looked
 * at `gesture === 'pending'` could never fire while zoomed, and the only way
 * back to 1× was the badge. Measured in Firefox at 390×844: a second double-tap
 * on a zoomed photo did nothing. The flag is cleared by any movement past the
 * slop, so a pan is never mistaken for a tap.
 */
let tapCandidate = false
let sheetMoved = false
let sheetOrigin = { y: 0, offset: 0 }

const TAP_MS = 320
const TAP_SLOP = 30
const MOVE_SLOP = 8
const DISMISS_PX = 120

function stagePoint(e: PointerEvent): { x: number; y: number } {
  const r = stageRef.value?.getBoundingClientRect()
  return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) }
}

function isTouchPointer(e: PointerEvent): boolean {
  // A mouse on a tablet must not turn a swipe into a drag; the phone model is
  // pointer-driven, and a real mouse gets nothing to do on this surface.
  return e.pointerType !== 'mouse'
}

function onStagePointerDown(e: PointerEvent): void {
  if (!isTouchPointer(e)) return
  /*
   * A long page owns the vertical axis: the browser must be the one scrolling
   * its `.lbm-photo--long` container, so capturing the pointer here would
   * retarget the gesture away from the scroller and freeze it. Horizontal
   * paging stays native too — `is-long` widens the stage's `touch-action` to
   * both axes and lets the track snap as usual.
   */
  if (isLongCurrent.value) return
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) } catch { /* synthetic pointer */ }

  if (pointers.size === 2) {
    tapCandidate = false
    const [a, b] = [...pointers.values()]
    const r = stageRef.value?.getBoundingClientRect()
    stageOrigin = { left: r?.left ?? 0, top: r?.top ?? 0 }
    panBox = measureBox()
    pinchStartDist = Math.hypot(b.x - a.x, b.y - a.y)
    pinchStartScale = scale.value
    const startMid = {
      x: (a.x + b.x) / 2 - stageOrigin.left,
      y: (a.y + b.y) / 2 - stageOrigin.top,
    }
    pinchAnchor = contentUnder(tx.value, ty.value, scale.value, startMid)
    gesture = 'pinch'
    pinching.value = true
    // Freeze the pager where it is: a pinch that starts on slide N must end on
    // slide N, whatever the fingers did sideways in between.
    if (paging.value && trackRef.value) {
      trackRef.value.scrollLeft = props.index * slideWidth()
    }
    return
  }

  if (pointers.size === 1) {
    gesture = isZoomed.value ? 'pan' : 'pending'
    origin = { x: e.clientX, y: e.clientY }
    last = { ...origin }
    lastVerticalDy = 0
    tapCandidate = true
  }
}

function onStagePointerMove(e: PointerEvent): void {
  if (!pointers.has(e.pointerId)) return
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

  if (gesture === 'pinch') {
    tapCandidate = false
    if (pointers.size < 2) return
    const [a, b] = [...pointers.values()]
    if (!panBox || pinchStartDist <= 0) return
    const mid = {
      x: (a.x + b.x) / 2 - stageOrigin.left,
      y: (a.y + b.y) / 2 - stageOrigin.top,
    }
    const dist = Math.hypot(b.x - a.x, b.y - a.y)
    const next = (pinchStartScale * dist) / pinchStartDist
    if (next <= 1) {
      // Below 1× the photo is at its resting fit: re-pin the anchor where the
      // fingers are NOW, so spreading again starts from here instead of jumping
      // to the content that was under the gesture's original midpoint.
      scale.value = 1
      tx.value = 0
      ty.value = 0
      pinchAnchor = mid
      pinchStartDist = Math.max(1, dist)
      pinchStartScale = 1
      return
    }
    const capped = Math.min(MAX_SCALE, next)
    const t = pinchTo(pinchAnchor, mid, capped)
    scale.value = capped
    tx.value = t.tx
    ty.value = t.ty
    clampNow()
    return
  }

  if (gesture === 'pan') {
    const dx = e.clientX - last.x
    const dy = e.clientY - last.y
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) tapCandidate = false
    tx.value += dx
    ty.value += dy
    last = { x: e.clientX, y: e.clientY }
    clampNow()
    return
  }

  if (gesture === 'pending') {
    const dx = e.clientX - origin.x
    const dy = e.clientY - origin.y
    if (Math.abs(dx) < MOVE_SLOP && Math.abs(dy) < MOVE_SLOP) return
    tapCandidate = false
    if (Math.abs(dx) > Math.abs(dy)) {
      // The browser owns this one: the track is `touch-action: pan-x`.
      gesture = 'horizontal'
      return
    }
    gesture = 'vertical'
    sheetDragging.value = true
    dismissDragging.value = true
  }

  if (gesture === 'vertical') {
    applyVertical(e.clientY - origin.y)
  }
}

function applyVertical(dy: number): void {
  lastVerticalDy = dy
  if (sheetExpanded.value) {
    // Down collapses, up is already at the end of its travel.
    sheetDrag.value = Math.max(0, Math.min(restOffset(), dy))
    dismissDy.value = 0
    return
  }
  if (dy < 0) {
    sheetDrag.value = Math.max(0, restOffset() + dy)
    dismissDy.value = 0
    return
  }
  sheetDrag.value = null
  dismissDy.value = Math.max(0, dy)
}

function commitVertical(): void {
  const dy = lastVerticalDy
  sheetDragging.value = false
  dismissDragging.value = false

  if (sheetExpanded.value) {
    if (dy > restOffset() * 0.32) sheetExpanded.value = false
  } else if (dy < 0) {
    if (-dy > 44) sheetExpanded.value = true
  } else if (dy > DISMISS_PX) {
    emit('close')
    return
  }
  sheetDrag.value = null
  dismissDy.value = 0
  lastVerticalDy = 0
}

function onStagePointerUp(e: PointerEvent): void {
  const had = pointers.delete(e.pointerId)
  if (!had && gesture === 'idle') return

  if (gesture === 'pinch') {
    if (pointers.size < 2) {
      pinching.value = false
      settleZoom()
      gesture = pointers.size === 1 ? 'pan' : 'idle'
      if (pointers.size === 1) {
        const [p] = [...pointers.values()]
        last = { ...p }
      }
    }
    return
  }

  if (gesture === 'vertical') {
    commitVertical()
    gesture = 'idle'
    return
  }

  if (gesture === 'pan') {
    if (pointers.size === 0) {
      clampNow()
      if (tapCandidate) handleTap(e.clientX, e.clientY)
      gesture = 'idle'
    }
    return
  }

  if (gesture === 'pending' && pointers.size === 0 && tapCandidate) {
    handleTap(e.clientX, e.clientY)
  }
  gesture = 'idle'
}

function onStagePointerCancel(e: PointerEvent): void {
  tapCandidate = false
  pointers.delete(e.pointerId)
  if (pointers.size < 2) pinching.value = false
  if (pointers.size === 0) {
    sheetDragging.value = false
    dismissDragging.value = false
    sheetDrag.value = null
    dismissDy.value = 0
    gesture = 'idle'
  }
}

function settleZoom(): void {
  if (!isZoomed.value) { resetZoom(); return }
  clampNow()
  if (scale.value <= 1.01) { resetZoom(); return }
  // The pager was frozen for the gesture: put it back exactly where the photo
  // is, so releasing a pinch can never leave a half-swiped track behind.
  if (paging.value) nextTick(syncScroll)
}

function handleTap(clientX: number, clientY: number): void {
  if (!paging.value) return
  // A video has no double-tap zoom: the single tap is its play/pause, the way
  // every phone player behaves. The bar is where the precise controls live; this
  // is only the coarse one, and a drag anywhere still pages or dismisses.
  if (props.isVideo) { togglePlay(); return }
  const now = Date.now()
  const p = { x: clientX, y: clientY }
  const near = Math.hypot(p.x - lastTapPoint.x, p.y - lastTapPoint.y) < TAP_SLOP
  if (now - lastTapAt < TAP_MS && near) {
    lastTapAt = 0
    toggleZoomAt(p)
    return
  }
  lastTapAt = now
  lastTapPoint = p
}

function toggleZoomAt(client: { x: number; y: number }): void {
  if (isZoomed.value) { resetZoom(); return }
  const stage = stageRef.value
  if (!stage) return
  const r = stage.getBoundingClientRect()
  const m = { x: client.x - r.left, y: client.y - r.top }
  panBox = measureBox()
  if (!panBox) return
  const t = focalTranslate(0, 0, 1, m, DOUBLE_TAP_SCALE)
  scale.value = DOUBLE_TAP_SCALE
  tx.value = t.tx
  ty.value = t.ty
  clampNow()
}

/** The `zoomMode` prop's door on mobile: 2.5× at the centre of the stage. */
function zoomAtCenter(): void {
  const stage = stageRef.value
  if (!stage) return
  const r = stage.getBoundingClientRect()
  toggleZoomAt({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
}

/* ─── Sheet drag handle ─── */
function onSheetPointerDown(e: PointerEvent): void {
  if (!isTouchPointer(e)) return
  sheetMoved = false
  sheetOrigin = { y: e.clientY, offset: sheetExpanded.value ? 0 : restOffset() }
  gesture = 'sheet'
  sheetDragging.value = true
  try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) } catch { /* synthetic pointer */ }
}

function onSheetPointerMove(e: PointerEvent): void {
  if (gesture !== 'sheet') return
  const dy = e.clientY - sheetOrigin.y
  if (Math.abs(dy) > MOVE_SLOP) sheetMoved = true
  if (!sheetMoved) return
  sheetDrag.value = Math.max(0, Math.min(restOffset(), sheetOrigin.offset + dy))
}

function onSheetPointerUp(e: PointerEvent): void {
  if (gesture !== 'sheet') return
  const dy = e.clientY - sheetOrigin.y
  sheetDragging.value = false
  gesture = 'idle'
  if (sheetMoved) {
    const rest = restOffset()
    if (sheetExpanded.value) {
      if (dy > rest * 0.32) sheetExpanded.value = false
    } else if (-dy > 44) {
      sheetExpanded.value = true
    }
    sheetDrag.value = null
  }
  // A tap (no movement) falls through to `click`, which toggles the sheet.
}

/* ─── Video transport ─── */
function bindVideoEl(i: number, el: unknown): void {
  if (i !== props.index) return
  videoRef.value = el instanceof HTMLVideoElement ? el : null
}

function applyVideoVolume(): void {
  const v = videoRef.value
  if (!v) return
  v.muted = videoMuted.value
  v.volume = videoLevel.value
}

function togglePlay(): void {
  const v = videoRef.value
  if (!v) return
  if (v.paused) {
    // Older engines return `undefined` instead of a promise; never assume one.
    const started = v.play() as Promise<void> | undefined
    if (started && typeof started.catch === 'function') started.catch(() => {})
    return
  }
  v.pause()
}

function onSeekInput(e: Event): void {
  const input = e.target as HTMLInputElement | null
  const next = Number(input?.value)
  if (!Number.isFinite(next)) return
  videoTime.value = Math.max(0, next)
  const v = videoRef.value
  if (v && Number.isFinite(v.duration)) v.currentTime = videoTime.value
}

function toggleMute(): void {
  videoMuted.value = !videoMuted.value
  if (!videoMuted.value && videoLevel.value === 0) videoLevel.value = 0.8
  applyVideoVolume()
}

function onVolumeInput(e: Event): void {
  const next = Number((e.target as HTMLInputElement | null)?.value)
  videoLevel.value = Number.isFinite(next) ? Math.min(1, Math.max(0, next)) : 0
  videoMuted.value = videoLevel.value === 0
  applyVideoVolume()
}

/**
 * Fullscreen the WRAPPER, not the `<video>`: a fullscreened bare element paints
 * without our bar, and the bar is the only transport this surface has. iOS has
 * no element fullscreen at all, so it falls back to the native player, which is
 * the one place Apple's own controls are the right answer.
 */
async function toggleFullscreen(): Promise<void> {
  if (typeof document.fullscreenElement !== 'undefined' && document.fullscreenElement) {
    try { await document.exitFullscreen() } catch { /* already gone */ }
    return
  }
  const video = videoRef.value
  const host = video?.parentElement ?? null
  if (host && typeof host.requestFullscreen === 'function') {
    try { await host.requestFullscreen() } catch { /* refused: not a user gesture */ }
    return
  }
  const legacy = video as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
  if (legacy && typeof legacy.webkitEnterFullscreen === 'function') legacy.webkitEnterFullscreen()
}

function onFullscreenChange(): void {
  videoFullscreen.value = !!document.fullscreenElement
}

function onVideoPlay(): void { videoPlaying.value = true }
function onVideoPause(): void { videoPlaying.value = false }

function onVideoTimeUpdate(): void {
  const v = videoRef.value
  if (!v) return
  videoTime.value = v.currentTime
}

function onVideoMetadata(): void {
  const v = videoRef.value
  if (!v) return
  videoDuration.value = Number.isFinite(v.duration) ? v.duration : 0
  videoTime.value = v.currentTime
  applyVideoVolume()
}

function onVideoVolumeChange(): void {
  const v = videoRef.value
  if (!v) return
  videoMuted.value = v.muted
  if (!v.muted) videoLevel.value = v.volume
}

/** Per file and per open: pause, rewind the readout, sound off again. */
function resetVideoState(): void {
  const v = videoRef.value
  if (v) { try { v.pause() } catch { /* no media pipeline in a test */ } }
  videoPlaying.value = false
  videoTime.value = 0
  videoDuration.value = 0
  videoMuted.value = true
  videoLevel.value = 0
  videoFullscreen.value = false
}

/* ─── Info rows for the sheet ─── */
const infoRows = computed<Array<{ label: string; value: string }>>(() => {
  const f = props.currentFile
  if (!f) return []
  const rows: Array<{ label: string; value: string }> = []
  const meta = f as LightboxFile & { _sourceSite?: string; _source?: string; _author?: string; _createdAt?: string }
  if (meta._sourceSite) rows.push({ label: 'SITE', value: meta._sourceSite })
  if (meta._author) rows.push({ label: 'AUTHOR', value: meta._author })
  if (meta._createdAt) rows.push({ label: 'DATE', value: meta._createdAt })
  if (f.path) rows.push({ label: 'PATH', value: f.path })
  return rows
})

const dims = computed(() => dimsOf(props.currentFile))

/* ─── Lifecycle ─── */
function onResize(): void {
  if (paging.value) syncScroll()
  if (isZoomed.value) { panBox = measureBox(); clampNow() }
}

onMounted(() => {
  nextTick(() => {
    syncScroll()
    bindPhoto()
  })
  trackRO = new ResizeObserver(onResize)
  if (trackRef.value) trackRO.observe(trackRef.value)
  else if (stageRef.value) trackRO.observe(stageRef.value)
  document.addEventListener('fullscreenchange', onFullscreenChange)
})

onBeforeUnmount(() => {
  if (scrollTimer !== null) clearTimeout(scrollTimer)
  scrollTimer = null
  trackRO?.disconnect()
  trackRO = null
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  document.body.style.overflow = ''
})

defineExpose({ resetZoom, zoomAtCenter, isZoomed, togglePlay, videoPlaying })
</script>

<template>
  <div
    ref="rootRef"
    class="lbm"
    :class="{ 'is-zoomed': isZoomed, 'is-sheet-open': sheetExpanded, 'is-pinching': pinching, 'is-dismissing': dismissDy > 0, 'is-long': isLongCurrent }"
    :style="rootStyle"
    data-testid="lb-mobile"
  >
    <header class="lbm-bar">
      <button
        class="lbm-btn"
        type="button"
        data-testid="lbm-close"
        aria-label="Close lightbox"
        @click="emit('close')"
      >
        <PhX :size="20" weight="bold" />
      </button>
      <div class="lbm-bar__center">
        <span class="lb-pos lbm-count">{{ positionText }}</span>
        <button
          v-if="isZoomed"
          class="lbm-btn lbm-btn--zoom"
          type="button"
          :aria-label="`Zoom ${zoomBadge}. Reset zoom`"
          @click="resetZoom"
        >{{ zoomBadge }}</button>
      </div>
      <button
        v-if="canDownload && currentFile"
        class="lbm-btn"
        type="button"
        data-testid="lbm-download"
        aria-label="Download"
        @click="emit('download', currentFile!)"
      >
        <PhDownloadSimple :size="20" weight="bold" />
      </button>
      <span v-else class="lbm-bar__pad"></span>
    </header>

    <div
      ref="stageRef"
      class="lbm-stage"
      @pointerdown="onStagePointerDown"
      @pointermove="onStagePointerMove"
      @pointerup="onStagePointerUp"
      @pointercancel="onStagePointerCancel"
    >
      <template v-if="paging">
        <div ref="trackRef" class="lbm-track" role="region" aria-roledescription="carousel" aria-label="Photos" @scroll.passive="onTrackScroll">
          <div
            v-for="(file, i) in files"
            :key="file.path || i"
            class="lbm-slide"
            :data-slide="i"
            role="group"
            aria-roledescription="slide"
            :aria-label="`${i + 1} of ${files.length}`"
          >
            <div
              class="lbm-photo"
              :class="{ 'lbm-photo--video': i === index && isVideo, 'lbm-photo--long': i === index && isLongCurrent }"
              :style="i === index ? photoStyle : undefined"
            >
              <video
                v-if="i === index && isVideo"
                :key="file.path"
                :ref="(el) => bindVideoEl(i, el)"
                class="lbm-photo__img lbm-photo__video"
                :src="mediaUrlFn(file.path)"
                :poster="posterFor(file)"
                playsinline
                autoplay
                muted
                preload="metadata"
                @play="onVideoPlay"
                @pause="onVideoPause"
                @timeupdate="onVideoTimeUpdate"
                @loadedmetadata="onVideoMetadata"
                @durationchange="onVideoMetadata"
                @volumechange="onVideoVolumeChange"
              ></video>
              <img
                v-else-if="Math.abs(i - index) <= 1"
                :ref="(el) => bindPhotoEl(i, el)"
                class="lbm-photo__img"
                :src="mediaUrlFn(file.path)"
                :alt="nameFn(file)"
                draggable="false"
                @load="i === index && bindPhoto()"
              />

              <div
                v-if="i === index && isVideo"
                class="lbm-video-ui"
                data-testid="lbm-video-ui"
                @pointerdown.stop
                @pointermove.stop
                @pointerup.stop
                @pointercancel.stop
                @click.stop
              >
                <button
                  class="lbm-btn lbm-vbtn"
                  type="button"
                  data-testid="lbm-video-play"
                  :aria-label="videoPlayLabel"
                  @click="togglePlay"
                >
                  <PhPause v-if="videoPlaying" :size="20" weight="bold" />
                  <PhPlay v-else :size="20" weight="bold" />
                </button>

                <span class="lbm-vtime">{{ videoTimeText }}</span>

                <input
                  class="lbm-range lbm-seek"
                  type="range"
                  min="0"
                  :max="videoDuration || 0"
                  step="0.1"
                  :value="videoTime"
                  aria-label="Seek"
                  :aria-valuetext="videoSeekText"
                  @input="onSeekInput"
                />

                <span class="lbm-vtime lbm-vtime--dur">{{ videoDurationText }}</span>

                <button
                  class="lbm-btn lbm-vbtn"
                  type="button"
                  data-testid="lbm-video-mute"
                  :aria-label="videoMuteLabel"
                  :data-muted="videoMuted ? 'true' : 'false'"
                  @click="toggleMute"
                >
                  <PhSpeakerSimpleSlash v-if="videoMuted" :size="20" weight="bold" />
                  <PhSpeakerSimpleHigh v-else :size="20" weight="bold" />
                </button>

                <button
                  class="lbm-btn lbm-vbtn"
                  type="button"
                  data-testid="lbm-video-fullscreen"
                  :aria-label="videoFullscreen ? 'Exit fullscreen' : 'Fullscreen'"
                  @click="toggleFullscreen"
                >
                  <PhCornersIn v-if="videoFullscreen" :size="20" weight="bold" />
                  <PhCornersOut v-else :size="20" weight="bold" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </template>

      <div v-else class="lbm-spread">
        <slot name="spread"></slot>
      </div>

    </div>

    <section
      ref="sheetRef"
      class="lbm-sheet"
      :class="{ 'is-open': sheetExpanded, 'is-dragging': sheetDragging }"
      :style="sheetStyle"
      data-testid="lb-mobile-sheet"
    >
      <button
        ref="peekRef"
        class="lbm-peek"
        type="button"
        :aria-expanded="sheetExpanded"
        aria-label="Info, tags and actions"
        @click="onSheetTap"
        @pointerdown="onSheetPointerDown"
        @pointermove="onSheetPointerMove"
        @pointerup="onSheetPointerUp"
        @pointercancel="onSheetPointerUp"
      >
        <span class="lbm-grab" aria-hidden="true"><i></i></span>
        <span class="lbm-peek__row">
          <span class="lbm-peek__name">{{ currentFile ? nameFn(currentFile) : '' }}</span>
          <span v-if="dims" class="lbm-peek__dims">{{ dims }}</span>
          <span class="lbm-peek__chev" aria-hidden="true">
            <PhCaretUp :size="16" weight="bold" />
          </span>
        </span>
      </button>

      <div class="lbm-sheet__body">
        <div v-if="isVideo" class="lbm-sound">
          <span class="lbm-sound__label">Sound</span>
          <input
            class="lbm-range lbm-sound__range"
            type="range"
            min="0"
            max="1"
            step="0.05"
            :value="videoLevel"
            aria-label="Volume"
            :aria-valuetext="videoLevelText"
            @input="onVolumeInput"
          />
          <span class="lbm-sound__val">{{ videoMuted ? 'Off' : videoLevelText }}</span>
        </div>

        <div v-if="canDownload || canOpenSource" class="lbm-actions">
          <button
            v-if="canDownload && currentFile"
            type="button"
            class="lbm-act"
            @click="emit('download', currentFile!)"
          >
            <PhDownloadSimple :size="20" weight="bold" />
            <span>Download</span>
          </button>
          <button
            v-if="canOpenSource && currentFile"
            type="button"
            class="lbm-act"
            @click="emit('open-source', currentFile!)"
          >
            <PhArrowSquareOut :size="20" weight="bold" />
            <span>Source</span>
          </button>
        </div>

        <dl v-if="infoRows.length" class="lbm-info">
          <template v-for="row in infoRows" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </template>
        </dl>

        <slot name="panel"></slot>
      </div>
    </section>
  </div>
</template>

<style>
/* ─── Root: a fixed full-screen column; the picture never scrolls the page ─── */
.lbm {
  /* The sheet's RESTING HANDLE: 44px of grabber plus whatever the OS claims at
     the bottom — a fingertip-sized target that is not a band of text. The
     filename, dimensions and tags wait for `is-sheet-open`. Declared on the ROOT
     so the sheet, the photo's reserved bottom and the spread controls all read
     the same number. */
  --lbm-peek: calc(44px + env(safe-area-inset-bottom, 0px));
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  /* DYNAMIC, not small. `100svh` is the viewport WITH the mobile browser's
     retractable toolbar visible; when that toolbar hides on scroll, the root
     kept the smaller size and left a dead band at the bottom instead of
     growing into the space (owner report 2026-12-06). `dvh` tracks the live
     visual viewport; `svh` stays as the fallback for engines without `dvh`. */
  height: 100svh;
  height: 100dvh;
  z-index: 5;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  overscroll-behavior: contain;
  touch-action: manipulation;
  background: #05060a;
  color: #e9ebf2;
  font-family: var(--font, system-ui, sans-serif);
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.lbm.is-dismissing {
  transition: none;
}

/* ─── Top row: the only chrome over the photo ─── */
.lbm-bar {
  flex: none;
  /* Chrome does not page: a drag that starts on the bar must not reach the wall
     behind the viewer. Buttons still click (`touch-action` never blocks taps). */
  touch-action: none;
  /* Three symmetric slots: close | live counter (+zoom) | download. The side
     columns are the 44px target itself, so the bar cannot drift when the
     download control is absent — the right slot becomes an equal spacer. */
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 44px;
  align-items: center;
  gap: 8px;
  height: calc(56px + env(safe-area-inset-top, 0px));
  padding: calc(env(safe-area-inset-top, 0px) + 8px) max(8px, env(safe-area-inset-right, 0px)) 0 max(8px, env(safe-area-inset-left, 0px));
  position: relative;
  z-index: 4;
}
.lbm-bar__center {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
}
.lbm-bar__pad {
  width: 44px;
  height: 44px;
  justify-self: end;
}
.lbm-btn {
  appearance: none;
  border: none;
  background: rgba(255, 255, 255, 0.08);
  color: #e9ebf2;
  width: 44px;
  height: 44px;
  min-width: 44px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  justify-self: end;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: background 150ms ease-out, scale 150ms ease-out;
}
.lbm-btn:active {
  scale: 0.94;
}
.lbm-btn:hover {
  background: rgba(255, 255, 255, 0.16);
}
.lbm-btn:focus-visible {
  outline: 2px solid #e9ebf2;
  outline-offset: 3px;
}
.lbm-btn--zoom {
  width: auto;
  min-width: 56px;
  padding: 0 12px;
  flex: none;
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  letter-spacing: 0.02em;
}
/* ─── TOP-BAR BUTTONS SPEAK THE SHEET'S LANGUAGE (2026-12-06) ───────────────
   Owner: «я бы сделал в стиле кнопок из выпадающего меню». The sheet's own
   `Download` / `Source` are `.lbm-act` — 12px radius, hairline border, 5% fill.
   The bar reuses that recipe on its two 44x44 plates (and on the zoom chip),
   while the VIDEO transport keeps its circular `.lbm-btn` plates: this is
   scoped to `.lbm-bar` on purpose, never to the shared class. */
.lbm-bar .lbm-btn {
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.05);
}
.lbm-bar .lbm-btn:hover {
  background: rgba(255, 255, 255, 0.1);
}
.lbm-bar .lbm-btn:active {
  scale: 0.97;
}
.lbm-bar .lbm-btn:focus-visible {
  outline-offset: 2px;
}
/* The readout is the quiet sibling of those two plates: same family, lower
   height, no 44px target — it is not pressable. */
.lbm-count {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.05);
  color: rgba(233, 235, 242, 0.92);
  font-size: 13px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

/* ─── Stage + native pager ─── */
.lbm-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  /* Horizontal belongs to the browser (native paging), vertical to our pointers. */
  touch-action: pan-x;
}
.lbm.is-zoomed .lbm-stage,
.lbm.is-pinching .lbm-stage {
  touch-action: none;
}
/* A long page needs the vertical axis back from the stage (`pan-x` by
   default). Both axes stay native: the scroller takes vertical pans and the
   track keeps its horizontal snap paging. */
.lbm.is-long .lbm-stage {
  touch-action: pan-x pan-y;
}
.lbm.is-pinching .lbm-track {
  /* Freeze the pager under a pinch; the snapped position is restored on release. */
  overflow-x: hidden;
  scroll-snap-type: none;
}
.lbm-track {
  display: flex;
  height: 100%;
  width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scroll-snap-type: x mandatory;
  /* Only the pagER's axis: containing the other one would stop a vertical drag
     from reaching the sheet (`carousel`, "Do not use the shorthand"). */
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}
.lbm-track::-webkit-scrollbar {
  display: none;
}
.lbm-slide {
  position: relative;
  flex: 0 0 100%;
  width: 100%;
  height: 100%;
  scroll-snap-align: center;
  scroll-snap-stop: always;
}
.lbm-photo {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  /* The handle is an overlay, so the picture reserves its height instead of
     growing underneath it: a 9:16 photo at 360x640 used to end exactly at the
     viewport's bottom edge, i.e. its last 56px sat behind the sheet. */
  padding-bottom: var(--lbm-peek);
  will-change: transform;
}
.lbm-photo__img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
  border-radius: 2px;
}
.lbm-photo__video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}
/*
 * ── LONG (WEBTOON) PAGES READ BY SCROLL, NOT BY CONTAIN-FIT ────────────────
 * Owner, 2026-12-06: «для длинных файлов сделай просмотр как мангу с норм
 * скролом… 9:21 больше такого соотношения — это манга и делаем скролл».
 * `object-fit: contain` fits a 1:4 strip by its HEIGHT, so its width collapses
 * to a sliver. Anything taller than 21:9 is therefore laid out at the slide's
 * full width inside its own vertical scroller, top-aligned, which is how a
 * manga page is read. The class is applied only to the CURRENT slide
 * (`isLongCurrent`), so the pager's other pages keep the contain-fit box.
 */
.lbm-photo--long {
  display: block;
  overflow-x: hidden;
  overflow-y: auto;
  /* The page is the scroll surface; do not chain its overscroll into the
     sheet/dismiss gesture that the stage's pointer handlers own. */
  overscroll-behavior-y: contain;
  -webkit-overflow-scrolling: touch;
  /* BOTH axes stay native on the page: vertical goes to this scroller and
     horizontal to the pager's snap track. Narrowing this to `pan-y` would take
     the next-photo swipe away from a long page. */
  touch-action: pan-x pan-y;
  scrollbar-width: none;
  padding-bottom: calc(var(--lbm-peek) + 24px);
}
.lbm-photo--long::-webkit-scrollbar {
  display: none;
}
.lbm-photo--long .lbm-photo__img {
  width: 100%;
  max-width: 100%;
  height: auto;
  max-height: none;
  object-fit: fill;
  border-radius: 0;
  margin: 0 auto;
}
/* ─── Video transport: one 44px row, over the video's own bottom edge ───
   It sits ABOVE the resting handle (`--lbm-peek`) rather than on it, and it
   takes its own touches (`touch-action: none`) so scrubbing never pages the
   carousel and a press never starts a swipe-down dismissal. */
.lbm-video-ui {
  position: absolute;
  left: max(8px, env(safe-area-inset-left, 0px));
  right: max(8px, env(safe-area-inset-right, 0px));
  bottom: calc(var(--lbm-peek) + 8px);
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 4px;
  /* A landscape phone would otherwise stretch the seeker over 700px and leave
     the buttons nowhere near the thumb. */
  max-width: 460px;
  margin-inline: auto;
  height: 44px;
  padding: 0 4px;
  border-radius: 999px;
  background: rgba(8, 10, 16, 0.72);
  box-shadow: 0 6px 22px -12px rgba(0, 0, 0, 0.9);
  touch-action: none;
}
.lbm-photo:fullscreen .lbm-video-ui {
  bottom: calc(8px + env(safe-area-inset-bottom, 0px));
  left: max(8px, env(safe-area-inset-left, 0px));
  right: max(8px, env(safe-area-inset-right, 0px));
}
.lbm-photo--video {
  background: #000;
}
.lbm-vbtn {
  flex: none;
  background: transparent;
}
.lbm-vbtn:hover {
  background: rgba(255, 255, 255, 0.12);
}
.lbm-vtime {
  flex: none;
  min-width: 32px;
  text-align: center;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: rgba(233, 235, 242, 0.78);
  letter-spacing: 0.01em;
}
.lbm-vtime--dur {
  color: rgba(233, 235, 242, 0.5);
}

/* ─── Ranges (seek + volume): native inputs, brand-consistent track ───
   `slider` guidance: keep the native `<input type="range">` for its pointer,
   touch and keyboard behaviour, and reset only the appearance. WebKit and
   Firefox pseudo-elements are declared in SEPARATE blocks on purpose — a list
   mixing them is dropped whole by the engine that does not know one of them. */
.lbm-range {
  -webkit-appearance: none;
  appearance: none;
  flex: 1 1 auto;
  min-width: 0;
  height: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  accent-color: #e9ebf2;
  cursor: pointer;
  touch-action: none;
}
.lbm-range:focus-visible {
  outline: 2px solid #e9ebf2;
  outline-offset: 2px;
  border-radius: 999px;
}
.lbm-seek::-moz-range-track {
  height: 4px;
  border: 0;
  border-radius: 999px;
  background: rgba(233, 235, 242, 0.3);
}
.lbm-seek::-moz-range-progress {
  height: 4px;
  border-radius: 999px;
  background: #e9ebf2;
}
.lbm-seek::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border: 0;
  border-radius: 50%;
  background: #e9ebf2;
}
.lbm-seek::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 999px;
  background: rgba(233, 235, 242, 0.3);
}
.lbm-seek::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  margin-top: -5px;
  border: 0;
  border-radius: 50%;
  background: #e9ebf2;
}

.lbm-sound {
  display: flex;
  align-items: center;
  gap: 10px;
}
.lbm-sound__label {
  flex: none;
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: rgba(233, 235, 242, 0.45);
}
.lbm-sound__range {
  flex: 1 1 auto;
}
.lbm-sound__val {
  flex: none;
  min-width: 34px;
  text-align: right;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: rgba(233, 235, 242, 0.62);
}
.lbm-spread {
  width: 100%;
  height: 100%;
}
/* The manga/gallery viewers draw their own controls against the stage's bottom
   edge, which is now under the sheet's resting band. Lift them clear, and give
   the two 34px ones a fingertip-sized box while they are here. */
.lbm .lbm-spread .manga-zoom-btn,
.lbm .lbm-spread .manga-help-btn,
.lbm .lbm-spread .gal-counter {
  bottom: calc(var(--lbm-peek) + 12px);
}
.lbm .lbm-spread .manga-zoom-btn,
.lbm .lbm-spread .manga-help-btn,
.lbm .lbm-spread .gal-fs-btn {
  width: 44px;
  height: 44px;
}
.lbm .lbm-spread .manga-help-btn {
  right: 64px;
}
/* ─── Bottom sheet: peeks, drags up, never resizes the photo ─── */
.lbm-sheet {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 6;
  height: auto;
  max-height: min(78svh, 640px);
  display: flex;
  flex-direction: column;
  background: #12141a;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-bottom: none;
  border-radius: 20px 20px 0 0;
  box-shadow: 0 -18px 44px -22px rgba(0, 0, 0, 0.9);
  transform: translateY(calc(100% - var(--lbm-peek)));
  transition: transform 300ms cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}
.lbm-sheet.is-open {
  transform: translateY(0);
}
.lbm-sheet.is-dragging {
  transition: none;
}
.lbm-peek {
  appearance: none;
  flex: none;
  width: 100%;
  min-height: var(--lbm-peek);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0;
  padding: 0 0 env(safe-area-inset-bottom, 0px);
  border: none;
  border-radius: 20px 20px 0 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
}
.lbm-peek:focus-visible {
  outline: 2px solid #e9ebf2;
  outline-offset: -2px;
}
.lbm-grab {
  flex: 1 1 auto;
  min-height: 20px;
  display: grid;
  place-items: center;
  padding: 0;
}
.lbm-grab i {
  width: 38px;
  height: 4px;
  border-radius: 999px;
  background: rgba(233, 235, 242, 0.32);
}
/* At rest the sheet is the grabber and nothing else. The filename row is where
   the tags, the dimensions and the actions live too, so it appears on request
   instead of eating the picture's bottom edge — the owner's 2026-11-29 report. */
.lbm-peek__row {
  display: none;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0 max(16px, env(safe-area-inset-right, 0px)) 10px max(16px, env(safe-area-inset-left, 0px));
}
.lbm.is-sheet-open .lbm-peek__row {
  display: flex;
}
.lbm-peek__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
}
.lbm-peek__dims {
  flex: none;
  font-size: 11px;
  color: rgba(233, 235, 242, 0.5);
  font-variant-numeric: tabular-nums;
}
.lbm-peek__chev {
  flex: none;
  margin-left: auto;
  display: inline-flex;
  color: rgba(233, 235, 242, 0.55);
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.lbm-sheet.is-open .lbm-peek__chev {
  transform: rotate(180deg);
}
.lbm-sheet__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  -webkit-overflow-scrolling: touch;
  padding: 4px 16px calc(16px + env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  gap: 14px;
  touch-action: pan-y;
}
/* The panel arrives through a slot; make it behave as the sheet's own content. */
.lbm-sheet .lbm-sheet__body .lb-metadata {
  width: auto;
  flex: 1 1 auto;
  min-width: 0;
  height: auto;
  padding: 0;
  overflow: visible;
  background: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}
.lbm-sheet .lbm-sheet__body .lb-metadata .lb-header h3 {
  /* The peek row above already spells the filename and the dimensions: the
     panel's own copy would be the third time on one screen. */
  display: none;
}
.lbm-sheet .lbm-sheet__body .lb-metadata .meta {
  display: none;
}
/* The delete-tags affordance is the only thing left in the header; an empty
   header (non-admin, readonly) collapses instead of drawing a stray row. */
.lbm-sheet .lbm-sheet__body .lb-metadata .lb-header:not(:has(.lb-del-btn)) {
  display: none;
}
.lbm-sheet .lbm-sheet__body .lb-metadata .lb-header::before {
  /* The panel's heading is the filename the peek already spells. What is LEFT
     in this row is the admin's delete-tags toggle, so the row says what it is
     instead of showing a bare glyph on a touch screen that has no tooltips. */
  content: 'Tags';
  font-size: 10px;
  letter-spacing: 0.06em;
  color: rgba(233, 235, 242, 0.38);
}
.lbm-sheet .lbm-sheet__body .lb-metadata .lb-del-btn {
  margin-left: auto;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  justify-content: center;
}
/* The sheet has ONE download action, in its own action row; the panel's
   icon-only twin would be the second way to do the same thing. */
.lbm-sheet .lbm-sheet__body .lb-metadata > div:has(> .lb-download-btn) {
  display: none;
}
.lbm-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.lbm-act {
  appearance: none;
  flex: 1 1 132px;
  min-height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: #e9ebf2;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: background 150ms ease-out, scale 150ms ease-out;
}
.lbm-act:active {
  scale: 0.97;
}
.lbm-act:hover {
  background: rgba(255, 255, 255, 0.1);
}
.lbm-act:focus-visible {
  outline: 2px solid #e9ebf2;
  outline-offset: 2px;
}
.lbm-info {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 12px;
  font-size: 12px;
  color: rgba(233, 235, 242, 0.62);
}
.lbm-info dt {
  font-size: 10px;
  letter-spacing: 0.06em;
  color: rgba(233, 235, 242, 0.38);
  font-variant-numeric: tabular-nums;
  align-self: center;
}
.lbm-info dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

/* The mobile viewer owns the screen: the desktop close button and the old
   scroll-inside-the-overlay behaviour must not come back underneath it. */
.shared-lightbox.lb-mobile {
  overflow: hidden;
  align-items: stretch;
  justify-content: stretch;
}
.shared-lightbox.lb-mobile > .lightbox-close {
  display: none;
}
/* When the shared FLIP zoom layer is up (manga's spread zoom), the sheet must
   not paint through it — its peek row would show behind the zoom toolbar. */
.shared-lightbox.lb-zoomed .lbm-sheet {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .lbm,
  .lbm-sheet,
  .lbm-peek__chev {
    transition: none;
  }
  .lbm-act:active,
  .lbm-btn:active {
    scale: none;
  }
}
</style>
