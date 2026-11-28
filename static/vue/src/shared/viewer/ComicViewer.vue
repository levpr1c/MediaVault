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
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhBookOpen,
  PhCaretDown,
  PhCaretLeft,
  PhCaretRight,
  PhCircleNotch,
  PhCornersIn,
  PhCornersOut,
  PhDownloadSimple,
  PhImages,
  PhList,
  PhMagnifyingGlassMinus,
  PhMagnifyingGlassPlus,
  PhQuestion,
  PhRectangle,
  PhX,
} from '@phosphor-icons/vue'
import type { ComicPage } from './types'
import { useReaderMode } from '../../composables/useReaderMode'
import { useReaderZoom } from '../../composables/useReaderZoom'
import { usePhoneViewport } from './immersive'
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
  zoomOpen, dragging, zoomTarget, zoomScale, zoomX, zoomY,
  zoomStyle, zoomImgSrc,
  openZoom, openZoomFor, closeZoom, zoomIn, zoomOut,
  onZoomDown, onZoomMove, onZoomUp, onZoomWheel,
} = useReaderZoom({ currentPageData, isVideoPage, pageUrl })

/* ─── THE READER OWNS THE SCREEN (2026-11-29) ─────────────────────────────────
 * The owner's phone, verbatim: «Тут вообще бы убрать панельку снизу, мб сделать
 * так ЧТОБЫ САЙТ ВООБЩЕ НА ВЕСЬ ЭКРАН ОТКРЫЛСЯ.» — then, once he had found the
 * fullscreen control himself («а нет, кнопка открытия есть»): he is NOT asking for
 * a NEW affordance. He is asking for the READING SURFACE to be the screen.
 *
 * So the bottom bar is RETRACTED, not deleted: it is still in the DOM, it still
 * carries every control (including the fullscreen one, exactly where it was),
 * and it comes back on a deliberate gesture. What changes on a phone is the
 * DEFAULT: the page owns the screen, the bar is summoned.
 *
 * ── THE GESTURE: AN EDGE SWIPE, NOT A TAP ────────────────────────────────────
 * The obvious candidate — «tap the page centre» — is TAKEN: the page's own
 * click opens the zoom lens (`onPageActivate`), and a tap that sometimes zooms
 * and sometimes summons chrome is worse than no gesture at all. So the gesture
 * is an EDGE SWIPE:
 *
 *   · swipe UP from the bottom edge  → the bar comes back;
 *   · swipe DOWN from the top edge    → the bar goes away again.
 *
 * Why this one and not the alternatives:
 *   · it is VERTICAL and EDGE-ANCHORED, so it can never be read as the
 *     horizontal page turn — the horizontal travel is gated out explicitly
 *     (`SWIPE_MAX_DX`), so a sideways flick stays a page turn;
 *   · it is a DRAG, so it cannot collide with the tap that opens the lens;
 *   · it is thumb-reachable on a phone and it is the platform's own idiom for
 *     a bottom-edge affordance;
 *   · a permanent handle would put chrome back over the page — the exact thing
 *     the owner asked to remove.
 *
 * The one place it is NOT available is the webtoon column (`scroll`): there the
 * column owns vertical gestures, and the bar is also the only way OUT of the
 * column (the mode switcher lives in it), so that bar stays up.
 */
const phone = usePhoneViewport()

/** The bottom bar's own state. Hidden by default on a phone; a desktop keeps it. */
const chromeVisible = ref(!phone.value)

/**
 * The bar as the reader actually shows it. The column keeps it (see above);
 * everywhere else it follows the gesture.
 */
const chromeShown = computed(() => mode.value === 'scroll' || chromeVisible.value)

/* ─── THE WAY BACK DOWN (owner, 2026-11-29) ───────────────────────────────────
 * «чтобы КРОМЕ ТОГО ЧТОБЫ ПОКАЗАТЬ ПАНЕЛЬ, МОЖНО БЫЛО ЕЁ И СКРЫТЬ (обратное
 * действие буквально)». He is right, and the report is precise: the edge swipe
 * that DISMISSES the bar exists (down from the top edge), but it is INVISIBLE —
 * a person who opened the bar with a gesture has nothing to look at that says
 * how to put it back.
 *
 * So the bar carries its own handle: a chevron-DOWN tab sitting ON the strip's
 * top edge, in the strip's own material. Why a tab on the panel and not a
 * button in a screen corner:
 *   · it is the PHYSICAL INVERSE of the gesture that summoned the bar — the
 *     swipe comes UP from the bottom edge, the tab points DOWN into that same
 *     edge — so the pair reads as one idea in two directions;
 *   · it costs no WIDTH, which matters because the phone strip already spends
 *     313px of a 344px lane at 360px wide; a 44px control wedged into that row
 *     would overflow on the narrowest device the reader runs at;
 *   · a handle is found by SHAPE, before any label is read — which is the
 *     discoverability the owner was missing.
 *
 * It is offered only where the swipe can undo it: a desktop never hides the bar
 * (there is no touch gesture to bring it back), and the webtoon column owns its
 * vertical gestures and is the only way out of itself, so neither gets a
 * control that would either strand the bar or do nothing. */
const chromeDismissible = computed(
  () => phone.value && chromeShown.value && mode.value !== 'scroll',
)

/* ─── THE FIRST-USE HINT ──────────────────────────────────────────────────────
 * A gesture nobody knows is a gesture nobody uses. The hint teaches it ONCE —
 * one byte in `localStorage`, the same shape `shared/sfw` uses — and it leaves
 * the moment the bar it teaches is on screen, because at that point it has
 * done its job. It never repeats: the byte is written the first time the hint
 * is shown, not when it is dismissed. */
const CHROME_HINT_KEY = 'mv.reader.chrome.hint'
const hintVisible = ref(false)
let hintTimer: ReturnType<typeof setTimeout> | null = null

