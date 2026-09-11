<script setup lang="ts">
/**
 * ComicViewerModal — модальный ридер комикса (MediaVault, read-only).
 *
 * Обёртка над shared/viewer/ComicViewer.vue (перенесён из components в F1):
 * открывается по клику на карточку в каталоге (модалка — основной UX),
 * а полностраничный /:id остаётся только для deep-link'ов (B4). Грузит
 * комикс так же, как ComicReaderView:
 * POST /api/comics/get {id} → {id, title, cover, pages: [{page_number, path}]},
 * маппит в тип ComicPage {id, file_path, page_number} (канонический тип —
 * shared/viewer/types, переэкспорт из stores/useMediaVaultStore; id в ответе
 * отсутствует — ставим 0, ридеру он не нужен).
 *
 * Состояния: loading / not-found (404) / error (!ok) / ready (ComicViewer).
 * Закрытие: Esc, клик по подложке (@click.self), кнопка в шапке.
 * «Open as page» — router.push('/comics/{id}?page={n}') с сохранением позиции чтения.
 *
 * ⚠ Esc-гвард: у ComicViewer'а СВОЙ window keydown (←/→/Space/зум, Esc —
 * закрыть зум). Оба обработчика срабатывают на Escape; обработчик модалки
 * зарегистрирован раньше, поэтому при открытом зум-оверлее (дочерний элемент
 * .cv-zoom-overlay) Esc закрывает ТОЛЬКО зум, а не модалку.
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { PhArrowUpRight, PhCircleNotch, PhWarning, PhX } from '@phosphor-icons/vue'
import ComicViewer from '../../shared/viewer/ComicViewer.vue'
import ModalShell from '../../shared/modal/ModalShell.vue'
import type { Comic, ComicPage } from '../stores/useMediaVaultStore'

const props = defineProps<{
  /** Комикс из каталога; null = модалка закрыта. */
  comic: Comic | null
}>()

const emit = defineEmits<{
  close: []
}>()

const router = useRouter()
const { t } = useI18n()

type LoadState = 'idle' | 'loading' | 'ready' | 'not-found' | 'error'

const state = ref<LoadState>('idle')
const title = ref('')
const pages = ref<ComicPage[]>([])
/** Текущая страница из @page-change ридера — сохраняется для «open as page». */
const currentPage = ref(1)

/* Заголовок: API-title (после загрузки) → title из каталога (во время loading). */
const displayTitle = computed(() => {
  if (state.value === 'ready' && title.value) return title.value
  return props.comic?.title ?? ''
})

async function loadComic(id: number): Promise<void> {
  state.value = 'loading'
  title.value = ''
  pages.value = []
  try {
    const resp = await fetch('/api/comics/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    if (resp.status === 404) {
      state.value = 'not-found'
      return
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = (await resp.json()) as {
      title: string
      pages: { page_number: number; path: string }[]
    }
    title.value = data.title
    pages.value = data.pages.map((p) => ({
      id: 0, // API не отдаёт id — ридеру не нужен
      file_path: p.path,
      page_number: p.page_number,
    }))
    state.value = 'ready'
  } catch (err) {
    console.error('ComicViewerModal: failed to load comic', err)
    state.value = 'error'
  }
}

function onPageChange(page: number): void {
  currentPage.value = page
}

function close(): void {
  emit('close')
}

/** Полностраничный ридер с сохранением позиции (?:page= читает ComicReaderView). */
function openAsPage(): void {
  const id = props.comic?.id
  if (id == null) return
  void router.push({ path: `/comics/${id}`, query: { page: String(currentPage.value) } })
  emit('close')
}

/* ─── Esc: гвард против зум-оверлея ComicViewer ─── */
function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  if (props.comic === null) return
  if (document.querySelector('.cv-zoom-overlay')) return // зум закрывает Esc первым
  emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})

/* ─── Scroll-lock body + загрузка при открытии ─── */
watch(
  () => props.comic,
  (comic) => {
    if (comic) {
      document.body.style.overflow = 'hidden'
      void loadComic(comic.id)
    } else {
      document.body.style.overflow = ''
      state.value = 'idle'
      title.value = ''
      pages.value = []
      currentPage.value = 1
    }
  },
  { immediate: true },
)
</script>

