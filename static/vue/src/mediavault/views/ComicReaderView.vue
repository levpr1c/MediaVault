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
    console.error('ComicReaderView: failed to load comic', err)
    state.value = 'error'
  }
}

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
      <div class="cr-bar">
        <button class="cr-back-btn" type="button" @click="goBack">
          <PhArrowLeft :size="17" />
          <span>{{ t('mv.reader.back', 'Back') }}</span>
        </button>
        <span class="cr-bar-title" :title="title">
          <PhBookOpen :size="15" class="cr-bar-icon" />
          {{ title }}
        </span>
      </div>

      <ComicViewer
        :pages="pages"
        :title="title"
        :initial-page="initialPage"
        @page-change="onPageChange"
      />
    </template>
  </div>
</template>

<style scoped>
.cr-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg);
  color: var(--text);
}

/* ─── Состояния центр ─── */
.cr-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 32px;
  text-align: center;
}

.cr-spin {
  color: var(--accent);
  animation: crSpin 0.8s linear infinite;
}

@keyframes crSpin {
  to { transform: rotate(360deg); }
}

.cr-center-text {
  color: var(--text2);
  font-size: 14px;
}

.cr-notfound-icon {
  color: var(--text2);
}

.cr-title {
  margin: 0;
  font-family: 'Unbounded', 'IBM Plex Sans', system-ui, sans-serif;
  font-weight: 600;
  font-size: 20px;
  letter-spacing: -0.02em;
  color: var(--v2c-on-surface);
  line-height: 1.2;
}

.cr-subtitle {
  margin: 0;
  color: var(--text2);
  font-size: 14px;
  max-width: 380px;
}

/* ─── Верхняя панель ридера ─── */
.cr-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  height: 56px;
  padding: 0 18px;
  background: color-mix(in srgb, var(--v2c-surface) 92%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--v2c-primary) 8%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2), 0 4px 8px rgba(0, 0, 0, 0.15);
}

.cr-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--transition), border-color var(--transition);
}

.cr-back-btn:hover {
  background: var(--surface3);
}

.cr-bar-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cr-bar-icon {
  flex-shrink: 0;
  color: var(--text2);
}

@media (max-width: 640px) {
  .cr-bar-title {
    font-size: 13px;
  }
}
</style>
