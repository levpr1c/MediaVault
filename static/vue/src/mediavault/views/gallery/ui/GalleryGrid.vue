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

import { computed, onBeforeUnmount, ref, watch, type ComponentPublicInstance } from 'vue'

import { useGridLayout } from '../core/layout/use-grid-layout'
import { useGridTransition } from '../core/transition/use-grid-transition'
import { useLightboxBridge } from '../core/lightbox/bridge'
import { getThumbRatio } from '../core/preview/thumb-ratio'
import { DENSITY_TARGET_WIDTH, useGalleryStore } from '../../../stores/useGallery'
import type { GalleryFile } from '../core/types'
import GalleryTile from './GalleryTile.vue'
import { captionHeightForPath, useGalleryCaptionMeasure } from './use-gallery-caption-measure'
import { ensureTagCounts } from './use-gallery-priority-tags'
import { galleryCaptionLinesFor, useGalleryCardStyle } from './use-gallery-card-style'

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
 *   idle   — whatever the observer has. The wall is at rest; that is the truth.
 *   leave  — the LAST SETTLED map, i.e. page N−1's. `invalidateCaptions()` fires
 *            on the page change BEFORE `leave` renders, so the live map is empty
 *            on the first `leave` frame and every tile would repaint at the
 *            estimate while the wall still stands on page N−1's measured pack —
 *            measured live: 10 tile pairs overlapping by 4px. The snapshot is
 *            taken only while the wall is at rest AND the map is non-empty, so
 *            the invalidation itself cannot wipe it.
 *   peak   — the ESTIMATE until the settle runs, then the page's own measured
 *            map. Both patches are in the same swap frame (motion spec §6), so no
 *            frame is ever PAINTED in the first state.
 *   arrive — the measured map.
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

function flightSafeMeasurements(): ReadonlyMap<string, number> {
  if (phase.value === 'idle') return captionHeights.value
  if (phase.value === 'leave') return leaveSnapshot ?? captionHeights.value
  return settledInFlight.value ? captionHeights.value : NO_MEASUREMENTS
}

/**
 * The settle. Called by the flight once per page change, from inside the swap
 * frame, after the new tiles are in the DOM and before `arrive` renders. See
 * `measureNow` for why reading here is exact and not a guess, and
 * `use-grid-transition.ts`'s `onSettled` for why it must be synchronous.
 *
 * ── IT READS THE WALL, NOT THE REGISTRY ─────────────────────────────────────
 * The registry is keyed by `path`, and a tile's key is its SLOT (`slot.key`, the
 * index in the page) — so the `<button class="gv-tile">` node survives a page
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
    if (phase.value !== 'idle') return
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

const { containerRef, columns, containerHeight, placements, objectFit } = useGridLayout({
  ratios,
  gridMode: computed(() => store.gridMode),
  density: computed(() => store.density),
  fit: computed(() => store.fit),
  targetWidths: DENSITY_TARGET_WIDTH,
  extraHeights,
})

/**
 * Template refs are auto-unwrapped in `<script setup>`, so binding `:ref`
 * directly to the composable's `Ref` would hand Vue the element instead of the
 * ref object. A function ref is the supported way to write through.
 */
function setWall(element: Element | ComponentPublicInstance | null): void {
  containerRef.value = element instanceof HTMLElement ? element : null
}

const { slots, wallHeight, busy, phase, delayFor, vars: transitionVars } = useGridTransition({
  containerRef,
  items: computed(() => store.paged),
  placements,
  height: containerHeight,
  page: computed(() => store.page),
  onSettled: settleCaptions,
})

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
watch(busy, (inFlight) => {
  if (inFlight) hasFlown.value = true
})

/**
 * The wall's inline style: the packer's height plus every tunable of the flight,
 * written once as custom properties so the stylesheet below never restates a
 * number `grid-transition-config.ts` owns.
 */
const wallStyle = computed<Record<string, string>>(() => ({
  ...transitionVars.value,
  height: `${wallHeight.value}px`,
}))

/**
 * Per-tile stagger order. The ORDER is the only thing the tile is told; the
 * delay maths, the duration and the easing all live in the stylesheet and read
 * the wall's own custom properties.
 */
