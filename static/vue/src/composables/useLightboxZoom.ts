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
}

export interface ZoomEntryOptions {
  /** Box of the photo we are zooming away from (FLIP source). */
  sourceRect?: DOMRect | null
  /** Initial overlay zoom (`1` = fit, same unit as `zoomPercent`). */
  scale?: number
  /** Initial overlay pan, in the overlay canvas' centred coordinate space. */
  x?: number
  y?: number
}

const MIN_OVERLAY_SCALE = 0.3
const MAX_OVERLAY_SCALE = 10
const TOOLBAR_POS = { bottom: '8px', left: '50%', translate: '-50% 0' }

function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1
  return Math.max(MIN_OVERLAY_SCALE, Math.min(MAX_OVERLAY_SCALE, scale))
}

function hasBox(rect: DOMRect | null | undefined): rect is DOMRect {
  return !!rect
    && Number.isFinite(rect.left)
    && Number.isFinite(rect.top)
    && Number.isFinite(rect.width)
    && Number.isFinite(rect.height)
    && rect.width > 0
    && rect.height > 0
}

export function useLightboxZoom(deps: LightboxZoomDeps) {
  const { mediaRef, isVideo, sizeLb, scheduleToolbarPos } = deps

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

  /**
   * Enter the zoom overlay at an explicit scale/pan (used by toggle, zoom-out
   * and the desktop touch pinch). The FLIP from the current photo rect runs on
   * the next tick, exactly like the toolbar zoom button.
   */
  function enterZoomAt(options: ZoomEntryOptions = {}): void {
    if (isVideo.value) return
    const img = mediaRef.value?.querySelector('img.zoom-fit') as HTMLElement | null
    const source = options.sourceRect !== undefined
      ? options.sourceRect
      : (img ? img.getBoundingClientRect() : null)
    flipSourceRect.value = source
    flipTargetRect.value = null
    flipActive.value = false
    flipNoTransition.value = false
    overlayExiting.value = false
    overlayScale.value = clampScale(options.scale ?? 1)
    overlayX.value = Number.isFinite(options.x) ? (options.x as number) : 0
    overlayY.value = Number.isFinite(options.y) ? (options.y as number) : 0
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
    enterZoomAt()
  }

  function zoomIn() {
    if (isZoomed.value) {
      overlayScale.value = Math.min(MAX_OVERLAY_SCALE, overlayScale.value * 1.4)
      triggerPulse()
    } else {
      toggleZoom()
    }
  }
  function zoomOut() {
    if (isZoomed.value) {
      overlayScale.value = Math.max(MIN_OVERLAY_SCALE, overlayScale.value / 1.4)
      if (overlayScale.value <= MIN_OVERLAY_SCALE) exitZoom()
    } else {
      enterZoomAt({ scale: 0.7 })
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
    overlayScale.value = clampScale(scale)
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
