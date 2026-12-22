<script setup lang="ts">
// The wall — a measured container rendering absolutely-positioned tiles.
//
// ── WHAT THIS COMPONENT DOES *NOT* DO ────────────────────────────────────────
// It computes no geometry. `useGridLayout` owns the container measurement, the
// trailing debounce, the column count, the packing and the `will-change`
// release; this file renders whatever it publishes. There is deliberately no
// `ResizeObserver`, no `window.innerWidth`, no `aspect-ratio` and no CSS grid
// here — a second opinion about geometry is how a masonry packer drifts.
//
// The ONE exception, and it is not geometry: `useGalleryCaptionMeasure` observes
// each tile's painted tag strip and reports how tall it actually is, because the
// `below` caption's reserved height has to equal that number or a chip is
// cropped. It is a `ResizeObserver` in a view-local module rather than here, it
// measures TEXT rather than the wall, and it feeds `extraHeights` — the same
// field the heuristic used to fill from a chip count. That module's header carries
// the one-pass argument for why feeding it back cannot start a repack loop.
//
// ── THE 9:21 CROP ───────────────────────────────────────────────────────────
// `ratios` is built from `getThumbRatio`, the CAPPED value — never the raw
// `width / height`. A 9:120 source yields `0.075`, which would make the tile
// thirteen column-widths tall; capped, it packs at 9:21 and the tile's
// `object-fit: cover` + `object-position: top` performs the crop.
//
// ── WHY THE CARD STYLE IS READ HERE AND NOT IN THE TILE ──────────────────────
// The mode decides tile GEOMETRY, and geometry is this component's business: the
// `below` caption hangs under the box, so the packer has to know about it before
// the next tile in that column is placed (`MasonryOptions.extraHeights`). Reading
// the setting inside `GalleryTile.vue` would give thirty independent answers to a
// question that has exactly one, and the twenty-ninth tile would land somewhere
// the first twenty-eight did not.
//
// The same is true of the caption's HEIGHT, and more sharply: it is the tile's
// own painted strip, which no amount of arithmetic before layout can predict —
// `kono_subarashii_sekai_ni_shukufuku_wo!` is ~150px wide next to `1girl`'s ~40px,
// and the real track at density `l` is 277px rather than the 300px the target says.
// So it is measured, threaded down per tile, and read here through the same
// resolver the tile paints from.

import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type ComponentPublicInstance } from 'vue'

import { forgetReveal, isSfwMasked, revealFile } from '@/shared/sfw'
import SfwPlate from '@/shared/sfw/SfwPlate.vue'

import { deformStepFor, deformVectorFor } from '../core/transition/grid-transition-config'
import { useGridLayout } from '../core/layout/use-grid-layout'
import { runWhenIdle, warmIdle } from '../core/transition/preload-media'
import { useGridTransition } from '../core/transition/use-grid-transition'
import type {
  OnScreenFrame,
  RebuildTarget,
  TransitionPhase,
  TransitionSlot,
} from '../core/transition/use-grid-transition'
import { useLightboxBridge } from '../core/lightbox/bridge'
import { blurUrl, previewUrl } from '../core/data/media'
import { getThumbRatio } from '../core/preview/thumb-ratio'
import { DENSITY_TARGET_WIDTH, useGalleryStore } from '../../../stores/useGallery'
import type { GalleryFile } from '../core/types'
import type { Placement } from '../core/layout/masonry'
import GalleryTile from './GalleryTile.vue'
import { captionHeightForPath, useGalleryCaptionMeasure } from './use-gallery-caption-measure'
import { ensureTagCounts } from './use-gallery-priority-tags'
import { galleryCaptionLinesFor, useGalleryCardStyle } from './use-gallery-card-style'
import { scrollSourceOf, type ScrollSource } from './scroll-container'
import { sidebarColumn, sidebarToggleDelta } from './use-gallery-sidebar-geometry'
import { t } from './gallery-i18n'

const store = useGalleryStore()
const lightbox = useLightboxBridge()

const { cardStyle, ensureCardStyle } = useGalleryCardStyle()
// One `GET /api/settings` for the whole SPA, behind the reader's module-scoped
// cache — and fired from `setup()` so it is already in flight before the first
// wall paint, which is why the pre-load value is `simple` rather than a spinner.
void ensureCardStyle()

// The library-wide tag frequency the strip's POPULAR slot ranks by. Counted once
// per collection here rather than per tile: thirty tiles asking would be thirty
// scans of the same corpus for one number, and the module keys the cache on the
// array identity the store hands out.
//
// `store.items`, NOT `store.paged` — and this is measured, not stylistic. The
// sidebar already publishes the same number under the same name
// (`GallerySidebarSearch.vue:96`, `countTags(store.items)`, literally called
// `libraryCounts`), so the two halves of the gallery were ranking the same tag
// against two different corpora. Worse, `paged` makes the ranking unstable for
// the reader: it is a SLICE, so the chip a given file gets changes as you type in
// the search box and as you page. Measured on the live corpus, `0fe0cb…png`
// (copyright `demon_slayer` 16 and `kimetsu_no_yaiba` 16) rendered
// `demon_slayer` unfiltered at 90 tiles, `demon_slayer` under a `demon_slayer`
// search at 16 tiles, and `kimetsu_no_yaiba` under a `kimetsu` search at 16 —
// one image, three labels, purely as an artefact of which slice was on screen.
// Under a one-file filter every count collapses to 1 and the tie-break becomes
// row order, which is exactly the artefact the POPULAR slot exists to avoid.
watch(() => store.items, (items) => ensureTagCounts(items), { immediate: true })

const ratios = computed<readonly number[]>(() =>
  store.paged.map((item) => getThumbRatio(item.width, item.height)),
)

/**
 * Per-tile caption height handed to the packer. A shared frozen empty array for the
 * two overlay modes so that leaving `below` restores the reference object rather
 * than a fresh equal one — the `extraHeights` watch compares by reference, and a
 * new `[]` on every recompute would repack the wall on every render.
 *
 * In `below` the height is MEASURED: each tile's own painted tag strip, reported by
 * `use-gallery-caption-measure`, plus the strip's one `margin-top`. The pure
 * `galleryCaptionLinesFor` estimate is the fallback for a tile nobody has measured
 * yet, so the first paint reserves something real and no tile overlaps its
 * neighbour while the observer warms up.
 *
 * Both halves go through `captionHeightForPath`, which is also what the tile calls
 * through `galleryCaptionHeightFor` — one function, so a tile cannot be reserved at
 * one height and painted at another. See `use-gallery-caption-measure.ts` for why
 * feeding this back into the packer cannot start a repack loop.
 */
const NO_CAPTION: readonly number[] = Object.freeze([])

const {
  heights: captionHeights,
  register: registerCaption,
  invalidate: invalidateCaptions,
  measureNow,
} = useGalleryCaptionMeasure()

/**
 * The measurements are FROZEN OUT of the wall's flight — but since pass 2 they
 * are frozen PER PAGE, not for the whole airborne window, and that distinction is
 * the difference between a wall that settles and a wall that jumps.
 *
 * `captionHeights` is invalidated on every page change (`watch(... paged[0].path)`
 * below), so across one flight the packer and the tile would otherwise read the
 * map at different moments and reserve/draw two different heights for one card —
 * measured live at 1440x900 (`below`, density `l`, 4 columns, 90 tiles): 260
 * reserved / 228 painted during `leave`, 414 / 424 during `arrive`, and 31 tile
 * pairs overlapping by 2–24px. Both halves therefore read ONE map through the
 * single predicate below, at every instant.
 *
 * The incoming page's own heights are read SYNCHRONOUSLY in the swap frame
 * (`measureNow` via `settleCaptions`), before its pack is painted for the first
 * time. So the freeze never has to be lifted after `land()`: the pack that first
 * reaches the screen is already the measured one, and the observer's later
 * delivery folds into a map that already holds those exact numbers.
 *
 * One shared frozen map, NOT a fresh `new Map()` per evaluation: `useGridLayout`
 * watches `extraHeights` BY REFERENCE, so a new array every render repacks the wall.
 */
const NO_MEASUREMENTS: ReadonlyMap<string, number> = new Map()

/**
 * THE ONE PREDICATE, one way only — and it is PAGE-scoped since pass 2.
 *
 * The packer and the tile must read the SAME map at the same moment, or one card
 * is reserved at one height and drawn at another (measured live: 31 tile pairs
 * overlapping by 2–24px). So:
 *
 *   settle   — THE PAGE'S OWN MEASURED MAP, from the instant the settle publishes it.
 *              That is the FIRST branch, ahead of the phase test, because the settle
 *              now runs in the swap PRELUDE, while `data-phase` still reads `leave`
 *              (`use-grid-transition` reads an untransformed card so the published
 *              number is a layout height and not a transformed one). Ordered the other
 *              way round, the settle would publish into a map the packer was still
 *              ignoring — and the pack would land on the estimate, repack when the
 *              phase flipped, and give the owner his two shape changes back.
 *   idle     — whatever the observer has. The wall is at rest; that is the truth.
 *   leave    — the LAST SETTLED map, i.e. page N−1's. `invalidateCaptions()` fires
 *              on the page change BEFORE `leave` renders, so the live map is empty
 *              on the first `leave` frame and every tile would repaint at the
 *              estimate while the wall still stands on page N−1's measured pack —
 *              measured live: 10 tile pairs overlapping by 4px. The snapshot is
 *              taken only while the wall is at rest AND the map is non-empty, so
 *              the invalidation itself cannot wipe it.
 *   morph/reveal — the measured map (the settle has already flipped the flag).
 *
 * `settledInFlight` MUST be reactive, and the spec that said otherwise was wrong in
 * a way that cost the whole mechanism its effect. While the predicate takes the
 * `NO_MEASUREMENTS` branch, `extraHeights` never reads `captionHeights`, so it has
 * no dependency on the map at all: publishing the settle then re-rendered every TILE
 * at its measured height while the PACK stayed on the estimate — measured live, a
 * card reserved at 389px and drawn at 432px, 43px of overlap through the whole of
 * `arrive`. A `let` flipped the flag without invalidating the computed that needed
 * to see it; a `ref` is the dependency the packer actually needs. The flip and the
 * measurement happen in the same tick, so this schedules exactly one recompute.
 */
const settledInFlight = ref(false)

/**
 * THE PHASE, READ LATE — because `extraHeights` is evaluated before `phase` exists.
 *
 * `<script setup>` is ordinary top-level code: `phase` arrives from
 * `useGridTransition` at the bottom of this file, while `useGridLayout` reads
 * `extraHeights` ONCE during setup to capture its initial value (`watch`'s source
 * getter runs immediately). With the card style already cached as `below` — a second
 * mount in one session, or a remount on re-entering `/gallery`, which is exactly what
 * happens when a reader goes to the comics and comes back — the caption path is taken
 * during setup and a direct `phase.value` throws
 * `Cannot access 'phase' before initialization`.
 *
 * The indirect answers `idle` until the flight wires the real reader, which is the
 * truth before any flight, and every branch below still sees the live value from the
 * first page change onwards (the assignment happens in the same setup, before any
 * watcher can run).
 */
let currentPhase: () => TransitionPhase = () => 'idle'

function flightSafeMeasurements(): ReadonlyMap<string, number> {
  if (settledInFlight.value) return captionHeights.value
  const flightPhase = currentPhase()
  if (flightPhase === 'idle') return captionHeights.value
  if (flightPhase === 'leave') return leaveSnapshot ?? captionHeights.value
  return NO_MEASUREMENTS
}

/**
 * The settle. Called by the flight once per page change, from inside the swap
 * frame, after the new tiles are in the DOM and before the phase flips to `morph`.
 * See `measureNow` for why reading here is exact and not a guess, and
 * `use-grid-transition.ts`'s `onSettled` for why it must be synchronous.
 *
 * ── IT RUNS ON THE PRELUDE FRAME, WHILE `data-phase` STILL READS `leave` ────
 * Not a detail: on the `morph` frame every surviving card is painted at its OLD
 * size (the box morph's inversion), so a rect read there is a `scaleY` multiple of
 * the truth — 0.265 to 2.415 across one live page change. Both patches are in the
 * same unpainted frame, so the reader never sees the prelude; the measurement simply
 * happens where the card is not transformed. `flightSafeMeasurements` therefore
 * honours the settled map ahead of the phase branch.
 *
 * ── IT READS THE WALL, NOT THE REGISTRY ─────────────────────────────────────
 * The registry is keyed by `path`, and a tile's key is its SLOT (`slot.key`, the
 * index in the page) — so the `<div class="gv-tile">` node survives a page
 * change and its `:strip-ref` is never re-invoked. `byPath` therefore still
 * describes the page that just left, and measuring it filed real heights under
 * paths that were no longer on screen: the map described nothing visible and the
 * packer stayed on the estimate. That is the measured failure — `--gv-y` taking
 * three distinct values per card per page change, 46px of overlap across the
 * whole of `arrive` and four frames after landing.
 *
 * So the pairs come from the DOM this frame just rendered: `data-path` is
 * stamped by `GalleryTile.vue:457`, `.gv-chips` is the same strip the registry
 * observes, and one `querySelectorAll` of the wall is the whole bookkeeping.
 *
 * The `below` gate stays: the query WOULD find a `.gv-chips` in the overlay modes
 * too (the strip renders in all three), but nothing there reserves a caption —
 * `extraHeights` returns the frozen empty array — so measuring it would force a
 * layout for numbers no consumer reads.
 */
function settleCaptions(): void {
  if (cardStyle.value !== 'below') return
  const wall = containerRef.value
  if (wall === null) return
  const entries: Array<readonly [string, Element]> = []
  for (const tile of wall.querySelectorAll<HTMLElement>('.gv-tile')) {
    const path = tile.dataset.path
    const strip = tile.querySelector('.gv-chips')
    if (path === undefined || path === '' || strip === null) continue
    entries.push([path, strip])
  }
  settledInFlight.value = true
  measureNow(entries)
}

let leaveSnapshot: ReadonlyMap<string, number> | null = null
watch(
  captionHeights,
  (map) => {
    // THE SNAPSHOT IS ONLY FROZEN FOR `leave` — and that is the fix for a measured
    // 4px overlap, not a tidy-up.
    //
    // It used to update only while `phase === 'idle'`, on the theory that a flight
    // never has a reading worth keeping. But `measureNow` (the settle) and the
    // observer both write the map DURING a flight, and nothing writes it again after
    // `land()` — so an idle-only snapshot kept the map of the page the wall had
    // ALREADY LEFT. On the next page change `leave` then painted each tile's caption
    // band from those stale numbers (or from the estimate, for a path the old map
    // never saw) while the PACK was frozen from the live map of the page on screen:
    // measured at 1440x900, `below`, density m, 6 columns — 13 tile pairs overlapping
    // by 4px, in `leave` only, because that is the only phase that reads the
    // snapshot. Every tile's inline height moved by ±10–12px (one caption line) the
    // instant the phase flipped, against a `--gv-y` that did not move.
    //
    // Every phase EXCEPT `leave` may update it: `morph`/`reveal` read the LIVE map
    // (`flightSafeMeasurements`), so capturing there is what keeps the snapshot equal
    // to the pack that is on screen when the next `leave` begins.
    if (phase.value === 'leave') return
    // A cleared map is not a reading: `invalidateCaptions()` replaces it with an empty
    // one on every page change, one tick before `leave` needs the values it held.
    if (map.size === 0) return
    leaveSnapshot = map
  },
  { flush: 'post' },
)

const extraHeights = computed<readonly number[]>(() => {
  if (cardStyle.value !== 'below') return NO_CAPTION
  const measured = flightSafeMeasurements()
  return store.paged.map((item) =>
    captionHeightForPath(measured, item.path, galleryCaptionLinesFor(store.density, item)),
  )
})

/**
 * A tile's own measured strip height, handed down so the tile paints the number the
 * packer reserved. `undefined` means "no reading for this path" — the page has just
 * mounted, or `flightSafeMeasurements` is withholding the map for the two patches
 * before the settle — and the tile then takes the same ESTIMATE the packer used.
 */
function stripHeightFor(path: string): number | undefined {
  return flightSafeMeasurements().get(path)
}

/**
 * A density change re-lays every strip at a new width and a page change swaps the
 * whole set; either way the readings on file describe a layout that no longer
 * exists. `invalidate` drops them and re-observes what is still mounted — the
 * tiles are not re-created (`v-for` is keyed by `path`), so their refs are never
 * re-invoked and nothing else would put them back under observation.
 *
 * Keyed on the FIRST ROW's path, not on `paged` itself. A page change replaces
 * row 0; an "All"-feed APPEND keeps it — every earlier tile stays the same DOM
 * node, which is the back-scroll guarantee. Watching the array would throw away
 * every measurement on each append and repack the whole wall a second time per
 * chunk: the repack storm `GalleryPerPageFeed` exists to prevent.
 *
 * `flush: 'pre'` so the stale numbers are gone BEFORE the packer recomputes for
 * the new width, rather than surviving one recompute.
 */
watch([() => store.density, () => store.paged[0]?.path], () => invalidateCaptions(), { flush: 'pre' })

/**
 * ── THE GEOMETRY LOCK: THE FLIGHT'S PACK IS THE ONLY PACK IN THE AIR ─────────
 * Set by `use-grid-transition` on the click's own tick when it takes a precomputed pack,
 * cleared on the landing frame; `useGridLayout` refuses every commit while it is set.
 *
 * Without it the wall chases the panel: the sidebar's 160 ms `width` transition and the
 * packer's 60 ms window keep committing, and a commit that lands inside `leave` hands a
 * card a second `x` while its photograph is still 37 % sharp — the owner's `резкость`.
 * Even a commit that lands in `morph` (measured: `data-column-count` 5 -> 6 at 466 ms)
 * re-renders thirty tiles under the defocus.
 */
