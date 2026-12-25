import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue'

/**
 * Overlay zoom state + methods for the Lightbox (non-manga/gallery modes).
 *
 * Owns all zoom refs (scale/pan/FLIP/drag), the zoom transform computeds and
 * the zoom methods. Depends on the host for the media element, the video
 * flag and two host callbacks. Extracted from Lightbox.vue verbatim.
 */
export interface LightboxZoomDeps {
  mediaRef: Ref<HTMLElement | null>
  isVideo: ComputedRef<boolean>
  sizeLb: (w: number, h: number) => void
  scheduleToolbarPos: () => void
  /** Reactive viewport size (the host owns `useViewportSize`). Optional so
   *  direct composable tests can omit it; falls back to documentElement. */
  getViewport?: () => { width: number; height: number }
}

export interface ZoomPoint {
  x: number
  y: number
}

export interface ZoomRectLike {
  left: number
  top: number
  width: number
  height: number
}

export interface ZoomEntryOptions {
  /** Box of the photo we are zooming away from (FLIP source). */
  sourceRect?: DOMRect | ZoomRectLike | null
  /** Initial overlay zoom (`1` = fit, same unit as `zoomPercent`). */
  scale?: number
  /** Initial overlay pan, in the overlay canvas' centred coordinate space. */
  x?: number
  y?: number
  /** Map the source photo's current box into the overlay so entering zoom does
   *  not jump to viewport centre (plus button, zoom-out, trackpad pinch). */
  mapSourceRect?: boolean
  /** Scale multiplier relative to the source photo box when mapping. */
  ratio?: number
}

export interface SourceRectMappingOptions {
  sourceRect: ZoomRectLike | DOMRect | null | undefined
  naturalWidth?: number
  naturalHeight?: number
  viewport: { width: number; height: number }
  /** Screen point under the fingers at gesture start. */
  anchorScreen: ZoomPoint
  /** Screen point under the fingers now (same as anchorScreen for button entry). */
  currentScreen: ZoomPoint
  /** Pinch scale multiplier relative to the source photo's current size. */
  ratio: number
}

export interface SourceRectMapping {
  scale: number
  x: number
  y: number
  /** Source photo size → overlay natural fit size. */
  baseScale: number
  /** Content point under `anchorScreen`, in overlay-canvas natural px relative
   *  to the canvas centre (top-left of the natural box is -w/2, -h/2). */
  anchor: ZoomPoint
}

const MIN_OVERLAY_SCALE = 0.3
const MAX_OVERLAY_SCALE = 10
const TOOLBAR_POS = { bottom: '8px', left: '50%', translate: '-50% 0' }

export function clampOverlayScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1
  return Math.max(MIN_OVERLAY_SCALE, Math.min(MAX_OVERLAY_SCALE, scale))
}

function hasBox(rect: ZoomRectLike | DOMRect | null | undefined): rect is ZoomRectLike & DOMRect {
  return !!rect
    && Number.isFinite(rect.left)
    && Number.isFinite(rect.top)
    && Number.isFinite(rect.width)
    && Number.isFinite(rect.height)
    && rect.width > 0
    && rect.height > 0
}

/**
 * The overlay canvas transform model (see `.zoom-overlay-canvas` CSS):
 *
 *     screen = viewportCentre + (tx, ty) + scale * localOffset
 *
 * where `localOffset` is measured from the canvas' natural centre and the CSS
 * transform-origin is `center center`. These helpers are the ONLY coordinate
 * math — never mix in a DOMRect centre (which already includes tx/ty) as if it
 * were the transform origin.
 */
export function zoomContentUnder(
  tx: number,
  ty: number,
  scale: number,
  focal: ZoomPoint,
): ZoomPoint {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1
  const fx = Number.isFinite(focal.x) ? focal.x : 0
  const fy = Number.isFinite(focal.y) ? focal.y : 0
  return { x: (fx - (Number.isFinite(tx) ? tx : 0)) / s, y: (fy - (Number.isFinite(ty) ? ty : 0)) / s }
}

/** Re-seat a gesture so `anchor` (canvas-local) paints under `focal`. */
export function zoomPinchTo(anchor: ZoomPoint, focal: ZoomPoint, scale: number): ZoomPoint {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1
  const fx = Number.isFinite(focal.x) ? focal.x : 0
  const fy = Number.isFinite(focal.y) ? focal.y : 0
  const ax = Number.isFinite(anchor.x) ? anchor.x : 0
  const ay = Number.isFinite(anchor.y) ? anchor.y : 0
  return { x: fx - ax * s, y: fy - ay * s }
}