function hintAlreadySeen(): boolean {
  try {
    return localStorage.getItem(CHROME_HINT_KEY) === '1'
  } catch {
    // Private mode / storage disabled: assume the hint was seen, so a reader
    // in that browser is not nagged on every page.
    return true
  }
}

function maybeShowHint(): void {
  if (!phone.value) return
  if (hintAlreadySeen()) return
  try {
    localStorage.setItem(CHROME_HINT_KEY, '1')
  } catch {
    /* storage disabled — the hint still shows, it just shows again next time */
  }
  hintVisible.value = true
  if (hintTimer !== null) clearTimeout(hintTimer)
  hintTimer = setTimeout(() => {
    hintVisible.value = false
    hintTimer = null
  }, 5200)
}

watch(phone, (isPhone) => {
  chromeVisible.value = !isPhone
  if (isPhone) maybeShowHint()
}, { immediate: true })

/* The hint has done its job the moment the bar it teaches is on screen. */
watch(chromeShown, (shown) => {
  if (shown) hintVisible.value = false
})

/* ─── THE EDGE SWIPE ─────────────────────────────────────────────────────────
 * Pointer Events, not Touch Events: one code path for finger, pen and mouse,
 * and the gesture can be exercised by a test without a touch device. The
 * press is watched on the reader's own root (the reading surface); the release
 * is watched on the window, because a drag that ends outside the reader is
 * still a drag. */
const EDGE_BAND_PX = 28
const SWIPE_MIN_PX = 48
const SWIPE_MAX_DX = 40

interface EdgeStart {
  x: number
  y: number
  edge: 'top' | 'bottom'
}

let edgeStart: EdgeStart | null = null

/* A RECOGNISED SWIPE ENDS IN A CLICK ON WHATEVER WAS UNDER THE FINGER, and in
 * the paged modes that click opens the lens (`onPageActivate`). A TOUCH drag
 * never synthesises a click — the browser only does that for a tap — but a
 * MOUSE drag does, and it did: measured in Firefox at 844x390 against the live
 * server, the swipe that summoned the bar also threw the magnifier over the
 * page. That is the gesture fighting the tap, which the owner forbade. So a
 * recognised swipe is remembered for exactly one event and the two activation
 * handlers swallow it. The flag is cleared at the START of the next press, so
 * it can never eat a real tap. */
let swipeJustHappened = false

/** The chrome, the lens and the help sheet answer for themselves. */
function isChromeTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.closest !== 'function') return false
  return el.closest('.cv-toolbar, .cv-zoom-overlay, .cv-help') !== null
}

function onEdgePointerDown(e: PointerEvent): void {
  edgeStart = null
  // A new press always clears the previous swipe's claim on the click.
  swipeJustHappened = false
  if (!phone.value) return
  if (zoomOpen.value || helpOpen.value) return
  if (isChromeTarget(e.target)) return
  const el = rootRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.height <= 0) return
  if (e.clientY - rect.top <= EDGE_BAND_PX) {
    edgeStart = { x: e.clientX, y: e.clientY, edge: 'top' }
  } else if (rect.bottom - e.clientY <= EDGE_BAND_PX) {
    edgeStart = { x: e.clientX, y: e.clientY, edge: 'bottom' }
  }
}

function onEdgePointerUp(e: PointerEvent): void {
  const start = edgeStart
  edgeStart = null
  if (!start || !phone.value) return
  // The column owns vertical gestures — see the block above.
  if (mode.value === 'scroll') return
  const dx = e.clientX - start.x
  const dy = e.clientY - start.y
  // A sideways flick is a page turn, never an edge swipe.
  if (Math.abs(dx) > SWIPE_MAX_DX) return
  const up = start.edge === 'bottom' && dy <= -SWIPE_MIN_PX
  const down = start.edge === 'top' && dy >= SWIPE_MIN_PX
  if (!up && !down) return
  swipeJustHappened = true
  chromeVisible.value = up
}

/** The browser took the pointer over (a scroll, a native gesture): forget it. */
function onEdgePointerCancel(): void {
  edgeStart = null
}

/* ─── Зум — на РАЗВОРОТ, а не на страницу ────────────────────────────────────
 * A spread is one picture in two halves, so the magnifier has to enlarge that
 * picture and drag it as a whole — otherwise a doubled page gets a lens that
 * only sees one of its halves. `zoomUnitPages` is that unit: the whole current
 * spread in spread mode (video pages stay out of it, they have native
 * controls), one page everywhere else. `useReaderZoom` still owns the scale and
 * the pan; it renders the unit that this computed hands it.
 */
const zoomUnitPages = computed<ComicPage[]>(() => {
  if (!zoomOpen.value) return []
  if (mode.value === 'spread') {
    const pair = currentSpread.value
      .map((i) => props.pages[i])
      .filter((p): p is ComicPage => p != null && !isVideoPage(p))
    if (pair.length > 1) return pair
  }
  const single = zoomTarget.value ?? currentPageData.value
  return single && !isVideoPage(single) ? [single] : []
})

/** More than one page in the lens = the zoom overlay draws the pair, not an image. */
const zoomIsSpread = computed(() => zoomUnitPages.value.length > 1)

const zoomPercent = computed(() => `${Math.round(zoomScale.value * 100)}%`)

/* The reset the lightbox has and the reader did not. It keeps the overlay OPEN
 * (that is what makes it a reset rather than a close) and returns the unit to
 * its fit size, centred — the state every zoom starts in. */
function resetZoom(): void {
  zoomScale.value = 1
  zoomX.value = 0
  zoomY.value = 0
}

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
  // A swipe that ended here already did its own job — see `swipeJustHappened`.
  if (swipeJustHappened) return
  if (sfwMasked.value) {
    revealSfw()
    return
  }
  openZoom()
}