function tileStyle(order: number): Record<string, string> {
  return { '--gv-i': String(order) }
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
    :data-phase="phase"
    :aria-busy="busy ? 'true' : 'false'"
    :inert="busy"
    :style="wallStyle"
  >
    <GalleryTile
      v-for="(slot, index) in slots"
      :key="slot.key"
      :class="{ 'gv-tile--ghost': slot.leaving }"
      :style="tileStyle(delayFor(index))"
      :item="slot.item"
      :ghost-src="slot.ghostSrc"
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
    >Show more</button>
  </div>
</template>

<style scoped>
/*
  Full-bleed by construction: `width: 100%` of a `.gv-main` that is
  `flex: 1 1 auto; min-width: 0`, with NO `max-width` and NO container cap —
  the reference bans both. Height is the packer's bottom edge, written inline.

  No `backdrop-filter`, no `grid-auto-flow`: this is a positioned stack, not a
  grid, and blurring the wall would blur 30–90 tiles' worth of area at once on
  top of the animated blob background.

  `overflow-x: clip` is CONTAINMENT, and it is load-bearing. The tiles are
  absolutely positioned at the widths the packer last measured, and the packer
  repacks on a 200ms trailing debounce — so for the whole of a sidebar collapse
  (the column's 260px width animating over 350ms) this box is narrower than the
  layout inside it, by up to 260px. Measured in Chromium at 1280px: opening the
  sidebar peaked the page's `scrollWidth` at 1564 on a 1280 viewport, and the
  element at the far edge was a tile's `.gv-backdrop` — the whole page could be
  panned sideways mid-animation, which is exactly what "the strip scrolls, not
  the page" is written against.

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

  The veil is the same problem one level further out: `:deep(.gv-tile)::after`
  writes the pseudo OUTSIDE the deep block, where the scope id lands on the wrong
  compound again. `:deep(.gv-tile::after)` — the pseudo INSIDE the argument, the
  way Vue's own docs show it — compiles to
  `.gv-wall[data-phase='leave'][data-v-…] .gv-tile::after`, which is a selector a
  pseudo-element can actually match.
*/

/*
  ── THE FLIGHT: leave → peak → arrive ───────────────────────────────────────
  ONE uniform `scale()` ON THE CARD, and no box anywhere is interpolated. `width`,
  `height`, `--gv-x` and `--gv-y` are a COUPLED function of the whole array
  (`masonry.ts`: `y` is a running cursor over the occupied heights of the earlier
  items in the same column), so interpolating one item's box yields a set of boxes
  that is the output of no input at any instant — which is exactly the overlap or
  the gap the reader sees. The scale is not that: it is a paint transform with one
  `k(t)` and one timing shared by every card, so it changes no layout box, no DOM
  order and no hit box, and a uniform contraction cannot make two disjoint boxes
  intersect — it can only open the gutter, by the same amount on both cards that
  share it (see the LEAVE rule below).

  So the flight animates the CARD's scale (`.gv-tile`), the veil's opacity
  (`.gv-tile::after`) and the WALL's height — and the height moves no tile, because
  a tile is absolutely placed from the wall's top-left. Geometry is therefore
  simultaneous for every card. `.gv-media`, the photograph's own box, has NO
  phase rule at all: it is not transformed, not filtered and not hinted, so the
  picture never re-rasterises during a flight. That deletion is the whole
  performance answer to "it feels heavier": pass 1 animated a blur radius 0 → 16 → 0
  on 90 media boxes and bought a fresh Gaussian per box per frame for a second. The
  veil's radius is now the flight's only blur, and it is constant.

  Every duration, delay and easing comes from a custom property the wall's inline
  style carries (`grid-transition-config.ts`), so this stylesheet holds no number
  the config also holds.
*/

/* ── THE WALL'S OWN HEIGHT ────────────────────────────────────────────────
   The ONE geometry that moves, and it moves because it is not a tile: a tile is
   `position: absolute` at `--gv-x`/`--gv-y` from this element's top-left, so a
   height change moves the bottom edge and the pagination below it and NOTHING
   else — no tile can move, so no pack can break. Declared from `peak` because the
   swap and the caption settle both land during `peak`, and kept through `arrive` so
   the transition is not cancelled mid-curve when the phase flips back to `idle`.
   Height alone would make `land()` jump if the arriving page is longer or shorter. */
.gv-wall[data-phase='peak'],
.gv-wall[data-phase='arrive'] {
  transition: height var(--gv-reveal, 300ms) var(--gv-ease-reveal, ease-out);
}

/* ── LEAVE: the whole card pulls back, and its own surface blurs ──────────────
   THE SCALE IS ON THE CARD, AND THAT IS THE WHOLE FIX. `.gv-media` is `inset: 0`,
   so scaling IT pulled the photograph 5 % in from all four edges and exposed the
   tile's plate and, behind it, `.gv-backdrop` — a second, dimmer, differently
   blurred copy of the same photograph. The reader saw a picture shrinking inside a
   frame painted with itself. Scaling the card cannot do that: the card's box IS the
   clip, so what opens around it is the wall's background and nothing else, and the
   backdrop's 30px bleed is eaten by the same `overflow: hidden` that is being
   scaled. It is also the only box that contains the caption in all three modes
   (inside `.gv-media` as a DOM child, painted outside it in `below`), so the two
   halves of one card can no longer move apart.

   NO DELAY ON THE TRANSFORM. Geometry is simultaneous for every card and identical,
   so two cards separated by `g` with widths `w₁, w₂` stay separated by
   `g + (1−k)(w₁ + w₂)/2 ≥ 0` at every instant: a uniform contraction cannot make
   disjoint boxes intersect, it only opens the gutter. The DEFOCUS is the only thing
   staggered, which is why the wall reads as one object with a wave of focus rolling
   across it.

   `animation: none` is not tidying, it is the recorded defect: `gv-page-fade-in`
   puts `filter: blur(14px)` on the tile (a blurred edge dissolving the hairline and
   the 8px radius), holds opacity 0 for `--gv-enter-delay` (a hole in the wall
   exactly when the page grows) and scales from 0.9 (a gap). Surviving slots never
   remount — the `v-for` key is the slot's own key — so this only ever suppresses
   the animation for genuinely NEW cards, whose first paint is then the phase's own
   values.

   `transform` is re-stated so a hovering pointer cannot scale a card out of its pack
   mid-flight: the wall is `inert`, but geometry is not a thing to leave to an
   attribute.

   `will-change: transform` HERE IS PAID FOR BY A MEASUREMENT, not by taste. It was
   withheld while it was an assumption (§4.6.5 predicted 1–2 frames over 32ms *if*
   Gecko composites the promotion instead of re-rendering the subtree at each new
   scale). Measured on the live server, Firefox 158, 1440x900, `below`, `l`, 90
   tiles: `leave` median 33ms with **8 of 16 frames over 32ms** and p95/max 67ms — the
   raster-re-render signature, not a spurious frame. So the hint is bought for the
   ~600ms the transform actually runs (`leave` + `arrive`, the only two phases where
   the scale moves) and it is removed everywhere else: NOT in `peak`, where nothing
   animates and the hint would cache a raster nobody reads, and never at `idle`,
   where a permanent hint is the stepping stone `use-grid-layout.ts:359-376` argues
   against.

   The cost is recorded honestly rather than waved away: ~90 promoted layers, and a
   promoted layer holds its raster whether or not the browser reuses it, ~0.5–1MB per
   tile at 277×380, so this is a raster-memory step the size of the wall for the
   duration of the gesture. That is the trade the measurement bought, and it is
   reversible: delete these two declarations and the numbers above come back. */
.gv-wall[data-phase='leave'] :deep(.gv-tile) {
  transform: translate3d(var(--gv-x), var(--gv-y), 0) scale(var(--gv-scale, 0.9));
  transition: transform var(--gv-shrink, 300ms) var(--gv-ease-out, ease-out);
  will-change: transform;
  animation: none;
}

/* The veil: a blurred copy of the SAME photograph the card is showing, rising over
   it — with the contraction, that IS the defocus. The picture is never filtered in
   place, so no radius re-rasterises per frame: `filter` is `--gv-blur` for the
   veil's whole life and only `opacity` moves (see the note on `cover` in
   GalleryTile.vue). */
.gv-wall[data-phase='leave'] :deep(.gv-tile::after) {
  opacity: 1;
  filter: blur(var(--gv-blur, 16px));
  transition: opacity var(--gv-shrink, 300ms) var(--gv-ease-out, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 12ms));
  will-change: opacity;
}