const geometryLock = ref(false)

const {
  containerRef,
  columns,
  containerHeight,
  placements,
  objectFit,
  resizeTick,
  altPack,
  packForWidth,
} = useGridLayout({
  ratios,
  gridMode: computed(() => store.gridMode),
  density: computed(() => store.density),
  fit: computed(() => store.fit),
  targetWidths: DENSITY_TARGET_WIDTH,
  extraHeights,
  /**
   * ── КОРОТКОЕ ОКНО ПЕРЕСЧЁТА (владелец, 2026-11-22) ─────────────────────────
   * «Она заторможенная, и мне не нравится вот это перемещение карточек». Замер по
   * коду: панель ехала 350 мс, а дебаунс 200 мс ПЕРЕЗАПУСКАЛСЯ на каждом кадре её
   * анимации — стена перестраивалась через ~550 мс после клика: полсекунды тишины,
   * потом рывок. Панель теперь 160 мс (`GallerySidebar.css`), окно — 60 мс.
   *
   * И ГЛАВНОЕ: окно больше не решает, КОГДА НАЧИНАЕТСЯ ПЕРЕСТРОЙКА. Пачка приезжает
   * после того, как ширина остановилась (измерено: ~260 мс после клика, и это
   * правильно — боксы нельзя писать на глазок), и полёт ждёт её ТОЛЬКО когда второй
   * пачки нет (`altPack` ниже). С ней жест начинается на самом клике.
   */
  debounceMs: 60,
  /**
   * ── ВТОРАЯ ПАЧКА: ШИРИНА, КОТОРУЮ СТЕНА ПОЛУЧИТ, КОГДА ПАНЕЛЬ УЕДЁТ ─────────
   * Владелец, 2026-11-22: «Можно держать справа уже готовые части грида — сайдбар
   * занимает известную ширину, можно заранее знать размер карточек справа; при
   * нажатии эта шерня выдвигается, а то, что перестраивается, блюрится.» Так и
   * сделано: упаковщик вызывается второй раз для `observedWidth ± column`, где
   * колонка ИЗМЕРЕНА у сайдбара (`use-gallery-sidebar-geometry.ts`), а не угадана и
   * не взята из вьюпорта.
   *
   * 0 (панель ещё не измерена, или это дровер ниже 599.98px, который ширины стене не
   * отдаёт) означает «второй пачки нет» — и тогда полёт идёт старым путём, ожидая
   * упаковщик. Это и есть холодный старт: первые кадры после монтирования.
   */
  altWidthPx: sidebarToggleDelta,
  /**
   * ── НАСКОЛЬКО СТЕНА ШИРЕ, ЧЕМ С ПАНЕЛЬЮ В РЯДУ (2026-11-23) ─────────────────
   * `open − now` из того же замера: `0`, пока панель в ряду, вся колонка, когда она
   * ушла, и любое значение между ними за 160 мс её собственного перехода.
   *
   * Это опора счёта колонок: `wallWidth − wallGain` — ширина стены С ПАНЕЛЬЮ, одна и
   * та же на каждом кадре тумблера, поэтому `columns` не меняется никогда и ни одна
   * карточка не меняет ячейку. Знакового `altWidthPx` для этого мало: `min(w, w+delta)`
   * верен только в покое, а на промежуточной ширине даёт число, которого нет ни в одном
   * состоянии, — и без `frozen` (reduced motion) стена успевала мигнуть чужой пачкой.
   */
  wallGainPx: () => {
    const column = sidebarColumn()
    return Math.max(0, column.open - column.now)
  },
  frozen: geometryLock,
})

/**
 * ── ПЕРЕСТРОЙКА: ТРИ ФАЗЫ, НО НИ ОДНА КАРТОЧКА НЕ ЕДЕТ ───────────────────────
 * Здесь был `data-rebuild`: стена гасла до 25 % на 90 мс. Потом — тот же полёт, что
 * у пагинации, с переносом каждой изменившейся карточки в новый бокс. Владелец
 * (2026-11-22) отверг и то, и другое: «Сейчас оно что-то резкое… Всё блюрится — а
 * блюриться должны фотографии, которые МЕНЯЮТСЯ. Всё ещё есть эффект, как будто
 * карточки на игральной доске передвигаются — мне он не нужен.»
 *
 * Теперь это ВЗГЛЯД пагинации без её полёта: изменившиеся карточки (те, что потеряли
 * своё место в упаковке — `rearrangedPlacement`) получают ту же выпеченную
 * размытость, что и при смене страницы, пачка пишется под ней одним кадром, и
 * карточки просто оказываются в новых боксах. Карточка, которая своего места не
 * потеряла, не получает ничего: ни слоя, ни сокращения, ни transform — она
 * пиксель-в-пиксель та же всё время жеста. Логика пачки и флагов — в
 * `use-grid-transition.rebuild()`/`rebuildToTarget()`.
 *
 * ГДЕ ЖДАТЬ БОЛЬШЕ НЕЧЕГО. До этого прохода полёт начинался только после того, как
 * ширина остановилась и упаковщик отдал пачку: панель 160 мс + окно 60 мс, отсюда
 * 444 мс до первой фазы. С `altPack` пачка уже есть — она посчитана для ширины, в
 * которую стена едет, — так что тумблер начинает жест на своём же кадре. Дискретные
 * изменения (плотность, режим сетки) пачки на руках не имеют и идут старым путём,
 * как и холодный старт.
 *
 * `flush: 'sync'` — чтобы `busy` (а с ним и снимок «что было на экране») встал ДО
 * пересчёта упаковщика. САМИ ТРИГГЕРЫ — ниже, сразу после `useGridTransition`:
 * `<script setup>` исполняется сверху вниз, и подписка выше бросила бы на TDZ
 * (`rebuild` ещё не существует).
 */

/**
 * Do two packs place every card in the same box? The one question `refreshTarget` asks
 * before it decides that the swap frame has nothing to correct.
 */
function samePlacedBoxes(a: readonly Placement[], b: readonly Placement[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index++) {
    const left = a[index]
    const right = b[index]
    if (left === undefined || right === undefined) return false
    if (left.x !== right.x || left.y !== right.y || left.width !== right.width || left.height !== right.height) return false
  }
  return true
}

/**
 * Template refs are auto-unwrapped in `<script setup>`, so binding `:ref`
 * directly to the composable's `Ref` would hand Vue the element instead of the
 * ref object. A function ref is the supported way to write through.
 */
function setWall(element: Element | ComponentPublicInstance | null): void {
  containerRef.value = element instanceof HTMLElement ? element : null
  // The warm queue's scroll gate follows the wall: attach on mount, re-attach if
  // the element is ever replaced, release on unmount. Found, never named — the
  // scroller belongs to the shell (see `scroll-container.ts`).
  detachWarmScrollGate()
  if (containerRef.value !== null) {
    warmSource = scrollSourceOf(containerRef.value)
    warmDetach = warmSource?.subscribe(onWallScroll) ?? null
  }
}

const flight = useGridTransition({
  containerRef,
  items: computed(() => store.paged),
  placements,
  height: containerHeight,
  page: computed(() => store.page),
  onSettled: settleCaptions,
  // WHAT WAS ON SCREEN on the pre-flight frame, for the rebuild's one per-tile
  // question: a card that was NOT visible and whose new box lands in the band is an
  // arrival and enters from outside the wall. Read once per flight, never at the swap
  // (the frame it needs is the one before `leave`, which is the only one that is
  // untransformed).
  frame: () => flightFrame.value,
  // The wave the flight has to wait out, in milliseconds. Only this component knows
  // which tiles are on screen, so the span is computed here — and read by the flight
  // once per page change, right before it starts waiting on `leave`/`morph`.
  //
  // ONE number for both gestures, because it means the same thing in both: how much
  // later than the phase's start the LAST visible tile begins. In `deform` that is
  // the long wave the pictures depart on (`deform.step`, clamped); in `veil` it is
  // the 5 ms replacement tap (`swapStagger`).
  waveMs: () => waveStep.value * Math.max(0, visibleRanks.value.size - 1),
  // THE SWAP FRAME'S RE-PACK of a precomputed target. The target was packed before the
  // panel moved, from the caption heights of the wall the reader was looking at; those
  // re-wrap at the toggled width, and `below` reserves the MEASURED strip height, so one
  // chip that gains a line is 18px. The flight calls this between the settle and the
  // `morph` flip — two microtasks, no paint — and the pack that first paints is then the
  // measured one, exactly as a page change's is.
  //
  // The WIDTH is the target's own, carried across the click: asking the sidebar again
  // would describe the state it has already left.
  geometryLock,
  refreshTarget: (target) => {
    const pack = packForWidth(target.width)
    // A pack that is bit-for-bit the one already in hand is NOT a correction: in the two
    // overlay card styles there is no caption band at all (`extraHeights` is the frozen
    // empty array), so the re-pack is arithmetic over the same inputs and re-patching
    // thirty tiles with identical numbers is a second full flush inside the swap frame
    // for nothing. `below` is the case this exists for, and there the numbers differ.
    if (pack.containerHeight === target.height && samePlacedBoxes(pack.placements, target.placements)) {
      return null
    }
    return { ...target, placements: pack.placements, height: pack.containerHeight }
  },
})

const { slots, wallHeight, busy, phase, vars: transitionVars, motion, kind, config } = flight

/**
 * ── ПЕРЕСТРОЙКА: ПАЧКА УЖЕ В РУКАХ ───────────────────────────────────────────
 * Здесь был `data-rebuild`: стена гасла до 25 % на 90 мс. Потом — тот же полёт, что
 * у пагинации, и он ЖДАЛ упаковщик: панель едет 160 мс, окно упаковщика ещё 60, и
 * только потом начиналась первая фаза. Замер владельца (2560x1080, 30 плиток,
 * 10→11 колонок): первая фаза через **444 мс** после клика — «появляются через
 * полсекунды после того, как я нажал».
 *
 * Теперь у полёта есть ПАЧКА: `useGridLayout.altPack` считает её ЗАРАНЕЕ, для ширины
 * `observedWidth ± column`, и `rebuild(target)` начинает `leave` на самом клике.
 * Дальше — как раньше: изменившиеся (те, что потеряли своё место в упаковке —
 * `rearrangedPlacement`) получают ту же выпеченную размытость, что и при смене
 * страницы, пачка пишется под ней, карточки не едут. Карточка, которая своего места
 * не потеряла, не получает ничего. Логика пачки и флагов — в
 * `use-grid-transition.rebuild()`/`rebuildToTarget()`.
 *
 * ТРИГГЕРЫ. Тумблер сайдбара — единственный, у кого пачка может быть на руках, и
 * `flush: 'sync'` тут не оптимизация: `altPack` ещё описывает состояние ДО клика
 * (стор флипается в обработчике, DOM ещё не переставлен), а `busy` встаёт до первого
 * пересчёта упаковщика. Если пачки нет (холодный старт, дровер), сработает
 * `resizeTick` — старый путь, ожидание упаковщика.
 */
function altTarget(): RebuildTarget | undefined {
  const alt = altPack.value
  if (alt === null) return undefined
  return { width: alt.width, delta: alt.delta, placements: alt.placements, height: alt.height }
}

watch(
  () => store.sidebarOpen,
  () => {
    const target = altTarget()
    if (target !== undefined) void flight.rebuild(target)
  },
  { flush: 'sync' },
)

watch(resizeTick, () => void flight.rebuild(), { flush: 'pre' })
watch([() => store.density, () => store.gridMode], () => void flight.rebuild(), { flush: 'sync' })

/**
 * The phase the predicate reads, bound the moment the flight exists. Everything above
 * this line has to answer BEFORE it does — see {@link currentPhase}.
 */
currentPhase = () => phase.value

/**
 * A new flight re-freezes the predicate. This MUST sit after the destructure
 * above: `phase` is a `const` introduced by it, and `<script setup>` is ordinary
 * top-level code, so a watcher written before it would throw on the TDZ.
 *
 * `flush: 'pre'` so the reset lands before `leave` renders, i.e. before the first
 * `extraHeights`/`stripHeightFor` read of the new flight. One page's measurements
 * are never the next page's truth.
 */
watch(phase, (next) => {
  if (next === 'leave') settledInFlight.value = false
})

/**
 * The entrance animation is a ONE-SHOT: first paint, never a page change. The phase
 * rules suppress it while the wall is in the air (`animation: none`) and that is also
 * the problem at the other end — when `phase` returns to `idle` those selectors stop
 * matching, the tile's declared `animation` is RE-ADDED and CSS replays it from the
 * top. Measured in Firefox at 1440x900 (`below`, `l`, 90 tiles): every tile reported
 * `gv-page-fade-in-…` again on that frame and the wall moved for ~460ms (up to 276px
 * of reflow) AFTER the page change had finished — jitter the reader sees. One-way on
 * purpose: nothing sets it back, which is what lets `.gv-wall--flown` outlive the
 * phase it was needed for.
 */
const hasFlown = ref(false)

/**
 * ── THE WAVE IS VISIBLE-ONLY ────────────────────────────────────────────────
 * `--gv-i` is a tile's RANK AMONG THE TILES ON SCREEN, not its slot index, and
 * the owner's rule is why: every photo that is visible changes under the blur
 * `5 ms × its number`, so ten photos span ~45 ms — while the ninety MOUNTED tiles
 * must not stretch that into half a second. A mounted tile that is scrolled away
 * changes nothing the reader can see, so it comes after the whole visible wave
 * (rank = `visibleCount`, i.e. one step past the last visible tile, `--gv-step`
 * times).
 *
 * RANKED IN DOM ORDER, which is row-major visual order: the wall renders
 * `v-for="(slot, index) in slots"` straight off the packer's index-ordered array,
 * so the n-th `.gv-tile` IS slot n. `data-path` is deliberately not the key — a
 * path can appear twice in a collection and the tile's identity across a page
 * change is its slot anyway.
 *
 * COMPUTED ONCE PER FLIGHT, in the watcher below, on the page that is still on
 * screen and still painted: `flush: 'pre'` means the callback runs after `busy`
 * flips and BEFORE the re-render that flips the phase, so the rects read here are
 * the old pack's real ones. `getBoundingClientRect()` and
 * `document.documentElement.clientHeight` only — `window.innerWidth` is banned
 * project-wide and enforced by tests.
 *
 * A `shallowRef` so that replacing the map re-renders the tiles that read it: a
 * plain `Map` mutated in place would hand the stylesheet new ranks without a new
 * render.
 */
const visibleRanks = shallowRef<ReadonlyMap<number, number>>(new Map())

/**
 * SLOT → the height the card was PAINTED at, captured in the same pre-flight sweep as
 * {@link visibleRanks}. It is the `from` side of the box morph's shape inversion, and
 * it has to be measured rather than derived: the outgoing page's caption heights live
 * in `leaveSnapshot` and the packer has already been re-pointed at the incoming page,
 * so the wall cannot compute the old occupied box from its own state at the swap.
 *
 * Read on the pre-flight frame, where the tile is at rest — `leave` has not scaled
 * anything, and a card's rect is its layout box — and never again during the flight.
 */
const tileHeights = shallowRef<ReadonlyMap<number, number>>(new Map())

/**
 * WHAT WAS ON SCREEN on the pre-flight frame — the same sweep, kept as the one
 * measurement a REBUILD reads.
 *
 * The rebuild's per-tile question is "was the reader already watching this card?": a
 * card that was not, and whose new box lands inside the viewport band, is one the
 * reflow brought INTO the frame and must enter from outside the wall rather than
 * appear. Answering it needs the slot → rank map (which the sweep already builds) plus
 * two numbers: the wall's top in viewport coordinates and the document's client
 * height. Both are read HERE, on the pre-flight frame, because the swap frame must not
 * read layout — the flight then tests a new box against the band with addition.
 *
 * `null` until the first flight: no flight, no arrival, and a wall that has never
 * measured must not invent entrances.
 */
const flightFrame = shallowRef<OnScreenFrame | null>(null)

function rankVisibleTiles(): void {
  const wall = containerRef.value
  const ranks = new Map<number, number>()
  const heights = new Map<number, number>()
  if (wall !== null) {
    const viewport = document.documentElement.clientHeight
    const wallTop = wall.getBoundingClientRect().top
    let rank = 0
    wall.querySelectorAll<HTMLElement>('.gv-tile').forEach((tile, index) => {
      const rect = tile.getBoundingClientRect()
      // The box this card is WEARING, for the box morph's shape inversion — see
      // `tileHeights`. Recorded for every tile, on screen or not: a card that scrolls
      // out between the click and the swap still has to fly home from its own box.
      heights.set(index, rect.height)
      if (rect.bottom > 0 && rect.top < viewport) {
        ranks.set(index, rank)
        rank += 1
      }
    })
    flightFrame.value = { visible: ranks, wallTop, viewportHeight: viewport }
  } else {
    flightFrame.value = null
  }
  visibleRanks.value = ranks
  tileHeights.value = heights
}

watch(busy, (inFlight) => {
  if (!inFlight) return
  hasFlown.value = true
  rankVisibleTiles()
})

