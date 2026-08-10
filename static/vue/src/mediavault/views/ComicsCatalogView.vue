<script setup lang="ts">
/**
 * ComicsCatalogView — каталог комиксов (MediaVault, read-only).
 *
 * Сетка карточек из store: fetchComics() → GET /api/comics/list → голый массив
 * [{id, title, cover, created_at, source, page_count}]. Поле `tags` в ответе
 * ОТСУТСТВУЕТ (learnings F3, факт 1) — теги живут только в БД и отдаются через
 * admin-only /api/comics/metadata-export. Поэтому карточка показывает обложку,
 * title, page_count и source — «превью тегов» из плана невозможно без нового
 * бэкенд-поля (запрещено: MUST NOT трогать бэкенд).
 *
 * Обложка: `/api/thumbnail?path=${encodeURIComponent(cover)}` — живой эндпоинт
 * бэкенда (routes/media.py), SSRF-защищён, генерирует AVIF-миниатюры on demand и
 * работает всегда. Статический mount /thumbs регистрируется только при
 * существовании {media_dir}/thumbs (в проде его нет) — поэтому НЕ использовать.
 * cover = cover_path или первая страница.
 *
 * Клик по карточке → ComicViewerModal (модалка — основной UX); полностраничный
 * `/{id}` остаётся только для deep-link'ов. Пустое состояние — когда комиксов
 * нет; состояние ошибки с кнопкой повторной загрузки.
 */
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowClockwise, PhBookBookmark, PhBooks, PhImageSquare, PhWarning } from '@phosphor-icons/vue'
import { useMediaVaultStore } from '../stores/useMediaVaultStore'
import ComicViewerModal from '../components/ComicViewerModal.vue'
import type { Comic } from '../stores/useMediaVaultStore'

const { t } = useI18n()
const store = useMediaVaultStore()
const retrying = ref(false)
/** Комикс, открытый в модальном ридере (null = модалка закрыта). */
const activeComic = ref<Comic | null>(null)

function openComic(comic: Comic): void {
  activeComic.value = comic
}

function coverUrl(comic: Comic): string | undefined {
  if (!comic.cover) return undefined
  return `/api/thumbnail?path=${encodeURIComponent(comic.cover)}`
}

function formatDate(value: string | null): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString()
}

async function load(): Promise<void> {
  retrying.value = true
  await store.fetchComics()
  retrying.value = false
}

onMounted(() => {
  if (store.comics.length === 0 && !store.loading && !store.error) {
    void load()
  }
})
</script>

<template>
  <div class="cc-root">
    <div class="cc-head">
      <div class="cc-head-text">
        <h1 class="cc-h1">{{ t('mv.catalog.title', 'Comics') }}</h1>
        <span v-if="store.comics.length > 0" class="cc-count">
          {{ t('mv.catalog.count', '{n} comics', { named: { n: store.comics.length } }) }}
        </span>
      </div>
      <button
        class="cc-refresh"
        type="button"
        :disabled="store.loading || retrying"
        :title="t('mv.catalog.refresh', 'Refresh')"
        @click="load"
      >
        <PhArrowClockwise :size="16" :class="{ 'cc-spin': store.loading || retrying }" />
      </button>
    </div>

    <!-- ── Загрузка ── -->
    <div v-if="store.loading && store.comics.length === 0" class="cc-state">
      <div class="cc-grid cc-grid--skeleton">
        <div v-for="i in 8" :key="i" class="cc-card cc-card--skeleton">
          <div class="cc-cover cc-cover--skeleton" />
          <div class="cc-card-body">
            <div class="cc-line cc-line--title" />
            <div class="cc-line" />
          </div>
        </div>
      </div>
    </div>

    <!-- ── Ошибка ── -->
    <div v-else-if="store.error" class="cc-state cc-state--center">
      <PhWarning :size="36" class="cc-state-icon" />
      <p class="cc-state-text">{{ t('mv.catalog.loadError', 'Failed to load comics') }}</p>
      <p class="cc-state-detail">{{ store.error }}</p>
      <button class="cc-retry" type="button" @click="load">
        {{ t('mv.catalog.retry', 'Retry') }}
      </button>
    </div>

    <!-- ── Пусто ── -->
    <div v-else-if="store.comics.length === 0" class="cc-state cc-state--center">
      <PhBooks :size="40" class="cc-state-icon" />
      <p class="cc-state-text">{{ t('mv.catalog.empty', 'No comics yet') }}</p>
      <p class="cc-state-detail">{{ t('mv.catalog.emptyHint', 'Comics added in Content Management will appear here.') }}</p>
    </div>

    <!-- ── Сетка ── -->
    <div v-else class="cc-grid">
      <article
        v-for="comic in store.comics"
        :key="comic.id"
        class="cc-card"
        role="button"
        tabindex="0"
        :aria-label="comic.title || t('mv.catalog.untitled', 'Untitled')"
        @click="openComic(comic)"
        @keydown.enter.prevent="openComic(comic)"
        @keydown.space.prevent="openComic(comic)"
      >
        <div class="cc-cover">
          <img
            v-if="coverUrl(comic)"
            :src="coverUrl(comic)"
            :alt="comic.title"
            loading="lazy"
            class="cc-cover-img"
          />
          <div v-else class="cc-cover-placeholder">
            <PhImageSquare :size="28" />
          </div>
          <span v-if="comic.page_count > 0" class="cc-pages">
            {{ t('mv.catalog.pages', '{n} p.', { named: { n: comic.page_count } }) }}
          </span>
        </div>
        <div class="cc-card-body">
          <h2 class="cc-card-title" :title="comic.title">{{ comic.title || t('mv.catalog.untitled', 'Untitled') }}</h2>
          <div class="cc-card-meta">
            <span v-if="comic.source" class="cc-meta-source">{{ comic.source }}</span>
            <span v-if="formatDate(comic.created_at)" class="cc-meta-date">
              <PhBookBookmark :size="12" />
              {{ formatDate(comic.created_at) }}
            </span>
          </div>
        </div>
      </article>
    </div>

    <!-- ── Модальный ридер ── -->
    <ComicViewerModal :comic="activeComic" @close="activeComic = null" />
  </div>
