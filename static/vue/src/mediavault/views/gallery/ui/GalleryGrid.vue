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

const { heights: captionHeights, register: registerCaption, invalidate: invalidateCaptions } =
  useGalleryCaptionMeasure()

/**
 * The measurements are FROZEN OUT of the flight. `captionHeights` is invalidated on
 * every page change (`watch(... paged[0].path)` below), so across one flight the
 * packer and the tile would read the map at different moments and reserve/draw two
 * different heights for one card — measured live at 1440x900 (`below`, density `l`,
 * 4 columns, 90 tiles): 260 reserved / 228 painted during `leave`, 414 / 424 during
 * `arrive`, and 31 tile pairs overlapping by 2–24px. Both halves therefore fall
 * back to the same deterministic ESTIMATE (`galleryCaptionHeightFor(undefined,
 * lines)`) while `phase !== 'idle'`: one question, one answer, no overlap possible.
 * The wall repacks once after `land()` when the readings return, by the few pixels
 * between the estimate and the measurement.
 *
 * One shared frozen map, NOT a fresh `new Map()` per evaluation: `useGridLayout`
 * watches `extraHeights` BY REFERENCE, so a new array every render repacks the wall.
 */
const NO_MEASUREMENTS: ReadonlyMap<string, number> = new Map()

/**
 * THE ONE PREDICATE, one way only.
 *
 * `peak` and `arrive` read NO measurements: the pack and the tiles must agree about a
 * page neither of them has measured yet.
 *
 * `leave` reads the LAST SETTLED MAP (`leaveSnapshot`), not the live one, and this is
 * the second half of the same defect. `invalidateCaptions()` fires on the page change,
 * i.e. BEFORE the flight begins, so on the first `leave` frame the live map is empty
 * and every tile would repaint at the estimate height while the wall is still standing
 * on page N−1's pack — built from the measurements. Measured live: 10 tile pairs
 * overlapping by 4px in `leave`, which is the same defect one phase earlier. The
 * snapshot is taken only while a wall is at rest AND the map is non-empty, so the
 * invalidation itself cannot wipe it.
 */
function flightSafeMeasurements(): ReadonlyMap<string, number> {
  if (phase.value === 'idle') return captionHeights.value
  if (phase.value === 'leave') return leaveSnapshot ?? captionHeights.value
  return NO_MEASUREMENTS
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
 * packer reserved. `undefined` means "not measured yet" — or "in the air", where
 * `flightSafeMeasurements` withholds the map so the tile takes the same ESTIMATE.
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
  A card is never animated. The box it sits in is written once from one packer
  output and never touched again until the flight lands, because `width`,
  `height`, `--gv-x` and `--gv-y` are a COUPLED function of the whole array
  (`masonry.ts`: `y` is a running cursor over the occupied heights of the earlier
  items in the same column) and interpolating one item's box yields a set of boxes
  that is the output of no input at any instant — which is exactly the overlap or
  the gap the reader sees. So the flight animates only PAINT: the veil's opacity,
  the photograph's own scale and blur, and the WALL's height.

  Every duration, delay and easing comes from a custom property the wall's inline
  style carries (`grid-transition-config.ts`), so this stylesheet holds no number
  the config also holds.
*/

/* ── THE WALL'S OWN HEIGHT ────────────────────────────────────────────────
   The ONE geometry that moves. A tile is `position: absolute` at `--gv-x`/`--gv-y`
   from this element's top-left, so a height change moves the bottom edge and the
   pagination below it and NOTHING else — no tile can move, so no pack can break.
   Declared from `peak` because the swap lands during `peak`, and kept through
   `arrive` so the transition is not cancelled mid-curve when the phase flips back
   to `idle`. Height alone would make `land()` jump if the arriving page is longer
   or shorter. */
.gv-wall[data-phase='peak'],
.gv-wall[data-phase='arrive'] {
  transition: height var(--gv-reveal, 620ms) var(--gv-ease-reveal, ease-out);
}

/* ── LEAVE: the whole card melts ──────────────────────────────────────────
   The veil comes down over the card — photograph, caption strip and format badge
   together — while the photograph recedes inside it. The two share one duration
   and one curve, so the ring the recede opens is always narrower than the
   softening that same curve has already applied to the picture's own edge.

   `filter` here is `--gv-blur` and stays `--gv-blur`: the veil is never animated
   in sharpness, only in opacity (see the note on `cover` in GalleryTile.vue). */
.gv-wall[data-phase='leave'] :deep(.gv-tile::after) {
  opacity: 1;
  filter: blur(var(--gv-blur, 16px));
  transition: opacity var(--gv-shrink, 380ms) var(--gv-ease-out, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 16ms));
  will-change: opacity;
}