/**
 * ── THE WALL WARMS WHAT THE NEXT GESTURE NEEDS, WHILE IT IS IDLE ────────────
 * TWO things are needed before a gesture, and both are bitmaps:
 *
 *   1. THE PAGES ON EITHER SIDE OF THE READER. This is the owner's own request
 *      (2026-11-23): «про кэш — это для анимации пагинации: нажимаю на страничку, где ещё
 *      не было, и анимация не супер красиво выглядит… подгрузку сделать в фоне, чтобы
 *      одновременно не много [ресурсов] воровать». A page change to a page nobody has
 *      visited is the cold-page defect `preloadTimeout` already documents, one page
 *      further out: `fly()` warms the INCOMING page's previews and races them against a
 *      1000 ms budget, so a cold disk holds the picture contracted and then pops. Warming
 *      the neighbours means that page is already decoded when the reader jumps to it —
 *      both its PREVIEWS (the arriving picture) and its BLURRED twins (the defocus and
 *      ghost of the page he lands on and then leaves again).
 *   2. THE CURRENT PAGE'S blurred twins — the layer `leave` mounts on every visible tile.
 *      `warmIdle` is the same queue for both; there is no second cache, no second loader
 *      and no second image pipeline, only a longer list handed to the one that exists.
 *
 * ── HOW MUCH, AND HOW POLITELY ─────────────────────────────────────────────
 * A page is 30 tiles but only about twenty are on screen, and the ones below the fold are
 * `loading="lazy"` for a reason: fetching them would be spending the reader's bandwidth on
 * pictures the browser deliberately has not asked for. So the neighbours are warmed for the
 * SAME BAND this page has on screen — measured here, off the same rect sweep, not guessed
 * from a viewport height — and `warmIdle` keeps at most `perCallback` requests in flight,
 * waiting for each batch to settle before it arms the next idle callback.
 *
 * ── AND NOTHING OF IT RUNS DURING A GESTURE ────────────────────────────────
 * The watcher below cancels the queue the moment a flight starts, because a warm queue
 * running under a flight is spending exactly the frames the baked defocus exists to
 * protect. That is also the proof the reader gets: no warming request begins while the
 * wall is in the air.
 *
 * THE SCAN IS IN THE SAME DEFERRAL AS THE REQUESTS (`runWhenIdle`): a
 * `getBoundingClientRect()` sweep over the mounted tiles is a layout read, and a layout
 * read is not something to do on the swap frame either. `flush: 'post'` so the tiles are
 * in the DOM; the idle callback runs after paint, so the rects are the ones the reader
 * sees.
 *
 * Rects, not `visibleRanks`: that map is the snapshot taken for the wave of the
 * LAST flight. Warming is about what is on screen NOW.
 */
let cancelWarm: (() => void) | null = null
let warmTimer: ReturnType<typeof setTimeout> | null = null

/**
 * How long after landing the warm burst is allowed to start, in ms — the number now
 * lives in `grid-transition-config.ts` (`defocusWarmDelay`) because this file owns no
 * durations.
 *
 * Measured, not guessed: starting the queue on the landing frame put it inside the
 * same window as the gesture, and the burst's own decodes then showed up as a vsync
 * per frame — the row that had warmed (p50 49.5) measured EXACTLY like the control
 * with the layer hidden (50.3) and 16 ms worse than the same build with no warm
 * queue at all (34.2). The queue is work for the reader's REST, so it waits until
 * the landing's own re-raster (the backdrops coming back, the pager settling) is
 * over. Below ~300 ms it re-enters the flight's tail.
 *
 * ── THE FIRST WARM IS NOT AFTER A LANDING, AND THAT IS THE COLD-PAGE FIX ────
 * Before the wall has flown there is no landing tail to stay out of, and a reader who
 * presses a pager in the first second gets a defocus layer with no bitmap under it —
 * the layer paints nothing, the contraction happens over the card's plate and the swap
 * is exposed. So the delay only applies AFTER a flight (`hasFlown`); the first pass,
 * on mount, starts on the next idle callback.
 */
function warnDelay(): number {
  return hasFlown.value ? config.defocusWarmDelay : 0
}

function cancelIdleWarm(): void {
  if (warmTimer !== null) {
    clearTimeout(warmTimer)
    warmTimer = null
  }
  cancelWarm?.()
  cancelWarm = null
}

/**
 * The URLs ONE neighbour page needs, for the band that would be on screen there.
 *
 * `band` is the count of tiles this page has on screen right now, so it is the frame's own
 * capacity rather than a number of rows somebody guessed. The order is preview first, then
 * its blurred twin: a reader who jumps gets the picture, a reader who then toggles or pages
 * away gets the defocus of it.
 */
function neighbourPageUrls(page: number, band: number): string[] {
  // A feed ("All") has no pages, so there is no neighbour to warm: the rows under the
  // cursor are already the next chunk, and `appendFeed` warms nothing.
  if (store.feedActive) return []
  const per = store.perPage
  if (typeof per !== 'number' || per <= 0) return []
  if (page < 1 || page > store.pageCount) return []
  const start = (page - 1) * per
  const urls: string[] = []
  for (const item of store.sorted.slice(start, start + Math.max(1, band))) {
    urls.push(previewUrl(item), blurUrl(item))
  }
  return urls
}

function scheduleIdleWarm(): void {
  cancelIdleWarm()
  // A scroll gesture owns the frames: `onWallScroll` re-arms this itself once the
  // gesture has been quiet for `WARM_SCROLL_QUIET_MS`, so returning here loses nothing.
  if (warmAfterScroll !== null) return
  if (phase.value !== 'idle') return
  warmTimer = setTimeout(() => {
    warmTimer = null
    cancelWarm = runWhenIdle(() => {
      const wall = containerRef.value
      if (wall === null || phase.value !== 'idle') return
      const byPath = new Map(store.paged.map((item) => [item.path, item] as const))
      const viewport = document.documentElement.clientHeight
      const urls: string[] = []
      let onScreen = 0
      wall.querySelectorAll<HTMLElement>('.gv-tile').forEach((tile) => {
        const rect = tile.getBoundingClientRect()
        if (rect.bottom <= 0 || rect.top >= viewport) return
        onScreen += 1
        const path = tile.dataset.path ?? ''
        const item = byPath.get(path)
        // `data-path` is the identity, never the sibling index — the same rule the
        // lightbox bridge and the SFW plate follow.
        if (item !== undefined) urls.push(blurUrl(item))
      })
      // BOTH neighbours, in the order the pager offers them: forward is the common case
      // and is therefore issued first. A wall that has measured nothing yet (`onScreen`
      // is 0 in a harness or before the first layout) warms nothing beyond the current
      // page's twins rather than guessing a band.
      if (onScreen > 0) {
        urls.push(...neighbourPageUrls(store.page + 1, onScreen))
        urls.push(...neighbourPageUrls(store.page - 1, onScreen))
      }
      cancelWarm = warmIdle(urls)
    })
  }, warnDelay())
}

watch(
  [phase, slots],
  () => {
    if (phase.value === 'idle') scheduleIdleWarm()
    else cancelIdleWarm()
  },
  { flush: 'post' },
)

/**
 * A page change moves WHICH neighbours matter, and the store's page is not part of the
 * watcher above (a page change rewrites `slots` anyway, but only on the swap frame — the
 * queue should be reconsidered for the page the reader landed on, and that is this tick).
 */
watch(
  () => store.page,
  () => {
    if (phase.value === 'idle') scheduleIdleWarm()
  },
  { flush: 'post' },
)

/**
 * ── A SCROLL IN FLIGHT IS NOT IDLE: THE WARM QUEUE STANDS DOWN (2026-11-29) ──
 * The queue above is work for the reader's REST — its own header says so, and the
 * landing delay exists because a burst inside the gesture's tail measured 16 ms
 * worse than no warm queue at all. That argument applies to the OTHER gesture too,
 * and it was never wired: `requestIdleCallback` reports a page idle WHILE A FINGER
 * IS SCROLLING on a phone, so a tap-and-fling opened with up to `perCallback`
 * thumbnail requests, their decodes, and the `Image` allocates, all landing in the
 * frames the reader is using. Nothing here was measuring that before — the desktop
 * profile fetches the whole page's thumbnails before a scroll begins (the
 * `background-image` ground asks for each one eagerly), so the burst only exists
 * where the network is slow, which is the device this is for.
 *
 * The gate is the scroller's own `scroll` event — found by `scrollParentOf`, never
 * named (see `scroll-container.ts`) — plus a short quiet window, because a touch
 * fling keeps firing events and a queue re-armed between two of them is back
 * inside the gesture.
 *
 * `WARM_SCROLL_QUIET_MS` is 250: the same order as `defocusWarmDelay` (the
 * landing's re-raster has to finish before the burst is useful) and longer than
 * the gap between two frames of a decelerating fling on any phone that still
 * dispatches `scroll` at all. A reader who scrolls for ten seconds therefore
 * pauses warming for ten seconds and gets it back a quarter second after stopping.
 */
const WARM_SCROLL_QUIET_MS = 250

/** Non-null while a gesture is in flight, or within its quiet window. */
let warmAfterScroll: ReturnType<typeof setTimeout> | null = null
let warmSource: ScrollSource | null = null
let warmDetach: (() => void) | null = null

function onWallScroll(): void {
  // A running queue is spending exactly the frames the reader is using.
  cancelIdleWarm()
  if (warmAfterScroll !== null) clearTimeout(warmAfterScroll)
  warmAfterScroll = setTimeout(() => {
    warmAfterScroll = null
    if (phase.value === 'idle') scheduleIdleWarm()
  }, WARM_SCROLL_QUIET_MS)
}

function detachWarmScrollGate(): void {
  if (warmDetach !== null) {
    warmDetach()
    warmDetach = null
  }
  warmSource = null
  if (warmAfterScroll !== null) {
    clearTimeout(warmAfterScroll)
    warmAfterScroll = null
  }
}

onBeforeUnmount(() => {
  cancelIdleWarm()
  detachWarmScrollGate()
})

/**
 * Which tiles get the defocus layer during a flight: THE ONES ON SCREEN.
 *
 * The layer is one `<img>` per tile, so mounting it for every mounted tile would be
 * ninety nodes whose whole purpose is to cover a picture the reader cannot see. The
 * brief's rule is the same rule the wave already uses (`--gv-i` ranks the tiles on
 * screen): the visible photos change, the rest come after the wave. `visibleRanks`
 * is that snapshot — keyed by SLOT index, which is the same ordering the `.gv-tile`
 * nodes have, because the wall renders the packer's index-ordered array.
 *
 * An EMPTY map means "not measured" — a wall with no layout yet, or a harness
 * without a layout engine — and mounts the layer for every slot. That direction is
 * deliberate: falling back to nothing would silently drop the beat, and the beat
 * costs a decoded bitmap.
 */
function defocusSrcFor(slot: TransitionSlot, index: number): string | null {
  if (slot.blurSrc === null) return null
  const ranks = visibleRanks.value
  if (ranks.size === 0) return slot.blurSrc
  // AN ARRIVAL IS THE EXCEPTION, and it is the owner's: «те которые выезжают — тоже под
  // блюром». It was not in the pre-flight snapshot (that is what makes it an arrival), so
  // the snapshot alone would refuse it the layer — but it is arriving INTO the frame, and
  // during `morph` it is a card travelling across visible space. Its bitmap is cold: the
  // idle warm queue only ever fetched tiles that were on screen.
  if (slot.enteredFrom !== null) return slot.blurSrc
  return ranks.has(index) ? slot.blurSrc : null
}

/**
 * The wall's inline style: the packer's height plus every tunable of the flight,
 * written once as custom properties so the stylesheet below never restates a
 * number `grid-transition-config.ts` owns.
 *
 * `--gv-step` is RE-PUBLISHED here with the CLAMPED number, because the config can
 * only publish the preference (`deform.step`) while the clamp needs the count of
 * tiles on screen — and the JS wait (`waveMs`) is computed from this same value. The
 * previous flight shipped the unclamped one and broke its own order: 29 slots at
 * 24 ms is a 696 ms delay for the first tile against a 500 ms wait, so the
 * photograph changed before that card had begun to move. One number, published
 * once, read by both sides.
 */
const waveStep = computed<number>(() =>
  motion === 'deform' ? deformStepFor(config, visibleRanks.value.size) : config.swapStagger,
)

const wallStyle = computed<Record<string, string>>(() => ({
  ...transitionVars.value,
  '--gv-step': `${waveStep.value}ms`,
  height: `${wallHeight.value}px`,
}))

/**
 * Per-tile position in the visible wave, plus — in `deform` — the two vectors that
 * tile's picture travels on, plus the BOX the tile is flying from.
 *
 * The RANK is the only thing the tile is told about the wave; the delay maths, the
 * duration and the easing all live in the stylesheet and read the wall's own custom
 * properties. An off-screen tile, and every tile before the first flight (when the
 * map is still empty), resolves to `visibleCount` — the whole visible wave has gone
 * by then, and the value is only read during `leave`/`morph`/`reveal`, so before a
 * flight it is harmless.
 *
 * `--gv-fx` / `--gv-fx-in` are the CONFIG's four variants projected for this rank
 * (`deformVectorFor`): `out` for `leave`, `back` for the frozen swap frame, so the
 * next picture arrives from the side the last one did not leave by. They are written
 * on the TILE and inherited by `.gv-media`, which is where the stylesheet applies
 * them — the tile's own `transform` is its placement and must never be composed with
 * anything else.
 *
 * ── `--gv-from-pos` / `--gv-from-shape`: THE BOX MORPH'S ONLY INPUT ─────────
 * A slot that exists on both pages carries the placement it is LEAVING
 * (`slot.fromPlacement`, set at the swap by `mergeSlots`), and these two strings are
 * that placement, ready for CSS: the old top-left as a `translate` pair, and the old
 * size as a `scale` pair relative to the new box. The tile's `morph` animation inverts
 * itself to them and flies home (see THE BOX MORPH in this file's stylesheet).
 *
 * A REBUILD WRITES NEITHER, and that is the owner's 2026-11-22 correction: a card that
 * was rearranged by the reflow does not slide from its old box to its new one (the
 * «карточки на игральной доске» read). `mergeRebuildSlots` never sets `fromPlacement`,
 * so this branch cannot fire on a rebuild and the tile takes its new box in the swap
 * frame. Only an ARRIVAL still writes `--gv-from-pos` there, from `enteredFrom`.
 *
 * ── THE SHAPE IS INVERTED ON THE OCCUPIED BOX, NOT ON THE PHOTOGRAPH ────────
 * `Placement.height` is the MEDIA box. The `.gv-tile` that carries the animation is
 * taller than that in `below`, by exactly the caption band it reserved — so inverting
 * on the media ratio scales a box the card does not have. The residual is
 * `mediaFrom × capTo/mediaTo − capFrom`, i.e. the caption band's own height change
 * leaking into the card's shape, and it is not small: on one live page change the
 * first painted `morph` frame was **58 px** off the box the card had been wearing a
 * frame earlier (worst observed 68 px). The reader sees the card POP at the swap and
 * then glide — two shape changes where there must be one.
 *
 * Both sides are therefore occupied heights: the OLD one is the height the card was
 * actually painted at, captured by {@link rankVisibleTiles} in the one rect sweep this
 * component sanctions (the pre-flight frame, before `leave` moved anything); the NEW
 * one is the packer's media height plus the caption this wall reserved for it — the
 * same `extraHeights` number the tile writes into its own inline `height`. In the two
 * overlay modes the caption is `0`, so this reduces to the media ratio exactly.
 *
 * A slot with no recorded old height (the first flight after mount, when the sweep
 * found nothing) falls back to the media ratio, which is what shipped before.
 *
 * Written ONLY while a `fromPlacement` exists, and only when the box actually
 * changed: no property means no inversion, and the keyframes' fallbacks then make
 * both animations a no-op — which is exactly what a slot the page GREW into, and a
 * LEAVING slot, both need. That absence IS the branch; there is no second flag to
 * keep in sync with it.
 *
 * The X term is the packer's and nothing else: no card style puts anything beside the
 * photograph, so `from.width / to.width` IS the occupied ratio. The one measured
 * number is the old HEIGHT, and it is read in the same sweep that ranks the visible
 * tiles rather than here — a layout read inside the swap frame is the one thing this
 * design refuses to do.
 */
