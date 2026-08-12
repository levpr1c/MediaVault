<script setup lang="ts">
/**
 * ComicViewer — read-only комикс-ридер (shared/viewer, перенесён из
 * mediavault/components в F1).
 *
 * Живёт в shared/viewer, потому что его будут использовать MediaVault,
 * Admin (F2) и Content Management (F3) — поэтому НЕ импортирует из
 * mediavault/ (изоляция бандлов): все данные приходят через props.
 *
 * Основан на LightboxManga.vue (компоненты Lightbox) и обрезан до read-only:
 * без тегов, без download. Три режима:
 *   • lightbox — одна страница на экран, prev/next, зум-оверлей (drag + wheel);
 *   • spread   — развороты: обложка отдельно, дальше пары (1,2)(3,4)…
 *     (раскладка — buildSpreadLayout, см. shared/viewer/spreadLayout.ts);
 *   • scroll   — webtoon-колонка, страницы подгружаются лениво, счётчик
 *     отслеживает видимую страницу по скроллу.
 * Видео-страницы определяются ПО РАСШИРЕНИЮ path (.mp4/.webm/.mov/.avi/.mkv —
 * список из src/app/config.py _VIDEO_EXTS; в ответе /api/comics/get полей
 * type/mime нет) и рендерятся как <video controls preload="metadata"> вместо
 * <img>; в spread-режиме видео ВСЕГДА одиночная страница (не в паре).
 * Навигация: ←/→/PageUp/PageDown (lightbox + spread), Space → следующая, Esc
 * закрывает зум, +/- зум. Соседние страницы preload'ятся фоном (паттерн Б1
 * LightboxManga), чтобы листание было мгновенным без шиммера.
 *
 * Сетевые факты (см. learnings F2/F3): страницы комикса отдаёт
 * POST /api/comics/get как [{page_number, path}], а сами файлы сервит
 * GET /api/media?path=… (SSRF-защищённый SafeFileResponse).
 */
import { computed, reactive, ref, watch, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhBookOpen,
  PhCaretLeft,
  PhCaretRight,
  PhCircleNotch,
  PhImages,
  PhList,
  PhMagnifyingGlassMinus,
  PhMagnifyingGlassPlus,
  PhX,
} from '@phosphor-icons/vue'
import { buildSpreadLayout } from './spreadLayout'
import type { ComicPage } from './types'

const props = defineProps<{
  /** Страницы комикса (уже смапленные из ответа /api/comics/get). */
  pages: ComicPage[]
  /** Заголовок комикса (паритет с LightboxManga; используется в alt-тексте). */
  title?: string
  /** Стартовая страница (1-based), например из ?page= закладки. */
  initialPage?: number
}>()

const emit = defineEmits<{
  'page-change': [page: number]
}>()

const { t } = useI18n()

type ReaderMode = 'lightbox' | 'spread' | 'scroll'

// ─── Видео-страницы (F1) ───
// В ответе /api/comics/get НЕТ type/mime — только [{page_number, path}],
// поэтому видео определяется по расширению path (config.py _VIDEO_EXTS).
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.avi', '.mkv'])

function isVideoPath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot !== -1 && VIDEO_EXTS.has(path.slice(dot).toLowerCase())
}

function isVideoPage(page: ComicPage | null | undefined): boolean {
  return page != null && isVideoPath(page.file_path)
}

// ─── Состояние ───
const mode = ref<ReaderMode>('lightbox')
const currentPage = ref(1)
const pageLoading = ref(false)

const totalPages = computed(() => props.pages.length)
const currentPageData = computed(() => props.pages[currentPage.value - 1] ?? null)

// ─── Spread: раскладка разворотов + текущая группа ───
// Видео-страницы передаются предикатом isSingle → никогда не в паре (F1).
const spreadGroups = computed(() =>
  buildSpreadLayout(totalPages.value, (i) => isVideoPage(props.pages[i])),
)

/** Индекс группы, в которой лежит текущая страница (0-based). */
const spreadIndex = computed(() => {
  const idx = currentPage.value - 1
  const found = spreadGroups.value.findIndex((g) => g.includes(idx))
  return found === -1 ? 0 : found
})