/* ── PEAK: the hold, the swap and the settle ─────────────────────────────────
   `transition: none` on every animated property of every element is the whole of
   what makes the swap invisible: these values are already `leave`'s END state, so
   entering `peak` freezes them, and the patches that replace the pack, the captions
   and the veil's own image all land on a frame where nothing on any card can
   interpolate. Every card is opaque behind its veil, so neither the new boxes nor
   the new `src` can be read as a shape, an edge or half a photograph. Nothing
   animates here, so a long frame in this phase is a late frame, not a visible
   move. */
.gv-wall[data-phase='peak'] :deep(.gv-tile) {
  transform: translate3d(var(--gv-x), var(--gv-y), 0) scale(var(--gv-scale, 0.9));
  transition: none;
  animation: none;
}

.gv-wall[data-phase='peak'] :deep(.gv-tile::after) {
  opacity: 1;
  filter: blur(var(--gv-blur, 16px));
  transition: none;
}

/* ── ARRIVE: the cards come back and the new photographs develop ──────────────
   The scale is gone, so this is the expansion back to the card's own box, with the
   same zero delay as the contraction: geometry is never staggered, in or out. The
   veil is a copy of the ARRIVING photograph (`mergeSlots` re-sources it at the
   swap), so dissolving it reveals the same picture sharp — a focus-pull, not a
   crossfade between two pictures, and never the photograph the card has left
   behind. The veil's `filter` is unchanged here: only its opacity moves. */
