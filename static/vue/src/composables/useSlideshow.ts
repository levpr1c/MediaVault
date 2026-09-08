import { ref } from 'vue'

/**
 * Slideshow state machine for the Lightbox.
 *
 * Owns the active flag + timer and advances via the injected navigateNext.
 * Extracted from Lightbox.vue verbatim.
 */
export function useSlideshow(deps: {
  isOpen: () => boolean
  navigateNext: () => void
  intervalMs: number
}) {
  const { isOpen, navigateNext, intervalMs } = deps
  const slideshowActive = ref(false)
  let slideshowTimer: ReturnType<typeof setTimeout> | null = null

  function scheduleSlideshowNext() {
    if (slideshowTimer) clearTimeout(slideshowTimer)
    slideshowTimer = setTimeout(() => {
      if (!isOpen() || !slideshowActive.value) return
      navigateNext()
      scheduleSlideshowNext()
    }, intervalMs)
  }
  function startSlideshow() { slideshowActive.value = true; scheduleSlideshowNext() }
  function stopSlideshow() {
    slideshowActive.value = false
    if (slideshowTimer) { clearTimeout(slideshowTimer); slideshowTimer = null }
  }
  function toggleSlideshow() {
    if (slideshowActive.value) stopSlideshow(); else startSlideshow()
  }

  return { slideshowActive, startSlideshow, stopSlideshow, toggleSlideshow, scheduleSlideshowNext }
}
