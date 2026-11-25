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
 *   • spread   — развороты: обложка отдельно, дальше пары (1,2)(3,4)…;
 *     комикс из 2 страниц — один разворот (0,1)
 *     (раскладка — buildSpreadLayout, см. shared/viewer/spreadLayout.ts);
 *   • scroll   — webtoon-колонка, страницы подгружаются лениво, счётчик
 *     отслеживает видимую страницу по скроллу.
 * Видео-страницы определяются ПО РАСШИРЕНИЮ path (.mp4/.webm/.mov/.avi/.mkv —
 * список из src/app/config.py _VIDEO_EXTS; в ответе /api/comics/get полей
 * type/mime нет) и рендерятся как <video controls preload="metadata"> вместо
 * <img>; в spread-режиме видео одиночное (не в паре), КРОМЕ спец-случая
 * N=2 — комикс из двух страниц всегда один разворот, даже из двух видео.
 * Навигация: ←/→/PageUp/PageDown (lightbox + spread), Space → следующая, Esc
 * закрывает зум, +/- зум. Соседние страницы preload'ятся фоном (паттерн Б1
 * LightboxManga), чтобы листание было мгновенным без шиммера.
 *
 * Сетевые факты (см. learnings F2/F3): страницы комикса отдаёт
 * POST /api/comics/get как [{page_number, path}], а сами файлы сервит
 * GET /api/media?path=… (SSRF-защищённый SafeFileResponse).
 */
import { computed, onMounted, onUnmounted } from 'vue'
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
  PhArrowsOut,
} from '@phosphor-icons/vue'
import type { ComicPage } from './types'
import { useReaderMode } from '../../composables/useReaderMode'
import { useReaderZoom } from '../../composables/useReaderZoom'
import { isSfwMasked, revealFile } from '../sfw'
import SfwPlate from '../sfw/SfwPlate.vue'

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

const {
  mode, currentPage, pageLoading, totalPages, currentPageData,
  currentSpread, canGoPrev, canGoNext,
  pageUrl, isVideoPage,
  nextPage, prevPage,
  nextSpread, prevSpread,
  onPageImgLoad, onSpreadPageLoad,
  loadedScroll, onScrollImgLoad, onStageScroll, setMode,
} = useReaderMode({
  pages: () => props.pages,
  initialPage: props.initialPage,
  onPageChange: (n: number) => emit('page-change', n),
})
const {
  zoomOpen, dragging,
  zoomStyle, zoomImgSrc,
  openZoom, openZoomFor, closeZoom, zoomIn, zoomOut,
  onZoomDown, onZoomMove, onZoomUp, onZoomWheel,
} = useReaderZoom({ currentPageData, isVideoPage, pageUrl })

// ─── SFW mode ───
/*
 * The reader is the FULL-SIZE preview, and in admin it sits inside a modal that
 * opens on a click (`DashboardView` → `FileViewerModal`). It follows the SAME
 * shared preference the gallery writes, so no second switch exists here.
 *
 * ── THE REVEAL IS THE MEDIA ITSELF, PLUS ONE CONFIRM ────────────────────────
 * A blurred page is not wrapped in a button: the page's own activation already
 * exists (click → zoom), so a masked click lifts the mask instead of opening the
 * zoom — the gallery tile's rule. Scroll mode has no per-page activation at all,
 * so the plate carries the confirm button the shared `Lightbox` also uses; that
 * is the one keyboard-reachable path, and it lifts the mask on every page the
 * reader is currently showing.
 */
function pageMasked(page: ComicPage | null | undefined): boolean {
  return isSfwMasked(page?.file_path)
}

/** The pages on screen right now — lightbox: one; spread: the pair; scroll: all. */
const sfwPages = computed<ComicPage[]>(() => {
  if (mode.value === 'scroll') return props.pages
  if (mode.value === 'spread') return currentSpread.value.map((i) => props.pages[i]).filter(Boolean)
  return currentPageData.value ? [currentPageData.value] : []
})

