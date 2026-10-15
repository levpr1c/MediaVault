/**
 * MEASURED caption heights for the `below` style — one `ResizeObserver` over
 * every tile's painted tag strip, coalesced into ONE packer update per frame.
 *
 * ── WHY THIS EXISTS AT ALL ───────────────────────────────────────────────────
 * Measured in Chromium at 1440x900, `below`, 90 tiles / 344 chips on one page:
 * 66/90 tiles clipped at density `s` (131 tags invisible), 42/90 at `m` (72), 69/90
 * at `l` (144); worst case one of four chips visible. `declaredLines ->
 * paintedRows` was correct for 21 of 87 tiles at `s`.
 *
 * The reservation used to come from `CHIPS_PER_LINE` — a chip COUNT divided by a
 * per-density guess — and a count cannot know how wide `1girl` is next to
 * `kono_subarashii_sekai_ni_shukufuku_wo!`, nor that the real track at density
 * `l` is 277px rather than the 300px the heuristic assumed. So this module
 * replaces the guess with the browser's own number, and
 * `use-gallery-card-style.galleryCaptionHeightFor` prefers it over the estimate.
 *
 * ── WHY A SHARED OBSERVER AND NOT ONE PER TILE ────────────────────────────────
 * A page is 30–90 tiles. Ninety observers would be ninety delivery queues for one
 * answer, and `ResizeObserver` batches per observer, so a single one turns
 * ninety separate callbacks into one. The registration API is a Vue FUNCTION ref
 * (`GalleryTile`'s `:ref="setStrip"`), the same idiom `GalleryGrid.setWall`
 * already uses for the wall itself.
 *
 * ── ── THE ONE-PASS INVARIANT, AND WHY THE LOOP CANNOT CLOSE ──────────────────
 * The owner's brief asks for a repack loop to be provably impossible. It is, and
 * the proof is short enough to state here:
 *
 *   caption height  =  f(caption width, the tile's own chips)
 *   caption width   =  placement.width − `.gv-meta`'s horizontal padding
 *                   =  colWidth − 12
 *   colWidth        =  (containerWidth − gap·(columns − 1)) / columns
 *   columns         =  columnCount(containerWidth, targetWidth(density), gap)
 *
 * None of `containerWidth`, `gap`, `density` or `columns` is `extraHeights`. So
 * the measurement feeds `extraHeights`, `extraHeights` moves `y` and nothing
 * else, and the width a strip is laid out in is INVARIANT under repacking. One
 * measurement pass, then the merge is a no-op and the wall stops.
 *
 * Two mechanisms enforce it rather than relying on the algebra alone:
 * `mergeStripHeights` returns the SAME map object when nothing changed (and
 * `use-grid-layout` watches `extraHeights` BY REFERENCE), and `normalizeStripHeight`
 * snaps to the browser's own 1/64px `LayoutUnit`, so a sub-pixel wobble cannot
 * become a second distinct value. `GalleryUiCaptionMeasure.test.ts` drives the
 * whole loop against the real packer and asserts it converges on pass one.
 *
 * ── WHAT IS STILL THE ESTIMATE ───────────────────────────────────────────────
 * Before the first frame lands, and after every {@link GalleryCaptionMeasure.invalidate},
 * a tile reserves `galleryCaptionHeightFor(undefined, lines)` — the old
 * chip-count estimate. That is deliberate: a wall that reserves nothing for one
 * frame paints every caption over its neighbour, which is worse than a wall that
 * reserves slightly wrong for one frame and is corrected by the next paint.
 */

import { onBeforeUnmount, shallowRef, type Ref } from 'vue'

import { galleryCaptionHeightFor } from './use-gallery-card-style'

/**
 * Chromium's internal `LayoutUnit` precision, 1/64px. Snapping a reading to it
 * means a difference the browser itself cannot represent collapses to one value,
 * so a fractional wobble cannot be read as a genuine change and repack again.
 */
export const GALLERY_LAYOUT_QUANTUM = 64

/** `path` → the painted height of that tile's `.gv-chips`, in CSS pixels. */
export type CaptionStripHeights = ReadonlyMap<string, number>

/** A reading that is not a positive finite number is not a reading. */
export function normalizeStripHeight(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.round(raw * GALLERY_LAYOUT_QUANTUM) / GALLERY_LAYOUT_QUANTUM
}