function tileStyle(index: number): Record<string, string> {
  const ranks = visibleRanks.value
  const rank = ranks.get(index) ?? ranks.size
  // `--gv-n` is the tile's INDEX in the pack, not its rank in the visible wave: it is
  // read by exactly one rule, the staggered return of the blurred grounds after a
  // flight (`RebuildMotion.groundStep`), where the order of the cards on screen does
  // not matter — only that thirty of them do not come back in the same frame.
  const style: Record<string, string> = { '--gv-i': String(rank), '--gv-n': String(index) }
  if (motion === 'deform') {
    const vectors = deformVectorFor(rank, config)
    style['--gv-fx'] = vectors.out
    style['--gv-fx-in'] = vectors.back
  }
  const slot = slots.value[index]
  if (slot?.enteredFrom != null) {
    // AN ARRIVAL, and it wins over any travel: the card was not on screen a moment
    // ago, so the box it "came from" is off the wall entirely and flying from it would
    // sweep the card across the pack. It starts `enter` px outside the wall instead,
    // at its own size (`--gv-from-shape` is deliberately absent), and the tile's
    // `data-enter` attribute is what gives it the fade.
    style['--gv-from-pos'] = `${slot.enteredFrom.x}px ${slot.enteredFrom.y}px`
    return style
  }
  const from = slot?.fromPlacement ?? null
  if (slot !== undefined && from !== null) {
    const to = slot.placement
    const scaleX = to.width > 0 ? from.width / to.width : 1
    const scaleY = occupiedShapeFrom(index, slot.placement, from)
    // ── THE SIZE LEG: EVERY CARD WHOSE BOX CHANGED, ON BOTH FLIGHTS ───────────
    // This is the transformation (`gv-box-shape` reads it across `morph`). A rebuild
    // writes it for near cards, far cards and the sharp top row alike — a card whose
    // width or height differs is watched morphing it.
    if (scaleX !== 1 || scaleY !== 1) style['--gv-from-shape'] = `${scaleX} ${scaleY}`
    // ── THE POSITION LEG, ON BOTH FLIGHTS, ON THE SAME CLOCK AS THE SIZE ──────
    // `--gv-from-pos` is the old top-left and `--gv-from-shape` the old size; the two
    // keyframes invert this card's rectangle to that box and fly both home across
    // `morph`. A rebuild writes this exactly like a page change does — since 2026-11-23
    // there is no separate one-cell glide on the panel's clock and no second frame in
    // which a card's position is written: ONE leg, position and size together.
    //
    // What makes that legal on a rebuild is the pack, not a rule here: the toggled wall is
    // packed at its current track count, so a card's new box is its own cell grown and no
    // card crosses another. A card that DID change column (a density or mode pick) travels
    // under the defocus `leave` has just ramped up, which is the same deal a page change
    // gets.
    if (from.x !== to.x || from.y !== to.y) {
      style['--gv-from-pos'] = `${from.x}px ${from.y}px`
    }
  }
  return style
}

/**
 * `--gv-from-shape`'s Y term: the box the card was WEARING over the box it is going
 * to, both as OCCUPIED heights (media + the caption band this wall reserved).
 *
 * The recorded height is preferred because it is the only value that can describe the
 * outgoing page: its caption map is the one `leaveSnapshot` holds, and the packer has
 * already been re-pointed at the incoming page by the time this runs.
 */
function occupiedShapeFrom(index: number, to: Placement, from: Placement): number {
  const toHeight = to.height + (extraHeights.value[to.index] ?? 0)
  if (toHeight <= 0) return 1
  const painted = tileHeights.value.get(index)
  if (painted !== undefined && painted > 0) {
    const ratio = painted / toHeight
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  }
  const mediaRatio = from.height / to.height
  return Number.isFinite(mediaRatio) && mediaRatio > 0 ? mediaRatio : 1
}

/**
 * Above-the-fold priority band. The first screenful is fetched eagerly; every
 * other tile keeps `loading="lazy"`, which is never traded away for priority.
 */
const PRIORITY_BAND = 24

const categories = computed<Readonly<Record<string, string>>>(() => store.categories)

function isPriority(index: number): boolean {
  return index < Math.min(PRIORITY_BAND, columns.value)
}

/**
 * Keyed on `path`, the identity the lightbox bridge resolves by — not on the
 * array index. With an index key, paging reuses the same `<img>` elements and
 * swaps their `src`, so the previous page's image is visible for a frame. With
 * a path key the element is fresh and the entrance animation covers the swap.
 */
function openAt(index: number): void {
  lightbox.open([...store.paged], index)
}

/**
 * ── THE SFW REVEAL PLATE ────────────────────────────────────────────────────
 * `sfwMasked` / `revealTile` name the surface explicitly (`'tile'`) even though
 * the reveal is ONE state for the FILE: revealing here unmasks the same file in
 * the viewer, and a reveal made there unmasks this tile (owner, 2026-11-29:
 * «когда нажал на фотку, она показалась и она в лайтбоксе мобильном видна
 * нормас, и также наоборот»). The argument is the name of the surface being
 * drawn, not a separate scope — see `shared/sfw`'s header.
 *
 * Both are plain functions reading the module's `ref` inside the render, so a
 * reveal (or a flip of the header's switch) repaints the wall — thirty tiles do
 * not each hold a copy of a global value.
 */
function sfwMasked(path: string, rating: string | null | undefined): boolean {
  // The RATING is the third argument, and it is the whole point: without it
  // every tile is plated the moment the mode is on, because the predicate fails
  // closed on an unknown value. Measured live before the fix: 30 of 30 visible
  // tiles plated while the payload carried 15 `questionable`, 13 `explicit` and
  // 2 `sensitive` — the owner's «откровенно sfw арты имеют блюр».
  return isSfwMasked(path, 'tile', rating ?? null)
}

/**
 * Reveal one tile — and HAND THE FOCUS TO IT.
 *
 * The plate is the control that disappears when it succeeds, and a focused
 * element that is removed takes the focus with it: without this, a keyboard
 * reader presses Enter on «Show photo» and lands on `<body>`, with the whole
 * wall behind them and no way back to the picture they just uncovered. The
 * element that remains is the tile's PICTURE BUTTON (`button.gv-tile__hit`,
 * 2026-11-09): the tile itself is a `<div role="listitem">` and a div cannot hold
 * focus, so the focus goes to the one control inside it that means "open this
 * picture" — the same key the plate was standing in front of.
 *
 * By `path`, never by index: `data-path` is the wall's identity contract, and a
 * page change can renumber everything between the click and the tick below.
 */
async function revealTile(path: string): Promise<void> {
  revealFile(path, 'tile')
  await nextTick()
  const wall = containerRef.value
  if (wall === null) return
  for (const tile of wall.querySelectorAll<HTMLElement>('.gv-tile')) {
    if (tile.dataset.path === path) {
      const picture = tile.querySelector<HTMLElement>('.gv-tile__hit')
      ;(picture ?? tile).focus()
      return
    }
  }
}

/**
 * The plate's box: the SAME `Placement` the tile is positioned by, expressed as
 * the tile expresses it — `--gv-x` / `--gv-y` plus an inline size, with the
 * transform declared in the stylesheet. Not a second geometry: `placement` is
 * the packer's answer for this slot and nothing here recomputes it.
 *
 * It is the MEDIA box (`placement.width` × `placement.height`), which is the
 * whole tile in `card` / `simple` and only the photograph in `below`, where the
 * caption band hangs beneath. The plate belongs over the picture, not over the
 * tags.
 */
function sfwCellStyle(placement: Placement): Record<string, string> {
  return {
    '--gv-x': `${placement.x}px`,
    '--gv-y': `${placement.y}px`,
    width: `${placement.width}px`,
    height: `${placement.height}px`,
  }
}

/**
 * ── A REVEAL DIES WITH ITS ITEM, AND THIS IS WHERE IT DIES ─────────────────
 * The reveal set is keyed by `path` (see `shared/sfw`), which makes it correct
 * per FILE and wrong per SCREEN: nothing in a set that only grows ever noticed
 * that the file had gone. Measured consequence, and the owner's report
 * (2026-11-06): «если материал скрылся (его заменил другой при смене страницы,
 * при перелёстывании) то фото должно заного заблюрится» — reveal one tile, page
 * away, page back, and it came back legible while every neighbour was masked. A
 * reveal you can bank once and spend for the rest of the session is not a mode.
 *
 * WHY THE WALL AND NOT THE TILE. The two ways an item leaves are "its slot got
 * another file" and "its tile unmounted", and a per-tile watcher on
 * `props.item.path` covers both — but it also fires when a FILTER re-flows the
 * wall so that the SAME file lands in another slot, which forgets a reveal on
 * something still on screen. The wall is the only place that can tell "this file
 * left" from "this file moved", because it sees every slot at once. So the rule
 * is stated over the whole wall:
 *
 *   a reveal is kept while its item is ANYWHERE on the wall, and forgotten the
 *   moment it is NOT.
 *
 * Diffed on the set of paths the packer is rendering, which is also the set the
 * tiles are drawn from — the plate included, since it is keyed by the same
 * `slot.item.path`. A page change drops the outgoing paths at the swap (or at
 * `land()` for a slot that is merely `leaving`), a filter/sort/density repack
 * keeps every path that survived it, an append keeps everything, and unmounting
 * the wall forgets the lot — a reveal that outlived its screen would be the same
 * defect one route later.
 *
 * Not a second store: it describes the pack, and the forgetting goes to the one
 * module that owns the set, on the `'tile'` surface. Since the reveal became ONE
 * state shared with the viewer (2026-11-29), that call cannot be a blind delete:
 * `shared/sfw` defers it while the viewer holds the same file, and replays it
 * when the hold moves on or closes. So this watch still says "this tile left the
 * wall", and a tile scrolling away never re-masks the file the reader has open.
 */
const shownPaths = computed<ReadonlySet<string>>(
  () => new Set(slots.value.map((slot) => slot.item.path)),
)

watch(shownPaths, (next, previous) => {
  // `previous === undefined` is the FIRST run, where nothing has left yet.
  if (previous === undefined) return
  for (const path of previous) {
    if (!next.has(path)) forgetReveal(path, 'tile')
  }
})

onBeforeUnmount(() => {
  for (const path of shownPaths.value) forgetReveal(path, 'tile')
})

// ── THE "All" FEED SEAM ─────────────────────────────────────────────────────
// Rendered ONLY while the feed is active, and suppressed otherwise so nothing
// shadows the pager in ordinary mode. It carries the honest numbers — `loaded`
// is exactly `paged.length`, `total` exactly `filtered.length` — because a
// count describing any other set is the recorded `fetched` defect again.
//
// Growth is append-only: the store extends the rendered prefix, every earlier
// tile keeps its node, scrolling back finds no hole. Two triggers feed the same
// store action: the sentinel observer (approaching the bottom appends) and the
// explicit button (the no-mouse, no-observer path — keyboard, reduced-data,
// test stubs that never fire).
const feedSeamEl = ref<HTMLElement | null>(null)
let feedObserver: IntersectionObserver | null = null

function disconnectFeedObserver(): void {
  feedObserver?.disconnect()
  feedObserver = null
}

function observeFeedSeam(): void {
  disconnectFeedObserver()
  const target = feedSeamEl.value
  if (target === null) return
  if (!store.feedActive) return
  if (typeof IntersectionObserver === 'undefined') return
  feedObserver = new IntersectionObserver(
    (entries) => {
      // `appendFeed` is itself guarded: past the end it is a no-op, and while
      // the feed is off the seam (and so the observer) is gone.
      if (entries.some((entry) => entry.isIntersecting)) store.appendFeed()
    },
    // A margin, not a bare threshold: "as the user approaches the bottom".
    { rootMargin: '600px' },
  )
  feedObserver.observe(target)
}

/**
 * Function ref because `<script setup>` auto-unwraps a bound `Ref` into the
 * element. Runs on mount AND on unmount (with `null`): leaving the feed
 * unmounts the seam, which disconnects the observer through this same path —
 * no separate watcher on the feed flag, no second holder of its state.
 */
function setFeedSeam(element: Element | ComponentPublicInstance | null): void {
  feedSeamEl.value = element instanceof HTMLElement ? element : null
  observeFeedSeam()
}

onBeforeUnmount(() => {
  disconnectFeedObserver()
})
</script>

<template>
  <!--
    `data-slot="wall"` is the seam name `GalleryView.vue` promises for every
    slot; the composable then stamps `data-column-count` and `data-grid-mode`
    onto this same element at runtime, so a collapse is checked through the
    wall rather than through the viewport. Do not hardcode either stamped value
    here, and do not move the stamping up into this file — `useGridLayout` owns
    it, and every attribute on this node is either a name or the composable's.
  -->
  <div
    :ref="setWall"
    class="gv-wall"
    :class="{ 'gv-wall--flown': hasFlown }"
    data-slot="wall"
    role="list"
    :data-motion="motion"
    :data-kind="kind"
    :data-phase="phase"
    :aria-busy="busy ? 'true' : 'false'"
    :inert="busy"
    :style="wallStyle"
  >
    <template v-for="(slot, index) in slots" :key="slot.key">
      <GalleryTile
        :class="{ 'gv-tile--ghost': slot.leaving }"
        :style="tileStyle(index)"
        :data-enter="slot.enteredFrom !== null ? 'true' : 'false'"
        :data-changed="slot.changed ? 'true' : 'false'"

        :item="slot.item"
        :ghost-src="slot.ghostSrc"
        :blur-src="defocusSrcFor(slot, index)"
        :placement="slot.placement"
        :fit="objectFit"
        :priority="isPriority(slot.placement.index)"
        :categories="categories"
        :card-style="cardStyle"
        :density="store.density"
        :strip-height="stripHeightFor(slot.item.path)"
        :strip-ref="cardStyle === 'below' ? registerCaption : null"
        @open="openAt"
      />

      <!--
        ── THE SFW REVEAL PLATE ────────────────────────────────────────────────
        A REAL `<button>`, and it is a SIBLING of the tile rather than a child of
        it: the tile is a `<div role="listitem">` whose own controls are buttons
        (the picture and the tag chips), so a plate button inside it would be
        invalid HTML with no tab stop of its own, and a `<span role="button">` is a
        fake control. Only the GRID can host it, because the grid is what knows
        each slot's packed box — the plate is positioned from the SAME `Placement`
        the tile is translated by, so the two cannot drift apart while the wall is
        at rest.

        THE INTERACTION IT SPLITS (owner, verbatim): «при нажатии на фото, не на
        кнопку show foto, открывается лайтбокс, но фото в нём тоже блюр». The
        PICTURE keeps the tile's own activation — click it and the viewer opens,
        masked inside. The PLATE is the reveal, and it reveals THIS tile in place
        without opening anything.

        So the cell is `pointer-events: none` and only the plate takes the pointer:
        every pixel of the photograph that is not the stamp falls through to the
        picture button underneath, which is what keeps the picture the door. (It
        also keeps the hover preview alive on a masked tile — nothing is covering
        it.)

        TAB ORDER IS PICTURE → CHIPS → PLATE, and that order is the DOM's. The cell
        is rendered after the tile, so the plate comes last for its slot: a reader
        moving through a masked wall hears "the photo, its tags, the control that
        unblurs it" before moving to the next photo. Interleaving the plate between
        the picture and its caption would split one item's content around a control
        that belongs to the whole cell.

        THE CELL CARRIES NO ROLE, deliberately. The wall is `role="list"` and its
        items are its PHOTOGRAPHS; a reveal control is not a second photograph, so
        promoting this box to `listitem` would tell a screen reader the collection
        is twice its size. It is a layout box: the button inside is announced as a
        button, adjacent to the tile it belongs to.

        Hidden while the wall is in flight (`busy`): the wall is `inert` then, the
        tiles travel on their own transforms, and a plate left standing at the old
        box would hang over a photograph that had moved.

        `data-path` is the identity, exactly as it is on the tile — never the
        sibling index.
      -->
      <div
        v-if="sfwMasked(slot.item.path, slot.item.rating) && !busy"
        :key="`sfw-${slot.item.path}`"
        class="gv-sfw-cell"
        :style="sfwCellStyle(slot.placement)"
        :data-path="slot.item.path"
        data-testid="sfw-cell"
      >
        <button
          class="gv-sfw-reveal"
          type="button"
          data-testid="sfw-reveal"
          @click.stop="revealTile(slot.item.path)"
        >
          <SfwPlate :interactive="false" />
        </button>
      </div>
    </template>
  </div>
  <!--
    The feed seam — ITEM 6. Mounted ONLY while the "All" feed is active; in
    ordinary paged mode there is no trace of it, so nothing shadows the pager.
    `role="status"` announces each append without moving focus, and the
    `data-*` numbers are the wall's own honest count (see the script note).
  -->
  <div
    v-if="store.feedActive"
    :ref="setFeedSeam"
    class="gv-feed"
    data-slot="feed"
    role="status"
    :data-loaded="store.feed.loaded"
    :data-total="store.feed.total"
    :data-complete="store.feed.complete ? 'true' : 'false'"
  >
    <span class="gv-feed__count">{{ store.feed.loaded }} / {{ store.feed.total }}</span>
    <button
      v-if="store.canAppend"
      class="gv-btn gv-feed__more"
      type="button"
      data-testid="gallery-feed-more"
      @click="store.appendFeed()"
    >{{ t('mv.gallery.feedMore') }}</button>
  </div>
</template>

<style scoped>
/*
  Full-bleed by construction: `width: 100%` of a `.gv-main` that is
  `flex: 1 1 auto; min-width: 0`, with NO `max-width` and NO container cap —
  the reference bans both. Height is the packer's bottom edge, written inline.

  No `backdrop-filter`, no `grid-auto-flow`: this is a positioned stack, not a
  grid, and blurring the wall would blur 30–90 tiles' worth of area at once on
  top of the ground (a static vignette since 2026-11-14, two drifting blobs
  before that).

  `overflow-x: clip` is CONTAINMENT, and it is load-bearing. The tiles are
  absolutely positioned at the widths the packer last measured, and the pack
  cannot commit a width mid-animation (`use-grid-layout`'s `fire()` refuses a
  running `width` transition) — so for the whole of a sidebar collapse (the
  column's 260px width animating over 160ms) this box is narrower than the layout
  inside it, by up to 260px. Measured in Chromium at 1280px: opening the sidebar
  peaked the page's `scrollWidth` at 1564 on a 1280 viewport, and the element at
  the far edge was a tile's `.gv-backdrop` — the whole page could be panned
  sideways mid-animation, which is exactly what "the strip scrolls, not the page"
  is written against.

  It is ALSO what makes an arrival read: a card entering from the left or the
  right starts `config.rebuild.enter` px outside this box, so it emerges from the
  clip edge instead of being seen on the page beside the wall.

  `clip` and not `hidden`: `clip` is the one overflow value that lets the other
  axis stay `visible`. With `hidden` the `visible` vertical would compute to
  `auto` and this box would become a scroll container, which the wall is not.

  `overflow-clip-margin: 12px` so the clip edge does not shave the hover scale:
  J5 is `scale(1.02)` (`GalleryTile.vue:355`), about 3px of overhang on a 300px
  tile, and without the margin the first and last column would lose their hover
  growth. 12px is inside `.gv-main`'s 16px gutter, so the clip edge still stops
  4px short of the viewport and the page still cannot scroll sideways.
*/
.gv-wall {
  position: relative;
  width: 100%;
  overflow-x: clip;
  overflow-clip-margin: 12px;
}

