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
 * Навигация: ←/→ листают файлы переданного списка (clamp, НЕ wrap).
 * ⚠ Зум-гвард: у ComicViewer'а СВОЙ window keydown (←/→/Space/зум, Esc —
 * закрыть зум). Оба обработчика срабатывают на одно и то же событие;
 * обработчик модалки зарегистрирован раньше, поэтому при открытом
 * зум-оверлее (дочерний элемент .cv-zoom-overlay) Esc закрывает ТОЛЬКО зум,
 * а стрелки НЕ листают файлы (тот же паттерн, что в mediavault/ComicViewerModal).
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhX } from '@phosphor-icons/vue'
import ComicViewer from '../../shared/viewer/ComicViewer.vue'
import ModalShell from '../../shared/modal/ModalShell.vue'
import type { ComicPage } from '../../shared/viewer/types'

/** Файл из recent-активности: путь + имя (для шапки и alt-текста). */
export interface ViewerFile {
  path: string
  filename: string
}

const props = defineProps<{
  /** Полный список файлов recent-активности; пустой = модалка закрыта. */
  files: ViewerFile[]
  /** Индекс открытого файла в `files` (задаётся родителем при открытии). */
  initialIndex: number
}>()

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()

/* Текущий индекс: стрелки ←/→ меняют его (clamp к [0, files.length-1]). */
const currentIndex = ref(props.initialIndex)

/* Текущий файл; null = модалка закрыта (пустой список / индекс вне границ). */
const currentFile = computed<ViewerFile | null>(() => props.files[currentIndex.value] ?? null)

/* Один файл — одна страница ридера. id=0: API его не отдаёт, ридеру не нужен
   (см. shared/viewer/types.ts — загрузчики маппят ответ так же). */
const pages = computed<ComicPage[]>(() => {
  const file = currentFile.value
  return file ? [{ id: 0, file_path: file.path, page_number: 1 }] : []
})

function close(): void {
  emit('close')
}

/* ─── Клавиатура: Esc закрывает, ←/→ листают файлы ─── */
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (!currentFile.value) return
    if (document.querySelector('.cv-zoom-overlay')) return // зум закрывает Esc первым
    close()
    return
  }
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
  if (!currentFile.value) return
  if (document.querySelector('.cv-zoom-overlay')) return // зум владеет стрелками (тот же гвард)
  e.preventDefault()
  currentIndex.value =
    e.key === 'ArrowRight'
      ? Math.min(currentIndex.value + 1, props.files.length - 1)
      : Math.max(currentIndex.value - 1, 0)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})

/* ─── Открытие: сброс позиции ТОЛЬКО при смене initialIndex ───
   Родитель меняет initialIndex, когда открывает ДРУГОЙ файл. Рефреш
   дашборда заменяет массив files (новый identity) при НЕИЗМЕННОМ
   initialIndex — позиция листания стрелками не должна сбрасываться
   (watch(files) перепрыгивал вьюер обратно на кликнутый файл, F3-баг). */
watch(
  () => props.initialIndex,
  (idx) => {
    currentIndex.value = Math.min(Math.max(0, idx), Math.max(0, props.files.length - 1))
  },
  { immediate: true },
)

/* ─── Scroll-lock body, пока модалка открыта (files не пуст) ─── */
watch(
  () => props.files,
  (files) => {
    document.body.style.overflow = files.length > 0 ? 'hidden' : ''
  },
  { immediate: true },
)
</script>

<template>
  <Teleport to="body">
    <Transition name="fvm-modal">
      <ModalShell
        v-if="currentFile" overlay-class="fvm-backdrop" panel-class="fvm-panel"
        :close-on-backdrop="true" :dialog-label="currentFile.filename" @close="close"
      >
          <!-- ── Шапка: имя файла + закрыть ── -->
          <header class="fvm-header">
            <span class="fvm-title" :title="currentFile.filename">{{ currentFile.filename }}</span>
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
            <ComicViewer :pages="pages" :title="currentFile.filename" />
          </div>
      </ModalShell>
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
