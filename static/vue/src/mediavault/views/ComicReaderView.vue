<script setup lang="ts">
/**
 * ComicReaderView — постраничный ридер (MediaVault, read-only).
 *
 * Оборачивает shared/viewer/ComicViewer.vue (перенесён из components в F1)
 * и грузит сам комикс:
 * POST /api/comics/get {id} → {id, title, cover, pages: [{page_number, path}]}.
 * (GET /api/comics/page НЕ существует — см. learnings F3, факт 2.)
 * Маппит ответ API в тип ComicPage {id, file_path, page_number} (канонический
 * тип — shared/viewer/types, переэкспорт из stores/useMediaVaultStore;
 * id в ответе отсутствует — ставим 0, ридеру он не нужен).
 *
 * Deep-link: B4 делает 303 /comics/view?id={id}&p={p} → /mediavault/comics/{id}?page={p}.
 * Начальная страница читается из ?page= и синкается в URL при листании.
 * Неизвестный :id → состояние not-found (БЕЗ цикла редиректов).
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { PhArrowLeft, PhBookOpen, PhCircleNotch, PhWarning } from '@phosphor-icons/vue'
import ComicViewer from '../../shared/viewer/ComicViewer.vue'
import { holdForFirstPage } from '../../shared/viewer/holdFirstPage'
import type { ComicPage } from '../stores/useMediaVaultStore'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()

type LoadState = 'idle' | 'loading' | 'ready' | 'not-found' | 'error'

const state = ref<LoadState>('idle')
const title = ref('')
const pages = ref<ComicPage[]>([])

const comicId = computed(() => {
  const raw = route.params.id
  const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN
  return Number.isFinite(n) && n > 0 ? n : 0
})

/* Начальная страница из ?page= (deep-link B4) — переживает редирект 303. */
const initialPage = computed(() => {
  const raw = route.query.page
  if (typeof raw !== 'string') return 1
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : 1
})

/** The page the reader will actually open on, clamped to the payload. */
const startPage = computed(() => Math.min(initialPage.value, Math.max(pages.value.length, 1)))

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
    await holdForFirstPage(pages.value[Math.max(0, startPage.value - 1)]?.file_path)
    state.value = 'ready'
  } catch (err) {
    console.error('ComicReaderView: failed to load comic', err)
    state.value = 'error'
  }
}

/* ─── THE FIRST FRAME IS THE PAGE, NOT A GUESS ────────────────────────────────
 * The reader used to mount the moment `state` flipped to `ready`, so its first
 * painted frame was an empty plate: `<img>` has no intrinsic size before it
 * decodes. `holdForFirstPage` holds the surface until the target page is
 * decodable — that module records the measurement and the reasoning. */
function onPageChange(page: number): void {
  /* Синк в URL, чтобы ?page= оставался закладкой/ссылкой. */
  if (page === initialPage.value) return
  void router.replace({ query: { ...route.query, page: String(page) } })
}

function goBack(): void {
  void router.push('/')
}

watch(comicId, (id) => {
  if (id > 0) void loadComic(id)
  else state.value = 'not-found'
})

onMounted(() => {
  if (comicId.value > 0) void loadComic(comicId.value)
  else state.value = 'not-found'
})
</script>