/** Spread page click: reveal that page instead of zooming the spread. */
function onSpreadActivate(page: ComicPage): void {
  if (swipeJustHappened) return
  if (pageMasked(page)) {
    revealFile(page.file_path)
    return
  }
  openZoomFor(page)
}

/** Every zoom entry point goes through this, so a blurred page cannot be enlarged. */
function requestZoomIn(): void {
  if (sfwMasked.value) {
    revealSfw()
    return
  }
  zoomIn()
}

// ─── Полный экран, справка, страница-файл ───
/*
 * ── FULLSCREEN IS A REAL FULLSCREEN NOW ─────────────────────────────────────
 * The toolbar slot labelled «Full screen» used to open the zoom overlay — a
 * magnifier wearing a fullscreen label, and the one control in this strip whose
 * word did not describe its act. The lightbox's twin button calls
 * `requestFullscreen` on its own overlay and reads `document.fullscreenElement`
 * as the truth; this does the same on `.cv-root`, so the whole reader (plate,
 * navigation, toolbar) becomes the fullscreen element and the caller's bar /
 * modal header step aside — which is exactly the extra height a spread needs.
 *
 * `requestFullscreen` is absent in happy-dom and older engines, and Firefox
 * refuses it without user activation, so both paths are guarded: a refusal must
 * leave the reader exactly as it was, never half-toggled. The icon is driven by
 * the event, not by the click, because Esc / the browser's own UI can exit.
 */
const rootRef = ref<HTMLElement | null>(null)
const isFullscreen = ref(false)

function syncFullscreen(): void {
  isFullscreen.value = !!document.fullscreenElement
}

async function toggleFullscreen(): Promise<void> {
  if (document.fullscreenElement) {
    try {
      await document.exitFullscreen()
    } catch { /* already gone */ }
    syncFullscreen()
    return
  }
  const el = rootRef.value
  if (!el || typeof el.requestFullscreen !== 'function') return
  try {
    await el.requestFullscreen()
  } catch { /* refused: no user gesture, or the engine forbids it */ }
  syncFullscreen()
}

/** The keyboard map, in the same shape the lightbox puts behind its «?». */
const helpOpen = ref(false)

/**
 * The page file itself, as a download rather than a viewer.
 *
 * The lightbox's `download` hands the file to a backend task because a gallery
 * row may live behind a remote CDN. A comic page is already a local file served
 * by `/api/media` from this origin, so the browser's own download path is the
 * honest one: one anchor, no endpoint, no second copy. It lands under the
 * page's real file name because the URL is same-origin (the `download`
 * attribute is honoured only there, which is the whole reason this is safe).
 */
const downloadPage = computed<ComicPage | null>(() => currentPageData.value)

// ─── Клавиатура ───
/*
 * Order matters, and it is the same order the controls are stacked in: the help
 * sheet owns Escape while it is up (it is the topmost surface), the zoom overlay
 * owns it next, and only then does Escape belong to whoever mounted the reader.
 * `f` / `0` / `?` are additions, not replacements — the lightbox's map has
 * Shift+F, 0 and ? in the same places, so the two viewers answer the same keys.
 */
function onKeydown(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return

  if (helpOpen.value) {
    if (e.key === 'Escape' || e.key === '?' || e.key === '/') {
      e.preventDefault()
      helpOpen.value = false
    }
    return
  }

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
    } else if (e.key === '0') {
      e.preventDefault()
      resetZoom()
    } else if (e.key === '?' || e.key === '/') {
      // The lightbox's map answers `?` while zoomed too; the sheet stacks above
      // the lens, and Escape takes it down first.
      e.preventDefault()
      helpOpen.value = true
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault()
      void toggleFullscreen()
    }
    return
  }

  if (e.key === '?') {
    e.preventDefault()
    helpOpen.value = true
    return
  }
  if (e.key === 'f' || e.key === 'F') {
    e.preventDefault()
    void toggleFullscreen()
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

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('fullscreenchange', syncFullscreen)
  // The release is watched on the WINDOW: a drag that ends outside the reader
  // is still the reader's drag, and a drag the browser took over (a scroll)
  // ends in `pointercancel` and must forget its start.
  window.addEventListener('pointerup', onEdgePointerUp)
  window.addEventListener('pointercancel', onEdgePointerCancel)
  // The reader can be re-mounted while the page is ALREADY fullscreen (the host
  // re-renders on `ready`), and `fullscreenchange` has fired by then.
  syncFullscreen()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  document.removeEventListener('fullscreenchange', syncFullscreen)
  window.removeEventListener('pointerup', onEdgePointerUp)
  window.removeEventListener('pointercancel', onEdgePointerCancel)
  if (hintTimer !== null) {
    clearTimeout(hintTimer)
    hintTimer = null
  }
  if (zoomOpen.value) document.body.style.overflow = ''
})
</script>