/** Текущий разворот (0-based индексы страниц). */
const currentSpread = computed(() => spreadGroups.value[spreadIndex.value] ?? [])

const canGoPrev = computed(() =>
  mode.value === 'spread' ? spreadIndex.value > 0 : currentPage.value > 1,
)
const canGoNext = computed(() =>
  mode.value === 'spread' ? spreadIndex.value < spreadGroups.value.length - 1 : currentPage.value < totalPages.value,
)

function clampPage(n: number): number {
  const total = Math.max(1, props.pages.length)
  if (n < 1) return 1
  if (n > total) return total
  return n
}

function pageUrl(page: ComicPage): string {
  return `/api/media?path=${encodeURIComponent(page.file_path)}`
}

// ─── Preload соседей (паттерн Б1 LightboxManga) ───
// settledUrls: url'ы, чей onload/onerror уже отработал. Навигация к готовой
// странице мгновенная; шиммер показывается только для ещё не готовой.
// Видео-страницы считаются settled сразу (F1): их загрузку ведёт нативный
// <video preload="metadata">, а предзагрузка соседних видео через new Image()
// тянула бы целые файлы.
const settledUrls = new Set<string>()

function isSettled(page: ComicPage | null | undefined): boolean {
  return page == null || isVideoPage(page) || settledUrls.has(pageUrl(page))
}

function preloadUrl(url: string): void {
  if (settledUrls.has(url)) return
  const img = new Image()
  img.onload = () => settledUrls.add(url)
  img.onerror = () => settledUrls.add(url)
  img.src = url
}

function preloadNeighbours(): void {
  if (mode.value === 'scroll') return
  if (mode.value === 'spread') {
    // Предзагрузка соседних разворотов (текущий ± 1) целиком.
    const from = Math.max(0, spreadIndex.value - 1)
    const to = Math.min(spreadGroups.value.length - 1, spreadIndex.value + 1)
    for (let g = from; g <= to; g++) {
      for (const pageIdx of spreadGroups.value[g]) {
        const page = props.pages[pageIdx]
        if (page && !isVideoPage(page)) preloadUrl(pageUrl(page))
      }
    }
    return
  }
  for (let n = currentPage.value - 1; n <= currentPage.value + 2; n++) {
    const page = props.pages[n - 1]
    if (page && !isVideoPage(page)) preloadUrl(pageUrl(page))
  }
}

watch(
  () => props.pages,
  (pages) => {
    currentPage.value = clampPage(props.initialPage ?? 1)
    const page = pages[currentPage.value - 1]
    pageLoading.value = page ? !isSettled(page) : false
    emit('page-change', currentPage.value)
    preloadNeighbours()
  },
  { immediate: true },
)

watch([currentPage, () => props.pages], preloadNeighbours)

// ─── Навигация (lightbox + spread) ───
function goToPage(n: number): void {
  const target = clampPage(n)
  if (target === currentPage.value) return
  currentPage.value = target
  emit('page-change', target)
  const page = props.pages[target - 1]
  pageLoading.value = page ? !isSettled(page) : false
}

function nextPage(): void {
  if (currentPage.value >= totalPages.value) return
  goToPage(currentPage.value + 1)
}

function prevPage(): void {
  if (currentPage.value <= 1) return
  goToPage(currentPage.value - 1)
}

// ─── Навигация по разворотам (spread): page-change = первая страница разворота ───
function syncSpreadLoading(): void {
  pageLoading.value = currentSpread.value.some((i) => {
    const page = props.pages[i]
    return page ? !isSettled(page) : false
  })
}

function goToSpread(spreadIdx: number): void {
  const groups = spreadGroups.value
  if (groups.length === 0) return
  const target = groups[Math.max(0, Math.min(spreadIdx, groups.length - 1))][0] + 1
  if (target === currentPage.value) return
  currentPage.value = target
  emit('page-change', target)
  syncSpreadLoading()
}

function nextSpread(): void {
  if (spreadIndex.value >= spreadGroups.value.length - 1) return
  goToSpread(spreadIndex.value + 1)
}