/*
  ── WHY `:deep()` AND NOT A PLAIN DESCENDANT ────────────────────────────────
  `data-phase` lives on THIS component's wall element, but `.gv-media` /
  `.gv-tile` are GalleryTile's internals and carry GalleryTile's scope id, never
  this one. A scoped SFC appends its own `[data-v-…]` to the LAST compound, so
  `.gv-wall[data-phase='out'] .gv-media` would compile to
  `.gv-wall[…] .gv-media[data-v-<grid>]` — a selector no element can ever match,
  and the whole flight would be silently dead in the real app while every unit
  test and a plain-CSS harness stayed green. `:deep()` puts the scope id on the
  wall (which this file does own) and leaves the child's internals alone.
  GalleryView.vue's form-control rule documents the same mechanic.

  The caption wash is the same problem one level further out: `:deep(.gv-tile)::before`
  writes the pseudo OUTSIDE the deep block, where the scope id lands on the wrong
  compound again. `:deep(.gv-tile[data-card-style] .gv-media::before)` — the pseudo
  INSIDE the argument, the way Vue's own docs show it — compiles to
  `.gv-wall[data-phase='leave'][data-v-…] .gv-tile[data-card-style] .gv-media::before`,
  which is a selector a pseudo-element can actually match.
*/

/*
  ── THE FLIGHT: leave → morph → reveal, TWO GESTURES ────────────────────────
  TWO SUBJECTS, AND THE CARD IS NOW ONE OF THEM. `.gv-media` (`inset: 0`, the
  photograph inside one card) is what the gesture itself moves: it contracts,
  defocuses, slides, and comes back. `.gv-tile` is the card — its box, its plate, its
  caption row — and it is moved by the PAGE, not by the gesture: during `morph` it
  travels from the box it had to the box the packer gave it, so the reader watches the
  cards rearrange instead of watching a new pack appear (see THE BOX MORPH below).
  Outside `morph` the card's box is completely still, which is still the owner's first
  requirement — the ring around the departing photograph is the card's own plate, and
  both earlier passes had it the other way (pass 2 scaled the CARD, so the caption and
  the plate moved with the picture and the gutter opened onto the wall; pass 1 scaled
  `.gv-media` while leaving `.gv-backdrop` visible behind it, so the freed ring showed
  a second, dimmer copy of the same photograph). The ring is the plate, because the two
  layers that could paint a picture there are both `opacity: 0` for the whole flight —
  see the backdrop legs and the wash legs below.

  `motion` (from `grid-transition-config.ts`) decides WHICH move, and the wall stamps
  it as `data-motion`:

    veil (default)  — contract + defocus together, swap, lift. No travel of the
                      photograph at all.
    deform          — the picture slides aside, some tiles tilt, some flip, each one
                      `--gv-i × --gv-step` after its left neighbour; it contracts
                      first and defocuses second; the page swaps under the blur; the
                      next picture arrives from the opposite side and slides home.

  Both are the SAME skeleton and the same subjects, so only the `.gv-media` rules
  carry `[data-motion=…]`; the pack, the wall's height, the box morph, the ghost, the
  backdrop and the wash are shared.

  THE PACK IS WRITTEN IN ONE FRAME; THE CARDS ARE NOT. `morph` writes the new
  placements once — no layout property is ever interpolated — and then each card that
  exists on both pages inverts itself to its old box with `translate` + `scale` and
  flies home. Those are paint properties the compositor owns, which is the difference
  between this and the travel that was retired by measurement (`transform` on the
  compositor vs `height` on the main thread: 44 overlapping frame-samples, worst
  102 px).

  Every duration and easing comes from a custom property the wall's inline style
  carries (`grid-transition-config.ts`), so this stylesheet holds no number the
  config also holds — the values in the `var()` fallbacks are the config's, restated
  only so a wall mounted without the inline style still moves.
 */

/* ── THE WALL'S OWN HEIGHT ────────────────────────────────────────────────
   The one geometry that is not a tile: a tile is `position: absolute` at
   `--gv-x`/`--gv-y` from this element's top-left, so this box's height moving
   moves the wall's bottom edge and the pagination below it and NOTHING else. It
   glides on `--gv-morph` — the same duration and the same curve the cards' POSITION
   travels on — because the new pack is written at the first frame of `morph` and the
   two must finish together or the pager jumps under a wall that is still moving.
   (The cards' SHAPE runs a little longer than this; the wall's own edge is the
   packer's answer and it lands with the positions.) Kept
   through `reveal` so the transition is not cancelled mid-curve when the phase
   flips back to `idle`; by then the height has not changed, it has only finished.
   Transitioning it alone would leave `land()` free to jump if the arriving page is
   longer or shorter, which is what the `morph`-only version did. */
.gv-wall[data-phase='morph'],
.gv-wall[data-phase='reveal'] {
  transition: height var(--gv-morph, 320ms) var(--gv-ease-morph, ease-in-out);
}

/* ── THE ENTRANCE ANIMATES `scale`, NOT A SECOND COPY OF THE PLACEMENT ───────
   THE DEFECT THIS REPLACES IS THE OWNER'S FIRST-PAINT REPORT
   («между файлами есть пространство под фотографию, через секунду всё
   загружается»), and it is not the packer: measured in Firefox at 1440x900, the
   wall's first observation was already the final one (`contentRect` 1132,
   `data-column-count` 5) and the settled pack never moved. What WAS wrong is the
   entrance keyframe in `GalleryTile.vue`, whose `from`/`to` restate the placement
   as `transform: translate3d(var(--gv-x), var(--gv-y), 0) scale(s)`. The tile's
   resting placement is the individual `translate` property, individual transforms
   compose (translate → rotate → scale → transform), so for the whole animation the
   offset was applied TWICE: five 220px columns sat at x = 292 / 748 / 1204 / 1660
   / 2116 — 456px apart, exactly double the packed 228 — with a 0.9 scale, and only
   returned one tile at a time as each tile's own delay (up to 216ms) plus 460ms
   ran out. That is the "one photo of space between two cards" he sees for about
   half a second after every mount, and it is the same class of defect as `leave`
   and `reveal` above.

   THE FIX IS A LOCAL KEYFRAME, on purpose. The tile's own file is not this file's
   to edit from here and its keyframe sits 400 lines of context away; the placement
   contract, though, IS this file's — every `:deep(.gv-tile)` geometry rule in the
   gallery lives below this line. So the entrance is re-declared here with the same
   body, curve, duration and `--gv-enter-delay` (the shorthand in `GalleryTile.vue`
   still supplies all of them; only `animation-name` is overridden) and the
   placement is left alone.

   `transform: scale()` and not `scale:` — deliberately. The `scale` property is
   the tile's own hover channel (`transition: scale 120ms`), so animating it here
   would outrank that hover for the length of the entrance; `transform` is free, it
   is the channel the old keyframe used, and `transform: scale(s)` about the tile's
   own centre is the same rectangle as the old `translate3d(...) scale(s)` once the
   doubled offset is gone.

   THE `no-preference` GATE, not a second `reduce` block: this file has exactly one
   `reduce` gate and `GalleryUiFxMotionGates.test.ts` pins that count. Under
   `reduce` nothing here applies, so the tile's own `animation: none` stands and a
   reduced-motion reader still gets no entrance at all. */
@keyframes gv-tile-enter {
  from {
    opacity: 0;
    filter: blur(14px);
    transform: scale(0.9);
  }
  55% {
    opacity: 1;
  }
  to {
    opacity: 1;
    filter: blur(0);
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: no-preference) {
  .gv-wall :deep(.gv-tile) {
    animation-name: gv-tile-enter;
  }
}

/* ── LEAVE: the picture leaves the card, the card does not move ──────────────
   `.gv-tile` gets NO geometry here. It restates its placement transform and
   nothing else, for two reasons that are both about not trusting an attribute:
   the wall is `inert`, but geometry is not a thing to leave to `inert`, and a
   hovering pointer would otherwise put `scale(1.02)` on a card mid-flight
   (`.gv-tile:hover`) and move a box that is a member of the pack. `animation: none`
   is not tidying either: `gv-page-fade-in` puts `filter: blur(14px)` on the tile,
   holds opacity 0 for `--gv-enter-delay` and scales from 0.9, so every phase
   suppresses it for genuinely NEW cards — surviving slots never remount (`v-for`
   is keyed by the slot's own key), but a page that GREW mounts new ones.

   `filter` on `.gv-media` blurs the media box's whole SUBTREE, caption strip
   included. That is intended: one picture leaving, with its own chips going soft
   with it, rather than a sharp caption on a soft photograph. The cost is honest and
   recorded in `grid-transition-config.ts` (`blurMax`): a real Gaussian per media box
   per frame, which is the price of blurring the photograph itself instead of a copy
   of it laid over the card. */
.gv-wall[data-phase='leave'] :deep(.gv-tile) {
  /* ── THE PLACEMENT IS RESTATED IN `translate`, NEVER IN `transform` ─────────
     This rule used to read `transform: translate3d(var(--gv-x), var(--gv-y), 0)`,
     and that was correct only while the tile's resting placement WAS its
     `transform`. Since the tile moved the placement onto the individual
     `translate` property (so a `scale` composes INSIDE it instead of multiplying
     the card's own coordinates — see the box header in `GalleryTile.vue`), the
     two declarations COMPOSE: individual transforms apply as translate → rotate
     → scale → transform, so writing the offset in both applied it twice.

     MEASURED, and this is not the entrance animation: a page change in Firefox at
     1440x900 with five 220px columns put the wall at x = 292 / 748 / 1204 / 1660 /
     2116 for the WHOLE of `leave` and again for the whole of `reveal` — a 456px
     pitch against the packed 228px, i.e. double — and then snapped back at the
     swap and at `land()`. The owner's «между файлами есть пространство под
     фотографию» is that; the first paint has the same defect from the entrance
     keyframe, which is fixed beside this rule.

     `transform: none` is the reset a previous phase may have left. `scale` and
     `transition` keep the two things the transform used to keep for this phase: a
     hovering pointer cannot grow a card that is a member of the pack, and nothing
     snaps when it stops. */
  transform: none;
  translate: var(--gv-x) var(--gv-y);
  scale: 1 1;
  transition: none;
  animation: none;
}

/* ── VEIL: contract + sink in one move ───────────────────────────────────────
   The gesture that replaced the deform in `b384a65` and is still selectable. It
   does the same three beats with NO travel: the picture pulls back to
   `--gv-scale`, holds through the swap, then returns.
   One transition, one curve, and every tile at once — the wave here belongs to the
   replacement, not to the departure.
   Gated on `[data-motion='veil']` so it cannot fight the deform rules below —
   those two sets are the only place the two gestures differ, and everything else
   in this sheet is shared.

   ── THERE IS NO `filter` IN THIS FLIGHT ANY MORE, AND THAT IS THE FIX ───────
   The picture used to defocus with `filter: blur(16px)` on `.gv-media`. Measured in
   Firefox 158 at 1440x900 on the built bundle, one page change, rAF deltas over
   1.2 s: the shipped flight delivered **19 frames**, p50 **50 ms**, worst **233 ms**
   — a slideshow, the same read the owner reported («анимации чуток рваные все
   ещё»). Removing only the media box's Gaussian bought 28 frames; removing only the
   card's own blurred ground (`--gv-backdrop`, 30 more filter layers) bought 49; both
   together deliver **63** at p50 **17 ms**. A single wall-sized Gaussian instead of
   thirty small ones measured *worse* than the thirty (32 frames), `blur(2px)`
   measured the same as `blur(16px)`, and a 25 %-sized plate scaled back up with
   `blur(4px)` was no cheaper either, because Firefox rasters a filtered layer at the
   transform's scale. The price is the SURFACE COUNT, not the radius: any filter
   layer inside a box that animates is re-rastered every frame.

   ── AND THE REPLACEMENTS FOR IT WERE TRIED AND MEASURED TOO ─────────────────
   Every cheap substitute was built in the same harness, one page change, in ONE
   browser instance, five gestures each, frames counted from the frame the wall
   entered `leave` to the frame it landed:

     the shipped flight (Gaussian on 30 media boxes) ......... p50 50 ms, ~10 f/flight
     Gaussian kept, the cards' blurred grounds hidden ........ p50 49 ms, ~11 f/flight
     no Gaussian, contraction only .......................... p50 17 ms, ~24 f/flight
     + a 0.5 scrim over the photo's own `opacity` ........... p50 33 ms, ~19 f/flight
     + a 0.5 scrim as a FLAT per-tile layer ................. p50 33 ms, ~16 f/flight
     + a flat scrim on the 12 tiles on screen only .......... p50 33 ms, ~18 f/flight
     + one full-wall scrim layer ............................ p50 33 ms, ~19 f/flight
     the same flight with no motion at all (ceiling) ........ p50 17 ms, ~22 f/flight

   ⚠ THE `p50 17 ms` ROW FOR "CONTRACTION ONLY" DID NOT REPRODUCE under the ANIMATED
   ground, and the note two blocks down says why: under two 96px-blurred drifting blobs
   that same flight measured 33.2 ms. It reproduced the moment the ground stopped
   animating — 17.1 with the drift held, and 17.1 with the static vignette that replaced
   the drift entirely (`ui/GalleryBackground.vue`). Read every 17 ms in this table as
   "the idle floor", never as "what the flight costs".

   So the blur is not the only thing this engine will not pay for: ANY full-area
   alpha ramp — on the photo, on a flat layer, on one wall-sized layer, on twelve
   tiles instead of thirty — drops every frame in the ramp to two vsyncs. Only
   `transform` stays inside one. What ships is therefore the contraction, the baked
   `<img>` defocus below (an opacity ramp over a decoded bitmap, which those rows say
   is free) and the ghost — and the depth that made the retreat read as a LENS
   (`--gv-veil`) is not in the flight at all.

   What the reader gets back from the lens is the defocus itself. The way back to a
   real Gaussian is the BAKED small blurred variant out of `/api/thumbnail?…&blur=16`
   — painting a decoded bitmap costs nothing, animating a `filter` costs this budget —
   and that is what ships: `img.gv-defocus`, mounted for the tiles on screen at
   `leave`, held through the swap, and faded out over `reveal`.

   ── AND THE OBVIOUS NEXT IDEA WAS BUILT AND MEASURED TOO ────────────────────
   A STATIC blurred plate — a second, still copy of the photograph with a constant
   `filter`, whose `opacity` alone the flight ramps, so that no filter VALUE is ever
   interpolated — is the construction the table above did not cover, and it was tried
   on 2026-11-14. On top of the background fix below it measures p50 33.3 ms / p90
   116.7 against p50 17.1 / p90 83.5 for the same flight without it: the plate costs
   exactly the vsync the background fix buys back, and pre-rasterising it a frame early
   does not help (34.2), so it is per-frame compositing and not the one-off raster. The
   sweep around it says why — a FLAT plate with the identical ramp measures the flight
   exactly, so the ramp is free and the SURFACE is the price, in every arrangement
   (promoted, unpromoted, inside or outside the animated box, ramped or held, thirty
   surfaces or eight, radius 16 or 4). It is not shipped. The full table is at
   `grid-transition-config.ts`'s `shrinkScale`.

   ── WHAT THIS BLOCK GOT WRONG, AND HOW IT WAS FOUND ─────────────────────────
   It used to say this gesture costs 17.1 ms without a defocus. Re-measured on
   2026-11-14 it costs **33.2 ms** (49.3 with the browser busy), and the missing frames
   were never the wall's: the animated background was compositing underneath the whole
   flight. Hiding it measured 17.1, and holding the drift for the flight measured the
   same — and that hold is history now, because the animated ground was REPLACED by a
   static vignette the same day (`ui/GalleryBackground.vue`, variant C of
   `.slim/deepwork/foundation/mockups/gallery-backgrounds.html`). Rows, one session,
   interleaved: drift running 49.3 / drift paused 17.1 / paused + plate 33.3 / paused +
   plate pre-rastered 34.2. THE RE-RUN ON THE STATIC GROUND (same harness, same
   viewport, 6 interleaved rounds, median of the six per-gesture p50s) is in
   `grid-transition-config.ts`'s `shrinkScale`: static ground, no plate **17.1 / 29
   frames**; static ground + a client-side `filter: blur(16px)` plate 17.1 / 22 frames;
   the BAKED `<img>` defocus that ships 17.1 / 26.5 frames. The plate fits again — the
   animated background was the whole cost — but it is a second mechanism for a defocus
   the decoded bitmap already delivers at less than half the frames it loses, so it is
   not merged. */
.gv-wall[data-motion='veil'][data-phase='leave'] :deep(.gv-media) {
  transform: scale(var(--gv-scale, 0.75));
  transition: transform var(--gv-shrink, 300ms) var(--gv-ease-out, ease-out);
}

/* ── DEFORM: THE RESTING STATE, IN THE SAME FUNCTION LIST ────────────────────
   `.gv-media`'s own resting transform in `GalleryTile.vue` is
   `translate(0, 0) scale(1)` — TWO functions. A deform value has four
   (`translate3d`, `rotate`, `rotateY`, `scale`), and CSS interpolates two DIFFERENT
   function lists as matrices, which cannot carry a mirrored `rotateY` and cannot be
   animated function by function. So the wall states the rest with the same four
   functions the phase rules use, and every interpolation in this gesture is
   per-function. It is the same matrix as the tile's own, so nothing moves at rest.
   Specificity `(0,3,0)` beats the tile's `(0,2,0)` without `!important`. */
.gv-wall[data-motion='deform'] :deep(.gv-media) {
  transform: translate3d(0, 0, 0) rotate(0deg) rotateY(0deg) scale(1);
}

/* ── DEFORM: the slide the owner asked for, restored ─────────────────────────
   The picture slides aside INSIDE its card — `--gv-fx` is the tile's own vector
   (`deformVectorFor`), composed with the contraction — and each tile starts
   `--gv-i × --gv-step` after its left neighbour, so the wall leaves as a wave
   rather than as one block.

   ONE CLOCK: the transform runs `--gv-fx-shrink`, which has to fit inside
   `durations.leave` or the swap lands on a picture that is still sliding. The
   `--gv-fx-blur-delay` / `--gv-blur-in` pair that used to stage «уменьшение, ПОТОМ
   блюр» went with the Gaussian (see the VEIL block) — there is no second property to
   stage any more, and publishing clocks for nothing is how numbers start disagreeing
   with themselves.

   EVERY FUNCTION IS ALWAYS PRESENT in the transform (`translate3d`, `rotate`,
   `rotateY`, `scale`), even at zero, so two values interpolate function by
   function. A variant emitting only `translateX(34px)` against a rest of
   `translate(0, 0) scale(1)` would fall back to a matrix — and a mirrored
   `rotateY(180deg)` cannot be expressed as one.

   WHY A PER-TILE DELAY IS LEGAL HERE AND NOWHERE ELSE: what is delayed is a PAINT
   inside `.gv-media`, which is `inset: 0` in a card clipped by `overflow: hidden`
   and is not a member of the pack. No placement is on a delay, so no box can be at
   a different point of an interpolation than its neighbour, and the wall's gaps
   stay exactly `WALL_GAP` for the whole gesture. The pack itself is replaced in one
   frame in `morph`. */
.gv-wall[data-motion='deform'][data-phase='leave'] :deep(.gv-media) {
  transform: var(--gv-fx, translate3d(0, 0, 0) rotate(0deg) rotateY(0deg))
    scale(var(--gv-scale, 0.86));
  transition: transform var(--gv-fx-shrink, 200ms) var(--gv-ease-out, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 20ms));
}