<template>
  <div
    ref="rootRef"
    class="cv-root"
    :class="`cv-mode-${mode}`"
    :data-sfw-mask="sfwMasked ? 'true' : 'false'"
    :data-fullscreen="isFullscreen ? 'true' : 'false'"
    :data-cv-immersive="phone ? 'true' : 'false'"
    :data-cv-chrome="chromeShown ? 'shown' : 'hidden'"
    @pointerdown="onEdgePointerDown"
  >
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

      <!-- ── Spread: развороты (обложка отдельно, дальше пары; видео — одиночное) ──
           THE PAIR IS ONE OBJECT, and `.cv-spread-pair` is what makes it one.
           The pages used to be direct children of the plate with a 10px gutter
           and a per-page `max-width: calc(50% - 5px)`, i.e. each half was sized
           as if it were alone on the screen: on a 1280x1816 / 1057x1500 pair that
           produced two boxes 493.4 vs 493.3 wide, and on a mixed-shape pair (the
           corpus has covers at 1.63 beside pages at 0.58) two boxes of wildly
           different height sitting on one centre line. The row below has a
           definite height, a 2px seam instead of a gutter, and shrinkable halves
           with `min-width: 0`, so the pair shares one height, never exceeds the
           plate, and can never be CLIPPED by `overflow: hidden` — the plate's
           crop was silent before, because nothing measured it. -->
      <div v-else-if="mode === 'spread'" class="cv-spread">
        <div class="cv-spread-pair" :data-count="currentSpread.length">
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
        </div>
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

    <!-- ── Зум-оверлей ──
         THE LENS HOLDS THE WHOLE SPREAD (2026-11-26). It used to render only the
         page that was clicked, so magnifying a doubled page showed half of the
         picture and the pan moved that half. Now the SPREAD is the object: one
         wrapper wearing `.cv-zoom-img` (the class the pan/scale already live on,
         and the one `onZoomWheel` measures for cursor-centred zoom), carrying
         `zoomStyle` on its own transform, with the pair laid out inside it. One
         transform, one rect, one drag — the whole spread moves as a unit. -->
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
      <div
        v-if="zoomIsSpread"
        class="cv-zoom-img cv-zoom-spread"
        :style="zoomStyle"
        data-testid="cv-zoom-spread"
      >
        <img
          v-for="page in zoomUnitPages"
          :key="page.file_path"
          :src="pageUrl(page)"
          class="cv-zoom-page"
          :data-sfw-mask="pageMasked(page) ? 'true' : 'false'"
          draggable="false"
          alt=""
        />
      </div>
      <img
        v-else-if="zoomImgSrc"
        :src="zoomImgSrc"
        :style="zoomStyle"
        class="cv-zoom-img"
        :data-sfw-mask="sfwMasked ? 'true' : 'false'"
        draggable="false"
        alt=""
      />
      <!-- The lens's own controls. Hidden from 600px up, where the strip below
           already carries them (the lightbox keeps its zoom controls in the toolbar
           while zoomed, and so does this one). Below 600px the strip cannot hold
           them — four 44px mode controls plus the counter already spend 313 of the
           374px lane — and without them a phone could OPEN the lens and never
           magnify, because the reader has no pinch handler. So on a phone the lens
           carries its own: −, %, +, reset. -->
      <div class="cv-zoom-tools" @mousedown.stop @wheel.stop>
        <button
          class="cv-tool-btn"
          type="button"
          :aria-label="t('mv.viewer.zoomOut', 'Zoom out')"
          @click.stop="zoomOut"
        >
          <PhMagnifyingGlassMinus :size="18" weight="bold" />
        </button>
        <span class="cv-zoom-level">{{ zoomPercent }}</span>
        <button
          class="cv-tool-btn"
          type="button"
          :aria-label="t('mv.viewer.zoomIn', 'Zoom in')"
          @click.stop="requestZoomIn"
        >
          <PhMagnifyingGlassPlus :size="18" weight="bold" />
        </button>
        <button
          class="cv-tool-btn"
          type="button"
          :aria-label="t('mv.viewer.zoomReset', 'Reset zoom')"
          @click.stop="resetZoom"
        >
          <PhRectangle :size="18" weight="bold" />
        </button>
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

    <!-- ── Плавающий тулбар ──
         The lightbox's strip, control for control and metric for metric: a round
         card of 30px controls at 6px, 11px tabular readouts, hairline separators
         between semantic groups, and the same buttons the lightbox offers. The
         surface stays the reader's (its own `--v2c-*` material, because it must
         paint in four builds), but the shapes and the spacing are shared, so the
         two viewers read as one product rather than two strips. -->
    <div v-if="totalPages > 0" class="cv-toolbar">
      <!-- ── The way back down (see `chromeDismissible`) ──
           A 44x44 chevron-down tab on the strip's own top edge: the inverse of
           the swipe that summoned the bar, and the one thing a reader can find
           without knowing a gesture. It rides on the strip, so it costs the
           control row no width, and it can never be a dead control: it is
           rendered only where the bar is allowed to go away. -->
      <button
        v-if="chromeDismissible"
        class="cv-hide"
        type="button"
        :title="t('mv.viewer.hideChrome', 'Hide controls')"
        :aria-label="t('mv.viewer.hideChrome', 'Hide controls')"
        data-testid="cv-hide"
        @click="chromeVisible = false"
      >
        <PhCaretDown :size="18" weight="bold" />
      </button>

      <div class="cv-tool-group">
        <button
          class="cv-tool-btn"
          :class="{ 'cv-tool-btn--active': mode === 'lightbox' }"
          type="button"
          :title="t('mv.viewer.lightbox', 'Page mode')"
          :aria-label="t('mv.viewer.lightbox', 'Page mode')"
          @click="setMode('lightbox')"
        >
          <PhImages :size="18" weight="bold" />
        </button>
        <button
          class="cv-tool-btn"
          :class="{ 'cv-tool-btn--active': mode === 'spread' }"
          type="button"
          :title="t('mv.viewer.spread', 'Spread mode')"
          :aria-label="t('mv.viewer.spread', 'Spread mode')"
          @click="setMode('spread')"
        >
          <PhBookOpen :size="18" weight="bold" />
        </button>
        <button
          class="cv-tool-btn"
          type="button"
          :title="t('mv.viewer.fullscreen', 'Full screen')"
          :aria-label="t('mv.viewer.fullscreen', 'Full screen')"
          :aria-pressed="isFullscreen ? 'true' : 'false'"
          @click="toggleFullscreen"
        >
          <PhCornersIn v-if="isFullscreen" :size="18" weight="bold" />
          <PhCornersOut v-else :size="18" weight="bold" />
        </button>
        <button
          class="cv-tool-btn"
          :class="{ 'cv-tool-btn--active': mode === 'scroll' }"
          type="button"
          :title="t('mv.viewer.scroll', 'Scroll mode')"
          :aria-label="t('mv.viewer.scroll', 'Scroll mode')"
          @click="setMode('scroll')"
        >
          <PhList :size="18" weight="bold" />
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
          <PhMagnifyingGlassMinus :size="18" weight="bold" />
        </button>
        <span v-if="zoomOpen" class="cv-zoom-level" data-testid="cv-zoom-level">{{ zoomPercent }}</span>
        <button
          class="cv-tool-btn"
          type="button"
          :title="t('mv.viewer.zoomIn', 'Zoom in')"
          :aria-label="t('mv.viewer.zoomIn', 'Zoom in')"
          @click="requestZoomIn"
        >
          <PhMagnifyingGlassPlus :size="18" weight="bold" />
        </button>
        <button
          v-if="zoomOpen"
          class="cv-tool-btn"
          type="button"
          :title="t('mv.viewer.zoomReset', 'Reset zoom')"
          :aria-label="t('mv.viewer.zoomReset', 'Reset zoom')"
          @click="resetZoom"
        >
          <PhRectangle :size="18" weight="bold" />
        </button>
      </div>

      <div class="cv-tool-group cv-tool-group--more">
        <a
          v-if="downloadPage"
          class="cv-tool-btn cv-tool-link"
          :href="pageUrl(downloadPage)"
          :download="downloadPage.file_path.split('/').pop() || 'page'"
          :title="t('mv.viewer.download', 'Download page')"
          :aria-label="t('mv.viewer.download', 'Download page')"
        >
          <PhDownloadSimple :size="18" weight="bold" />
        </a>
        <button
          class="cv-tool-btn"
          type="button"
          :title="t('mv.viewer.help', 'Keyboard shortcuts')"
          :aria-label="t('mv.viewer.help', 'Keyboard shortcuts')"
          :aria-expanded="helpOpen ? 'true' : 'false'"
          @click="helpOpen = !helpOpen"
        >
          <PhQuestion :size="18" weight="bold" />
        </button>
      </div>
    </div>

    <!-- ── The first-use hint ──
         It teaches the ONE gesture that brings the bar back, it sits just above
         the bar's resting place (so the bar never lands on top of it), and it
         leaves the moment the bar appears — `watch(chromeShown)` — because at
         that point it has done its job. It is `pointer-events: none`: it is a
         sentence, not a control, and it must never eat a tap meant for the
         page. -->
    <Transition name="cv-hint">
      <p v-if="hintVisible" class="cv-hint" role="status" data-testid="cv-hint">
        {{ t('mv.viewer.chromeHint', 'Swipe up from the bottom edge for the controls') }}
      </p>
    </Transition>

    <!-- ── Справка по клавишам ──
         The lightbox's sheet in the reader's material: 12px card, kbd chips, a
         header with its own close. It sits above the toolbar (10000 > 9999) and
         owns Escape while it is up. -->
    <div v-if="helpOpen" class="cv-help" @click.self="helpOpen = false">
      <div class="cv-help__panel" role="dialog" aria-modal="true" aria-labelledby="cv-help-title">
        <div class="cv-help__head">
          <h3 id="cv-help-title">{{ t('mv.viewer.help', 'Keyboard shortcuts') }}</h3>
          <button
            class="cv-help__close"
            type="button"
            :aria-label="t('mv.viewer.helpClose', 'Close help')"
            @click="helpOpen = false"
          >
            <PhX :size="16" weight="bold" />
          </button>
        </div>
        <dl class="cv-help__grid">
          <div class="cv-help__row"><dt><kbd>←</kbd><kbd>→</kbd></dt><dd>Page / spread back and forward</dd></div>
          <div class="cv-help__row"><dt><kbd>Space</kbd></dt><dd>Next page / spread</dd></div>
          <div class="cv-help__row"><dt><kbd>+</kbd><kbd>−</kbd></dt><dd>Zoom in / out</dd></div>
          <div class="cv-help__row"><dt><kbd>0</kbd></dt><dd>Reset the zoom</dd></div>
          <div class="cv-help__row"><dt><kbd>F</kbd></dt><dd>Full screen</dd></div>
          <div class="cv-help__row"><dt><kbd>Esc</kbd></dt><dd>Close help / zoom, leave full screen</dd></div>
          <div class="cv-help__row"><dt><kbd>?</kbd></dt><dd>This list</dd></div>
        </dl>
        <p class="cv-help__note">
          In spread mode the magnifier takes the whole spread, and dragging moves both pages together.
        </p>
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
  /* THE READER TRAPS THE SCROLL (2026-11-29).
     `overscroll-behavior` applies to EVERY scroll container, including one that
     does not overflow — so the reader, which never scrolls in the paged modes,
     still swallows the gesture instead of chaining it to the page behind it
     (the route's column, the catalogue under the modal). The guide's rule for
     a modal is the same one here: containment belongs on the surface itself
     AND on its backdrop, and it is progressive enhancement — a browser that
     only honours it on overflowing containers still chains nothing worse than
     before. */
  overscroll-behavior: contain;
}

