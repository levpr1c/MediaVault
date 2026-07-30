<script setup lang="ts">
import { onMounted, onUnmounted, inject } from 'vue'
import { MEDIA_URL_FN_KEY } from '../composables/useMediaUrl'

defineOptions({ name: 'LightboxShell' })

const props = defineProps<{
  isOpen: boolean
  onClose: () => void
  prefix: string
  mode: 'manga' | 'gallery' | 'default'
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
}>()

// Inject media URL function from parent (optional)
const _mediaUrlFn = inject(MEDIA_URL_FN_KEY, null)

function onKeydown(e: KeyboardEvent) {
  if (!props.isOpen) return
  if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') return
  // Escape guard: let browser handle fullscreen exit
  if (e.key === 'Escape') {
    if (document.fullscreenElement) return
    e.preventDefault()
    props.onClose()
    return
  }
  // Dispatch by mode
  if (props.mode === 'manga' || props.mode === 'gallery') {
    if (e.key === 'PageUp') { e.preventDefault(); emit('page-up'); return }
    if (e.key === 'PageDown') { e.preventDefault(); emit('page-down'); return }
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

<template>
  <Teleport to="body">
    <div
      v-if="isOpen"
      class="lightbox-overlay"
      @click.self="onClose"
    >
      <div class="lightbox-container">
        <slot />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.lightbox-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.85);
  transition: opacity 0.2s ease;
}
.lightbox-container {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