const sfwMasked = computed<boolean>(() => sfwPages.value.some((page) => pageMasked(page)))

function revealSfw(): void {
  for (const page of sfwPages.value) revealFile(page.file_path)
}

/** Lightbox page click: reveal first, zoom only once the mask is theirs again. */
function onPageActivate(): void {
  if (sfwMasked.value) {
    revealSfw()
    return
  }
  openZoom()
}

/** Spread page click: reveal that page instead of zooming it. */
function onSpreadActivate(page: ComicPage): void {
  if (pageMasked(page)) {
    revealFile(page.file_path)
    return
  }
  openZoomFor(page)
}

/** Every zoom entry point goes through this, so a blurred page cannot be enlarged. */
function requestZoom(): void {
  if (sfwMasked.value) {
    revealSfw()
    return
  }
  openZoom()
}

function requestZoomIn(): void {
  if (sfwMasked.value) {
    revealSfw()
    return
  }
  zoomIn()
}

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
    requestZoomIn()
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
  <div class="cv-root" :class="`cv-mode-${mode}`" :data-sfw-mask="sfwMasked ? 'true' : 'false'">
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
            :data-sfw-mask="pageMasked(currentPageData) ? 'true' : 'false'"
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
            :data-sfw-mask="pageMasked(currentPageData) ? 'true' : 'false'"
            draggable="false"
            @load="onPageImgLoad"
            @error="onPageImgLoad"
            @click="onPageActivate"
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
            :class="{ 'cv-spread-video': true, 'cv-spread-video--single': currentSpread.length === 1 }"
            :data-sfw-mask="pageMasked(props.pages[pageIdx]) ? 'true' : 'false'"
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
            :data-sfw-mask="pageMasked(props.pages[pageIdx]) ? 'true' : 'false'"
            draggable="false"
            @load="onSpreadPageLoad(props.pages[pageIdx])"
            @error="onSpreadPageLoad(props.pages[pageIdx])"
            @click="onSpreadActivate(props.pages[pageIdx])"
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
            :data-sfw-mask="pageMasked(page) ? 'true' : 'false'"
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
            :data-sfw-mask="pageMasked(page) ? 'true' : 'false'"
            draggable="false"
            @load="onScrollImgLoad(page.file_path)"
            @error="onScrollImgLoad(page.file_path)"
          />
        </div>
      </div>
    </div>

    <!--
      ── SFW plate ──
      The reader's media is not a button, and scroll mode has no per-page
      activation, so the confirm lives here — the same answer the shared
      `Lightbox` uses for its full-size preview. The layer itself is inert, so it
      can never swallow a click meant for the page beneath it.
    -->
    <div v-if="sfwMasked" class="cv-sfw" data-testid="cv-sfw">
      <span class="cv-sfw__plate">
        <SfwPlate @reveal="revealSfw" />
      </span>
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
        :data-sfw-mask="sfwMasked ? 'true' : 'false'"
        draggable="false"
        alt=""
      />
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
          type="button"
          :title="t('mv.viewer.fullscreen', 'Full screen')"
          :aria-label="t('mv.viewer.fullscreen', 'Full screen')"
          @click="requestZoom"
        >
          <PhArrowsOut :size="17" />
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

      <div v-if="mode !== 'scroll'" class="cv-tool-group cv-tool-group--zoom">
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
          @click="requestZoomIn"
        >
          <PhMagnifyingGlassPlus :size="17" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ─── THE READER FILLS ITS CONTAINER, AND NEVER THE VIEWPORT (2026-11-25) ──────
   This was `position: fixed; inset: 0; z-index: 200`, i.e. a viewport overlay no
   matter who mounted it. Every one of the four mount sites (mediavault's reader
   modal AND its `/comics/:id` route, admin's file viewer, content-mgmt's comic
   preview) renders it inside a panel or a page column, so the fixed box escaped
   all four. Measured in Firefox at 1440x900 against the live server:

     · modal open, t=168ms — `.cv-root` measured 894x47, because the modal panel
       carries motion-v's enter `transform` and a transformed ancestor becomes the
       containing block for a fixed descendant. The 100vw/100vh plate inside it
       was clipped to that 47px strip and the toolbar sat MID-SCREEN over the
       dimmed catalogue;
     · t=684ms, the panel's transform is dropped — the reader re-anchored to the
       viewport in one frame: page 716,494 -> 449,68, toolbar y 416 -> 842. Two
       layouts in 516ms, neither of them broken on its own, which is exactly the
       «на секунду он наполовину сломанный» the owner reported;
     · the settled reader covered the modal header, so "Open as page" and the
       close button were painted over and unreachable;
     · on `/comics/:id` the settled reader covered `.cr-bar` (`.elementFromPoint`
       at the bar's centre returned `cv-page-img`), so the back button was gone.

   `absolute` + `inset: 0` is the fix, and it is deliberate rather than a
   rename: mediavault's two surfaces give it a positioned box (`.cmv-body`,
   `.cr-stage`), so the reader is exactly the space it was given, at any size, and
   it travels WITH the panel's entrance animation instead of re-anchoring when that
   animation ends. Measured empirically first (a positioned parent inside a
   transformed grandparent): the nearer positioned ancestor wins, the transform only
   scales the whole subtree — so no snap. Where a caller offers no positioned box
   (admin, content-mgmt at the time of writing) the box falls to that modal's own
   fixed backdrop, which is exactly what those two builds do today: no regression,
   no edit outside this lane. `z-index` stays inside the caller's stacking context. */
