<script setup lang="ts">
/**
 * ModalShell — базовая модалка (P6).
 * Оверлей + панель + опциональные Esc/backdrop/scroll-lock (всё выключено
 * по умолчанию, чтобы миграция не меняла поведение).
 */
import { onMounted, onUnmounted } from 'vue'

const props = withDefaults(
  defineProps<{
    overlayClass?: string | string[]
    panelClass?: string | string[]
    closeOnBackdrop?: boolean
    closeOnEsc?: boolean
    lockScroll?: boolean
    dialogLabel?: string | null
  }>(),
  {
    overlayClass: '',
    panelClass: '',
    closeOnBackdrop: false,
    closeOnEsc: false,
    lockScroll: false,
    dialogLabel: null,
  },
)

const emit = defineEmits<{
  close: []
}>()

function onBackdrop(e: MouseEvent): void {
  if (props.closeOnBackdrop && e.target === e.currentTarget) emit('close')
}

function onKey(e: KeyboardEvent): void {
  if (props.closeOnEsc && e.key === 'Escape') emit('close')
}

onMounted(() => {
  if (props.lockScroll) document.body.style.overflow = 'hidden'
  window.addEventListener('keydown', onKey)
})
onUnmounted(() => {
  if (props.lockScroll) document.body.style.overflow = ''
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div class="mv-modal-overlay" :class="overlayClass" @click="onBackdrop">
    <div
      class="mv-modal-panel" :class="panelClass"
      :role="dialogLabel !== null ? 'dialog' : undefined"
      :aria-modal="dialogLabel !== null ? 'true' : undefined"
      :aria-label="dialogLabel ?? undefined"
    >
      <slot />
    </div>
  </div>
</template>