/* The ghost: the photograph this card is LEAVING, opaque from the first flight
   frame. It is a child of `.gv-media`, so it scales with the picture it is a copy
   of, and it only starts to dissolve in `morph` — see that rule. */
.gv-wall[data-phase='leave'] :deep(.gv-ghost) {
  opacity: 1;
  transition: none;
}

/* ── THE DEFOCUS: A BAKED PICTURE, NOT A FILTER, AND THE WHOLE PLACE ────────
   `use-grid-transition` stamps `TransitionSlot.blurSrc` on every slot at the start
   of `leave` — `/api/thumbnail?path=…&blur=16`, a small AVIF the server bakes under
   its own cache key — and the tile renders it as `img.gv-defocus` over the card.
   Only `opacity` is animated here, which the compositor owns.

   IT COVERS THE CARD, NOT THE PHOTOGRAPH. `img.gv-defocus` is a sibling of the
   picture button, `inset: 0` on the `.gv-tile`, so what defocuses is the PLACE the
   photograph sits in: the photograph, the ring the contraction opens around it, and
   in `below` the caption band's area too. Until 2026-11-15 it was a child of
   `.gv-media` and therefore inherited `scale(var(--gv-scale))` — the defocused
   picture shrank to 75 % and the ring showed the card's sharp plate, which is the
   owner's complaint («не просто фото, а МЕСТО В РАМКЕ ПОД ФОТО») and a sharp edge
   around a blurred photograph in all three card styles.

   IT IS NOT A SECOND LAYER FOR THE FRAME, deliberately. Two copies of one picture at
   two scales — a contracted one over a full-size one — meet in a content step at the
   contracted edge: a picture inside a picture, which is the same defect one layer
   further out. One composition, so there is nothing to seam. The cost of that
   choice is that the contraction is legible during the ramp rather than at the
   peak: the sharp picture recedes INTO its own blur, and what is left is one
   defocused place. That is the gesture the owner described («фото уменьшается») and
   the reading he asked for.

   WHY THIS IS THE ONE ARRANGEMENT THAT CAN COME BACK. The Gaussian that used to
   live on `.gv-media` was a filter LAYER inside a box that animates, and this
   engine re-rasterises such a layer every frame — 30 of them cost the flight two
   thirds of its frames, and every cheaper variant of the same idea measured the
   same, because the price is the number of filtered SURFACES. A decoded bitmap is
   not a filtered surface, and the ramp itself was measured free: a FLAT plate with
   the identical ramp measured the flight exactly. Both tables are in this file's
   VEIL block and in `grid-transition-config.ts`'s `shrinkScale`.

   THE RAMP IS AN ANIMATION, NOT A TRANSITION, and that is not a style choice. The
   node is MOUNTED at the first frame of `leave`; a transition needs a before-change
   style, and a newly inserted element has none, so a `transition: opacity` here
   would snap to 1 instead of ramping. Keyframes run on a fresh node, so the
   defocus arrives over `--gv-shrink` exactly as `leave` runs.

   THE HOLDS AND THE RESOLVE: `morph` pins it at 1 with `animation: none` — the page
   changes UNDER an opaque defocus, which is the point of the beat — and `reveal`
   fades it to 0 over `--gv-reveal`, so the new sharp picture is what resolves out
   of the blur. `land()` clears `blurSrc`, so the node is gone before the wall is
   ever at rest with one.

   THE CHIPS STAY SHARP. `.gv-meta` is the same `z-index` and later in the DOM, so
   the tag strip paints above this layer: text is not part of the photograph. Its
   GROUND is, and the leg below is what lets the band's area read as the same
   defocused place.
*/
@keyframes gv-defocus-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.gv-wall[data-phase='leave'] :deep(.gv-defocus) {
  opacity: 1;
  animation: gv-defocus-in var(--gv-shrink, 150ms) var(--gv-ease-out, ease-out) both;
}

.gv-wall[data-phase='morph'] :deep(.gv-defocus) {
  opacity: 1;
  animation: none;
  transition: none;
}

.gv-wall[data-phase='reveal'] :deep(.gv-defocus) {
  opacity: 0;
  animation: none;
  transition: opacity var(--gv-reveal, 140ms) var(--gv-ease-reveal, ease-out);
}

/* ── AND ON A TRAVELLING CARD IT COVERS THE CAPTION TOO ─────────────────────
   The strip is `z-index: 1` and comes later in the DOM than the defocus layer, so it
   normally paints ABOVE it — by design, and it is the right call for a page change: the
   card holds still, and its tags are as readable mid-flight as at rest.

   A rebuild's cards do not hold still. They cross each other — a column-count change
   re-flows `index % columns`, so card 5 can fly from the left of row two to the right of
   row one, over cards that are still sharp — and thirty sharp caption rows moving across
   each other is not a soft reshuffle, it is noise: MEASURED on the live wall at 1440x900,
   four tag rows legible at once on four overlapping cards, mid-travel.

   So for the travel leg of a REBUILD only, the layer is lifted over the strip — and it
   stays lifted through `reveal`, which is what makes the tags come back GRADUALLY: the
   layer is fading to 0 across that phase, so the caption is uncovered under it instead of
   popping back at a frame boundary. The tags are never faded, hidden or unmounted; they
   are simply behind a layer that is on its way out. Nothing here touches the
   page change, and nothing here is a second stacking rule: `z-index: 2` is the badge's
   own level, one above the picture button. */
.gv-wall[data-kind='rebuild'][data-phase='morph'] :deep(.gv-defocus),
.gv-wall[data-kind='rebuild'][data-phase='reveal'] :deep(.gv-defocus) {
  z-index: 2;
}

/* ── `below`: THE CAPTION BAND'S AREA IS PART OF THE SAME PLACE ───────────────
   In `card` / `simple` the strip is an overlay on the photograph, so the defocus
   above already covers its ground. `below` is the one mode where the caption is a
   ROW under the picture with its own OPAQUE `--v2c-surface` plate, and an opaque row
   would punch a sharp rectangle out of a defocused card — the exact defect this pass
   exists to remove, one row further down.

   So for the length of the flight that plate drops to the TILE's own mix, 88 % of
   `--v2c-surface` over what is behind it (the defocused place). The percentage is
   not a taste: it is the number the tile's own plate already uses, and it is chosen
   for the same reason — 12 % of a WHITE region behind it lifts the effective
   luminance to ~0.13, which keeps white chip text at ~5.8:1 even over the brightest
   possible photograph. The chips themselves are untouched, and the strip stays above
   this layer (`z-index: 1`, later in the DOM), so the tags are as legible mid-flight
   as they are at rest.

   Specificity `(0,6,0)` — three classes and three attribute selectors — beats the
   tile's own `(0,4,0)` `below` plate without `!important` and without depending on
   which sheet the bundler emits first. */
.gv-wall[data-phase='leave'] :deep(.gv-tile[data-card-style='below'] .gv-meta),
.gv-wall[data-phase='morph'] :deep(.gv-tile[data-card-style='below'] .gv-meta),
.gv-wall[data-phase='reveal'] :deep(.gv-tile[data-card-style='below'] .gv-meta) {
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
}

/* ── …BUT NOT ON A CARD THE REBUILD LEFT ALONE ───────────────────────────────
   A card that kept its slot in the pack is pixel-identical through a rebuild, and the
   88 % plate above would be a visible darkening of its caption row for 430 ms — a
   change with no motion to explain it. So the plate goes back to the tile's own
   opaque value (`GalleryTile.vue`'s `below` rule, `--v2c-surface`), which is the
   number that rule declares rather than a second opinion about it.

   The reset below outweighs them on WEIGHT, not on order: it names `[data-kind]` and
   `[data-changed]` as well, and nothing here depends on which sheet the bundler emits
   first. */
