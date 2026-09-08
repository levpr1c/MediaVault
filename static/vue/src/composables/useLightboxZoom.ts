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

export function useLightboxZoom(deps: LightboxZoomDeps) {
  const { mediaRef, isVideo, sizeLb, scheduleToolbarPos } = deps

  const isZoomed = ref(false)
  const overlayScale = ref(1)
  const overlayX = ref(0)
  const overlayY = ref(0)
  const isDragging = ref(false)
  let dragState: { startX: number; startY: number; scrollLeft: number; scrollTop: number; startPanX: number; startPanY: number; grabbed: boolean } | null = null
  const pulseActive = ref(false)
  const toolbarPos = ref<Record<string, string>>({ bottom: '8px', left: '50%', transform: 'translateX(-50%)' })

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

  return {
    isZoomed, overlayScale, overlayX, overlayY, isDragging,
    flipActive, flipNoTransition, flipSourceRect, flipTargetRect, overlayExiting,
    toolbarPos, pulseActive, zoomPercent, overlayTransform,
    resetZoom, exitZoom, toggleZoom, zoomIn, zoomOut, resetZoomToOriginal, triggerPulse,
  }
}