/**
 * Change scale while keeping the canvas content under `focal` (viewport-centre
 * relative screen coords) fixed. Equivalent to capturing the content under
 * the focal and calling `zoomPinchTo` with the next scale.
 */
export function zoomPanAroundFocal(
  tx: number,
  ty: number,
  scale: number,
  focal: ZoomPoint,
  nextScale: number,
): ZoomPoint {
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(nextScale) || nextScale <= 0) {
    return { x: tx, y: ty }
  }
  const anchor = zoomContentUnder(tx, ty, scale, focal)
  return zoomPinchTo(anchor, focal, nextScale)
}

/** Rendered size of `.zoom-overlay-img` (max-width 50vw, max-height 90vh,
 *  intrinsic aspect, contain). Same sizing the browser computes. */
export function overlayFitSize(
  naturalWidth: number,
  naturalHeight: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } | null {
  if (!(naturalWidth > 0) || !(naturalHeight > 0) || !(maxWidth > 0) || !(maxHeight > 0)) return null
  const scale = Math.min(1, maxWidth / naturalWidth, maxHeight / naturalHeight)
  return { width: naturalWidth * scale, height: naturalHeight * scale }
}

/**
 * Map the unzoomed photo's current screen rect into the viewport-centred zoom
 * overlay and apply `ratio` around the pinch focal point.
 *
 * Pan is derived from the photo's actual screen rect (including the tag panel
 * / media-column offset) and the anchor point where the fingers/photo centre
 * sit, so opening zoom does not jump to the viewport centre: at ratio 1 the
 * photo centre stays at its current screen position, and for any ratio the
 * content point under `anchorScreen` projects under `currentScreen`.
 */
export function mapSourceRectToOverlay(opts: SourceRectMappingOptions): SourceRectMapping | null {
  const sr = opts.sourceRect
  if (!hasBox(sr)) return null
  if (!opts.viewport || !(opts.viewport.width > 0) || !(opts.viewport.height > 0)) return null

  const maxW = opts.viewport.width * 0.5
  const maxH = opts.viewport.height * 0.9
  let size = overlayFitSize(opts.naturalWidth ?? 0, opts.naturalHeight ?? 0, maxW, maxH)
  if (!size) {
    // No intrinsic dimensions (e.g. layout-less test DOM): derive from the
    // rendered photo aspect and the same 50vw × 90vh contain box.
    const aspect = sr.width / sr.height
    let w = maxW
    let h = w / aspect
    if (h > maxH) {
      h = maxH
      w = h * aspect
    }
    if (!(w > 0) || !(h > 0)) return null
    size = { width: w, height: h }
  }

  const baseScale = sr.width / size.width
  if (!Number.isFinite(baseScale) || baseScale <= 0) return null

  const anchorNormX = (opts.anchorScreen.x - sr.left) / sr.width - 0.5
  const anchorNormY = (opts.anchorScreen.y - sr.top) / sr.height - 0.5
  if (!Number.isFinite(anchorNormX) || !Number.isFinite(anchorNormY)) return null
  const anchor = { x: anchorNormX * size.width, y: anchorNormY * size.height }

  // The overlay's scale unit is its own fit box (100% = fit); the pinch ratio
  // is applied directly. Panning is what preserves the photo's position and
  // keeps the anchor content point under the fingers.
  const scale = clampOverlayScale(opts.ratio)
  const center = { x: opts.viewport.width / 2, y: opts.viewport.height / 2 }
  const focal = { x: opts.currentScreen.x - center.x, y: opts.currentScreen.y - center.y }
  const pan = zoomPinchTo(anchor, focal, scale)
  return { scale, x: pan.x, y: pan.y, baseScale, anchor }
}

