/**
 * Wall geometry: measure the container, cap every tile's ratio, pack the boxes.
 *
 * ── THE PACKER IS THE GALLERY'S, NOT A COPY ─────────────────────────────────
 * `views/gallery/core/layout/masonry.ts` is the LIVE wall packer of this project:
 * `index % columns` round-robin into ABSOLUTE boxes, emitted in index order, so
 * DOM order equals visual row-major order. Re-implementing that here would be a
 * second packer that can disagree with the first — and the project has already
 * thrown away four gallery generations to that argument. So this file owns only
 * what the packer's docstring says is the CALLER's job: measuring a width, capping
 * the ratios, and reserving the caption band's height.
 *
 * ── UNKNOWN ASPECT: THE GALLERY'S OWN ANSWER ────────────────────────────────
 * A wall post carries no `width`/`height` — unlike a gallery row, which does. So
 * the ratio starts at `getThumbRatio(0, 0)` = `DEFAULT_RATIO` = 1 (square), the
 * same neutral the gallery uses for a `0/0` file, and is REPLACED by the image's
 * own `naturalWidth/naturalHeight` once it decodes, still through
 * `getThumbRatio` — which applies the 9:21 floor, so a comic-strip-tall picture is
 * top-cropped by sizing its box, not by re-measuring anything at paint time.
 *
 * The ratchet is one-way and idempotent: a report for a ratio already known is
 * dropped, so a re-render cannot repack. A tile that never loads keeps the square,
 * which is honest — nothing was learned about it.
 *
 * ── THE CAPTION BAND IS RESERVED, THEN MEASURED ─────────────────────────────
 * Every tile carries its tag strip BELOW the photograph (owner: «теги под фото»),
 * and absolute boxes know nothing about content that hangs beneath them. The
 * packer has a field for exactly this (`MasonryOptions.extraHeights`), so the band
 * is reserved before the next tile in that column is placed.
 *
 * Before the first painting there is nothing to measure, so `CAPTION_FALLBACK`
 * (one chip row + its margin) is reserved. `measureCaptions()` then reads the real
 * painted strip of every mounted tile and reports it. The loop is safe because the
 * band's height depends on the tile's WIDTH, which the packer owns and a height
 * change cannot alter: the second pass measures the same numbers the first one
 * produced, and the third report changes nothing and therefore stops.
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue'

import { computeMasonry, type Placement } from '@/mediavault/views/gallery/core/layout/masonry'
import { DEFAULT_RATIO, getThumbRatio } from '@/mediavault/views/gallery/core/preview/thumb-ratio'

/**
 * Desired tile width.
 *
 * The gallery offers S/M/L (160/220/300) because its wall is browsed for a long
 * time and density is a preference. This wall is a CHECK — «what is new» is read
 * once and left — so it carries no density control and splits the difference: 260
 * lands 5 columns at 1440px, which is enough to see a mixed selection at a glance
 * without shrinking a portrait post into a stamp.
 */
export const WALL_TARGET_WIDTH = 260

/**
 * The caption band reserved before any measurement: one 18px chip line plus the
 * strip's 2px `margin-top` and 2px of tile padding. Deliberately ONE row rather
 * than a generous guess — an over-reserve is a visible gap under every tile whose
 * tags fit on one line, which is most of them.
 */
export const CAPTION_FALLBACK = 22

export interface UseWallLayout {
  /** Bind through `setContainer`; the composable owns the observer, not the ref. */
  containerRef: Ref<HTMLElement | null>
  setContainer: (element: unknown) => void
  width: Ref<number>
  columns: ComputedRef<number>
  containerHeight: ComputedRef<number>
  placements: ComputedRef<readonly Placement[]>
  /** The display ratio for one post key, already capped at 9:21. */
  ratioOf: (key: string) => number
  /** The image decoded: record its real aspect and repack, once. */
  reportRatio: (key: string, width: number, height: number) => void
  /** Painted band height per post key. Missing entries fall back to {@link CAPTION_FALLBACK}. */
  captionHeights: Ref<Record<string, number>>
  captionFor: (key: string) => number
  /** Read every mounted tile's strip. Called after a render, never from a template. */
  measureCaptions: () => void
  /**
   * Watch the mounted strips with ONE `ResizeObserver`, so a strip that reflows
   * without the wall re-rendering still reports its new height.
   *
   * This is not belt-and-braces: the first measurement runs before the webfont has
   * settled, and `Medeo Sans` reports different metrics from the fallback, so a
   * caption can gain a ROW after it was reserved. Measured live at 1440x900: three
   * of eight tiles painted their `+N` chip one row below the band the packer had
   * reserved. A host reflow (a scrollbar appearing) does the same thing.
   */
  observeCaptions: () => void
  /** Forget every measurement — a width or column change invalidates all of them. */
  invalidateCaptions: () => void
}

