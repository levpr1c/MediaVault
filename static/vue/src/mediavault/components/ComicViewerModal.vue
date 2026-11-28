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
import { AnimatePresence } from 'motion-v'
import ComicViewer from '../../shared/viewer/ComicViewer.vue'
import { holdForFirstPage } from '../../shared/viewer/holdFirstPage'
import ModalShell from '../../shared/modal/ModalShell.vue'
import { useModalMotion } from '../../shared/modal/useModalMotion'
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

/* Один motion-диалект на всё модальное семейство (см. shared/modal/useModalMotion). */
const modalMotion = useModalMotion()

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
    /* Hold the surface until page 1 can be painted: without it the reader's first
       frame is an empty plate (see `shared/viewer/holdFirstPage.ts`). */
    await holdForFirstPage(pages.value[0]?.file_path)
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

/* ─── Esc: гвард против зум-оверлея и справки ComicViewer'а ─── */
function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  if (props.comic === null) return
  // The reader's own surfaces are stacked above this modal and close first: the
  // zoom overlay (its Esc) and the keyboard-shortcuts sheet. This handler is
  // registered BEFORE the reader's, so it must not answer an Escape that one of
  // them is about to consume — otherwise Esc closes the sheet AND the modal.
  if (document.querySelector('.cv-zoom-overlay') || document.querySelector('.cv-help')) return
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
    <AnimatePresence>
      <ModalShell
        v-if="comic" key="cmv" :motion-preset="modalMotion"
        overlay-class="cmv-backdrop" panel-class="cmv-panel"
        :close-on-backdrop="true" :dialog-label="displayTitle" @close="close"
      >
          <!-- ── Шапка: заголовок + «open as page» + закрыть ── -->
          <header class="cmv-header">
            <span class="cmv-title" :title="displayTitle">{{ displayTitle }}</span>
            <div class="cmv-actions">
              <button
                class="cmv-btn"
                type="button"
                :aria-label="t('mv.modal.openPage', 'Open as page')"
                :title="t('mv.modal.openPage', 'Open as page')"
                @click="openAsPage"
              >
                <PhArrowUpRight :size="15" aria-hidden="true" focusable="false" />
                <span class="cmv-btn__label">{{ t('mv.modal.openPage', 'Open as page') }}</span>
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
    </AnimatePresence>
  </Teleport>
</template>

<style scoped>
/* ─── Подложка ───
   THE APP HEADER MUST NOT PAINT OVER THE READER (2026-11-29).
   `AppHeader` is `position: relative; z-index: 250` (`shared/AppHeader.vue:502`),
   and this backdrop was 100 — so the SITE header won, and it won exactly where
   the reader's own header is. Measured on a phone (390x844, Firefox against the
   live server): `elementFromPoint` at the modal's close button returned the
   app header's SVG, and at the modal's title the app header's brand icon — the
   CLOSE BUTTON WAS UNREACHABLE for the whole session, and the title was
   unreadable. The modal is teleported to `<body>`, so both live in the root
   stacking context and the numbers decide: the backdrop has to clear 250.
   (250 is the header; the toast host is 10002 and the reader's own help sheet
   is 10000, so 300 is clear of both.) */
.cmv-backdrop {
  position: fixed;
  inset: 0;
  z-index: 300;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.72);
  backdrop-filter: blur(6px);
}

/* ─── Панель ───
   `:deep()` IS LOAD-BEARING, NOT STYLE. `ModalShell.vue` owns the `motion.div` the
   `panel-class` lands on, and Vue only copies a parent's scope id onto a child
   component's ROOT element — which is the overlay, not the panel. So every rule
   declared here as `.cmv-panel` compiled to `.cmv-panel[data-v-…]` and never
   matched: measured on the live page before this fix, the panel was 859 x 48, its
   background computed to `rgba(0,0,0,0)` and its radius to `0px` — i.e. the modal
   had NO panel, just a bare 48px header strip with the fixed reader floating over
   the page. That is the "half-broken" half nobody had diagnosed; the other half was
   the fixed viewer. `[:deep]` addresses the panel through the overlay's scope id.

   The gallery's floating card: 88% `--v2c-surface`, an 8% accent hairline, the
   two-layer `--v2c-shadow`, the sidebar card's 14px corner. */
:deep(.cmv-panel) {
  display: flex;
  flex-direction: column;
  width: min(96vw, 1400px);
  height: min(92vh, 920px);
  border-radius: 14px;
  overflow: hidden;
  background: var(--v2c-bg, #0f1119);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 24px 64px rgba(0, 0, 0, 0.5);
  color: var(--v2c-on-surface, #e2e3ee);
}

/* ─── Шапка ─── */
.cmv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  min-height: 48px;
  padding: 0 8px 0 16px;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
}

.cmv-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font, 'Medeo Sans', sans-serif);
  font-size: 13px;
  font-weight: 600;
  color: var(--v2c-on-surface, #e2e3ee);
}