.gv-wall[data-kind='rebuild'][data-phase='leave'] :deep(.gv-tile[data-changed='false'][data-card-style='below'] .gv-meta),
.gv-wall[data-kind='rebuild'][data-phase='morph'] :deep(.gv-tile[data-changed='false'][data-card-style='below'] .gv-meta),
.gv-wall[data-kind='rebuild'][data-phase='reveal'] :deep(.gv-tile[data-changed='false'][data-card-style='below'] .gv-meta) {
  background: var(--v2c-surface, #1a1c26);
}

/* ── MORPH: the swap ────────────────────────────────────────────────────────
   The page is replaced on this phase's FIRST frame — new rows, new placements, and
   every surviving slot's `--gv-x` / `--gv-y` / inline `width` / `height` written in
   the same patch. THE PACK IS NOT INTERPOLATED: the new boxes are simply the boxes,
   painted under a picture that is at full blur and contracted. What travels is each
   card's own rectangle, as a `translate` + `scale` paint (PAGE CHANGE only — a rebuild
   takes its box in this frame; see the `[data-kind='rebuild']` leg further down) —
   see THE BOX MORPH right below. The travel this replaced interpolated `width` /
   `height` per tile and did not hold in a browser: `transform` is interpolated on the
   compositor while
   `height` is a main-thread layout property, and at 90 tiles the two timelines part
   company when frames get expensive (measured in Firefox 158: 44 overlapping
   frame-samples, worst 102 px). No layout property is animated any more.

   The wall's own HEIGHT does glide (`--gv-morph`), because that one is not a member
   of the pack either: it moves the pager below the wall, and it must not jump under
   a wall that is still settling.

   The preconditions, all true in `core/layout` and `mergeSlots`:
     · both packs come from the SAME caption-height map (the settle measures the
       incoming page before it paints);
     · a LEAVING slot (a shorter page) keeps its old box and only fades — see the
       ghost-tile rule below;
     · a slot the page GREW into has no old box to travel from and simply appears
       at its own box.

   `animation` is REPLACED here, not just cleared: a page that grew mounts new tiles
   in this frame, and the box keyframes are what every tile plays instead of the
   entrance fade. */
/* ── THE BOX MORPH: the card is SEEN changing shape ─────────────────────────
   The owner, 2026-11-14, with a screenshot: «карточка не меняет свой размер без
   анимации… Я хочу, чтобы она не резко изменяла форму… с таким хвостом. Чтобы я
   видел, что карточка чуть меняется в форме.» Until now `morph` was a cut: the new
   pack was written in one frame and every card simply appeared at its new size.

   NOW A SURVIVING CARD TRAVELS, and the mechanism is a FLIP inversion:
   `core/transition/use-grid-transition.ts` gives each slot that exists on both pages
   the placement it is LEAVING (`fromPlacement`), the wall publishes it per tile as
   `--gv-from-pos` / `--gv-from-shape`, and the two animations below invert this
   tile's brand-new rectangle back to that old box — a `translate` to the old
   top-left and a `scale` to the old size — then fly both home. `transform-origin: 0 0`
   is what makes the composition exact: the scale grows to the right and DOWN from
   the corner the translate put it at, which is the old rectangle, whatever the new
   one is.

   ── ONE CLOCK, TWO CURVES, AND THAT IS THE TAIL ─────────────────────────────
   The position and the size run the SAME duration (`--gv-morph`) — that is not a
   shortcut, it is the invariant: with one shared `t` the gap between two stacked
   cards interpolates between two non-negative numbers and can never fall below
   `WALL_GAP`. Measured on a 30-tile pack at 1440x900, swept every 4 ms: on one clock
   the flight has NO overlapping pair at all, while ANY temporal split between the
   legs (a lead for the position, or the size on a conventional ease-out-back) closes
   50–69 px of a card against its neighbour — visible.

   What differs is the CURVE. The size runs `--gv-ease-shape`, the position curve with
   its second control point lifted past 1: the rectangle overshoots its final size by
   ~3 % and settles back, so the far edge of the card keeps moving for ~40 ms after
   its corner has arrived — «с таким хвостом». The overlap it can close is **0 px**,
   re-measured 2026-11-15 over a whole live page change (1440x900, `below`, 30
   tiles): no same-column pair ever overlapped, in any frame. That is the same sweep
   that found the inversion was 58 px off at the swap because it scaled the MEDIA
   box onto a tile that also carries the caption band — see `occupiedShapeFrom`.

   WHAT IS *NOT* ANIMATED, still: `width`, `height`, `left`, `top` — any layout
   property. The new pack is written in ONE patch by the packer, and a slow frame is
   a late frame, never a card in the wrong place. That is the difference between
   this and the travel that was retired by measurement (Firefox 158: `transform` on
   the compositor, `height` on the main thread, 44 overlapping frame-samples, worst
   102 px).

   A TILE WITH NOTHING TO FLY FROM gets no `--gv-from-*`, so both `from` keyframes
   fall back to the values in `to`: a slot the page GREW into appears where it is, and
   a LEAVING slot keeps its own box and only fades. Neither grows a branch here —
   the absence of the custom property IS the branch.

   A REBUILD USES BOTH KEYFRAMES, ON A DIFFERENT CLOCK. `mergeRebuildSlots` writes
   `fromPlacement` for every card that has an old box, so a repack travels exactly the
   way a page change does — but only AFTER its own defocus has reached 1.0 (`leave` is
   the ramp, `morph` is the travel, and the config owns both numbers). The inversion was
   retired once because the trace had a card moving at 37 % defocus; serialising the
   beats is what makes it legal again, and the travel is the thing the owner could not
   see in the single-frame swap («Изменения карточки НЕ происходит»).

   THE WAVE DELAYS NOTHING HERE: `--gv-i` / `--gv-step` are read by the ghost's
   dissolve and the picture's resolve only. A box landing `n × 5 ms` after its
   neighbour would be the per-tile geometry delay the config forbids.
 */
@keyframes gv-box-travel {
  from {
    translate: var(--gv-from-pos, var(--gv-x) var(--gv-y));
  }
  to {
    translate: var(--gv-x) var(--gv-y);
  }
}

@keyframes gv-box-shape {
  from {
    scale: var(--gv-from-shape, 1 1);
  }
  to {
    scale: 1 1;
  }
}

/* ── NO CARD IS EXEMPT FROM THE TRAVEL, AND THAT IS THE FINAL WORD ──────────
   Three attempts are recorded here because each was built, measured and rejected, and the
   next reader deserves the sequence rather than the conclusion alone.

   1. EVERYTHING TRAVELS (round five). Correct, and the owner still saw chess pieces,
      because a card whose cell changes ROW crosses the whole wall while it flies.
   2. THE CROSSERS DISSOLVE (round six). They faded out across `leave` and back in across
      `morph`. Measured at 1440x900 with a screenshot he then looked at: HALF THE WALL WAS
      A HOLE — fourteen tiles at opacity 0 on their own dark plates for ~260 ms. A blur
      hides position; it cannot hide absence.
   3. THE CROSSERS SNAP (round seven). They kept their medium and their box landed in the
      swap frame. Measured correct, and he rejected the RESULT in one sentence: «Шахматы
      остались буквально: я жму — у меня картинки ПЕРЕСТАВЛЯЮТСЯ… Просто все карточки как
      шахматы передвигаются, но при этом есть анимация блюра на фото». An instant
      permutation is the thing he cannot stand; a move is fine if it is blurred.

   So the predicate, the field and the exception are all DELETED, and there is no rule
   here at all: `use-grid-transition` writes `fromPlacement` for every slot the pack still
   has, `--gv-from-pos` / `--gv-from-shape` reach every moving tile, and the two keyframes
   below fly it home. What makes that legal is the ORDER, which is the one thing that
   never changed: `leave` ramps the defocus to 1.0 with nothing moving, `morph` moves
   every box at full blur, `reveal` clears it. A crossing card is a soft rectangle
   travelling, not a photograph being shuffled.

   WHAT MUST NOT COME BACK: an opacity leg on a travelling tile (that was the hole), and
   any per-card exception to the travel (those were the permutations). */

/* ── THE ARRIVAL: A CARD THE REFLOW BROUGHT INTO THE FRAME ──────────────────
   A rebuild that widens the wall gives the pack more columns, so cards that were
   below the fold are pushed up into the viewport. They must not pop, and they must
   not fly in from the box they used to occupy off screen — that box can be two
   screens away, and a translation across the whole wall would sweep the card over its
   neighbours.

   So the composable hands such a slot `enteredFrom`: its own top-left, pushed
   `config.rebuild.enter` px past the NEAREST wall edge (`enterEdgeFor`). The card
   slides from there into its placed box — the same `gv-box-travel` every travelling
   card uses, on the same clock — and fades in on the way, which is what reads as
   "coming from outside" rather than as a card growing out of the gap it left.

   `--gv-from-shape` is deliberately NOT written for these: an arrival is the size it
   arrives at, so `gv-box-shape`'s fallback (`1 1`) is the whole of that leg, and this
   rule declares `gv-box-travel` + the fade only. A card that is merely travelling
   keeps the two-animation rule below and pays nothing for this one.

   THE OPACITY RAMP IS THE ONLY NEW PROPERTY, and it is compositor work on a layer
   that is already moving. There is no `filter` anywhere in it.

   IT ARRIVES UNDER THE DEFOCUS TOO (owner, third revision: «те которые выезжают — тоже
   под блюром»). `mergeRebuildSlots` therefore stamps `blurSrc` on an arrival as well,
   and `defocusSrcFor` mounts the layer even though the card was not in the pre-flight
   visibility snapshot — it is arriving INTO the frame, which is the one case where a
   tile outside that snapshot is worth a layer. The bitmap is cold (the card was off
   screen, so the idle warm queue never fetched it); if the decode misses the ramp the
   card slides in sharp, which is exactly what shipped before this pass. */
@keyframes gv-enter-fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

/* ── THE REBUILD NOW TRAVELS, AND THIS IS WHERE THE OLD "NO TRAVEL" LEG STOOD ──
   Owner, second revision: «Всё ещё есть эффект, как будто карточки на игральной доске
   передвигаются — мне он не нужен.» That leg stated the rest state for the whole phase —
   `animation: none`, `translate: var(--gv-x)` — so a repack put every card in its new box
   in ONE FRAME.

   Owner, third revision, after watching that build: «Изменения карточки (сдвиг рамки у
   фото) НЕ происходит. Блюр есть, и под блюром анимка есть… грид 5 столбцов отъезжает
   влево, и ещё один ОДНОВРЕМЕННО столбец подъезжает». A correct single-frame swap is an
   INVISIBLE one, so the leg is deleted rather than re-tuned and the generic
   `[data-phase='morph']` rule below — the page change's FLIP — now applies to a rebuild
   as well.

   THE REASON THE OLD LEG EXISTED IS ANSWERED, NOT IGNORED. What made the inversion read
   as chess pieces was the two conditions together: a pack that REASSIGNED CELLS, and a
   card moving where a reader could see it sharply. Both are answered, and neither by
   ordering. The cell reassignment is gone from a sidebar toggle altogether — the pack is
   built at the wall's current track count, so every card's new box is its own cell grown
   (`use-grid-layout`) — and what is left is a monotone grow in place, which is the change
   the reader is supposed to watch. A pack that DOES permute (a density or mode pick) still
   opens with `leave` and closes with `reveal`, so its crossing cards travel inside a
   defocus that is already at 1.0. The two `[data-kind='rebuild']` resets that remain
   (above) keep a card that did not change cell SHARP and uncontracted while it travels,
   which is the part of the old rule that was right.

   The arrival rule follows immediately, at equal weight, so an arrival still wins on
   source order: it slides in from the wall's edge and fades, under the same defocus.
   */
.gv-wall[data-phase='morph'] :deep(.gv-tile[data-enter='true']) {
  animation:
    gv-box-travel var(--gv-morph, 150ms) var(--gv-ease-morph, ease-in-out) both,
    gv-enter-fade var(--gv-morph, 150ms) var(--gv-ease-morph, ease-in-out) both;
}

.gv-wall[data-phase='morph'] :deep(.gv-tile) {
  /* The placement moves from `transform` to `translate` for this phase, so the two
     independent variants can run on their own curves. The composition is identical
     (`translate` then `scale`, origin top-left), and the phase rule outranks both
     the tile's resting transform and its `:hover` scale — the wall is `inert` in
     flight, but geometry is not a thing to leave to `inert`. */
  transform: none;
  transform-origin: 0 0;
  translate: var(--gv-x) var(--gv-y);
  scale: 1 1;
  transition: none;
  animation:
    gv-box-travel var(--gv-morph, 200ms) var(--gv-ease-morph, ease-in-out) both,
    gv-box-shape var(--gv-morph, 200ms) var(--gv-ease-shape, ease-out) both;
}

/* Frozen, not reset: these are `leave`'s end values, so entering `morph` with
   `transition: none` means the swap frame cannot interpolate anything on the
   picture. A long frame here is a late frame, not a visible move. */
.gv-wall[data-motion='veil'][data-phase='morph'] :deep(.gv-media) {
  transform: scale(var(--gv-scale, 0.75));
  transition: none;
}

/* ── DEFORM: THE SLIDE-THROUGH FRAME ────────────────────────────────────────
   The picture jumps from its `out` vector to its `back` vector — the opposite side
   — with `transition: none`. This is the frame where the page changes, so this is
   where the arrival is staged; the jump itself is INVISIBLE for two independent
   reasons: the ghost above it is still opaque, and BOTH layers are children of this
   same `.gv-media`, so they jump together and nothing moves relative to anything
   else. Blur 16px covers the residual.

   `--gv-fx-in` is the same variant with the opposite sign (`deformVectorFor`), which
   is what makes the change read as a slide THROUGH rather than as a bounce: the
   departing picture left to the right, the arriving one is already waiting on the
   left. */
.gv-wall[data-motion='deform'][data-phase='morph'] :deep(.gv-media) {
  transform: var(--gv-fx-in, translate3d(0, 0, 0) rotate(0deg) rotateY(0deg))
    scale(var(--gv-scale, 0.86));
  transition: none;
}

/* The beautiful fade: the outgoing photograph dissolves 1 → 0 across `morph`, over
   the arriving one, under a blur that is already at full strength. One soft picture
   becoming another soft picture — never a cut, and never a fade from a photograph
   into itself (which is what pass 2's incoming-sourced ghost did).
   `crossfade` is fixed at the full phase length; there is no fraction knob.

   ── THE VISIBLE REPLACEMENT IS THE WAVE ─────────────────────────────────────
   This is where "each photo changes under the blur" happens, so this is the one
   place the per-tile delay belongs on the swap: a tile ranked n among the tiles on
   screen starts its dissolve `n × 5ms` late, and the replacement travels across the
   screen from the first visible photo to the last — ~45ms over ten photos. Only
   `opacity` is delayed. Geometry is not, and never may be: every card starts its box
   morph on the swap frame (see THE BOX MORPH above), so a wave here would be the
   per-tile geometry delay the config forbids. The JS extends the `morph` wait by the
   same span (`GridTransitionOptions.waveMs`), so the phase cannot flip under the
   last tile. */
.gv-wall[data-phase='morph'] :deep(.gv-ghost) {
  opacity: 0;
  transition: opacity var(--gv-morph, 320ms) var(--gv-ease-morph, ease-in-out)
    calc(var(--gv-i, 0) * var(--gv-step, 5ms));
}

/* ── REVEAL: the picture returns and the blur resolves ──────────────────────
   The travel is finished, so the card's own geometry is final and gets
   `transition: none` — nothing may move a box after `morph`'s curve has landed.
   The photograph expands back to its own box and sharpens to `--gv-reveal-blur`
   (`0` = resolved) on the reveal curve, which is the one curve in this flight that
   is not symmetric with `leave`: it eases OUT hard so the picture arrives early and
   the last third of the phase is a settle rather than a snap. The ghost is already
   at 0 and stays there (its own rule below) — what grows back is the NEW
   photograph.

   THE RESOLVE IS THE SECOND HALF OF THE WAVE, and the only other delay in the
   flight: the same visible rank, the same `5ms` step, the same order as the
   dissolve. One rule per half, and `--gv-i` touches nothing else. The JS extends
   the `reveal` wait by the span too, or the phase would flip to `idle` with the
   last tiles still sharpening. */
.gv-wall[data-phase='reveal'] :deep(.gv-tile) {
  /* Same property as the resting rule and the same reason as `leave` above: a
     `transform: translate3d(--gv-x, --gv-y)` here COMPOSES with the tile's own
     `translate`, doubling the offset for the whole phase (measured 456px of pitch
     against a packed 228 at 1440x900, snapped back on the `land()` frame). */
  transform: none;
  translate: var(--gv-x) var(--gv-y);
  scale: 1 1;
  transition: none;
  animation: none;
}

.gv-wall[data-motion='veil'][data-phase='reveal'] :deep(.gv-media) {
  transform: scale(1);
  transition: transform var(--gv-reveal, 320ms) var(--gv-ease-reveal, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 5ms));
}

/* ── A REBUILD DOES NOT TOUCH THE CARD IT LEFT ALONE ────────────────────────
   The three `[data-phase]` legs above and the two `[data-motion]` sets are written for
   a PAGE CHANGE, where every photograph is replaced and every card may therefore be
   contracted. On a rebuild the wall writes `data-changed="true"` only on the cards that
   lost their slot in the pack, and the rest — the row-major top row, which keeps its
   column and its `y = 0` — must be PIXEL-IDENTICAL through the whole gesture, not
   merely un-blurred: the owner's «Первые четыре-пять фотографий блюрить не надо — они
   не перестраиваются и остаются на месте».

   So this leg states the rest state for the cards that were not rebuilt, in all three
   phases: no contraction, no ramp. It is written LAST and with `[data-kind]` +
   `[data-changed]` in the selector, so it outranks both gestures' phase rules on
   weight without depending on source order — the bug class this file has shipped once
   already (the reduced-motion veil gate that lost to a more specific phase rule). */
.gv-wall[data-kind='rebuild'][data-phase='leave'] :deep(.gv-tile[data-changed='false'] .gv-media),
.gv-wall[data-kind='rebuild'][data-phase='morph'] :deep(.gv-tile[data-changed='false'] .gv-media),
.gv-wall[data-kind='rebuild'][data-phase='reveal'] :deep(.gv-tile[data-changed='false'] .gv-media) {
  transform: none;
  transition: none;
}

/* ── DEFORM: THE PICTURE SLIDES HOME ────────────────────────────────────────
   From `--gv-fx-in` (where `morph` left it) to rest, sharpening to
   `--gv-reveal-blur` and brightening, on the SAME wave as the departure — same
   rank, same `--gv-step` — so the wall arrives in the order it left.

   `scale(1)` at the end of every function list, matching `GalleryTile.vue`'s own
   resting `translate(0, 0) scale(1)` as closely as the four-function form allows:
   interpolating into a two-function value would fall back to a matrix and the flip
   could not land. */
.gv-wall[data-motion='deform'][data-phase='reveal'] :deep(.gv-media) {
  transform: translate3d(0, 0, 0) rotate(0deg) rotateY(0deg) scale(1);
  transition: transform var(--gv-reveal, 320ms) var(--gv-ease-reveal, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 20ms));
}

/* Unmounted by `land()` at the end of this phase. Stated rather than left to the
   base rule, because the `morph` selector stops matching the moment the phase flips:
   without this line the ghost would snap back to `opacity: 1` and the outgoing
   photograph would flash back over the new one for the rest of the reveal. */
.gv-wall[data-phase='reveal'] :deep(.gv-ghost) {
  opacity: 0;
  transition: none;
}

/*
  ── THE SFW REVEAL PLATE, AND WHY IT IS POSITIONED FROM THE PACKER ──────────
  The cell repeats the tile's own box contract: `--gv-x` / `--gv-y` plus an
  inline width/height, with the transform declared HERE rather than inline, for
  the same reason `GalleryTile.vue`'s header gives (an inline transform outranks
  every stylesheet rule and makes any future hover a silent no-op).

  `pointer-events: none` on the cell and `auto` on the button is the interaction,
  not a tidiness pass: the photograph under it must keep receiving clicks, so the
  tile still opens the viewer, and only the stamp takes the pointer for the
  in-place reveal. `z-index: 1` puts the stamp above its own tile, which paints
  in DOM order just before it.

  `transition: transform` is the SMALLEST amount of motion that reads as a
  control — 120ms, the tile's own hover duration — and it is gated in the single
  reduced-motion block below (this file has exactly one, and the gate count is
  asserted).
*/
.gv-sfw-cell {
  position: absolute;
  left: 0;
  top: 0;
  transform: translate3d(var(--gv-x), var(--gv-y), 0);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 1;
}

.gv-sfw-reveal {
  display: inline-flex;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  pointer-events: auto;
  transition: transform 120ms var(--ease-out, ease-out);
}

.gv-sfw-reveal:hover {
  transform: translateY(-1px);
}

.gv-sfw-reveal:active {
  transform: translateY(0) scale(0.98);
}

.gv-sfw-reveal:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 3px;
}

/*
  ── THE MASK'S BLUR ARRIVES AND LEAVES ──────────────────────────────────────
  The SFW blur is declared in `GalleryTile.vue` (`.gv-tile[data-sfw-mask='true']
  .gv-img` and friends); its TRANSITION lives here, for two reasons that are both
  about this file already owning the property:

    · every other `filter` transition on these layers is a rule in THIS sheet —
      `leave`'s defocus and `reveal`'s resolve on `.gv-media` — so the mask's
      ramp sits beside them instead of inventing a third place to look;
    · `GalleryTile.vue`'s motion and gate counts are pinned EXACTLY by three
      suites (`GalleryTileCaption{,BlurSurface,Legibility}`), including
      `motions(TILE_CSS) === 4`. A rule added there would fail them for a
      reason that has nothing to do with what they guard.

  THE BASE SELECTOR IS THE POINT: no `[data-sfw-mask]` in it. A transition
  declared only on the masked state would animate the blur IN and then snap it
  OUT when the mask lifts, because CSS reads the transition from the
  after-change style. Declared on the layer itself, it runs both ways.

  `.gv-original` is deliberately absent — it already declares its own
  `transition: opacity …`, extended in place with the same `filter` leg.

  `.gv-chip` is absent too, and that is the owner's 2026-11-06 decision rather
  than an omission: the gallery's tag chips are no longer masked at all
  («хештеги можно показывать в gallery»), so there is no chip blur here to ramp
  or to gate. The layers left are exactly the ones `GalleryTile.vue`'s mask rule
  names.
*/
.gv-wall :deep(.gv-img),
.gv-wall :deep(.gv-ghost),
.gv-wall :deep(.gv-video) {
  transition: filter 180ms var(--ease-out, ease-out);
}

/* ── THE ENTRANCE IS A ONE-SHOT ───────────────────────────────────────────
   `animation: none` above covers the flight and CANNOT cover the landing: those
   selectors stop matching the moment `phase` returns to `idle`, so the tile's
   declared `animation` is re-added and CSS replays it — measured in Firefox at
   1440x900, all 90 tiles reported `gv-page-fade-in-…` on that frame and the wall
   reflowed for ~460ms after the page change had finished. The wall remembers, once,
   that it has flown; this class never comes off. Keep the phase rules: they stop a
   genuinely NEW card animating INTO a flight. */
.gv-wall--flown :deep(.gv-tile) {
  animation: none;
}

/* ── A PAGE THAT GOT SHORTER ──────────────────────────────────────────────
   The slot keeps its node, its OLD box and its old photograph, and leaves only by
   dissolving: at the swap it is still opaque, and from then on its opacity only
   decreases until `land()` unmounts it. One card fading out over the pack that is
   sliding underneath it is not two overlapping cards — and because it holds its old
   `--gv-x`/`--gv-y`, it is one of the preconditions of the MORPH proof above: it
   never joins the travel.

   The `.gv-tile.gv-tile--ghost` form (two classes) is what outranks the phase rules
   above regardless of source order, and the transition list here is `opacity` and
   ONLY `opacity` — replacing, not extending, the geometry transitions, so a leaving
   slot cannot be dragged through the travel its neighbours are running even if a
   placement were ever written to it. */
.gv-tile--ghost {
  pointer-events: none;
}

.gv-wall[data-phase='morph'] :deep(.gv-tile.gv-tile--ghost) {
  opacity: 0;
  transition: opacity var(--gv-morph, 320ms) var(--gv-ease-morph, ease-in-out);
}

.gv-wall[data-phase='reveal'] :deep(.gv-tile.gv-tile--ghost) {
  opacity: 0;
  transition: none;
}