<template>
  <div class="cr-root">
    <!-- ── Загрузка ── -->
    <div v-if="state === 'loading'" class="cr-center">
      <PhCircleNotch :size="28" class="cr-spin" />
      <span class="cr-center-text">{{ t('mv.reader.loading', 'Loading…') }}</span>
    </div>

    <!-- ── Неизвестный комикс (без редирект-цикла) ── -->
    <div v-else-if="state === 'not-found'" class="cr-center">
      <PhWarning :size="36" class="cr-notfound-icon" />
      <h2 class="cr-title">{{ t('mv.reader.notFound', 'Comic not found') }}</h2>
      <p class="cr-subtitle">{{ t('mv.reader.notFoundHint', 'This comic does not exist or was removed.') }}</p>
      <button class="cr-back-btn" type="button" @click="goBack">
        <PhArrowLeft :size="17" />
        {{ t('mv.reader.back', 'Back to catalog') }}
      </button>
    </div>

    <!-- ── Ошибка сети ── -->
    <div v-else-if="state === 'error'" class="cr-center">
      <PhWarning :size="36" class="cr-notfound-icon" />
      <h2 class="cr-title">{{ t('mv.reader.loadError', 'Failed to load comic') }}</h2>
      <button class="cr-back-btn" type="button" @click="goBack">
        <PhArrowLeft :size="17" />
        {{ t('mv.reader.back', 'Back to catalog') }}
      </button>
    </div>

    <!-- ── Ридер (только при готовых страницах: при idle pages=[] и ComicViewer
         с initialPage>1 клампится к 1 и затирает ?page= в URL ── -->
    <template v-else-if="state === 'ready'">
      <!-- THE BAR IS THE CHROME CARD, and the reader is a SIBLING below it — never
           under it. The viewer used to be `position: fixed; inset: 0`, so it painted
           over this bar (measured: `elementFromPoint` at the bar's centre returned
           `cv-page-img`) and the back button was unreachable for the whole session.
           Now the viewer is an in-flow flex child that fills what is left. -->
      <header class="cr-bar">
        <button class="cr-back-btn" type="button" @click="goBack">
          <PhArrowLeft :size="17" />
          <span>{{ t('mv.reader.back', 'Back') }}</span>
        </button>
        <span class="cr-bar-title" :title="title">
          <PhBookOpen :size="15" class="cr-bar-icon" />
          <span class="cr-bar-title-text">{{ title }}</span>
        </span>
      </header>

      <div class="cr-stage">
        <ComicViewer
          :pages="pages"
          :title="title"
          :initial-page="initialPage"
          @page-change="onPageChange"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
/* The bar's sibling and the reader's containing box: the viewer is absolutely
   positioned and fills THIS, not the page and not the viewport. */
.cr-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
}
.cr-root {
  /* `position: relative` is the reader route's half of the containment answer: the
     viewer no longer anchors itself to the viewport, it fills this column. */
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--v2c-bg, #0f1119);
  color: var(--v2c-on-surface, #e2e3ee);
  font-family: var(--font, 'Medeo Sans', sans-serif);
}

/* ─── Состояния центр ─── */
.cr-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 16px;
  text-align: center;
}

.cr-spin {
  color: var(--v2c-primary, #6366f1);
  animation: crSpin 0.8s linear infinite;
}

@keyframes crSpin {
  to { transform: rotate(360deg); }
}

.cr-center-text {
  color: var(--v2c-on-surface-variant, #9395a6);
  font-size: 12px;
}

.cr-notfound-icon {
  color: var(--v2c-on-surface-variant, #9395a6);
}

/* The gallery's empty-state type: display face for the heading, 12px variant for
   the sentence under it, and no card around either (`GalleryEmptyState.css`). */
.cr-title {
  margin: 0;
  font-family: var(--font-display, 'Unbounded', 'Medeo Sans', system-ui, sans-serif);
  font-weight: 700;
  font-size: 20px;
  letter-spacing: -0.02em;
  color: var(--v2c-on-surface, #e2e3ee);
  line-height: 1.2;
}

.cr-subtitle {
  margin: 0;
  color: var(--v2c-on-surface-variant, #9395a6);
  font-size: 12px;
  max-width: 420px;
}

/* ─── Верхняя панель ридера ───
   The gallery chrome's own card, transcribed: the 88% `--v2c-surface` fill, the 8%
   accent hairline and the two-layer `--v2c-shadow` (`GalleryChrome.css`), at the
   chrome's 13px radius. It also takes the chrome's 8px rest offset under the app
   header, so the reader route and the wall start their first card at the same
   distance from the header. */
.cr-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  margin: 8px 16px;
  padding: 6px 8px 6px 10px;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 13px;
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 4px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
}

/* A hairline control, like every control in the gallery strip: transparent fill, a
   1px accent edge that comes up on hover. 44px tall on a phone (the same rule
   `MobileChrome.css` carries), 32 on a pointer. */
.cr-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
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

.cr-back-btn:hover {
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
  color: var(--v2c-primary, #6366f1);
}

.cr-back-btn:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 1px;
}

.cr-bar-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--v2c-on-surface, #e2e3ee);
}

/* The ellipsis needs a BLOCK container: `.cr-bar-title` is a flex container, so its
   text would be an anonymous flex item and `text-overflow` would silently not
   apply — measured at 390px, where the title was cut mid-letter at the screen edge
   with no `…`. */
.cr-bar-title-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cr-bar-icon {
  flex-shrink: 0;
  color: var(--v2c-on-surface-variant, #9395a6);
}

@media (max-width: 599.98px) {
  .cr-bar {
    margin: 8px 8px 4px;
    padding: 4px;
    gap: 8px;
    /* 44px targets on a phone, and the safe-area inset only matters when the page
       is drawn edge to edge — the same `env()` form `MobileChrome.css` uses. */
    margin-top: max(8px, env(safe-area-inset-top, 0px));
  }

  .cr-back-btn {
    min-height: 44px;
  }

  .cr-bar-title {
    font-size: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cr-spin {
    animation: none !important;
  }
}
</style>
