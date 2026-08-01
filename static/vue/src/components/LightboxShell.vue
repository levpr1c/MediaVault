<script setup lang="ts">
/**
 * LightboxShell — Renderless keyboard + fullscreenchange handler.
 *
 * This component renders NO DOM. It registers document-level event
 * listeners on mount and emits navigation/zoom/slideshow/escape events
 * to the parent Lightbox.vue. Escape is emitted (not handled) so the
 * parent can dispatch: zoom → exit zoom, fullscreen → ignore, else close.
 */
import { onMounted, onUnmounted, inject } from 'vue'
import { MEDIA_URL_FN_KEY } from '../composables/useMediaUrl'

defineOptions({ name: 'LightboxShell' })

const props = defineProps<{
  isOpen: boolean
  prefix: string
  mode: 'manga' | 'gallery' | 'default'
  isVideo: boolean
  isZoomed: boolean
}>()

const emit = defineEmits<{
  'page-up': []
  'page-down': []
  'fullscreen-change': [isFullscreen: boolean]
  'navigate-prev': []
  'navigate-next': []
  'zoom-in': []
  'zoom-out': []
  'zoom-reset': []
  'toggle-slideshow': []
  'go-first': []
  'go-last': []
  'escape': []
  'toggle-help': []
  'video-toggle-play': []
}>()

// Inject media URL function from parent (optional)
const _mediaUrlFn = inject(MEDIA_URL_FN_KEY, null)

function onKeydown(e: KeyboardEvent) {
  if (!props.isOpen) return
  if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') return
  // Escape: emit to parent; parent handles zoom/fullscreen/close dispatch
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('escape')
    return
  }
  // Dispatch by mode
  if (props.mode === 'manga' || props.mode === 'gallery') {
    if (e.key === 'ArrowLeft') { e.preventDefault(); emit('navigate-prev'); return }
    if (e.key === 'ArrowRight') { e.preventDefault(); emit('navigate-next'); return }
    if (e.key === 'PageUp') { e.preventDefault(); emit('page-up'); return }
    if (e.key === 'PageDown') { e.preventDefault(); emit('page-down'); return }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); emit('zoom-in'); return }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); emit('zoom-out'); return }
    if (e.key === '0') { e.preventDefault(); emit('zoom-reset'); return }
    if (e.key === ' ') { e.preventDefault(); if (props.isVideo) emit('video-toggle-play'); return }
    if (e.key === 'Home') { e.preventDefault(); emit('go-first'); return }
    if (e.key === 'End') { e.preventDefault(); emit('go-last'); return }
    if (e.key === '?' || e.key === '/') { e.preventDefault(); emit('toggle-help'); return }
    return
  }
  // Default mode
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); emit('navigate-prev'); return }
  if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); emit('navigate-next'); return }
  if (e.key === '+' || e.key === '=') { e.preventDefault(); emit('zoom-in'); return }
  if (e.key === '-' || e.key === '_') { e.preventDefault(); emit('zoom-out'); return }
  if (e.key === '0') { e.preventDefault(); emit('zoom-reset'); return }
  if (e.key === 's' || e.key === 'S') { e.preventDefault(); emit('toggle-slideshow'); return }
  if (e.key === 'Home') { e.preventDefault(); emit('go-first'); return }
  if (e.key === 'End') { e.preventDefault(); emit('go-last'); return }
  if (e.key === ' ' && props.isVideo) { e.preventDefault(); emit('video-toggle-play'); return }
  if (e.key === '?' || e.key === '/') { e.preventDefault(); emit('toggle-help'); return }
}

function onFullscreenChange() {
  emit('fullscreen-change', !!document.fullscreenElement)
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('fullscreenchange', onFullscreenChange)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
})
</script>

<!-- Renderless — no template, no DOM. -->