/* ── THE CAPTION WASH IS NOT PAINTED DURING A FLIGHT ───────────────────────
   `.gv-media::before` is the tag strip's blurred copy of the photograph
   (`GalleryTile.vue`, `card` / `simple` only). During a flight it is exactly the
   thing the ring must not show: it is a copy of the same picture, dimmed and
   desaturated, and the freed ring would read as "the photograph's own background"
   instead of the card's plate. It is a pseudo of `.gv-media`, so it scales with the
   picture and could never leak into the ring on its own — but under the Gaussian
   that used to sit on the parent it became a visible soft smear at the picture's
   edge, which is the defect the owner circled. Hidden in ALL THREE phases,
   `transition: none` in all three: it must never ramp.

   THE SELECTOR WINS ON SPECIFICITY, NOT ON SOURCE ORDER. The wash's own rule is
   `.gv-tile[data-card-style='card'] .gv-media[data-v-…]::before` — that is
   `(0,4,1)`, and it is declared in the CHILD component's sheet. A leg written as a
   bare `.gv-wall[data-phase='leave'] :deep(.gv-media::before)` is `(0,4,1)` as well
   (`.gv-wall` + `[data-phase]` + the wall's scope attribute + `.gv-media`, plus the
   pseudo), so it would win or lose on which sheet the bundler happens to emit
   first — the bug class pass 1 shipped when the reduced-motion veil gate lost to the
   phase rules. Naming the tile and the card-style attribute as well makes this
   `(0,6,1)`: three classes and three attribute selectors, and no ordering can beat
   it. The attribute is the PRESENCE form on purpose — `below` generates no wash at
   all, so naming the two shipping modes separately would be two selectors that can
   never match.

   `visibility: hidden` AND NOT A LONE `opacity: 0`: the wash carries the same
   `filter: blur(16px) brightness(.5) saturate(.5)` as `.gv-backdrop` (`GalleryTile.vue`),
   which makes it a THIRD filter layer per card, and a transparent layer is still
   rastered every frame inside a box that is animating. Same fix, same measurement as
   the backdrop's rule below. Verify in the Styles pane: during a flight, the computed
   visibility of `.gv-media::before` must be `hidden`. */
.gv-wall[data-phase='leave'] :deep(.gv-tile[data-card-style] .gv-media::before),
.gv-wall[data-phase='morph'] :deep(.gv-tile[data-card-style] .gv-media::before),
.gv-wall[data-phase='reveal'] :deep(.gv-tile[data-card-style] .gv-media::before) {
  opacity: 0;
  visibility: hidden;
  transition: none;
}

/* ── THE BACKDROP IS NOT PAINTED DURING A FLIGHT ───────────────────────────
   `.gv-backdrop` is FULLY OCCLUDED in every mode: `.gv-media` is `inset: 0` over it
   and the `<img>` inside it is opaque. That is measured, and it is why
   `GalleryTileCaptionBlurSurface`'s header exists at all — the whole mask-image
   repair exists BECAUSE the blur was fully occluded. It is a decode-window ground,
   and during a flight the PICTURE is its own ground.

   `visibility: hidden` AND NOT `opacity: 0` — THIS IS THE SECOND-HALF FIX, MEASURED.
   An `opacity: 0` element is still rastered, and this element is 30 more
   `filter: blur(16px) brightness(.5) saturate(.5)` layers inside boxes that are
   animating: keeping it merely transparent cost the flight **19 frames per 1.2 s**
   where hiding it costs nothing, and it was the single largest item in the bill
   (`opacity: 0` → 19 frames, `visibility: hidden` → 49 with the media box's own
   Gaussian still in place, 63 once both were gone). A hidden subtree has no display
   items at all, which is the only state this engine does not repaint.

   The price is one re-raster at the landing frame, when the 30 grounds come back at
   rest. That frame is after `reveal`, with nothing else moving, and it is paid by
   `phase: idle` — the flight itself is never charged for it.

   The only card that can notice is one whose `<img>` never paints at all (a
   `/api/thumbnail` that answers with nothing for a row that HAS a preview URL): it
   shows its plate for the ~1s instead of a blurred copy of the picture that is
   equally missing. A row with no preview never mounted a backdrop
   (`TileBackdrop.vue`, `v-if="source"`), so there is nothing to hide there.

   SPECIFICITY IS THE WHOLE POINT OF THE THREE LEGS. `TileBackdrop.vue`'s own
   `.gv-backdrop` rule is `(0,1,0)` plus its scope attribute = `(0,2,0)`; each leg
   here is `(0,4,0)` — two classes and two attribute selectors, the wall's scope
   attribute included — and wins without `!important`. Written as a bare
   `.gv-backdrop` — or inside a `:deep()` that lands on the wrong compound — it would
   lose to the child component's declaration, which is exactly the bug class pass 1
   shipped when the reduced-motion veil gate lost to the phase rules. Verify in the
   Styles pane: during a flight, `.gv-backdrop`'s COMPUTED visibility must be `hidden`.

   `TileBackdrop.vue` is NOT touched: `inset: -30px`, the filter and the opacity all
   stay, and `GalleryTileBelowCaptionSurface` keeps reading them from that file. */
.gv-wall[data-phase='leave'] :deep(.gv-backdrop),
.gv-wall[data-phase='morph'] :deep(.gv-backdrop),
.gv-wall[data-phase='reveal'] :deep(.gv-backdrop) {
  opacity: 0;
  visibility: hidden;
  transition: none;
}

/* ── AND IT COMES BACK ONE CARD PER PAINTED FRAME, NOT THIRTY AT ONCE ────────
   The hiding above is right and stays (a filter layer inside a box that animates is
   re-rastered every frame — measured, and hiding it is worth ~40 frames per flight).
   What was WRONG is the RETURN: the phase rule stops matching on the landing frame,
   so all thirty grounds came back through one frame, each one a fresh
   `blur(16px) brightness(.5) saturate(.5)` raster at a card size that had just
   changed. Measured on the live wall (Firefox, 1440x900, bare rAF heartbeat, four
   gestures): 183 / 167 / 133 / 116 ms, every one of them 100–500 ms AFTER the wall
   had visibly stopped; at 2560x1080, 350 / 300 ms. The gesture was not jerky — its
   LANDING was.

   The stagger is the fix, and it is arithmetic rather than taste: one ground per
   painted frame, `--gv-ground-step` apart (48 ms ⇒ ~1.4 s for thirty cards), which
   measured worst 84 ms against 400 ms for all-at-once. NOTHING OF IT IS SEEN: the
   ground is fully occluded (`.gv-media` is `inset: 0` over it with an opaque `<img>`
   inside), so only the bill moves. A card whose thumbnail never paints is the one
   exception, and it shows its plate for the length of its own delay — the same
   fallback the flight already gives it for ~600 ms.

   `visibility` is the property, and it is DISCRETE: duration `0s` with a delay means
   the value flips when the delay expires, so each card's raster lands in its own
   frame. `--gv-n` is the tile's index in the pack (`tileStyle`), not `--gv-i`: the
   wave's rank is a fact about what was on screen, and this is a fact about how many
   rasters there are.

   THE FIRST MOUNT IS NOT STAGGERED — `.gv-wall--flown` is set by the first flight and
   never cleared, so a wall that has never flown brings its grounds back as they mount,
   which is the decode window they exist for. Under `prefers-reduced-motion` the flag
   is never set (no flight, so `busy` never rises), and the gate at the bottom of this
   sheet zeroes the delay anyway. */
.gv-wall--flown[data-phase='idle'] :deep(.gv-backdrop) {
  transition: visibility 0s linear calc(var(--gv-n, 0) * var(--gv-ground-step, 48ms));
}

/* ── THE CARD'S ROUNDED CLIP IS DROPPED WHILE IT SCALES, AND THAT IS A FRAME ──
   A card being scaled by the box morph is compositor work ONLY while its clip is a
   rectangle. `border-radius` turns that clip into a rounded path, which Firefox
   cannot hand to the compositor: it re-rasters the card's whole subtree — the
   photograph, the chips, the caption — at every step of the scale. Measured on the
   live wall at 2560x1080, four gestures each, everything else equal: the morph
   delivered **41 frames** of its 420 ms window with the radius in place and **80**
   without it, worst frame 100 ms → 50 ms. At 1440x900 it is the difference between
   4 and 1 frames over 50 ms. (The outline is a smaller second helping of the same
   thing: 41 → 56 on its own.)

   WHAT IT COSTS THE READER IS 8 PX OF CORNER for the 260 ms the cards are growing.
   The photograph's own corners come from this same clip, so they are square too —
   and the alternative was measured: putting the radius back on `.gv-media` instead
   keeps the corners and gives back a third of the win (73 frames against 80). The
   design's radius is unchanged everywhere the reader is still: this rule exists only
   under `[data-kind='rebuild'][data-phase='morph']`, i.e. while the wall's own boxes
   are in flight, and it is scoped to the REBUILD so a page change keeps the
   behaviour it was measured with.

   It is not a `will-change` hint and it is not `contain: paint`: both were measured
   on this wall and neither moved a frame (80 vs 77, and 42 vs 41). The rounded clip
   is the cost. */
.gv-wall[data-kind='rebuild'][data-phase='morph'] :deep(.gv-tile) {
  border-radius: 0;
}

/*
  ONE gate for the whole flight, and it is an INSTANT SWAP rather than a quieter
  version of the gesture. `use-grid-transition.ts` never enters a phase in this mode
  at all — the page, the pack and the settled captions are written in one frame — so
  the rules below are the guard for the other reader: the one who turns the system
  setting ON while a flight is already in the air, or whose `matchMedia` answer and
  this media query disagree for a frame. Every one of them kills the motion rather
  than shortening it.

  THE VISIBLE WAVE GOES WITH IT, STRUCTURALLY: each leg REPLACES the phase's
  transition list, so no `calc(var(--gv-i) * var(--gv-step))` delay can survive into
  this mode. Nothing fades: a fade is motion too, and a reader who asked for none
  should see the next page, not a dissolve into it.

  NO GATE HIDES CONTENT: the picture is never `display: none`, `visibility: hidden`
  or `opacity: 0` at rest, and the tile always keeps its placement.

  THE `transform: none` / `filter: none` LINES ARE NOT REDUNDANT. They reset the
  `translate3d` / `rotate` / `rotateY` of the deform and the `scale`/`blur` of the
  veil; a gate that only wrote `transition: none` would pop the picture to its
  contracted, blurred, slid-aside state with no transition at all — a visible jump,
  in the very mode that exists to have none — and then pop it back.

  SPECIFICITY: each leg names `[data-motion]` (the PRESENCE form, so it covers both
  gestures) as well as its phase. That is `(0,5,0)`, which ties the deform's and the
  veil's own `(0,5,0)` phase rules — and this block comes LAST in the sheet, so it
  wins. Without that attribute the gate would be `(0,4,0)` and would LOSE to both,
  which is the bug class this file has shipped once already.
*/
@media (prefers-reduced-motion: reduce) {
  .gv-wall[data-phase='morph'],
  .gv-wall[data-phase='reveal'] {
    transition: none;
  }

  .gv-wall[data-motion][data-phase='leave'] :deep(.gv-media),
  .gv-wall[data-motion][data-phase='morph'] :deep(.gv-media) {
    transform: none;
    transition: none;
  }

  .gv-wall[data-motion][data-phase='reveal'] :deep(.gv-media) {
    transform: none;
    transition: none;
  }

  /* A ghost exists to be dissolved under a blur this reader never gets, so it is
     simply not painted. Its own rule, not a property of the media box: it is a
     child, and `opacity: 0` on the parent would hide the arriving picture too. */
  .gv-wall[data-motion][data-phase='leave'] :deep(.gv-ghost),
  .gv-wall[data-motion][data-phase='morph'] :deep(.gv-ghost),
  .gv-wall[data-motion][data-phase='reveal'] :deep(.gv-ghost) {
    opacity: 0;
    transition: none;
  }

  /* The baked defocus. This path never even mounts the node — `fly()` returns
     before `TransitionSlot.blurSrc` is stamped, and the layer's `v-if` is that
     field — so this leg is for the reader who turns the system setting ON while a
     flight is already in the air. A defocus fading out is motion too; here it is
     simply not painted, and the swap is the instant swap it already is. */
  .gv-wall[data-motion][data-phase='leave'] :deep(.gv-defocus),
  .gv-wall[data-motion][data-phase='morph'] :deep(.gv-defocus),
  .gv-wall[data-motion][data-phase='reveal'] :deep(.gv-defocus) {
    opacity: 0;
    animation: none;
    transition: none;
  }

  /*
    SPECIFICITY AND SOURCE ORDER ARE BOTH LOAD-BEARING HERE. A bare
    `.gv-wall :deep(.gv-tile)` is `(0,3,0)` and the phase rules it must beat are
    `(0,4,0)` — so it LOSES no matter where it sits in the sheet: the card would
    move in a mode that is supposed to have no motion. The selector therefore names
    every phase it has to override, plus `[data-motion]`.

    THE `transform` LINE IS ALSO NOT TIDYING: it is what holds every card at the
    placement it was given, so the wall is never seen out of pack.

    `translate` / `scale` / `transform-origin` ARE THE BOX MORPH'S THREE PROPERTIES
    and they have to be reset HERE, not left to `animation: none`. The morph moves
    the placement out of `transform` and into the two independent properties, so a
    gate that only wrote `transform` would leave every card sitting at the inversion
    the keyframes start from — the old box, held forever, with no motion to explain
    it. `animation: none` kills the flight; these three lines are what put the card
    back in its new box in the same frame.
  */
  .gv-wall[data-motion][data-phase='leave'] :deep(.gv-tile),
  .gv-wall[data-motion][data-phase='morph'] :deep(.gv-tile),
  .gv-wall[data-motion][data-phase='reveal'] :deep(.gv-tile) {
    /* The placement stays on `translate` — the same property the resting rule and
       `morph` use — so this block changes nothing about where a card is. Writing
       `transform: translate3d(...)` here (as it did) moved the placement into the
       OTHER property, which multiplied the hover's `scale` by the card's own
       coordinates once the phase returned to `idle`. */
    transform: none;
    transform-origin: 50% 50%;
    translate: var(--gv-x) var(--gv-y);
    scale: none;
    animation: none;
    transition: none;
  }

  /* The leaving slot is `(0,6,0)` in the phase rules above (`gv-tile` twice) and
     would otherwise keep the `morph` fade in. In this mode it stays opaque until the
     page has changed and then leaves with everything else, in one frame. */
  .gv-wall[data-motion][data-phase='leave'] :deep(.gv-tile.gv-tile--ghost),
  .gv-wall[data-motion][data-phase='morph'] :deep(.gv-tile.gv-tile--ghost) {
    opacity: 1;
    transition: none;
  }

  .gv-wall[data-motion][data-phase='reveal'] :deep(.gv-tile.gv-tile--ghost) {
    opacity: 0;
    transition: none;
  }

  /* The reveal plate. Its 1px hover lift and its 120ms ramp are the only motion
     it declares; here the control still answers, it just does not move. */
  .gv-sfw-reveal {
    transform: none;
    transition: none;
  }

  /* The blurred ground's staggered return. This mode never flies — `use-grid-transition`
     writes the pack in one frame and never enters a phase — so `--flown` is never set
     and the stagger cannot apply. Kept as the guard for the reader whose system
     setting arrives mid-session, and for any future path that sets the flag without a
     flight: the grounds come back immediately rather than waiting out a stagger. */
  .gv-wall--flown[data-phase='idle'] :deep(.gv-backdrop) {
    transition: none;
  }

  /* The mask's ramp. The mask itself still applies — reduced motion is about
     motion, not about function — it simply arrives and leaves in one frame. */
  .gv-wall :deep(.gv-img),
  .gv-wall :deep(.gv-ghost),
  .gv-wall :deep(.gv-video) {
    transition: none;
  }

  /* A REBUILD'S ARRIVAL. The entrance is a `translate` on the card plus an `opacity`
     ramp, and the leg above already kills both for every tile — `animation: none` on
     `:deep(.gv-tile)` and `translate: none` put the card in its new box in one frame.
     Stated again on the attribute so the selectors match: `[data-enter]` is a class
     away from the plain tile and this file has shipped a gate that LOST to a more
     specific phase rule once (the reduced-motion veil, pass 1). */
  .gv-wall[data-motion][data-phase='leave'] :deep(.gv-tile[data-enter='true']),
  .gv-wall[data-motion][data-phase='morph'] :deep(.gv-tile[data-enter='true']),
  .gv-wall[data-motion][data-phase='reveal'] :deep(.gv-tile[data-enter='true']) {
    transform: translate3d(var(--gv-x), var(--gv-y), 0);
    translate: none;
    scale: none;
    opacity: 1;
    animation: none;
    transition: none;
  }

}


/*
  The feed seam (ITEM 6): a centred count plus the explicit "Show more" button.
  Plain flow content below the wall — deliberately NOT absolutely positioned and
  carrying NO motion, so it adds no reduced-motion gate to the one the flight
  declares above. The count inherits the view's Medeo Sans; the button reuses the
  toolbar's `.gv-btn` shape contract (8px radius, transparent, outlined when
  active is N/A here).
*/
.gv-feed {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  width: 100%;
  padding: 16px 0 8px;
  color: var(--v2c-on-surface-variant);
  font-size: 14px;
}

.gv-feed__more {
  padding: 5px 8px;
  border: 1px solid var(--v2c-primary, #6366f1);
  border-radius: 8px;
  background: transparent;
  color: var(--v2c-on-surface);
  font-size: 14px;
  white-space: nowrap;
  cursor: pointer;
}

.gv-feed__more:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 1px;
}
</style>