export function useLightboxZoom(deps: LightboxZoomDeps) {
  const { mediaRef, isVideo, sizeLb, scheduleToolbarPos, getViewport } = deps

  const isZoomed = ref(false)
  const overlayScale = ref(1)
  const overlayX = ref(0)
  const overlayY = ref(0)
  const isDragging = ref(false)
  /** True while a touch pinch is actively reshaping the overlay; disables the
   *  CSS transform transition so the picture follows the fingers immediately. */
  const isPinching = ref(false)
  const pulseActive = ref(false)
  const toolbarPos = ref<Record<string, string>>({ ...TOOLBAR_POS })

  /* ─── FLIP zoom state ─── */
  const flipActive = ref(false)
  const flipNoTransition = ref(false)
  const flipSourceRect = ref<DOMRect | null>(null)
  const flipTargetRect = ref<DOMRect | null>(null)
  const overlayExiting = ref(false)

  const zoomPercent = computed(() => {
    if (isZoomed.value) return Math.round(overlayScale.value * 100) + '%'
    return '100%'
  })

  function readViewport(): { width: number; height: number } {
    const fromHost = getViewport?.()
    if (fromHost && fromHost.width > 0 && fromHost.height > 0) return fromHost
    const el = typeof document !== 'undefined' ? document.documentElement : null
    return { width: el?.clientWidth ?? 0, height: el?.clientHeight ?? 0 }
  }

  function clearGestureFlags(): void {
    isDragging.value = false
    isPinching.value = false
  }

  function resetZoom() {
    isZoomed.value = false
    overlayScale.value = 1
    overlayX.value = 0
    overlayY.value = 0
    clearGestureFlags()
    flipActive.value = false
    flipNoTransition.value = false
    flipSourceRect.value = null
    flipTargetRect.value = null
    overlayExiting.value = false
    document.body.style.overflow = ''
  }

  const overlayTransform = computed(() => {
    let tx = overlayX.value
    let ty = overlayY.value
    let sc = overlayScale.value
    if (flipActive.value && hasBox(flipSourceRect.value) && hasBox(flipTargetRect.value)) {
      const s = flipSourceRect.value
      const t = flipTargetRect.value
      const stateScale = overlayScale.value || 1
      const stateX = overlayX.value || 0
      const stateY = overlayY.value || 0
      // `t` was measured WITH the current overlay transform applied: natural
      // size is t.width / stateScale and its centre is C + (stateX,stateY).
      const scaleX = (s.width / t.width) * stateScale
      const scaleY = (s.height / t.height) * stateScale
      const scl = Math.max(scaleX, scaleY)
      const srcCX = s.left + s.width / 2
      const srcCY = s.top + s.height / 2
      const dstCX = t.left + t.width / 2
      const dstCY = t.top + t.height / 2
      // Centred transform model: screen centre is C + t, so the centre offset
      // is added unscaled after the scale (CSS: translate(...) scale(...)).
      tx = srcCX - dstCX + stateX
      ty = srcCY - dstCY + stateY
      sc = scl
    }
    return `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) scale(${sc})`
  })

  /**
   * Enter the zoom overlay at an explicit scale/pan (used by toggle, zoom-out
   * and the desktop touch pinch). With `mapSourceRect`, the initial transform
   * maps the unzoomed photo's current rect into the overlay (no jump to
   * viewport centre). The FLIP from the source photo rect runs on next tick.
   */
  function enterZoomAt(options: ZoomEntryOptions = {}): void {
    if (isVideo.value) return
    const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLImageElement | null
    const source = options.sourceRect !== undefined
      ? options.sourceRect
      : (img ? img.getBoundingClientRect() : null)
    let scale = clampOverlayScale(options.scale ?? 1)
    let x = Number.isFinite(options.x) ? (options.x as number) : 0
    let y = Number.isFinite(options.y) ? (options.y as number) : 0

    if (options.mapSourceRect && hasBox(source)) {
      const center = { x: source.left + source.width / 2, y: source.top + source.height / 2 }
      const mapped = mapSourceRectToOverlay({
        sourceRect: source,
        naturalWidth: img?.naturalWidth ?? 0,
        naturalHeight: img?.naturalHeight ?? 0,
        viewport: readViewport(),
        anchorScreen: center,
        currentScreen: center,
        ratio: options.ratio ?? 1,
      })
      if (mapped) {
        scale = mapped.scale
        x = mapped.x
        y = mapped.y
      }
    }

    flipSourceRect.value = hasBox(source) ? (source as DOMRect) : null
    flipTargetRect.value = null
    flipActive.value = false
    flipNoTransition.value = false
    overlayExiting.value = false
    overlayScale.value = scale
    overlayX.value = x
    overlayY.value = y
    isZoomed.value = true
    clearGestureFlags()
    document.body.style.overflow = 'hidden'
    toolbarPos.value = { ...TOOLBAR_POS }
    nextTick(() => {
      const canvasEl = document.querySelector('.zoom-overlay-canvas') as HTMLElement | null
      if (!canvasEl || !hasBox(flipSourceRect.value)) return
      const target = canvasEl.getBoundingClientRect()
      if (!hasBox(target)) return
      flipTargetRect.value = target
      flipActive.value = true
      flipNoTransition.value = true
      requestAnimationFrame(() => {
        flipNoTransition.value = false
        void document.body.offsetHeight
        flipActive.value = false
      })
    })
  }

  function exitZoom() {
    if (overlayExiting.value) return
    overlayExiting.value = true
    flipActive.value = false
    flipNoTransition.value = false
    clearGestureFlags()
    setTimeout(() => {
      overlayExiting.value = false
      isZoomed.value = false
      flipSourceRect.value = null
      flipTargetRect.value = null
      overlayScale.value = 1
      overlayX.value = 0
      overlayY.value = 0
      clearGestureFlags()
      document.body.style.overflow = ''
    }, 200)
  }

  function toggleZoom() {
    if (isVideo.value) return
    if (isZoomed.value) { exitZoom(); return }
    enterZoomAt({ mapSourceRect: true, ratio: 1 })
  }

  /** Zoom around an explicit focal (viewport-centre relative). Without one the
   *  current pan is kept, so scale happens around the panned canvas centre —
   *  never a forced recenter. */
  function zoomIn(focal?: ZoomPoint | null) {
    if (isZoomed.value) {
      const oldScale = overlayScale.value
      const nextScale = clampOverlayScale(oldScale * 1.4)
      if (focal && Number.isFinite(focal.x) && Number.isFinite(focal.y)) {
        const pan = zoomPanAroundFocal(overlayX.value, overlayY.value, oldScale, focal, nextScale)
        overlayX.value = pan.x
        overlayY.value = pan.y
      }
      overlayScale.value = nextScale
      triggerPulse()
    } else {
      toggleZoom()
    }
  }
  function zoomOut(focal?: ZoomPoint | null) {
    if (isZoomed.value) {
      const oldScale = overlayScale.value
      const nextScale = clampOverlayScale(oldScale / 1.4)
      if (focal && Number.isFinite(focal.x) && Number.isFinite(focal.y)) {
        const pan = zoomPanAroundFocal(overlayX.value, overlayY.value, oldScale, focal, nextScale)
        overlayX.value = pan.x
        overlayY.value = pan.y
      }
      overlayScale.value = nextScale
      if (overlayScale.value <= MIN_OVERLAY_SCALE) exitZoom()
    } else {
      enterZoomAt({ mapSourceRect: true, ratio: 0.7, scale: 0.7 })
    }
  }

  /** Reset to centred fit: pan 0,0 + scale 1. The canvas' own CSS transition
   *  (0.3s cubic-bezier) animates the move; gesture flags are cleared first so
   *  a `transition:none` drag/pinch class cannot make it teleport. */
  function resetZoomToOriginal() {
    if (isZoomed.value) {
      clearGestureFlags()
      flipActive.value = false
      flipNoTransition.value = false
      flipSourceRect.value = null
      flipTargetRect.value = null
      overlayScale.value = 1
      overlayX.value = 0
      overlayY.value = 0
      toolbarPos.value = { ...TOOLBAR_POS }
    } else {
      const img = mediaRef.value?.querySelector('img') as HTMLImageElement | null
      if (img && img.naturalWidth) sizeLb(img.naturalWidth, img.naturalHeight)
      nextTick(scheduleToolbarPos)
    }
  }

  /** Apply an absolute overlay transform (pinch math lives in the host). */
  function setOverlayTransform(scale: number, x: number, y: number): void {
    overlayScale.value = clampOverlayScale(scale)
    overlayX.value = Number.isFinite(x) ? x : 0
    overlayY.value = Number.isFinite(y) ? y : 0
  }

  function setOverlayDragging(value: boolean): void {
    isDragging.value = value
  }

  function setOverlayPinching(value: boolean): void {
    isPinching.value = value
  }

  function triggerPulse() {
    pulseActive.value = true
    setTimeout(() => { pulseActive.value = false }, 250)
  }

  return {
    isZoomed, overlayScale, overlayX, overlayY, isDragging, isPinching,
    flipActive, flipNoTransition, flipSourceRect, flipTargetRect, overlayExiting,
    toolbarPos, pulseActive, zoomPercent, overlayTransform,
    resetZoom, exitZoom, toggleZoom, zoomIn, zoomOut, resetZoomToOriginal,
    enterZoomAt, setOverlayTransform, setOverlayDragging, setOverlayPinching,
    triggerPulse,
  }
}