function prevSpread(): void {
  if (spreadIndex.value <= 0) return
  goToSpread(spreadIndex.value - 1)
}

function onPageImgLoad(): void {
  const page = currentPageData.value
  if (page) settledUrls.add(pageUrl(page))
  pageLoading.value = false
}

/** Загрузка страницы разворота: шиммер уходит, когда все страницы группы готовы. */
function onSpreadPageLoad(page: ComicPage): void {
  settledUrls.add(pageUrl(page))
  pageLoading.value = currentSpread.value.some((i) => {
    const p = props.pages[i]
    return p ? !settledUrls.has(pageUrl(p)) : false
  })
}

// ─── Скорролл (webtoon): счётчик = самая видимая страница ───
const loadedScroll = reactive(new Set<string>())

function onScrollImgLoad(path: string): void {
  loadedScroll.add(path)
}

function onStageScroll(e: Event): void {
  if (mode.value !== 'scroll') return
  const el = e.currentTarget as HTMLElement
  const items = el.querySelectorAll<HTMLElement>('.cv-scroll-item')
  const center = el.scrollTop + el.clientHeight / 2
  let n = 1
  items.forEach((item, i) => {
    if (item.offsetTop <= center) n = i + 1
  })
  if (n !== currentPage.value) {
    currentPage.value = n
    emit('page-change', n)
  }
}

function setMode(m: ReaderMode): void {
  if (mode.value === m) return
  mode.value = m
  if (m === 'scroll') {
    pageLoading.value = false
  } else if (m === 'spread') {
    // currentPage сбрасываем на первую страницу текущего разворота, чтобы
    // счётчик и page-change всегда указывали на начало разворота.
    const group = spreadGroups.value[spreadIndex.value]
    if (group && group[0] + 1 !== currentPage.value) {
      currentPage.value = group[0] + 1
      emit('page-change', currentPage.value)
    }
    syncSpreadLoading()
  } else {
    // lightbox: одна страница на экран
    const page = props.pages[currentPage.value - 1]
    pageLoading.value = page ? !isSettled(page) : false
  }
}

// ─── Зум-оверлей (lightbox + spread; паттерн Lightbox.vue: overlay drag + wheel) ───
const zoomOpen = ref(false)
const zoomScale = ref(1)
const zoomX = ref(0)
const zoomY = ref(0)
const dragging = ref(false)
/** Страница, открытая в зум из разворота (в lightbox — null → текущая страница). */
const zoomTarget = ref<ComicPage | null>(null)

// Центрирование обеспечивает flex-оверлей (.cv-zoom-overlay), поэтому
// translate содержит ТОЛЬКО drag-смещение (zoomX/zoomY). Старый
// translate(-50%, -50%) конфликтовал с flex-центром → картинка уезжала
// в левый верхний угол (C4).
const zoomStyle = computed(() => ({
  transform: `translate(${zoomX.value}px, ${zoomY.value}px) scale(${zoomScale.value})`,
}))

function openZoom(): void {
  // Видео зум не открывает (F1): у него нативные controls, оверлей бесполезен.
  if (isVideoPage(currentPageData.value)) return
  zoomTarget.value = null
  zoomScale.value = 1
  zoomX.value = 0
  zoomY.value = 0
  zoomOpen.value = true
}

/** Зум конкретной страницы (клик по картинке в развороте). */
function openZoomFor(page: ComicPage): void {
  if (isVideoPage(page)) return
  zoomTarget.value = page
  zoomScale.value = 1
  zoomX.value = 0
  zoomY.value = 0
  zoomOpen.value = true
}

const zoomImgSrc = computed(() => {
  const target = zoomTarget.value ?? currentPageData.value
  return target ? pageUrl(target) : ''
})

function closeZoom(): void {
  zoomOpen.value = false
}

function zoomIn(): void {
  if (!zoomOpen.value) {
    openZoom()
    return
  }
  zoomScale.value = Math.min(10, zoomScale.value * 1.4)
}

