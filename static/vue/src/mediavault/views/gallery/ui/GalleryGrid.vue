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
import { usePageTransition } from '../core/transition/use-page-transition'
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

const extraHeights = computed<readonly number[]>(() => {
  if (cardStyle.value !== 'below') return NO_CAPTION
  const measured = captionHeights.value
  return store.paged.map((item) =>
    captionHeightForPath(measured, item.path, galleryCaptionLinesFor(store.density, item)),
  )
})

/**
 * A tile's own measured strip height, handed down so the tile paints the number
 * the packer reserved. `undefined` means "not measured yet" and the tile falls
 * back to the same estimate `extraHeights` fell back to.
 */
function stripHeightFor(path: string): number | undefined {
  return captionHeights.value.get(path)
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

const { slots, wallHeight, busy, phase, delayFor, vars: transitionVars } = usePageTransition({
  containerRef,
  items: computed(() => store.paged),
  placements,
  height: containerHeight,
  page: computed(() => store.page),
})

/**
 * The wall's inline style: the packer's height plus every tunable of the flight,
 * written once as custom properties so the stylesheet below never restates a
 * number `page-transition-config.ts` owns.
 */
const wallStyle = computed<Record<string, string>>(() => ({
  ...transitionVars.value,
  height: `${wallHeight.value}px`,
}))

/**
 * Per-tile variation for the photo's under-blur motion. The stagger order is
 * stable for a slot across a page change, so a tile keeps its effect while it
 * morphs rather than re-rolling on every flight.
 */
function tileFxStyle(order: number): Record<string, string> {
  const variants = [
    'translateX(16px)',
    'translateX(-16px)',
    'translateY(12px) rotate(18deg)',
    'rotateY(180deg)',
  ]
  return {
    '--gv-i': String(order),
    '--gv-fx': variants[order % variants.length] ?? 'translate(0, 0)',
  }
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
      :style="tileFxStyle(delayFor(index))"
      :item="slot.item"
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

.gv-wall[data-phase='reshape'],
.gv-wall[data-phase='in'] {
  /* The wall's own height follows the new packing over the morph, so the page
     below it never jumps on the swap frame. */
  transition: height var(--gv-reshape, 420ms) var(--gv-ease-morph, ease-in-out);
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
*/

/*
  ── PHASE 1: THE PHOTO SHRINKS, THEN BLURS ──────────────────────────────────
  Two different delays, and that is the whole point of this rule: the scale and
  the dim start at once, the blur starts `--gv-blur-delay` (130ms) later. The
  owner's order is «уменьшение картинки, ПОТОМ блюр» — a single simultaneous
  transition reads as a soft fade instead of a shrink followed by a defocus, and
  the src swap at the end of this phase is only invisible if the blur has
  ARRIVED by then (`blurDelay + blur <= out` in the config).

  `.gv-media` is the photo box, NOT the card: the card's own border, plate and
  radius stay exactly where they are, so only the picture moves inside it.
*/
.gv-wall[data-phase='out'] :deep(.gv-media) {
  transform: scale(var(--gv-scale, 0.82)) var(--gv-fx, translate(0, 0));
  opacity: 0.55;
  filter: blur(var(--gv-blur, 12px));
  transition:
    transform var(--gv-shrink, 200ms) var(--gv-ease-enter, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 24ms)),
    opacity var(--gv-dim, 200ms) var(--gv-ease-out, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 24ms)),
    filter var(--gv-blur-dur, 170ms) var(--gv-ease-out, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 24ms) + var(--gv-blur-delay, 130ms));
  will-change: transform, opacity, filter;
}

/*
  ── PEAK BLUR: HELD, WHILE THE SRC SWAPS AND THE CARD MORPHS ────────────────
  The out rule is gone in this phase, so without that rule the photo would snap
  back to full size and sharpness the instant the phase flipped — and the swap
  would be fully visible. `transition` is deliberately absent: nothing may move
  here. The card owns all the motion in this phase.
*/
.gv-wall[data-phase='reshape'] :deep(.gv-media) {
  transform: scale(var(--gv-scale, 0.82)) var(--gv-fx, translate(0, 0));
  opacity: 0.55;
  filter: blur(var(--gv-blur, 12px));
  will-change: transform, opacity, filter;
}