.cmv-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* A hairline control, exactly like the gallery strip's `.gv-btn`: transparent fill,
   an 8% accent edge that comes up to 22% on hover, 8px corner. */
.cmv-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: var(--radius-sm, 8px);
  background: transparent;
  color: var(--v2c-on-surface, #e2e3ee);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.2s ease, color 0.2s ease;
}

.cmv-btn:hover {
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
  color: var(--v2c-primary, #6366f1);
}

.cmv-btn:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 1px;
}

.cmv-btn--icon {
  width: 32px;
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
  gap: 8px;
  padding: 48px 16px;
  text-align: center;
}

.cmv-spin {
  color: var(--v2c-primary, #6366f1);
  animation: cmvSpin 0.8s linear infinite;
}

@keyframes cmvSpin {
  to { transform: rotate(360deg); }
}

.cmv-center-text {
  color: var(--v2c-on-surface-variant, #9395a6);
  font-size: 12px;
}

.cmv-state-icon {
  color: var(--v2c-on-surface-variant, #9395a6);
}

.cmv-state-title {
  margin: 0;
  font-family: var(--font-display, 'Unbounded', 'Medeo Sans', system-ui, sans-serif);
  font-size: 20px;
  font-weight: 700;
  color: var(--v2c-on-surface, #e2e3ee);
}

.cmv-state-sub {
  margin: 0;
  color: var(--v2c-on-surface-variant, #9395a6);
  font-size: 12px;
  max-width: 420px;
}

/* ─── Ридер ─── */
/* The positioned box the reader fills. Without it the absolutely positioned
   `.cv-root` would resolve against the modal's fixed backdrop and cover the page. */
.cmv-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.cmv-body :deep(.cv-root) {
  flex: 1 1 auto;
  min-height: 0;
}

/* ─── Phone: the reader IS the screen ─────────────────────────────────────────
   `min(96vw, 1400px)` x `min(92vh, 920px)` is a window, and a window with a 48px
   header around a page is the wrong trade on a 390px screen: it spends 8% of the
   width and 8% of the height on margins and gives back a 30px strip of page. So
   below the gallery's own 599.98px breakpoint the panel drops its radius, its
   border and its insets and the reader fills the viewport; the header stays (it is
   the only way back out), with 44px targets. Same breakpoint as `GallerySidebar`'s
   drawer and `MobileChrome`.

   `100dvh` and not `100%` (2026-11-29): `100%` of a `position: fixed` backdrop is
   the LAYOUT viewport — the tall one, with the mobile URL bar counted in — so the
   panel reached past the visible screen. The dynamic viewport height is the one
   the user is actually looking at, and the reader's own plate keeps the safe-area
   insets on top of it (see `shared/viewer/ComicViewer.vue`).

   The breakpoint is the READER'S question, not the width's: the same one
   `shared/viewer/immersive.ts` asks in JS (the 599.98px width OR a viewport too
   short to be a desktop window), so a phone held in landscape (844x390) gets the
   full-bleed panel and the 44px targets instead of a centred window with 30px
   buttons. */
@media (max-width: 599.98px), (max-height: 599.98px) {
  .cmv-backdrop {
    align-items: stretch;
    justify-content: stretch;
  }

  :deep(.cmv-panel) {
    width: 100%;
    height: 100dvh;
    border-radius: 0;
    border: 0;
  }

  .cmv-header {
    min-height: 44px;
    /* The notch belongs to the header, not to the page under it. */
    padding: env(safe-area-inset-top, 0px) 4px 0 12px;
  }

  .cmv-btn {
    min-height: 44px;
  }

  /* The word goes, the glyph stays: the button keeps its accessible name from the
     glyph's own `aria-label` on a screen where the title needs those 80px more than
     the label does. */
  .cmv-btn__label {
    display: none;
  }

  .cmv-btn--icon {
    width: 44px;
  }

  .cmv-btn:not(.cmv-btn--icon) {
    width: 44px;
    padding: 0;
    justify-content: center;
  }
}

/* ─── Transition (модалка) → shared/modal/useModalMotion.ts ───
   Семейство `cmv-modal-enter-*` удалено (вход/выход — AnimatePresence).
   Reduce-блок остаётся ради спиннера загрузки. */
@media (prefers-reduced-motion: reduce) {
  .cmv-spin {
    animation: none !important;
  }
}
</style>
