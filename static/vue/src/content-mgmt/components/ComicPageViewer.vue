<script setup lang="ts">
// Полноэкранный просмотр страницы комикса (F5).
// Используется ComicsEditorView (превью страницы) и TagManagerView (таб
// «Комиксы»). Read-only: управление тегами остаётся за вызывающим вью.
//
// Props:
//   pageUrl — URL страницы (через /api/thumbnail?path= или /api/media?path=)
//   title   — название комикса (опционально)
// Emits:
//   close   — запрос закрытия просмотра
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { PhX, PhPlus, PhMinus } from '@phosphor-icons/vue'

const props = defineProps<{
  pageUrl: string | undefined
  title?: string
}>()

const emit = defineEmits<{
  close: []
}>()

// ── Масштаб ─────────────────────────────────────────────────────

const zoom = ref(1)
const MIN_ZOOM = 0.5
const MAX_ZOOM = 5
const ZOOM_STEP = 0.2

function zoomIn(): void {
  zoom.value = Math.min(MAX_ZOOM, Math.round((zoom.value + ZOOM_STEP) * 10) / 10)
}

function zoomOut(): void {
  zoom.value = Math.max(MIN_ZOOM, Math.round((zoom.value - ZOOM_STEP) * 10) / 10)
}

function resetZoom(): void {
  zoom.value = 1
}

function onWheel(e: WheelEvent): void {
  const next = zoom.value + (e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP)
  zoom.value = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(next * 10) / 10))
}

// ── Клавиатура ──────────────────────────────────────────────────

function isEditableTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false
  const tag = t.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable
}

function onKeydown(e: KeyboardEvent): void {
  if (isEditableTarget(e.target)) return
  switch (e.key) {
    case 'Escape':
      e.preventDefault()
      emit('close')
      break
    case '+':
    case '=':
      e.preventDefault()
      zoomIn()
      break
    case '-':
    case '_':
      e.preventDefault()
      zoomOut()
      break
    case '0':
      e.preventDefault()
      resetZoom()
      break
  }
}

// ── Сброс зума при смене страницы ───────────────────────────────

watch(() => props.pageUrl, () => resetZoom())

// ── Жизненный цикл ──────────────────────────────────────────────

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  // Блокируем скролл фона под просмотром
  document.body.style.overflow = 'hidden'
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})
</script>

<template>
  <Teleport to="body">
    <div class="cpv-overlay" @click.self="emit('close')">
      <div class="cpv-topbar">
        <span class="cpv-title">{{ title || '' }}</span>
        <div class="cpv-zoom-controls">
          <button
            class="cpv-btn"
            type="button"
            :title="'Уменьшить ( - )'"
            :disabled="zoom <= MIN_ZOOM"
            @click="zoomOut"
          >
            <PhMinus :size="16" />
          </button>
          <button class="cpv-zoom-value" type="button" title="Сброс ( 0 )" @click="resetZoom">
            {{ Math.round(zoom * 100) }}%
          </button>
          <button
            class="cpv-btn"
            type="button"
            :title="'Увеличить ( + )'"
            :disabled="zoom >= MAX_ZOOM"
            @click="zoomIn"
          >
            <PhPlus :size="16" />
          </button>
        </div>
        <button class="cpv-btn cpv-close" type="button" title="Закрыть ( Esc )" @click="emit('close')">
          <PhX :size="18" />
        </button>
      </div>

      <div class="cpv-scroll" @wheel.prevent="onWheel">
        <div class="cpv-stage" :style="{ transform: `scale(${zoom})` }">
          <img
            v-if="pageUrl"
            :src="pageUrl"
            class="cpv-image"
            alt=""
            draggable="false"
          />
          <div v-else class="cpv-empty">
            <span>Нет изображения</span>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.cpv-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 10000);
  background: var(--overlay, rgba(0, 0, 0, 0.92));
  display: flex;
  flex-direction: column;
  animation: cpv-fade 0.2s ease;
}

@keyframes cpv-fade {
  from { opacity: 0; }
  to   { opacity: 1; }
}

.cpv-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.cpv-title {
  flex: 1;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cpv-zoom-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}

.cpv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: all 0.15s;
}

.cpv-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--text);
}

.cpv-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.cpv-close:hover:not(:disabled) {
  border-color: var(--danger);
  color: var(--danger);
}

.cpv-zoom-value {
  min-width: 52px;
  padding: 0 8px;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}

.cpv-zoom-value:hover {
  border-color: var(--accent);
  color: var(--text);
}

.cpv-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.cpv-stage {
  transition: transform 0.15s ease;
  line-height: 0;
}

.cpv-image {
  max-width: 90vw;
  max-height: 85vh;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
}

.cpv-empty {
  color: var(--text2);
  font-size: 14px;
  padding: 40px;
}
</style>