function zoomOut(): void {
  if (!zoomOpen.value) return
  const next = Math.max(0.3, zoomScale.value / 1.4)
  if (next <= 0.3) {
    closeZoom()
    return
  }
  zoomScale.value = next
}

let dragActive = false
let dragMoved = false
let dragStartX = 0
let dragStartY = 0

function onZoomDown(e: MouseEvent): void {
  if (e.button !== 0) return
  dragActive = true
  dragMoved = false
  dragStartX = e.clientX
  dragStartY = e.clientY
  dragging.value = true
  e.preventDefault()
}

function onZoomMove(e: MouseEvent): void {
  if (!dragActive) return
  const dx = e.clientX - dragStartX
  const dy = e.clientY - dragStartY
  if (!dragMoved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) dragMoved = true
  if (dragMoved) {
    zoomX.value += dx / zoomScale.value
    zoomY.value += dy / zoomScale.value
    dragStartX = e.clientX
    dragStartY = e.clientY
  }
}

function onZoomUp(): void {
  if (dragActive && !dragMoved) closeZoom()
  dragActive = false
  dragMoved = false
  dragging.value = false
}

function onZoomWheel(e: WheelEvent): void {
  e.preventDefault()
  const factor = e.deltaY > 0 ? 0.9 : 1.1
  const next = Math.max(0.3, Math.min(10, zoomScale.value * factor))
  if (next <= 0.3) {
    closeZoom()
    return
  }
  const img = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('.cv-zoom-img')
  if (img && Number.isFinite(e.clientX)) {
    const rect = img.getBoundingClientRect()
    // Зум к курсору: координаты могут быть недоступны в headless/тестах.
    if (Number.isFinite(rect.width) && rect.width > 0) {
      const mx = e.clientX - rect.left - rect.width / 2
      const my = e.clientY - rect.top - rect.height / 2
      zoomX.value = mx - (mx - zoomX.value) * (next / zoomScale.value)
      zoomY.value = my - (my - zoomY.value) * (next / zoomScale.value)
    }
  }
  zoomScale.value = next
}

watch(zoomOpen, (open) => {
  document.body.style.overflow = open ? 'hidden' : ''
})

// ─── Клавиатура ───
function onKeydown(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return

  if (zoomOpen.value) {
    if (e.key === 'Escape') {
      e.preventDefault()
      closeZoom()
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault()
      zoomIn()
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault()
      zoomOut()
    }
    return
  }

  if (mode.value === 'scroll') return
  const stepForward = () => (mode.value === 'spread' ? nextSpread() : nextPage())
  const stepBack = () => (mode.value === 'spread' ? prevSpread() : prevPage())
  if (e.key === 'ArrowRight' || e.key === 'PageDown') {
    e.preventDefault()
    stepForward()
  } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
    e.preventDefault()
    stepBack()
  } else if (e.key === '+' || e.key === '=') {
    e.preventDefault()
    zoomIn()
  } else if (e.key === '-' || e.key === '_') {
    e.preventDefault()
    zoomOut()
  } else if (e.key === ' ') {
    e.preventDefault()
    stepForward()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  if (zoomOpen.value) document.body.style.overflow = ''
})
</script>

