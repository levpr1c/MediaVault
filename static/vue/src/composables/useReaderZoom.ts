import { computed, ref, watch, type ComputedRef } from 'vue'
import type { ComicPage } from '../shared/viewer/types'

/**
 * Зум-оверлей ридера (lightbox + spread; паттерн Lightbox.vue: overlay drag + wheel).
 * Extracted from shared/viewer/ComicViewer.vue verbatim.
 */
export function useReaderZoom(deps: {
  currentPageData: ComputedRef<ComicPage | null>
  isVideoPage: (page: ComicPage | null | undefined) => boolean
  pageUrl: (page: ComicPage) => string
}) {
  const { currentPageData, isVideoPage, pageUrl } = deps

  const zoomOpen = ref(false)
  const zoomScale = ref(1)
  const zoomX = ref(0)
  const zoomY = ref(0)
  const dragging = ref(false)
  /** Страница, открытая в зум из разворота (в lightbox — null → текущая страница). */
  const zoomTarget = ref<ComicPage | null>(null)

  // Центрирование обеспечивает flex-оверлей (.cv-zoom-overlay), поэтому
  // translate содержит ТОЛЬКО drag-смещение (zoomX/zoomY). Старый
  // translate(-50%, -50%) конфликтовал с flex-центром → картинка уезжала
  // в левый верхний угол (C4).
  const zoomStyle = computed(() => ({
    transform: `translate(${zoomX.value}px, ${zoomY.value}px) scale(${zoomScale.value})`,
  }))

  function openZoom(): void {
    // Видео зум не открывает (F1): у него нативные controls, оверлей бесполезен.
    if (isVideoPage(currentPageData.value)) return
    zoomTarget.value = null
    zoomScale.value = 1
    zoomX.value = 0
    zoomY.value = 0
    zoomOpen.value = true
  }

  /** Зум конкретной страницы (клик по картинке в развороте). */
  function openZoomFor(page: ComicPage): void {
    if (isVideoPage(page)) return
    zoomTarget.value = page
    zoomScale.value = 1
    zoomX.value = 0
    zoomY.value = 0
    zoomOpen.value = true
  }

  const zoomImgSrc = computed(() => {
    const target = zoomTarget.value ?? currentPageData.value
    return target ? pageUrl(target) : ''
  })

  function closeZoom(): void {
    zoomOpen.value = false
  }

  function zoomIn(): void {
    if (!zoomOpen.value) {
      openZoom()
      return
    }
    zoomScale.value = Math.min(10, zoomScale.value * 1.4)
  }

  function zoomOut(): void {
    if (!zoomOpen.value) return
    const next = Math.max(0.3, zoomScale.value / 1.4)
    if (next <= 0.3) {
      closeZoom()
      return
    }
    zoomScale.value = next
  }

  let dragActive = false
  let dragMoved = false
  let dragStartX = 0
  let dragStartY = 0

  function onZoomDown(e: MouseEvent): void {
    if (e.button !== 0) return
    dragActive = true
    dragMoved = false
    dragStartX = e.clientX
    dragStartY = e.clientY
    dragging.value = true
    e.preventDefault()
  }

  function onZoomMove(e: MouseEvent): void {
    if (!dragActive) return
    const dx = e.clientX - dragStartX
    const dy = e.clientY - dragStartY
    if (!dragMoved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) dragMoved = true
    if (dragMoved) {
      zoomX.value += dx / zoomScale.value
      zoomY.value += dy / zoomScale.value
      dragStartX = e.clientX
      dragStartY = e.clientY
    }
  }

  function onZoomUp(): void {
    if (dragActive && !dragMoved) closeZoom()
    dragActive = false
    dragMoved = false
    dragging.value = false
  }

  function onZoomWheel(e: WheelEvent): void {
    e.preventDefault()
    const factor = e.deltaY > 0 ? 0.9 : 1.1
    const next = Math.max(0.3, Math.min(10, zoomScale.value * factor))
    if (next <= 0.3) {
      closeZoom()
      return
    }
    const img = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('.cv-zoom-img')
    if (img && Number.isFinite(e.clientX)) {
      const rect = img.getBoundingClientRect()
      // Зум к курсору: координаты могут быть недоступны в headless/тестах.
      if (Number.isFinite(rect.width) && rect.width > 0) {
        const mx = e.clientX - rect.left - rect.width / 2
        const my = e.clientY - rect.top - rect.height / 2
        zoomX.value = mx - (mx - zoomX.value) * (next / zoomScale.value)
        zoomY.value = my - (my - zoomY.value) * (next / zoomScale.value)
      }
    }
    zoomScale.value = next
  }

  watch(zoomOpen, (open) => {
    document.body.style.overflow = open ? 'hidden' : ''
  })

  return {
    zoomOpen, zoomScale, zoomX, zoomY, dragging, zoomTarget,
    zoomStyle, zoomImgSrc,
    openZoom, openZoomFor, closeZoom, zoomIn, zoomOut,
    onZoomDown, onZoomMove, onZoomUp, onZoomWheel,
  }
}