<template>
  <Teleport to="body">
    <Transition name="cmv-modal">
      <ModalShell
        v-if="comic" overlay-class="cmv-backdrop" panel-class="cmv-panel"
        :close-on-backdrop="true" :dialog-label="displayTitle" @close="close"
      >
          <!-- ── Шапка: заголовок + «open as page» + закрыть ── -->
          <header class="cmv-header">
            <span class="cmv-title" :title="displayTitle">{{ displayTitle }}</span>
            <div class="cmv-actions">
              <button class="cmv-btn" type="button" @click="openAsPage">
                <PhArrowUpRight :size="15" />
                {{ t('mv.modal.openPage', 'Open as page') }}
              </button>
              <button
                class="cmv-btn cmv-btn--icon cmv-close"
                type="button"
                :aria-label="t('mv.modal.close', 'Close')"
                :title="t('mv.modal.close', 'Close')"
                @click="close"
              >
                <PhX :size="18" weight="bold" />
              </button>
            </div>
          </header>

          <!-- ── Загрузка ── -->
          <div v-if="state === 'loading'" class="cmv-center">
            <PhCircleNotch :size="28" class="cmv-spin" />
            <span class="cmv-center-text">{{ t('mv.reader.loading', 'Loading…') }}</span>
          </div>

          <!-- ── Неизвестный комикс (404) ── -->
          <div v-else-if="state === 'not-found'" class="cmv-center">
            <PhWarning :size="36" class="cmv-state-icon" />
            <h2 class="cmv-state-title">{{ t('mv.reader.notFound', 'Comic not found') }}</h2>
            <p class="cmv-state-sub">{{ t('mv.reader.notFoundHint', 'This comic does not exist or was removed.') }}</p>
          </div>

          <!-- ── Ошибка сети ── -->
          <div v-else-if="state === 'error'" class="cmv-center">
            <PhWarning :size="36" class="cmv-state-icon" />
            <h2 class="cmv-state-title">{{ t('mv.reader.loadError', 'Failed to load comic') }}</h2>
          </div>

          <!-- ── Ридер ── -->
          <div v-else-if="state === 'ready'" class="cmv-body">
            <ComicViewer
              :pages="pages"
              :title="displayTitle"
              @page-change="onPageChange"
            />
          </div>
      </ModalShell>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* ─── Подложка ─── */
.cmv-backdrop {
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
.cmv-panel {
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
.cmv-header {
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

.cmv-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.cmv-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.cmv-btn {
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

.cmv-btn:hover {
  background: var(--surface3);
  border-color: var(--border-light);
  color: var(--text);
}

.cmv-btn--icon {
  width: 30px;
  padding: 0;
  justify-content: center;
}

/* ─── Состояния ─── */
.cmv-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 32px;
  text-align: center;
}

.cmv-spin {
  color: var(--accent);
  animation: cmvSpin 0.8s linear infinite;
}

@keyframes cmvSpin {
  to { transform: rotate(360deg); }
}

.cmv-center-text {
  color: var(--text2);
  font-size: 14px;
}

.cmv-state-icon {
  color: var(--text2);
}

.cmv-state-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
}

.cmv-state-sub {
  margin: 0;
  color: var(--text2);
  font-size: 14px;
  max-width: 380px;
}

/* ─── Ридер ─── */
.cmv-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.cmv-body :deep(.cv-root) {
  flex: 1 1 auto;
  min-height: 0;
}

/* ─── Transition (модалка) ─── */
.cmv-modal-enter-active,
.cmv-modal-leave-active {
  transition: opacity 0.2s ease;
}

.cmv-modal-enter-active .cmv-panel,
.cmv-modal-leave-active .cmv-panel {
  transition: transform 0.2s ease;
}

.cmv-modal-enter-from,
.cmv-modal-leave-to {
  opacity: 0;
}

.cmv-modal-enter-from .cmv-panel,
.cmv-modal-leave-to .cmv-panel {
  transform: scale(0.985);
}

@media (prefers-reduced-motion: reduce) {
  .cmv-modal-enter-active,
  .cmv-modal-leave-active,
  .cmv-modal-enter-active .cmv-panel,
  .cmv-modal-leave-active .cmv-panel,
  .cmv-spin {
    animation: none !important;
    transition: none !important;
  }
}
</style>