<template>
  <div class="cv-root" :class="`cv-mode-${mode}`">
    <div class="cv-stage" @scroll.passive="onStageScroll">
      <!-- ── Навигация (lightbox + spread) ── -->
      <button
        v-if="(mode === 'lightbox' || mode === 'spread') && canGoPrev"
        class="cv-nav cv-nav-prev"
        type="button"
        :aria-label="t('mv.viewer.prev', 'Previous page')"
        @click="mode === 'spread' ? prevSpread() : prevPage()"
      >
        <PhCaretLeft :size="22" weight="bold" />
      </button>
      <button
        v-if="(mode === 'lightbox' || mode === 'spread') && canGoNext"
        class="cv-nav cv-nav-next"
        type="button"
        :aria-label="t('mv.viewer.next', 'Next page')"
        @click="mode === 'spread' ? nextSpread() : nextPage()"
      >
        <PhCaretRight :size="22" weight="bold" />
      </button>

      <!-- ── Lightbox: одна страница на экран ── -->
      <template v-if="mode === 'lightbox'">
        <div class="cv-lightbox">
          <video
            v-if="isVideoPage(currentPageData)"
            :key="`v-${currentPage}`"
            :src="pageUrl(currentPageData)"
            class="cv-page-video"
            controls
            preload="metadata"
            @loadedmetadata="onPageImgLoad"
            @error="onPageImgLoad"
          />
          <img
            v-else-if="currentPageData"
            :key="currentPage"
            :src="pageUrl(currentPageData)"
            :alt="t('mv.viewer.pageAlt', 'Page {n}', { named: { n: currentPage } })"
            class="cv-page-img"
            draggable="false"
            @load="onPageImgLoad"
            @error="onPageImgLoad"
            @click="openZoom"
          />
          <div v-else class="cv-no-pages">
            <PhBookOpen :size="40" />
            <span>{{ t('mv.viewer.noPages', 'This comic has no pages') }}</span>
          </div>
          <div v-if="pageLoading" class="cv-page-shimmer">
            <PhCircleNotch :size="26" class="cv-spin" />
          </div>
        </div>
      </template>

      <!-- ── Spread: развороты (обложка отдельно, дальше пары; видео — одиночное) ── -->
      <div v-else-if="mode === 'spread'" class="cv-spread">
        <template v-for="pageIdx in currentSpread" :key="pageIdx">
          <video
            v-if="isVideoPage(props.pages[pageIdx])"
            :src="pageUrl(props.pages[pageIdx])"
            class="cv-spread-video"
            controls
            preload="metadata"
            @loadedmetadata="onSpreadPageLoad(props.pages[pageIdx])"
            @error="onSpreadPageLoad(props.pages[pageIdx])"
          />
          <img
            v-else
            :src="pageUrl(props.pages[pageIdx])"
            :alt="t('mv.viewer.pageAlt', 'Page {n}', { named: { n: pageIdx + 1 } })"
            :class="{ 'cv-spread-img': true, 'cv-spread-img--single': currentSpread.length === 1 }"
            draggable="false"
            @load="onSpreadPageLoad(props.pages[pageIdx])"
            @error="onSpreadPageLoad(props.pages[pageIdx])"
            @click="openZoomFor(props.pages[pageIdx])"
          />
        </template>
        <div v-if="pageLoading" class="cv-page-shimmer">
          <PhCircleNotch :size="26" class="cv-spin" />
        </div>
      </div>

      <!-- ── Scroll (webtoon): вертикальная колонка ── -->
      <div v-else class="cv-scroll">
        <div
          v-for="(page, i) in pages"
          :key="i"
          class="cv-scroll-item"
          :class="{ 'cv-scroll-item--loaded': loadedScroll.has(page.file_path) }"
        >
          <video
            v-if="isVideoPage(page)"
            :src="pageUrl(page)"
            class="cv-scroll-video"
            controls
            preload="metadata"
            @loadedmetadata="onScrollImgLoad(page.file_path)"
            @error="onScrollImgLoad(page.file_path)"
          />
          <img
            v-else
            :src="pageUrl(page)"
            :alt="t('mv.viewer.pageAlt', 'Page {n}', { named: { n: i + 1 } })"
            loading="lazy"
            class="cv-scroll-img"
            draggable="false"
            @load="onScrollImgLoad(page.file_path)"
            @error="onScrollImgLoad(page.file_path)"
          />
        </div>
      </div>
    </div>

    <!-- ── Зум-оверлей ── -->
    <div
      v-if="zoomOpen"
      class="cv-zoom-overlay"
      :class="{ 'cv-dragging': dragging }"
      @mousedown="onZoomDown"
      @mousemove="onZoomMove"
      @mouseup="onZoomUp"
      @mouseleave="onZoomUp"
      @wheel="onZoomWheel"
    >
      <img
        v-if="zoomImgSrc"
        :src="zoomImgSrc"
        :style="zoomStyle"
        class="cv-zoom-img"
        draggable="false"
        alt=""
      />
      <div class="cv-zoom-hint">
        {{ t('mv.viewer.zoomHint', 'Drag to pan · scroll to zoom · Esc to close') }}
      </div>
      <button
        class="cv-zoom-close"
        type="button"
        :aria-label="t('mv.viewer.closeZoom', 'Close zoom')"
        @click.stop="closeZoom"
      >
        <PhX :size="20" weight="bold" />
      </button>
    </div>

    <!-- ── Плавающий тулбар ── -->
    <div v-if="totalPages > 0" class="cv-toolbar">
      <div class="cv-tool-group">
        <button
          class="cv-tool-btn"
          :class="{ 'cv-tool-btn--active': mode === 'lightbox' }"
          type="button"
          :title="t('mv.viewer.lightbox', 'Page mode')"
          :aria-label="t('mv.viewer.lightbox', 'Page mode')"
          @click="setMode('lightbox')"
        >
          <PhImages :size="17" />
        </button>
        <button
          class="cv-tool-btn"
          :class="{ 'cv-tool-btn--active': mode === 'spread' }"
          type="button"
          :title="t('mv.viewer.spread', 'Spread mode')"
          :aria-label="t('mv.viewer.spread', 'Spread mode')"
          @click="setMode('spread')"
        >
          <PhBookOpen :size="17" />
        </button>
        <button
          class="cv-tool-btn"
          :class="{ 'cv-tool-btn--active': mode === 'scroll' }"
          type="button"
          :title="t('mv.viewer.scroll', 'Scroll mode')"
          :aria-label="t('mv.viewer.scroll', 'Scroll mode')"
          @click="setMode('scroll')"
        >
          <PhList :size="17" />
        </button>
      </div>

      <span class="cv-counter">{{ currentPage }} / {{ totalPages }}</span>

      <div v-if="mode !== 'scroll'" class="cv-tool-group">
        <button
          class="cv-tool-btn"
          type="button"
          :title="t('mv.viewer.zoomOut', 'Zoom out')"
          :aria-label="t('mv.viewer.zoomOut', 'Zoom out')"
          @click="zoomOut"
        >
          <PhMagnifyingGlassMinus :size="17" />
        </button>
        <button
          class="cv-tool-btn"
          type="button"
          :title="t('mv.viewer.zoomIn', 'Zoom in')"
          :aria-label="t('mv.viewer.zoomIn', 'Zoom in')"
          @click="zoomIn"
        >
          <PhMagnifyingGlassPlus :size="17" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cv-root {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--text);
}