</template>

<style scoped>
.cc-root {
  padding: 24px 20px 48px;
  max-width: 1200px;
  margin: 0 auto;
  color: var(--text);
}

/* ─── Шапка ─── */
.cc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 20px;
}

.cc-head-text {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.cc-h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.cc-count {
  color: var(--text2);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}

.cc-refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text2);
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.cc-refresh:hover {
  background: var(--surface3);
  color: var(--text);
}

.cc-refresh:disabled {
  opacity: 0.6;
  cursor: default;
}

.cc-spin {
  animation: ccSpin 0.8s linear infinite;
}

@keyframes ccSpin {
  to { transform: rotate(360deg); }
}

/* ─── Сетка ─── */
.cc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 16px;
}

.cc-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
  text-decoration: none;
  color: inherit;
  cursor: pointer;
  transition: border-color var(--transition), transform var(--transition), box-shadow var(--transition);
}

.cc-card:hover {
  border-color: var(--border-light);
  transform: translateY(-2px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
}

.cc-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.cc-cover {
  position: relative;
  aspect-ratio: 3 / 4;
  background: var(--surface2);
  overflow: hidden;
}

.cc-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.3s ease;
}

.cc-card:hover .cc-cover-img {
  transform: scale(1.04);
}

.cc-cover-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text2);
}

.cc-pages {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  backdrop-filter: blur(4px);
}

.cc-card-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px 12px;
  min-height: 56px;
}

.cc-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.cc-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: auto;
}

.cc-meta-source {
  font-size: 12px;
  color: var(--accent);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cc-meta-date {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text2);
  white-space: nowrap;
}

/* ─── Состояния ─── */
.cc-state {
  padding: 24px 0;
}

.cc-state--center {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 72px 24px;
  text-align: center;
}

.cc-state-icon {
  color: var(--text2);
}

.cc-state-text {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.cc-state-detail {
  margin: 0;
  color: var(--text2);
  font-size: 13px;
  max-width: 420px;
}

.cc-retry {
  margin-top: 8px;
  padding: 8px 18px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition);
}

.cc-retry:hover {
  background: var(--surface3);
}

/* ─── Скелетоны ─── */
.cc-grid--skeleton {
  pointer-events: none;
}

.cc-card--skeleton {
  border-color: var(--border);
}

.cc-cover--skeleton {
  background: linear-gradient(100deg, var(--surface2) 40%, var(--surface3) 50%, var(--surface2) 60%);
  background-size: 200% 100%;
  animation: ccShimmer 1.2s infinite;
}

.cc-line {
  height: 10px;
  border-radius: 4px;
  background: var(--surface2);
}

.cc-line--title {
  width: 70%;
  height: 12px;
}

@keyframes ccShimmer {
  to { background-position: -200% 0; }
}

@media (max-width: 640px) {
  .cc-root {
    padding: 16px 12px 40px;
  }
  .cc-grid {
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 10px;
  }
  .cc-h1 {
    font-size: 18px;
  }
}
</style>