/* ─── Полный экран ───
   `.cv-root` is the fullscreen element (the reader, not the page image): the
   plate, the arrows and the toolbar all come with it, and the caller's bar /
   modal header step aside — which is the extra height a pair of pages wants.
   The UA's own `:fullscreen` rule (`position: fixed; inset: 0`) is overridden by
   the author block above, so the element keeps its absolute box; inside the top
   layer that box is the screen. This block is written separately, and with the
   `:fullscreen` compound, precisely because `.cv-root` in the block above must
   stay `position: absolute` — a suite pins that. */
.cv-root:fullscreen {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: auto;
  background: var(--v2c-bg, #0f1119);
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
.cv-zoom-img[data-sfw-mask='true'],
.cv-zoom-page[data-sfw-mask='true'] {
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

/* The reader never scrolls unless the mode IS a column. The stage used to keep
   `overflow-y: auto` in every mode, so a pair one pixel too tall produced a
   scrollbar in a view that must not scroll (the spread is fitted, not panned).
   Scroll mode is the only mode with a column in it, and it opts back in at the
   rule below. */
.cv-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  /* The stage is the scroll container of the column mode, so it is the one that
     must not chain a gesture to the page behind the reader. */
  overscroll-behavior: contain;
}

.cv-mode-scroll .cv-stage {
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

/* THE PAGE TAKES THE SPACE BACK (2026-11-29).
   The 66px the plate reserves at the bottom is the STRIP's footprint, so a page
   can never slide under the controls. With the strip retracted that footprint
   belongs to the page again — this is the difference between "the reader owns
   the screen" and "the reader owns the screen minus the bar". */
.cv-root[data-cv-chrome='hidden'] .cv-lightbox,
.cv-root[data-cv-chrome='hidden'] .cv-spread {
  padding-bottom: calc(8px + env(safe-area-inset-bottom, 0px));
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

/* ─── Spread-режим (развороты) ───
   THE PAIR IS ONE OBJECT. Three rules make that true, and each of them replaced a
   measured defect of the per-page sizing it supersedes (2026-11-26, Firefox at
   1440x900 / 390x844 against the live server):

     1. `.cv-spread-pair` has a DEFINITE height (`100%`) and a definite width cap,
        so its halves can resolve a percentage `max-height` and can be shrunk by
        flex. Before, the pages were direct children of the plate and each one
        sized itself alone: `max-height: 100%` + `max-width: calc(50% - 5px)` gave
        two boxes that only agreed by luck (measured 493.4 vs 493.3 for a
        1280x1816 / 1057x1500 pair — equal because both images happened to be the
        same shape), and on a mixed-shape pair (this corpus has 1.63 covers
        beside 0.58 pages, and page 2 of comic 77 is a 0.707 page paired with a
        1.414 one) two boxes of DIFFERENT heights on one centre line, which is
        what a spread must never look like.
     2. The seam is 2px, not the 10px gutter: a spread is one picture whose middle
        is a fold, not two pictures with a space between them.
     3. The halves are `flex: 0 1 auto` with `min-width: 0`, so a pair wider than
        the plate SHRINKS instead of being clipped by `overflow: hidden`. That
        clipping was silent — nothing measured it — and it is the one failure a
        reader cannot see coming.

   Why `height: auto; max-height: 100%` and NOT a forced `height: 100%`: flex
   divides the width deficit in proportion to each page's base width, and a page's
   base width is its height times its own ratio — so after the shrink every page's
   width is the same fraction of what it wanted, and `width / ratio` then gives
   every page the SAME height. That is the invariant a spread needs, and it falls
   out of the two declarations above rather than being imposed by a fixed height.
   A forced height would also have letterboxed the paint inside a too-tall box
   (measured at 390: 178x255 of picture in a 178x640 box, i.e. 60% of every click
   landing on nothing), and `object-fit: contain` would have had to hide it.

   Measured after, boxes == painted pixels everywhere: 1440 uniform pair
   493.4x700 + 488x700; 1440 mixed pair 468.7x662.7 + 937.3x662.7 (equal heights,
   proportional widths, no crop); 390 pair 178x255.3 + 178x255.3; fullscreen
   478.2x686 + 478.2x686. */
.cv-spread {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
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

.cv-spread-pair {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 100%;
  min-width: 0;
  min-height: 0;
  max-width: 100%;
  /* ONE shadow for the pair, not one per half: a spread has a single silhouette,
     and `drop-shadow` follows the PAINTED alpha, so it hugs both pages' real
     edges (including the fold between them) instead of drawing two cards' worth
     of shadow on a shared centre line. It also survives the case where the two
     pages end at different widths — the shadow never claims a box that the
     picture does not fill. */
  filter: drop-shadow(0 6px 18px rgba(0, 0, 0, 0.45));
}

.cv-spread-img,
.cv-spread-video {
  display: block;
  flex: 0 1 auto;
  min-width: 0;
  height: auto;
  max-height: 100%;
  width: auto;
  max-width: 100%;
  object-fit: contain;
  user-select: none;
  animation: cvPageIn 160ms ease-out;
}

.cv-spread-img {
  cursor: zoom-in;
}

.cv-spread-video {
  background: #000;
}

/* Both modifiers stay in the markup because the suites pin them, and both are
   now satisfied by the pair rule above: a lone cover is a pair of one, so it
   already gets the full plate (`max-width: 100%`) and the full height. Nothing
   here may reintroduce a 50% cap — that cap is what made a lone page and a
   halved page the same code path and neither of them fitted. */
.cv-spread-img--single,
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
   THE LIGHTBOX'S STRIP, in the reader's material. The controls used to be 32px
   circles in a 999px pill with a 2px intra-group gap: the gallery pager's shape,
   which is a different product's shape. The sibling viewer's strip is a 10px
   card of 30px controls at 6px with 11px tabular readouts
   (`LightboxToolbar.vue` + `.lightbox-toolbar` in `Lightbox.vue`), and the two
   strips are one click apart in the same session, so the metrics are shared:
   30px control, 6px radius, 6px gap, 6px 10px padding, 10px panel radius.
   The SURFACE stays the reader's own — the 88% `--v2c-surface` fill, the 8%
   accent hairline and the two-layer `--v2c-shadow` are what the gallery chrome
   wears, and the reader must paint in four builds of which only two define
   `--v2c-*` (hence every read carries a literal fallback). The selected control
   is still the pager's tonal plate — `--v2c-primary-container` with
   `--v2c-on-primary-container` — never a saturated accent fill. */
.cv-toolbar {
  position: absolute;
  bottom: calc(14px + env(safe-area-inset-bottom, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 10px;
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 4px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
  /* THE STRIP SLIDES; IT IS NEVER REMOVED. The toolbar stays in the DOM (the
     first-frame suite pins that) and every control on it — the fullscreen one
     included — keeps its place. The transition is what turns the attribute
     change into a movement; the entrance animation below is declared on the
     SHOWN state only, so a reader that opens on a phone does not play a
     300ms "the toolbar arrives" on a bar that is supposed to be away. */
  transition:
    transform 240ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 200ms ease;
  /* The strip is chrome: it never scrolls with a webtoon column. */
  pointer-events: auto;
}

/* THE RETRACTED STRIP (2026-11-29). It slides BELOW the bottom edge, out of
   the way and out of reach: `pointer-events: none` is what lets the edge
   swipe reach the page underneath it (the strip is `position: absolute` over
   the stage, so a press on it would never reach the reader's own surface). */
.cv-root[data-cv-chrome='hidden'] .cv-toolbar {
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, calc(100% + 20px + env(safe-area-inset-bottom, 0px)));
}

/* The entrance belongs to the visible state, so it plays when the bar is
   summoned (and the jump it starts from is invisible: the bar is at opacity 0
   at that instant, so it fades in while it rises). */
.cv-root[data-cv-chrome='shown'] .cv-toolbar {
  animation: cvToolbarIn 300ms cubic-bezier(0.22, 1, 0.36, 1);
}

/* ─── The first-use hint ───
   A sentence, not a control: `pointer-events: none` so it can never eat a tap
   meant for the page, and it sits ABOVE the strip's resting place so the two
   never overlap. Its own material is the strip's — the same 88% surface, the
   same accent hairline — so it reads as part of the chrome it teaches. */
.cv-hint {
  position: absolute;
  left: 50%;
  bottom: calc(84px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  z-index: 9997;
  max-width: min(320px, calc(100% - 32px));
  margin: 0;
  padding: 8px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 92%, transparent);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 12%, transparent);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  color: var(--v2c-on-surface, #e2e3ee);
  font-size: 12px;
  line-height: 1.35;
  text-align: center;
  pointer-events: none;
}

.cv-hint-enter-active,
.cv-hint-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}

.cv-hint-enter-from,
.cv-hint-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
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

/* ─── The way back down ───
   A 44x44 chevron-down tab riding on the strip's top edge, in the strip's own
   material (the same 88% `--v2c-surface`, the same 8% accent hairline), so the
   pair reads as one sheet with a handle rather than a button that happens to be
   nearby. It is `position: absolute` against the strip, so it costs the control
   row no width — the phone row is already 313px of a 344px lane at 360px.

   The `-1px` bottom margin pulls it over the strip's own top border: two
   hairlines meeting would draw a seam where the tab joins the card. */
.cv-hide {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  margin-bottom: -1px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-bottom: 0;
  border-radius: 10px 10px 0 0;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  color: var(--v2c-on-surface-variant, #9395a6);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.cv-hide:hover {
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 96%, transparent);
  color: var(--v2c-on-surface, #e2e3ee);
}

.cv-hide:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

.cv-tool-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cv-tool-group + .cv-tool-group {
  border-left: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  padding-left: 8px;
}

.cv-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--v2c-on-surface-variant, #9395a6);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

/* The download control is an anchor: a page file is already served by
   `/api/media`, so the browser's own save path is the honest one — no endpoint,
   no second copy, and the real file name comes from the `download` attribute
   (same-origin only, which this always is). */
.cv-tool-link {
  text-decoration: none;
}

.cv-tool-btn:hover {
  background: rgba(255, 255, 255, 0.12);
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
.cv-zoom-close:focus-visible,
.cv-help__close:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

/* The position readout and the zoom percentage, both the lightbox's: 11px,
   tabular, the muted variant colour, fixed minimum width so the strip does not
   twitch while a number changes width. */
.cv-counter {
  min-width: 64px;
  text-align: center;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--v2c-on-surface-variant, #9395a6);
}

.cv-zoom-level {
  min-width: 38px;
  text-align: center;
  font-size: 11px;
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

/* ─── The lens, when the object is a pair ───
   `.cv-zoom-img` is deliberately CARRIED BY THE WRAPPER, not by the pages: that
   class is what `onZoomWheel` measures to keep the wheel anchored under the
   cursor, and it is where the drag translate and the scale are written. One
   element, one rect, one transform — so the spread pans as a unit.
   The halves are sized by `vw`/`vh` caps rather than by a forced height, because
   BOTH dimensions are auto: a replaced element clamps to whichever cap binds and
   keeps its ratio, so a page's box IS its picture (no letterbox) and the pair's
   box is its pair (no dead centre). At scale 1 the lens therefore starts at
   roughly what the plate shows — on a phone 368x260 against the plate's 358x255 —
   and every press of `+` magnifies from there. A forced `92vh` height instead
   left the pair 1090px wide on a 390px screen, i.e. the first tap on a page
   showed the fold and cut both outer halves before the reader had touched the
   zoom at all. */
.cv-zoom-spread {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  max-width: 94vw;
  max-height: 92vh;
}

/* Hidden by default: from 600px up the strip below owns these four controls. The
   phone block at the foot of this file turns the cluster on. */
.cv-zoom-tools {
  display: none;
  position: absolute;
  top: 16px;
  left: 16px;
  z-index: 2;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
}

.cv-zoom-page {
  display: block;
  width: auto;
  height: auto;
  /* 47vw each, so a pair plus its 2px fold stays inside the 94vw the single-page
     lens already uses. */
  max-width: calc(47vw - 1px);
  max-height: 92vh;
  object-fit: contain;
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

/* ─── Справка по клавишам ───
   The lightbox's sheet (`Lightbox.vue` `.lb-shortcuts-*`) in the reader's
   material: the same 12px card, the same kbd chips, the same header-with-close.
   Above the strip (10000 > 9999) because it is the topmost surface while it is
   up, and it owns Escape. */
.cv-help {
  position: absolute;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.6);
  animation: cvHelpIn 150ms ease;
}

@keyframes cvHelpIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.cv-help__panel {
  width: min(360px, 100%);
  max-height: 100%;
  overflow-y: auto;
  padding: 20px 24px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 12%, transparent);
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 96%, transparent);
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 8px 40px rgba(0, 0, 0, 0.5);
  color: var(--v2c-on-surface, #e2e3ee);
}

.cv-help__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.cv-help__head h3 {
  margin: 0;
  font-family: var(--font-display, 'Unbounded', 'Medeo Sans', system-ui, sans-serif);
  font-size: 14px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.cv-help__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex: none;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--v2c-on-surface-variant, #9395a6);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.cv-help__close:hover {
  background: rgba(255, 255, 255, 0.12);
  color: var(--v2c-on-surface, #e2e3ee);
}

.cv-help__grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

.cv-help__row {
  display: flex;
  align-items: baseline;
  gap: 12px;
}

.cv-help__row dt {
  display: flex;
  gap: 4px;
  flex: none;
  min-width: 74px;
}

.cv-help__row dd {
  margin: 0;
  font-size: 12px;
  line-height: 1.35;
  color: var(--v2c-on-surface-variant, #9395a6);
}

.cv-help__row kbd {
  display: inline-block;
  min-width: 20px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 14%, transparent);
  background: rgba(255, 255, 255, 0.06);
  font-family: inherit;
  font-size: 11px;
  text-align: center;
  color: var(--v2c-on-surface, #e2e3ee);
}

.cv-help__note {
  margin: 16px 0 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--v2c-on-surface-variant, #9395a6);
}

/* ─── Phone: one row, 44px targets, no horizontal scroll ───────────────────────
   MEASURED at 390x844 after the parity pass (2026-11-26): four 44px mode controls
   (176) + a 52px counter + a 44px Help control, with 4px gaps and the strip's 6px
   insets = 306px inside a 374px lane. The ZOOM GROUP still leaves the strip on a
   phone — it only acts on the lens, and the lens has two entries of its own (tap
   the page, or `+`), so nothing becomes unreachable. The download anchor leaves
   too, because a phone already saves an image by long-pressing it, and adding
   that third 44px target is what would have pushed the lane over.

   THE BREAKPOINT IS THE READER'S, NOT THE WIDTH'S (2026-11-29): it is the same
   question `shared/viewer/immersive.ts` asks in JS — the 599.98px width OR a
   viewport too short to be a desktop window — so a phone held in LANDSCAPE
   (844x390) gets the same 44px targets as a phone held in portrait. A
   width-only question answered «desktop» there, and the owner got a strip of
   30px buttons on a 390px-tall screen (measured: the strip came out 463x44
   with 30px controls). The two must agree, so the literal is the same one the
   shared module exports. */
@media (max-width: 599.98px), (max-height: 599.98px) {
  .cv-toolbar {
    gap: 4px;
    padding: 4px 6px;
    max-width: calc(100% - 16px);
  }

  .cv-tool-group {
    gap: 4px;
  }

  .cv-tool-group + .cv-tool-group {
    padding-left: 6px;
  }

  .cv-tool-btn {
    width: 44px;
    height: 44px;
  }

  .cv-tool-group--zoom {
    display: none;
  }

  .cv-tool-group--more .cv-tool-link {
    display: none;
  }

  .cv-counter {
    min-width: 52px;
    font-size: 11px;
  }

  .cv-nav-prev {
    left: 6px;
  }

  .cv-nav-next {
    right: 6px;
  }

  /* The page's own breathing room is smaller than the desktop plate's, and the
     bottom inset still reserves the toolbar. The SAFE AREA joins it on every
     edge now: on a phone the reader is drawn edge to edge, so the notch, the
     rounded corners and the home indicator are the page's problem, not the
     browser chrome's — `env()` is 0 wherever there is no inset, so nothing
     moves on a desktop.
     110px, not 66: on a phone the strip carries its 44px dismiss tab on top
     (`.cv-hide`), so the chrome is 44 + 52 + 14 — and a reservation that only
     cleared the strip would let the tab sit on the picture. */
  .cv-lightbox,
  .cv-spread {
    padding:
      max(8px, env(safe-area-inset-top, 0px))
      max(8px, env(safe-area-inset-right, 0px))
      calc(110px + env(safe-area-inset-bottom, 0px))
      max(8px, env(safe-area-inset-left, 0px));
  }

  .cv-zoom-close {
    width: 44px;
    height: 44px;
    top: max(16px, env(safe-area-inset-top, 0px));
    right: max(16px, env(safe-area-inset-right, 0px));
  }

  /* The lens carries the controls the strip cannot hold here (see `.cv-zoom-tools`). */
  .cv-zoom-tools {
    display: flex;
    top: max(12px, env(safe-area-inset-top, 0px));
    left: 12px;
  }

  .cv-zoom-tools .cv-counter,
  .cv-zoom-tools .cv-zoom-level {
    min-width: 40px;
    font-size: 11px;
    color: var(--v2c-on-surface, #e2e3ee);
  }

  /* The sheet's own close is a finger target too (it is the only way out of the
     sheet other than Escape, which a phone does not have). */
  .cv-help__close {
    width: 44px;
    height: 44px;
  }

  .cv-help__panel {
    padding: 16px;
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
  .cv-zoom-img,
  .cv-zoom-page,
  .cv-help,
  .cv-help__close,
  .cv-nav,
  .cv-tool-btn,
  .cv-hide,
  .cv-page-shimmer,
  .cv-spin,
  .cv-hint,
  .cv-hint-enter-active,
  .cv-hint-leave-active {
    animation: none !important;
    transition: none !important;
  }
}
</style>