.gv-wall[data-phase='arrive'] :deep(.gv-tile) {
  transform: translate3d(var(--gv-x), var(--gv-y), 0);
  transition: transform var(--gv-reveal, 300ms) var(--gv-ease-reveal, ease-out);
  will-change: transform;
  animation: none;
}

.gv-wall[data-phase='arrive'] :deep(.gv-tile::after) {
  opacity: 0;
  filter: blur(var(--gv-blur, 16px));
  transition: opacity var(--gv-reveal, 300ms) var(--gv-ease-reveal, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 12ms));
  will-change: opacity;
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
   The slot keeps its node and its old box, and leaves only as a blur: at the swap
   it is opaque behind its own veil, and from then on its opacity only decreases
   until `land()` unmounts it. Two full-strength smears, one of them disappearing,
   are not two overlapping cards. The `.gv-tile.gv-tile--ghost` form (two classes) is
   what outranks the phase rules above regardless of source order, and it is why the
   transition list here is `opacity` and only `opacity`: a leaving slot is not a
   member of the new pack, so it must not be dragged through the expansion its
   neighbours are running — it holds its old `--gv-x`/`--gv-y` and fades. */
.gv-tile--ghost {
  pointer-events: none;
}

.gv-wall[data-phase='arrive'] :deep(.gv-tile.gv-tile--ghost) {
  opacity: 0;
  transition: opacity var(--gv-reveal, 300ms) var(--gv-ease-reveal, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 12ms));
}