.cv-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

/* ─── Lightbox-режим ─── */
.cv-lightbox {
  position: relative;
  height: 100%;
  min-height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 64px;
  background:
    radial-gradient(1200px 500px at 50% -10%, var(--accent-glow), transparent 60%),
    var(--bg);
}

.cv-page-img {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 4px;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.35);
  cursor: zoom-in;
  user-select: none;
  animation: cvPageIn 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

/* Видео-страница (F1): та же рамка, что у картинки, но без cursor: zoom-in */
.cv-page-video {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  border-radius: 4px;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.35);
  background: #000;
  animation: cvPageIn 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes cvPageIn {
  from {
    opacity: 0;
    transform: translateY(10px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.cv-page-shimmer {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.25);
  animation: cvShimmerIn 200ms ease;
}

@keyframes cvShimmerIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.cv-spin {
  color: var(--accent);
  animation: cvSpin 0.8s linear infinite;
}

@keyframes cvSpin {
  to { transform: rotate(360deg); }
}

.cv-no-pages {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--text2);
  font-size: 14px;
}

/* ─── Spread-режим (развороты) ─── */
.cv-spread {
  position: relative;
  height: 100%;
  min-height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 12px 64px;
  background:
    radial-gradient(1200px 500px at 50% -10%, var(--accent-glow), transparent 60%),
    var(--bg);
}

.cv-spread-img {
  max-height: 100%;
  max-width: calc(50% - 5px); /* парный разворот: каждая страница ≤ половины */
  height: auto;
  object-fit: contain;
  border-radius: 4px;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.35);
  cursor: zoom-in;
  user-select: none;
  animation: cvPageIn 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.cv-spread-img--single {
  max-width: 100%;
}

/* Видео в развороте (F1): всегда одиночная страница — полная ширина */
.cv-spread-video {
  max-height: 100%;
  max-width: 100%;
  height: auto;
  border-radius: 4px;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.35);
  background: #000;
  animation: cvPageIn 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

/* ─── Навигационные круги ─── */
.cv-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 10;
  width: 42px;
  height: 42px;
  border: none;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--surface2);
  color: var(--text);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
  cursor: pointer;
  transition: background var(--transition), transform var(--transition);
}