export interface WallLayoutInput {
  /** Post keys in render order; a mismatch with `ratios` is the caller's bug. */
  keys: ComputedRef<readonly string[]>
}

export function useWallLayout(input: WallLayoutInput): UseWallLayout {
  const containerRef = ref<HTMLElement | null>(null)
  const width = ref(0)
  const captionHeights = ref<Record<string, number>>({})
  /** Key → capped display ratio. Only entries an image reported; the rest answer 1. */
  const measuredRatios = ref<Record<string, number>>({})

  let observer: ResizeObserver | null = null
  let stripObserver: ResizeObserver | null = null

  function ratioOf(key: string): number {
    return measuredRatios.value[key] ?? DEFAULT_RATIO
  }

  function reportRatio(key: string, imageWidth: number, imageHeight: number): void {
    // The one-way ratchet: an unchanged answer returns the same object, so Vue
    // schedules no render and the wall cannot repack in a loop.
    const next = getThumbRatio(imageWidth, imageHeight)
    if (measuredRatios.value[key] === next) return
    measuredRatios.value = { ...measuredRatios.value, [key]: next }
  }

  function captionFor(key: string): number {
    return captionHeights.value[key] ?? CAPTION_FALLBACK
  }

  const ratios = computed<readonly number[]>(() => input.keys.value.map(ratioOf))
  const extraHeights = computed<readonly number[]>(() => input.keys.value.map(captionFor))

  const geometry = computed(() =>
    computeMasonry(ratios.value, {
      containerWidth: width.value,
      targetWidth: WALL_TARGET_WIDTH,
      extraHeights: extraHeights.value,
    }),
  )

  const placements = computed<readonly Placement[]>(() => geometry.value.placements)
  const columns = computed<number>(() => geometry.value.columns)
  const containerHeight = computed<number>(() => geometry.value.containerHeight)

  function measureNow(): void {
    const wall = containerRef.value
    if (wall === null) return
    const next: Record<string, number> = {}
    let changed = false
    for (const tile of wall.querySelectorAll<HTMLElement>('[data-key]')) {
      const key = tile.dataset.key
      if (key === undefined || key === '') continue
      const strip = tile.querySelector<HTMLElement>('[data-chip-strip]')
      if (strip === null) continue
      // `getBoundingClientRect` rather than `offsetHeight`: fractional heights are
      // what the box actually occupies, and rounding here is a 0.5px overlap per
      // row once the numbers are added up.
      const height = strip.getBoundingClientRect().height
      // happy-dom and a collapsed layout both answer 0 — a non-answer, not a
      // measurement. Keeping the fallback is the only honest reading.
      if (!Number.isFinite(height) || height <= 0) continue
      next[key] = Math.ceil(height)
      if (captionHeights.value[key] !== next[key]) changed = true
    }
    // A map identical to the last one is not written: it would repack the wall for
    // numbers that are already on screen. An empty map is a page with nothing
    // mounted, and keeping the old one would reserve bands for tiles that are gone.
    if (changed) captionHeights.value = next
  }

  function invalidateCaptions(): void {
    captionHeights.value = {}
  }

  /**
   * Attach (and re-attach) the strip observer.
   *
   * Called from the view's post-render step, NOT from `measureNow`: a disconnect +
   * observe inside the observer's own callback would re-arm it every time it fired.
   */
  function observeCaptions(): void {
    const wall = containerRef.value
    if (wall === null || typeof ResizeObserver === 'undefined') return
    stripObserver ??= new ResizeObserver(() => {
      measureNow()
    })
    stripObserver.disconnect()
    for (const strip of wall.querySelectorAll('[data-chip-strip]')) stripObserver.observe(strip)
  }

  function measure(): void {
    const element = containerRef.value
    if (element === null) return
    const measured = element.clientWidth
    if (Number.isFinite(measured) && measured > 0 && measured !== width.value) {
      // A width change re-lays every strip, so the readings on file describe a
      // layout that no longer exists.
      width.value = measured
      invalidateCaptions()
    }
  }

  function setContainer(element: unknown): void {
    const next = element instanceof HTMLElement ? element : null
    if (next === containerRef.value) return
    observer?.disconnect()
    observer = null
    stripObserver?.disconnect()
    stripObserver = null
    containerRef.value = next
    if (next === null) {
      width.value = 0
      invalidateCaptions()
      return
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(() => {
      measure()
    })
    observer.observe(next)
  }

  return {
    containerRef,
    setContainer,
    width,
    columns,
    containerHeight,
    placements,
    ratioOf,
    reportRatio,
    captionHeights,
    captionFor,
    measureCaptions: measureNow,
    observeCaptions,
    invalidateCaptions,
  }
}