/*
  ── PHASE 2: THE CARD ITSELF CHANGES SHAPE ─────────────────────────────────
  Keyed by slot, so the SAME node now carries a new width / height / transform
  and the browser interpolates from whatever box it was painting a frame ago. No
  FLIP bookkeeping is needed and no frame can slip between "new layout" and
  "start animating".

  `width` / `height` rather than a parent `scale`: a non-uniform scale would
  stretch the photo and pull the 8px radius out of shape. `contain: layout
  paint` keeps each tile's relayout inside its own subtree.
*/
.gv-wall[data-phase='reshape'] :deep(.gv-tile) {
  transition:
    width var(--gv-reshape, 420ms) var(--gv-ease-morph, ease-in-out)
      calc(var(--gv-i, 0) * var(--gv-step-morph, 8ms)),
    height var(--gv-reshape, 420ms) var(--gv-ease-morph, ease-in-out)
      calc(var(--gv-i, 0) * var(--gv-step-morph, 8ms)),
    transform var(--gv-reshape, 420ms) var(--gv-ease-morph, ease-in-out)
      calc(var(--gv-i, 0) * var(--gv-step-morph, 8ms));
  contain: layout paint;
  will-change: transform;
}

/*
  ── PHASE 3: THE PHOTO GROWS BACK AND UNBLURS ──────────────────────────────
  The rest state, reached through an `enter` easing rather than the morph one so
  the arrival has a little overshoot-free snap.
*/
.gv-wall[data-phase='in'] :deep(.gv-media) {
  transform: scale(1) translate(0, 0);
  opacity: 1;
  filter: blur(0px);
  transition:
    transform var(--gv-in, 320ms) var(--gv-ease-enter, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 24ms)),
    opacity var(--gv-in, 320ms) var(--gv-ease-enter, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 24ms)),
    filter var(--gv-in, 320ms) var(--gv-ease-enter, ease-out)
      calc(var(--gv-i, 0) * var(--gv-step, 24ms));
  will-change: transform, opacity, filter;
}

/*
  A page that got SHORTER. The slot keeps its old node (same key, same box), so
  this is a plain opacity transition rather than a fresh element appearing and
  vanishing — which is what a separate `v-for` of "ghosts" would have produced.
*/
.gv-tile--ghost {
  pointer-events: none;
}

.gv-wall[data-phase='reshape'] :deep(.gv-tile--ghost),
.gv-wall[data-phase='in'] :deep(.gv-tile--ghost) {
  opacity: 0;
  transition:
    opacity var(--gv-reshape, 420ms) var(--gv-ease-morph, ease-in-out)
      calc(var(--gv-i, 0) * var(--gv-step, 24ms));
}

/*
  ONE gate for the whole flight. Reduced motion keeps the ORDER (shrink, swap,
  grow) but drops the morph and the blur: two 100ms opacity legs, ~200ms total.
*/
@media (prefers-reduced-motion: reduce) {
  .gv-wall[data-phase='reshape'],
  .gv-wall[data-phase='in'] {
    transition: none;
  }

  .gv-wall[data-phase='out'] :deep(.gv-media),
  .gv-wall[data-phase='reshape'] :deep(.gv-media) {
    transform: none;
    filter: none;
    opacity: 0;
    transition: opacity 100ms linear;
    will-change: opacity;
  }

  .gv-wall[data-phase='in'] :deep(.gv-media) {
    transform: none;
    filter: none;
    opacity: 1;
    transition: opacity 100ms linear;
    will-change: opacity;
  }

  .gv-wall[data-phase='reshape'] :deep(.gv-tile),
  .gv-wall[data-phase='reshape'] :deep(.gv-tile--ghost),
  .gv-wall[data-phase='in'] :deep(.gv-tile--ghost) {
    transition: none;
    contain: none;
    will-change: auto;
  }
}


/*
  The feed seam (ITEM 6): a centred count plus the explicit "Show more" button.
  Plain flow content below the wall — deliberately NOT absolutely positioned and
  carrying NO motion, so this file stays at zero reduced-motion gates. The count
  inherits the view's Medeo Sans; the button reuses the toolbar's `.gv-btn`
  shape contract (8px radius, transparent, outlined when active is N/A here).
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