.cv-nav:hover {
  background: var(--surface3);
  transform: translateY(-50%) scale(1.06);
}

.cv-nav:active {
  transform: translateY(-50%) scale(0.96);
}

.cv-nav-prev {
  left: 14px;
}

.cv-nav-next {
  right: 14px;
}

/* ─── Scroll-режим (webtoon) ─── */
.cv-scroll {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 12px 0 96px;
}

.cv-scroll-item {
  max-width: 100%;
  opacity: 0;
  transform: translateY(8px);
  transition: opacity 0.4s ease, transform 0.4s ease;
}

.cv-scroll-item--loaded {
  opacity: 1;
  transform: translateY(0);
}

.cv-scroll-img {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0 auto;
  border-radius: 4px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.25);
}

/* Видео в webtoon-колонке (F1): та же ширина, что у картинок */
.cv-scroll-video {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0 auto;
  border-radius: 4px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.25);
  background: #000;
}

/* ─── Плавающий тулбар ─── */
.cv-toolbar {
  position: absolute;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px;
  background: var(--surface);
  background: color-mix(in srgb, var(--surface) 82%, transparent);
  backdrop-filter: blur(8px);
  border: 1px solid var(--border);
  border-radius: 999px;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.3);
  animation: cvToolbarIn 300ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes cvToolbarIn {
  from {
    opacity: 0;
    transform: translate(-50%, 12px);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0);
  }
}

.cv-tool-group {
  display: flex;
  align-items: center;
  gap: 2px;
}

.cv-tool-group + .cv-tool-group {
  border-left: 1px solid var(--border);
  padding-left: 6px;
}

.cv-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.cv-tool-btn:hover {
  background: var(--surface3);
  color: var(--text);
}

.cv-tool-btn--active,
.cv-tool-btn--active:hover {
  background: var(--accent);
  color: #0b0b0b;
}

.cv-counter {
  min-width: 64px;
  text-align: center;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

/* ─── Зум-оверлей ─── */
.cv-zoom-overlay {
  position: fixed;
  inset: 0;
  z-index: 9998;
  background: rgba(0, 0, 0, 0.88);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  touch-action: none;
  animation: cvZoomIn 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.cv-zoom-overlay:active {
  cursor: grabbing;
}

.cv-zoom-overlay.cv-dragging .cv-zoom-img {
  transition: none;
}

@keyframes cvZoomIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.cv-zoom-img {
  max-width: 94vw;
  max-height: 92vh;
  will-change: transform;
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
  user-select: none;
  -webkit-user-drag: none;
}

.cv-zoom-hint {
  position: absolute;
  /* ниже — плавающий тулбар (z-index 9999 > 9998, виден поверх зум-оверлея) */
  bottom: 76px;
  left: 50%;
  transform: translateX(-50%);
  color: rgba(255, 255, 255, 0.55);
  font-size: 12px;
  background: rgba(0, 0, 0, 0.4);
  padding: 5px 12px;
  border-radius: 999px;
  pointer-events: none;
  white-space: nowrap;
}

.cv-zoom-close {
  position: absolute;
  top: 16px;
  right: 16px;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(0, 0, 0, 0.5);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.15s;
}

.cv-zoom-close:hover {
  background: rgba(255, 255, 255, 0.15);
}

@media (prefers-reduced-motion: reduce) {
  .cv-page-img,
  .cv-page-video,
  .cv-spread-img,
  .cv-spread-video,
  .cv-scroll-item,
  .cv-toolbar,
  .cv-zoom-overlay,
  .cv-spin {
    animation: none !important;
    transition: none !important;
  }
}
</style>
