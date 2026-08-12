<script setup lang="ts">
/**
 * FileViewerModal — вьюер-модалка файла из Recent activity (Admin, F2).
 *
 * Обёртка над shared/viewer/ComicViewer.vue: вместо window.open(mediaUrl, '_blank')
 * файл открывается внутри админки. Один файл = одна страница ридера:
 * pages = [{ id: 0, file_path: file.path, page_number: 1 }] — ComicViewer сам
 * определяет видео ПО РАСШИРЕНИЮ path (.mp4/.webm/.mov/.avi/.mkv) и рендерит
 * <video controls preload="metadata">; картинки — как в лайтбоксе.
 *
 * Закрытие: Esc, клик по подложке (@click.self), кнопка X в шапке.
 * ⚠ Esc-гвард: у ComicViewer'а СВОЙ window keydown (←/→/Space/зум, Esc —
 * закрыть зум). Оба обработчика срабатывают на Escape; обработчик модалки
 * зарегистрирован раньше, поэтому при открытом зум-оверлее (дочерний элемент
 * .cv-zoom-overlay) Esc закрывает ТОЛЬКО зум, а не модалку (тот же паттерн,
 * что в mediavault/ComicViewerModal).
 */
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhX } from '@phosphor-icons/vue'
import ComicViewer from '../../shared/viewer/ComicViewer.vue'
import type { ComicPage } from '../../shared/viewer/types'

/** Файл для просмотра (проп модалки); null = закрыта. */
export interface ViewerFile {
  path: string
  filename: string
}

const props = defineProps<{
  file: ViewerFile | null
}>()

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()

/* Один файл — одна страница ридера. id=0: API его не отдаёт, ридеру не нужен
   (см. shared/viewer/types.ts — загрузчики маппят ответ так же). */
const pages = computed<ComicPage[]>(() =>
  props.file ? [{ id: 0, file_path: props.file.path, page_number: 1 }] : [],
)

function close(): void {
  emit('close')
}

/* ─── Esc: гвард против зум-оверлея ComicViewer ─── */
function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  if (props.file === null) return
  if (document.querySelector('.cv-zoom-overlay')) return // зум закрывает Esc первым
  close()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})

/* ─── Scroll-lock body при открытии ─── */
watch(
  () => props.file,
  (file) => {
    document.body.style.overflow = file ? 'hidden' : ''
  },
  { immediate: true },
)
</script>

<template>
  <Teleport to="body">
    <Transition name="fvm-modal">
      <div v-if="file" class="fvm-backdrop" @click.self="close">
        <div class="fvm-panel" role="dialog" aria-modal="true" :aria-label="file.filename">
          <!-- ── Шапка: имя файла + закрыть ── -->
          <header class="fvm-header">
            <span class="fvm-title" :title="file.filename">{{ file.filename }}</span>
            <button
              class="fvm-btn fvm-btn--icon fvm-close"
              type="button"
              :aria-label="t('mv.modal.close', 'Close')"
              :title="t('mv.modal.close', 'Close')"
              @click="close"
            >
              <PhX :size="18" weight="bold" />
            </button>
          </header>

          <!-- ── Ридер ── -->
          <div class="fvm-body">
            <ComicViewer :pages="pages" :title="file.filename" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* ─── Подложка ─── */
.fvm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.72);
  backdrop-filter: blur(6px);
}

/* ─── Панель ─── */
.fvm-panel {
  display: flex;
  flex-direction: column;
  width: min(96vw, 1400px);
  height: min(92vh, 920px);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--bg);
  border: 1px solid var(--border);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  color: var(--text);
}

/* ─── Шапка ─── */
.fvm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  height: 48px;
  padding: 0 12px 0 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.fvm-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.fvm-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.fvm-btn:hover {
  background: var(--surface3);
  border-color: var(--border-light);
  color: var(--text);
}

.fvm-btn--icon {
  width: 30px;
  padding: 0;
  justify-content: center;
}

/* ─── Ридер ─── */
.fvm-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.fvm-body :deep(.cv-root) {
  flex: 1 1 auto;
  min-height: 0;
}

/* ─── Transition (модалка) ─── */
.fvm-modal-enter-active,
.fvm-modal-leave-active {
  transition: opacity 0.2s ease;
}

.fvm-modal-enter-active .fvm-panel,
.fvm-modal-leave-active .fvm-panel {
  transition: transform 0.2s ease;
}

.fvm-modal-enter-from,
.fvm-modal-leave-to {
  opacity: 0;
}

.fvm-modal-enter-from .fvm-panel,
.fvm-modal-leave-to .fvm-panel {
  transform: scale(0.985);
}

@media (prefers-reduced-motion: reduce) {
  .fvm-modal-enter-active,
  .fvm-modal-leave-active,
  .fvm-modal-enter-active .fvm-panel,
  .fvm-modal-leave-active .fvm-panel {
    animation: none !important;
    transition: none !important;
  }
}
</style>