/**
 * Fold a batch of readings into the current map.
 *
 * Returns the CURRENT OBJECT when nothing actually changed, and a new map
 * otherwise. That identity is the emit-only-on-change contract: `use-grid-layout`
 * watches `extraHeights` by reference, so an equal-but-new array would repack the
 * whole wall, and a wall that repacks on every measurement frame never settles.
 *
 * A zero reading DELETES the entry rather than storing `0`, because `0` cannot be
 * distinguished from "nothing to see here" and would shadow a later good reading
 * through the unchanged check.
 */
export function mergeStripHeights(
  current: CaptionStripHeights,
  incoming: ReadonlyMap<string, number>,
): CaptionStripHeights {
  let changed = false
  const next = new Map(current)
  for (const [path, raw] of incoming) {
    const height = normalizeStripHeight(raw)
    if (height === 0) {
      if (next.delete(path)) changed = true
      continue
    }
    if (next.get(path) === height) continue
    next.set(path, height)
    changed = true
  }
  return changed ? next : current
}

/** Forget one tile's reading — it unmounted. Same object back when it had none. */
export function dropStripHeight(
  current: CaptionStripHeights,
  path: string,
): CaptionStripHeights {
  if (!current.has(path)) return current
  const next = new Map(current)
  next.delete(path)
  return next
}

/**
 * One tile's reservation: its measured strip if it has one, the estimate if not.
 *
 * The single lookup both halves of the wall go through — `GalleryGrid` for
 * `extraHeights`, `GalleryTile` for the box it paints — so a tile cannot be
 * reserved at one height and drawn at another.
 */
export function captionHeightForPath(
  heights: CaptionStripHeights,
  path: string,
  estimatedLines: number,
): number {
  return galleryCaptionHeightFor(heights.get(path), estimatedLines)
}

export interface GalleryCaptionMeasure {
  /** `path` → painted `.gv-chips` height. Reactive; one write per frame, max. */
  readonly heights: Ref<ReadonlyMap<string, number>>
  /**
   * Function ref for a tile's `.gv-chips`. Pass it straight down
   * (`GalleryTile`'s `stripRef`); Vue calls it with the element on mount and with
   * `null` on unmount, and this one function covers register, re-register and
   * unregister.
   */
  register(element: Element | null, path: string): void
  /**
   * Drop every reading and re-observe whatever is still mounted. A density change
   * does NOT re-create the tiles — their `:key` is `path` — so their refs are
   * never re-invoked, and clearing without re-observing would leave the wall
   * permanently unmeasured. A page change needs this too, and gets it from the
   * same call.
   */
  invalidate(): void
}

const EMPTY: CaptionStripHeights = new Map()

/**
 * `.gv-chips` has no padding, no border and no scrollbar, so `contentRect.height`
 * IS its border box. `contentBoxSize` would say the same thing with three more
 * fallbacks to get wrong.
 */
function readingOf(entry: ResizeObserverEntry): number {
  return entry.contentRect.height
}

export function useGalleryCaptionMeasure(): GalleryCaptionMeasure {
  const heights = shallowRef<CaptionStripHeights>(EMPTY)
  /** Where a reading arrives before the frame that publishes it runs. */
  const staged = new Map<string, number>()
  /** Both directions of the element↔tile association; one tile, one strip. */
  const byPath = new Map<string, Element>()
  const byElement = new Map<Element, string>()

  let frame: number | null = null

  function schedule(): void {
    if (frame !== null) return
    frame = requestAnimationFrame(() => {
      frame = null
      const incoming = new Map(staged)
      staged.clear()
      const next = mergeStripHeights(heights.value, incoming)
      if (next === heights.value) return
      heights.value = next
    })
  }

  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const path = byElement.get(entry.target)
      if (path === undefined) continue
      staged.set(path, readingOf(entry))
    }
    schedule()
  })

  function forget(path: string): void {
    staged.delete(path)
    heights.value = dropStripHeight(heights.value, path)
  }

  function register(element: Element | null, path: string): void {
    const previous = byPath.get(path)
    if (previous !== undefined) {
      observer.unobserve(previous)
      byElement.delete(previous)
      byPath.delete(path)
    }
    if (element === null) {
      forget(path)
      return
    }
    byPath.set(path, element)
    byElement.set(element, path)
    observer.observe(element)
  }

  function invalidate(): void {
    observer.disconnect()
    heights.value = EMPTY
    staged.clear()
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    for (const element of byPath.values()) observer.observe(element)
  }

  onBeforeUnmount(() => {
    observer.disconnect()
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    staged.clear()
    byPath.clear()
    byElement.clear()
    heights.value = EMPTY
  })

  return { heights, register, invalidate }
}
