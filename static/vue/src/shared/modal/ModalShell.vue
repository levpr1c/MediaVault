<script setup lang="ts">
/**
 * ModalShell — базовая модалка (P6).
 * Оверлей + панель + опциональные Esc/backdrop/scroll-lock (всё выключено
 * по умолчанию, чтобы миграция не меняла поведение).
 *
 * `motionPreset` (необязательный) включает анимацию оверлея и панели через motion-v.
 * Пресет приходит из `shared/modal/useModalMotion.ts` и обязан быть один на всё
 * семейство; без него разметка остаётся прежней (два голых div'а), поэтому
 * модалки, которые никогда не анимировались (Duplicates/Samples/UserAdd),
 * не меняют поведение. Анимировать узел, который живёт ВНУТРИ этого
 * компонента, можно только так: `AnimatePresence` снаружи находит зарегистри-
 * рованные motion-состояния по DOM-вложенности, поэтому exit-фаза держит
 * узел в дереве до её конца.
 */
import { onMounted, onUnmounted } from 'vue'
import { motion } from 'motion-v'
import type { ModalMotion } from './useModalMotion'

const props = withDefaults(
  defineProps<{
    overlayClass?: string | string[]
    panelClass?: string | string[]
    closeOnBackdrop?: boolean
    closeOnEsc?: boolean
    lockScroll?: boolean
    dialogLabel?: string | null
    motionPreset?: ModalMotion | null
  }>(),
  {
    overlayClass: '',
    panelClass: '',
    closeOnBackdrop: false,
    closeOnEsc: false,
    lockScroll: false,
    dialogLabel: null,
    motionPreset: null,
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
  <motion.div
    v-if="motionPreset"
    class="mv-modal-overlay" :class="overlayClass" @click="onBackdrop"
    :initial="motionPreset.overlay.value.initial"
    :animate="motionPreset.overlay.value.animate"
    :exit="motionPreset.overlay.value.exit"
    :transition="motionPreset.overlay.value.transition"
  >
    <motion.div
      class="mv-modal-panel" :class="panelClass"
      :role="dialogLabel !== null ? 'dialog' : undefined"
      :aria-modal="dialogLabel !== null ? 'true' : undefined"
      :aria-label="dialogLabel ?? undefined"
      :initial="motionPreset.panel.value.initial"
      :animate="motionPreset.panel.value.animate"
      :exit="motionPreset.panel.value.exit"
      :transition="motionPreset.panel.value.transition"
    >
      <slot />
    </motion.div>
  </motion.div>
  <div v-else class="mv-modal-overlay" :class="overlayClass" @click="onBackdrop">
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