.gv-wall[data-phase='leave'] :deep(.gv-media) {
  transform: scale(var(--gv-scale, 0.9));
  filter: blur(var(--gv-blur, 16px));
  transition:
    transform var(--gv-shrink, 380ms) var(--gv-ease-out, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 16ms)),
    filter var(--gv-shrink, 380ms) var(--gv-ease-out, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 16ms));
  will-change: transform, filter;
}

/* ── PEAK: the hold, and the swap ─────────────────────────────────────────
   `transition: none` on every animated property of every element is the whole of
   what makes the swap invisible. The values here are already `leave`'s END values,
   so entering `peak` freezes them, and the one Vue patch that replaces the pack
   lands on a frame where nothing on any card can interpolate: every card is
   opaque behind its veil, and neither the new boxes nor the new `src` can be read
   as a shape, an edge or half a photograph. */
.gv-wall[data-phase='peak'] :deep(.gv-tile::after) {
  opacity: 1;
  filter: blur(var(--gv-blur, 16px));
  transition: none;
}

.gv-wall[data-phase='peak'] :deep(.gv-media) {
  transform: scale(var(--gv-scale, 0.9));
  filter: blur(var(--gv-blur, 16px));
  transition: none;
}

/* ── ARRIVE: the blur resolves ────────────────────────────────────────────
   The veil fades and the photograph sharpens on the same curve and the same
   delay, so at every instant the crossfade is between two images of matched
   softness — the outgoing photograph leaves the screen at exactly the moment its
   own veil reaches 0. The veil's `filter` is unchanged here: only its opacity
   moves. */
.gv-wall[data-phase='arrive'] :deep(.gv-tile::after) {
  opacity: 0;
  filter: blur(var(--gv-blur, 16px));
  transition: opacity var(--gv-reveal, 620ms) var(--gv-ease-reveal, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 16ms));
  will-change: opacity;
}

.gv-wall[data-phase='arrive'] :deep(.gv-media) {
  transform: scale(1);
  filter: blur(var(--gv-reveal-blur, 0px));
  transition:
    transform var(--gv-reveal, 620ms) var(--gv-ease-reveal, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 16ms)),
    filter var(--gv-reveal, 620ms) var(--gv-ease-reveal, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 16ms));
  will-change: transform, filter;
}

/* ── THE CARD ITSELF: never animates ──────────────────────────────────────
   Three declarations, three separate defects prevented:
     `transition: none` — a `--gv-x`/`--gv-y` change at the swap would otherwise
       ride the base rule's `transform 120ms ease-out` and animate EVERY tile's
       position, which is the overlap/gap defect returning at a smaller amplitude.
     `animation: none`   — `gv-page-fade-in` puts `filter: blur(14px)` on the tile
       (a blurred edge dissolving the hairline and the 8px radius), holds opacity 0
       for `--gv-enter-delay` (a hole in the wall exactly when the page grows) and
       scales from 0.9 (a gap). Surviving slots never remount — the `v-for` key is
       the slot's index in the page — so this only ever suppresses the animation for
       genuinely NEW cards, whose first paint is then the phase's own values.
     `transform: …`      — re-stated so a hovering pointer cannot scale a card out
       of its pack mid-flight; the wall is `inert`, but geometry is not a thing to
       leave to an attribute.
   At rest no rule here matches, so the entrance animation runs exactly as before. */
.gv-wall[data-phase='leave'] :deep(.gv-tile),
.gv-wall[data-phase='peak'] :deep(.gv-tile),
.gv-wall[data-phase='arrive'] :deep(.gv-tile) {
  transition: none;
  animation: none;
  transform: translate3d(var(--gv-x), var(--gv-y), 0);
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
   are not two overlapping cards. The `.gv-tile.gv-tile--ghost` form (two classes)
   is what outranks the `transition: none` above regardless of source order. */
.gv-tile--ghost {
  pointer-events: none;
}

.gv-wall[data-phase='arrive'] :deep(.gv-tile.gv-tile--ghost) {
  opacity: 0;
  transition: opacity var(--gv-reveal, 620ms) var(--gv-ease-reveal, ease-out)
    calc(var(--gv-i, 0) * var(--gv-step, 16ms));
}

/*
  ONE gate for the whole flight. Reduced motion keeps the ORDER — the photograph
  leaves, the page swaps, the next photograph arrives — and drops the melt, the
  hold and the resolve: two 100ms opacity legs, ~200ms total. The veil never
  appears, the wall's height snaps, and the entrance animation is off.

  No gate hides content: `.gv-media`'s two opacity legs are the two halves of one
  crossfade, and the tile itself is never `display: none`, `visibility: hidden` or
  `opacity: 0` at rest.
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
    SPECIFICITY IS LOAD-BEARING HERE. A bare `.gv-wall :deep(.gv-tile::after)` is
    `(0,2,1)` and the phase rules it must beat are `(0,3,1)`, so it LOSES no matter
    where it sits in the sheet — the veil ramped to ~9% over the 100ms leave and then
    snapped, exactly the flicker a reduced-motion reader must not get. The selector
    therefore names every phase it has to override.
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