/* ── THE BACKDROP IS NOT PAINTED DURING A FLIGHT ───────────────────────────
   `.gv-backdrop` is FULLY OCCLUDED in every mode: `.gv-media` is `inset: 0` over it
   and the `<img>` inside it is opaque. That is measured, and it is why
   `GalleryTileCaptionBlurSurface`'s header exists at all — the whole mask-image
   repair exists BECAUSE the blur was fully occluded. It is a decode-window ground,
   and during a flight the veil is that ground. Not painting it removes 90 filtered
   surfaces from the very subtree that is being scaled, which is the cheapest frame
   available anywhere in this design and the one the frame budget is built on.

   The only card that can notice is one whose `<img>` never paints at all (a
   `/api/thumbnail` that answers with nothing for a row that HAS a preview URL): it
   shows its plate for the ~1s instead of a blurred copy of the picture that is
   equally missing. A row with no preview never mounted a backdrop
   (`TileBackdrop.vue`, `v-if="source"`), so there is nothing to hide there.

   `opacity: 0` and not `visibility: hidden` / `display: none`: opacity cannot change
   layout, and the element is already at `.85`, so there is a value to animate from
   if that is ever wanted — with `transition: none` here there is nothing to animate.

   SPECIFICITY IS THE WHOLE POINT OF THE THREE LEGS. `TileBackdrop.vue`'s own
   `.gv-backdrop` rule is `(0,1,0)` plus its scope attribute = `(0,2,0)`; each leg
   here is `(0,3,0)` and wins without `!important`. Written as a bare `.gv-backdrop`
   — or inside a `:deep()` that lands on the wrong compound — it would lose to the
   child component's declaration, which is exactly the bug class pass 1 shipped when
   the reduced-motion veil gate lost to the phase rules. Verify in the Styles pane:
   during a flight, `.gv-backdrop`'s COMPUTED opacity must be `0`.

   `TileBackdrop.vue` is NOT touched: `inset: -30px`, the filter and the opacity all
   stay, and `GalleryTileBelowCaptionSurface` keeps reading them from that file. */
.gv-wall[data-phase='leave'] :deep(.gv-backdrop),
.gv-wall[data-phase='peak'] :deep(.gv-backdrop),
.gv-wall[data-phase='arrive'] :deep(.gv-backdrop) {
  opacity: 0;
  transition: none;
}

/*
  ONE gate for the whole flight. Reduced motion keeps the ORDER — the photograph
  leaves, the page swaps, the next photograph arrives — and drops the SCALE, the
  hold and the resolve: two 100ms opacity legs, ~200ms total. The veil never
  appears, the wall's height snaps, and the entrance animation is off.

  No gate hides content: `.gv-media`'s two opacity legs are the two halves of one
  crossfade, and the tile itself is never `display: none`, `visibility: hidden` or
  `opacity: 0` at rest.

  `.gv-media`'s `transform: none; filter: none` legs are now REDUNDANT — no phase
  rule touches the media box any more, so there is nothing to reset — and they are
  kept on purpose: they document what this mode must never do to the photograph,
  and deleting them is churn in a rule nobody has to read twice.
*/
@media (prefers-reduced-motion: reduce) {
  .gv-wall[data-phase='peak'],
  .gv-wall[data-phase='arrive'] {
    transition: none;
  }

  .gv-wall[data-phase='leave'] :deep(.gv-media),
  .gv-wall[data-phase='peak'] :deep(.gv-media) {
    transform: none;
    filter: none;
    opacity: 0;
    transition: opacity 100ms linear;
  }

  .gv-wall[data-phase='arrive'] :deep(.gv-media) {
    transform: none;
    filter: none;
    opacity: 1;
    transition: opacity 100ms linear;
  }

  /*
    SPECIFICITY AND SOURCE ORDER ARE BOTH LOAD-BEARING HERE. A bare
    `.gv-wall :deep(.gv-tile::after)` is `(0,2,1)` and the phase rules it must beat
    are `(0,3,1)`, so it LOSES no matter where it sits in the sheet — the veil ramped
    to ~9% over the 100ms leave and then snapped, exactly the flicker a
    reduced-motion reader must not get. The selector therefore names every phase it
    has to override, which is also why each leg below is `(0,3,0)`: exactly the
    specificity of the phase tile rules, and this block comes later, so it wins.

    THE `transform` LINE IS NOT TIDYING. The phase rules now put
    `scale(var(--gv-scale))` on `.gv-tile`, and a gate that only wrote
    `transition: none` would pop the card to 0.9 and back with no transition at all —
    a visible size jump, in the very mode that exists to have none.
  */
  .gv-wall[data-phase='leave'] :deep(.gv-tile::after),
  .gv-wall[data-phase='peak'] :deep(.gv-tile::after),
  .gv-wall[data-phase='arrive'] :deep(.gv-tile::after) {
    opacity: 0;
    filter: none;
    transition: none;
  }

  .gv-wall[data-phase='leave'] :deep(.gv-tile),
  .gv-wall[data-phase='peak'] :deep(.gv-tile),
  .gv-wall[data-phase='arrive'] :deep(.gv-tile) {
    transform: translate3d(var(--gv-x), var(--gv-y), 0);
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