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
  /**
   * Read every registered strip RIGHT NOW and publish the map. Returns the map
   * that is now live.
   *
   * `entries`, when given, is measured INSTEAD of the registry: the wall hands
   * over the `path → strip` pairs it can see in the DOM this instant. See the
   * argument on the implementation — a page change leaves the registry describing
   * the page that just left.
   *
   * WHY THIS EXISTS. After a page change the strips of the new page have never
   * been seen by the observer, so the packer has to place it with
   * `galleryCaptionHeightFor(undefined, lines)` — an estimate. Two to four frames
   * later the observer delivers the truth and the wall repacks, moving up to 46px
   * AFTER the flight has already resolved (`below`, `l`, 90 tiles, 1440x900). The
   * re-pack is not the flight's fault and cannot be hidden behind the veil
   * either: the card's clip edge is sharp, so a blurred card that jumps is a card
   * that jumps.
   *
   * It can, however, be read in the frame it mounts. `caption height = f(tile
   * width, this tile's chips)` and a page change changes neither, so the value
   * read here is the value the observer would have delivered — the reader is not
   * getting an approximation, it is getting the same number earlier (see the
   * ONE-PASS INVARIANT at the top of this file).
   *
   * COST: one forced layout of the wall. The patch that mounted these strips has
   * already dirtied style and layout, so the first read flushes it and the other
   * reads come from that same flush.
   */
  measureNow(entries?: Iterable<readonly [string, Element]>): CaptionStripHeights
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

  /**
   * The scale the card owning `element` is currently painted at, as a divisor.
   *
   * A strip lives inside `.gv-tile`, and during a flight `.gv-tile` carries ONE
   * uniform `scale()` (`--gv-scale`). `getComputedStyle(tile).transform` therefore
   * reports either `none` or a `matrix(a, b, c, d, e, f)` whose first column is
   * the scaled basis vector, and the uniform factor is `hypot(a, b)` (with `b`
   * always 0 in this flight, it is `|a|`).
   *
   * Everything unrecognised resolves to 1 — a strip with no `.gv-tile` ancestor
   * (a unit harness), a `none`, a 2D matrix we cannot read, a zero/NaN factor.
   * Dividing by a bad number is worse than not dividing: it would publish a
   * height no layout ever had and repack the wall for it.
   */
  function scaleOf(element: Element): number {
    const tile = element.closest('.gv-tile')
    if (tile === null) return 1
    const transform = getComputedStyle(tile).transform
    if (transform === '' || transform === 'none') return 1
    const body = /^matrix\(([^)]+)\)$/.exec(transform)?.[1]
    if (body === undefined) return 1
    const parts = body.split(',').map((part) => Number(part.trim()))
    const a = parts[0]
    const b = parts[1]
    if (a === undefined || b === undefined) return 1
    const scale = Math.hypot(a, b)
    return Number.isFinite(scale) && scale > 0 ? scale : 1
  }

  /**
   * The synchronous read. Deliberately NOT routed through `schedule()` and it
   * never touches `staged`: this is a publish NOW, and a later observer delivery
   * carrying the same numbers folds into a map that already holds them, so
   * `mergeStripHeights` hands back the same object and nothing repacks.
   *
   * ── THE SWAP FRAME IS A SCALED FRAME, SO THE RECT IS DIVIDED ────────────────
   * This runs inside `peak`, where every card is at `scale(var(--gv-scale))`
   * (~0.9). `getBoundingClientRect()` returns the TRANSFORMED box, so the strip
   * on screen is 0.9× its layout height; the observer, which delivers at rest,
   * reports the layout height. Reading the rect raw therefore publishes
   * `0.9 × truth`, and the moment the cards expand back to scale 1 the observer
   * reports the true height, `mergeStripHeights` produces a NEW map and the
   * packer runs again.
   *
   * That is measured, not feared (Firefox 158, 1440x900, `below`, `l`, 90 tiles,
   * live :5050): with the raw rect the settle did not remove the jump — each
   * card's `--gv-y` changed THREE times per page change, the wall still moved by
   * 46px during `arrive`, and tiles overlapped by 46px for four frames after
   * landing. The ONE-PASS INVARIANT (top of this file) is a statement about the
   * LAYOUT box; the transformed box is a different quantity, so the scale is
   * divided out and the number published here is the number the observer will
   * deliver at rest. Do not delete the division as noise.
   *
   * ── WHY IT TAKES ENTRIES: THE REGISTRY IS STALE ON A PAGE CHANGE ────────────
   * `GalleryGrid` keys its tiles by SLOT (`:key="slot.key"`, the index in the
   * page), not by path — that is what lets a surviving `<button class="gv-tile">`
   * keep its DOM node across a page change. The consequence is that the
   * `:strip-ref` function ref is NOT re-invoked when the page changes, so `byPath`
   * still maps the PREVIOUS page's paths to these very elements. Measuring it
   * would file real heights under paths that are no longer on screen, publish a
   * map that describes nothing visible, and leave the packer on the estimate —
   * measured live as `--gv-y` taking three distinct values per card per page
   * change, with 46px of overlap across the whole of `arrive` and four frames
   * after landing.
   *
   * So the wall passes the pairs read from the DOM it has just rendered, and that
   * argument — not the bookkeeping — is what makes this read exact. The no-argument
   * form stays as the honest fallback (observer-delivered state, unit harnesses).
   */
  function measureNow(entries?: Iterable<readonly [string, Element]>): CaptionStripHeights {
    const incoming = new Map<string, number>()
    for (const [path, element] of entries ?? byPath) {
      // `.gv-chips` has no padding, border or scrollbar, so its border box is its
      // content box and the rect is the same quantity `contentRect.height`
      // reports above — once the card's scale is removed.
      const rect = element.getBoundingClientRect().height
      incoming.set(path, rect / scaleOf(element))
    }
    const next = mergeStripHeights(heights.value, incoming)
    if (next !== heights.value) heights.value = next
    return next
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

  return { heights, register, invalidate, measureNow }
}