.cv-root {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  /* `ComicViewer` is mounted by FOUR builds, but the `--v2c-*` M3 scale is
     declared only in mediavault and portal. In admin (DB file viewer) and
     content-mgmt (comic preview) these four reads used to resolve to nothing,
     so `.cv-root` painted no background at all — the reader floated on
     whatever was behind it. The literals are mediavault's dark-theme values,
     the same shape `shared/notify/NotifyHost.vue` uses (`var(--text, #e0e0e0)`);
     they are fallbacks, never declarations, so the two builds that DO define
     the scale are untouched. Do not "fix" this by defining `--v2c-*` in the
     other builds — that scale is protected per-build. */
  background: var(--v2c-bg, #0f1119);
  color: var(--v2c-on-surface, #e2e3ee);
  overflow: hidden;
}

/* ─── SFW mode ───
   The PICTURE is blurred and the box it lives in is untouched, so `max-width` /
   `max-height` still resolve and the stage cannot reflow when the mask lifts.
   `blur` is used rather than `opacity` because the media must stay recognizable
   as "a photo is here" without being readable. */
.cv-page-img[data-sfw-mask='true'],
.cv-page-video[data-sfw-mask='true'],
.cv-spread-img[data-sfw-mask='true'],
.cv-spread-video[data-sfw-mask='true'],
.cv-scroll-img[data-sfw-mask='true'],
.cv-scroll-video[data-sfw-mask='true'],
.cv-zoom-img[data-sfw-mask='true'] {
  filter: blur(26px) saturate(0.8);
}

/* Above the stage, below `.cv-toolbar` (9999): the reader's own controls stay
   reachable while the mask is up. The layer itself is inert so it cannot swallow
   a click meant for the page; only the plate inside is interactive. */
.cv-sfw {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: grid;
  place-items: center;
  pointer-events: none;
}

.cv-sfw__plate {
  pointer-events: auto;
}

.cv-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

/* ─── Lightbox-режим ─── */
/*
   ── THE PLATE IS THE STAGE, NOT THE VIEWPORT ────────────────────────────────
   `height: 100vh; width: 100vw` was the other half of the same defect: inside the
   modal panel that is a 1440x900 box inside a 894x47 one. `inset: 0` against
   `.cv-stage` (this component's own positioned box) means the plate is exactly the
   space the reader was given, at any size, in any build, during the panel's
   entrance animation and after it.
   `border-radius: 0` — the plate is the surface here, and a rounded full-bleed
   rectangle only reveals the root's background at its four corners.
   The ground is the GALLERY's (a static vignette over `--v2c-bg`, transcribed from
   `views/gallery/ui/GalleryBackground.vue`), so the reader and the wall are the
   same room; the old 135deg two-stop gradient is gone with the viewport box. */
.cv-lightbox {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  /* The bottom inset is the toolbar's own footprint (44 + 14 + 8), so a page can
     never slide under the controls; the top/side insets are the lightbox's
     breathing room and are the ladder's 16/24/40 rather than a fixed 48. */
  padding: 24px 24px calc(66px + env(safe-area-inset-bottom, 0px));
  background-color: var(--v2c-bg, #0f1119);
  background-image: radial-gradient(
    112% 92% at 50% 24%,
    transparent 34%,
    rgba(0, 0, 0, 0.52) 100%
  );
  overflow: hidden;
}

.cv-page-img {
  /* The plate owns the box now, so the media is bounded by it rather than by the
     viewport. `max-width: 95vw` was the same viewport assumption the plate had. */
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  /* The lightbox's own page wrap is 4px (`.lb-img-wrap`), not 28 — a page is a
     page in both viewers. */
  border-radius: 4px;
  box-shadow: 0 12px 60px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.05);
  cursor: zoom-in;
  user-select: none;
  animation: cvPageIn 160ms ease-out;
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
  animation: cvPageIn 160ms ease-out;
}

@keyframes cvPageIn {
  /* Opacity plus 1.5% of scale, and NO vertical travel: the 10px `translateY` this
     used to carry read as a bounce on every page step, and 280ms made a fast read
     feel sluggish (owner, 2026-11-10: «я хочу что то плавное, но быстрое»). 160ms
     sits inside the lightbox's own 120-180ms window so the two viewers cannot
     disagree about what a page change looks like. The reduced-motion gate at the
     foot of this file makes it a hard cut. */
  from {
    opacity: 0;
    transform: scale(0.985);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

/* The loading indicator is a CHIP, not a veil.
   It used to be `inset: 0` with a 25% black wash, which made every page change
   look like a layout failure for as long as the image took. The plate is already
   the right size and the right colour before the page arrives, so the only thing
   missing is the page itself — one small control-sized chip says that, and it sits
   where the toolbar is not. */
.cv-page-shimmer {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 4px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
  pointer-events: none;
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
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  /* 64px was the arrow gutter at full width; at 390 that leaves 262px for a whole
     spread. 16px clears a 44px arrow at every width the reader runs at, because
     the arrows are 14px from the edge and 44 wide. */
  padding: 16px 16px calc(66px + env(safe-area-inset-bottom, 0px));
  background-color: var(--v2c-bg, #0f1119);
  background-image: radial-gradient(
    112% 92% at 50% 24%,
    transparent 34%,
    rgba(0, 0, 0, 0.52) 100%
  );
  overflow: hidden;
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
  animation: cvPageIn 160ms ease-out;
}

.cv-spread-img--single {
  max-width: 100%;
}

/* Видео в развороте: в паре (N=2) — половина ширины, одиночное — полная */
.cv-spread-video {
  max-height: 100%;
  max-width: calc(50% - 5px);
  height: auto;
  border-radius: 4px;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.35);
  background: #000;
  animation: cvPageIn 160ms ease-out;
}

.cv-spread-video--single {
  max-width: 100%;
}

/* ─── Навигационные круги ───
   44px at every width. The old 42 was neither a pointer target nor a finger one;
   the gallery's own rule for a control a finger has to hit is 44 (`MobileChrome.css`),
   and a 2px difference buys nothing on a pointer. Surface and hairline are the
   toolbar's, so the two control groups are the same material. */
.cv-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 10;
  width: 44px;
  height: 44px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  color: var(--v2c-on-surface, #e2e3ee);
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 4px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
  cursor: pointer;
  transition: background-color 0.2s ease, border-color 0.2s ease;
}

.cv-nav:hover {
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 96%, transparent);
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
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

/* ─── Плавающий тулбар ───
   The gallery's control strip, value for value: the 88% `--v2c-surface` fill, the
   8% accent hairline and the two-layer `--v2c-shadow` are what `GalleryPagination`
   and the chrome wear (`views/gallery/ui/GalleryPagination.css`), and the selected
   control is the pager's tonal plate — `--v2c-primary-container` with
   `--v2c-on-primary-container` — not a saturated accent fill. A tool that reads as
   "current" and a page number that reads as "current" are the same statement. */
.cv-toolbar {
  position: absolute;
  bottom: calc(14px + env(safe-area-inset-bottom, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 999px;
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 4px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
  animation: cvToolbarIn 300ms cubic-bezier(0.22, 1, 0.36, 1);
  /* The strip is chrome: it never scrolls with a webtoon column. */
  pointer-events: auto;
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
  border-left: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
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
  color: var(--v2c-on-surface-variant, #9395a6);
  cursor: pointer;
  transition: background-color 0.2s ease, color 0.2s ease;
}

.cv-tool-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--v2c-on-surface, #e2e3ee);
}

/* The pager's own selected treatment: the M3 tonal plate, not a full-strength
   accent fill (`GalleryPagination.css`, `[aria-current='page']`). */
.cv-tool-btn--active,
.cv-tool-btn--active:hover {
  background: var(--v2c-primary-container, rgba(99, 102, 241, 0.12));
  color: var(--v2c-on-primary-container, #d6d7ff);
}

.cv-tool-btn:focus-visible,
.cv-nav:focus-visible,
.cv-zoom-close:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

.cv-counter {
  min-width: 64px;
  text-align: center;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--v2c-on-surface-variant, #9395a6);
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

/* ─── Phone: one row, 44px targets, no horizontal scroll ───────────────────────
   MEASURED at 390x844: the strip is six 32px controls plus a 64px counter — 320px
   of content inside a 390px screen once the 14px insets are paid, and the gallery's
   44px touch target would have made it 434. So the ZOOM PAIR leaves the strip on a
   phone: both buttons only act on the zoom overlay, and that overlay has its own
   entry (`Full screen`) and its own close, so nothing becomes unreachable. What is
   left is four 44px controls and the counter, 252px wide. */
@media (max-width: 599.98px) {
  .cv-toolbar {
    gap: 4px;
    padding: 4px 6px;
    max-width: calc(100% - 16px);
  }

  .cv-tool-btn {
    width: 44px;
    height: 44px;
  }

  .cv-tool-group--zoom {
    display: none;
  }

  .cv-counter {
    min-width: 52px;
    font-size: 12px;
  }

  .cv-nav-prev {
    left: 6px;
  }

  .cv-nav-next {
    right: 6px;
  }

  /* The page's own breathing room is smaller than the desktop plate's, and the
     bottom inset still reserves the toolbar. */
  .cv-lightbox {
    padding: 8px 8px calc(66px + env(safe-area-inset-bottom, 0px));
  }

  .cv-zoom-close {
    width: 44px;
    height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cv-page-img,
  .cv-page-video,
  .cv-spread-img,
  .cv-spread-video,
  .cv-scroll-item,
  .cv-toolbar,
  .cv-zoom-overlay,
  .cv-nav,
  .cv-tool-btn,
  .cv-page-shimmer,
  .cv-spin {
    animation: none !important;
    transition: none !important;
  }
}
</style>
