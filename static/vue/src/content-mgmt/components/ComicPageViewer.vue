<script setup lang="ts">
// Полноэкранный просмотр страницы комикса (F3: обёртка над shared-вьюером).
// Используется ComicsEditorView (превью страницы) и TagManagerView (таб
// «Комиксы»). Read-only: управление тегами остаётся за вызывающим вью.
//
// Обёртка над shared/viewer/ComicViewer.vue (F1): из pageUrl (URL вида
// /api/media?path=… или /api/thumbnail?path=…) извлекается file_path, и
// страница передаётся вьюеру как pages=[{id:0, file_path, page_number:1}].
// Shared-вьюер сам строит src=/api/media?path=… (полное разрешение вместо
// миниатюры) и рендерит видео-страницы (по расширению path) как
// <video controls>; зум/навигация — тоже его. Копипасты нет: только импорт.
//
// Props:
//   pageUrl — URL страницы (через /api/thumbnail?path= или /api/media?path=)
//   title   — название комикса (опционально)
// Emits:
//   close   — запрос закрытия просмотра
//
// ⚠ Esc-гвард: у ComicViewer СВОЙ window keydown (Esc закрывает зум-оверлей).
// Обработчик обёртки зарегистрирован раньше (document до window), поэтому при
// открытом .cv-zoom-overlay Esc закрывает ТОЛЬКО зум, а не просмотр
// (паттерн mediavault/components/ComicViewerModal.vue).
import { computed, onMounted, onUnmounted } from 'vue'
import { PhX } from '@phosphor-icons/vue'
import ComicViewer from '../../shared/viewer/ComicViewer.vue'
import type { ComicPage } from '../../shared/viewer/types'

const props = defineProps<{
  pageUrl: string | undefined
  title?: string
}>()

const emit = defineEmits<{
  close: []
}>()

/** file_path из pageUrl: достаёт `path` из query (/api/media?path=…,
 *  /api/thumbnail?path=…); если это голый путь или URL без query —
 *  использует pageUrl как есть. */
function filePathFromUrl(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url, window.location.origin).searchParams.get('path') ?? url
  } catch {
    return url
  }
}

const pages = computed<ComicPage[]>(() => {
  const filePath = filePathFromUrl(props.pageUrl)
  return filePath ? [{ id: 0, file_path: filePath, page_number: 1 }] : []
})

function close(): void {
  emit('close')
}

// ── Клавиатура: Esc закрывает (кроме открытого зум-оверлея ComicViewer) ──

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  if (document.querySelector('.cv-zoom-overlay')) return // зум закрывает Esc первым
  close()
}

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
    <div class="cpv-overlay" @click.self="close">
      <div class="cpv-topbar">
        <span class="cpv-title" :title="title">{{ title || '' }}</span>
        <button class="cpv-btn cpv-close" type="button" title="Закрыть ( Esc )" @click="close">
          <PhX :size="18" />
        </button>
      </div>

      <div class="cpv-body">
        <ComicViewer v-if="pages.length" :pages="pages" :title="title" />
        <div v-else class="cpv-empty">
          <span>Нет изображения</span>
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

.cpv-close:hover:not(:disabled) {
  border-color: var(--danger);
  color: var(--danger);
}

.cpv-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Вьюер занимает всю область под шапкой (паттерн .cmv-body ComicViewerModal) */
.cpv-body :deep(.cv-root) {
  flex: 1 1 auto;
  min-height: 0;
}

.cpv-empty {
  color: var(--text2);
  font-size: 14px;
  padding: 40px;
}
</style>
