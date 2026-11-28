/**
 * Long-page pan — the geometry of the hover pan for a TALL STILL.
 *
 * PURE AND SIDE-EFFECT-FREE. No `.vue`, no Pinia, no `window`, no DOM, no
 * ResizeObserver, no timers, no `Math.random`, no `Date.now`. Same input ⇒ same
 * output, forever. The numbers it returns are written straight into two custom
 * properties by `GalleryTile.vue`; nothing here touches a style.
 *
 * ── WHAT THE FEATURE IS ─────────────────────────────────────────────────────
 * A tile whose source is a long page (a manga / webtoon strip) currently shows
 * only its FIRST SLICE, because the preview pipeline centre-crops every source
 * taller than 21:9 down to 21:9 (`src/app/services/thumbnail.py:34-58`, bound
 * `_THUMB_RATIO_LIMIT = 21/9` in `config.py:157`). Hovering such a tile pans the
 * ORIGINAL vertically inside the tile, the same idea as the muted video preview
 * that already exists for `type='video'`.
 *
 * The pan runs on the original and never on the preview, and that is not a
 * preference: the served preview has already been cropped to 21:9 on the server,
 * so the rest of the page IS NOT IN THOSE BYTES. Panning a preview would pan a
 * rectangle that no longer contains the page. The decode is the one the hover
 * pipeline already performs (`use-hover-preview.ts`, `OriginalRegistry`, the
 * dwell, the crossfade, the page-wide cap) — this module adds no loader.
 *
 * ── THE THRESHOLD, AND WHY IT IS 3 AND NOT LOWER ────────────────────────────
 * `PAN_MIN_ASPECT = 3` on `height / width`. Two separate arguments, and the
 * second is the one that fixes the number:
 *
 *  1. Everything above 21/9 ≈ 2.333 is a file the SERVER CROPPED, so it is
 *     "exactly the class of file whose tile shows only its first slice". That
 *     bound is therefore the floor of the sensible range, not the threshold:
 *     an image at 2.34 is a tall photograph that still reads as a picture, and
 *     it has lost one row of pixels.
 *  2. The pan's own arithmetic is what picks 3. A tile box is at most 21:9 tall,
 *     i.e. `0.4286 × width` (`core/preview/thumb-ratio.ts` floors the ratio at
 *     `9/21`), so a source of aspect `A` renders `A / 0.4286 ≈ 2.33·A` box
 *     heights of overflow. At the crop bound that is already 5.4 box heights —
 *     a long pan for a picture nobody would call a page. `3.0` is the first
 *     round number that means "the page is at least three times its own width",
 *     which is where the tile visibly holds a FRAGMENT: a 3:1 strip at a 220px
 *     column shows ~14 % of the file. It also excludes every landscape photo and
 *     every ordinary portrait page by a wide margin (the corpus is 80 % at
 *     0.6–0.95), so the feature fires on strips and on nothing else.
 *
 * Measured on the live DB (2026-11-23, 3006 rows): 15 images clear 3.0. The
 * tallest is 1280 × 38293 (aspect 29.92) and the shortest is 850 × 4900 (5.76).
 *
 * ── THE SPEED: 320 px/s ON THE SCALED IMAGE ─────────────────────────────────
 * "Scaled" is the whole point: the pan travels CSS pixels of the RENDERED
 * element (`boxWidth × aspect` tall), never the source's natural pixels, so a
 * 396px-wide strip and a 2240px-wide one scroll at the same apparent speed. At
 * 240 px/s the content moves 2.5 tile-heights per second at the default wall
 * (a ~95px-tall, 21:9 box in a 220px column), which reads as a deliberate skim
 * of the page rather than as a flick.
 *
 * ── AND WHY THE DURATION IS CAPPED ──────────────────────────────────────────
 * The duration is `distance / speed`, so it is proportional to the overflow and
 * a taller page pans for longer — that is the requested behaviour, and it is
 * what stops a 4 000px page from moving at the speed of a 40 000px one. But
 * proportionality alone would make the corpus' 6 535px pan take 33 s PER LEG, so
 * the leg is clamped to `[2.6s, 14s]`. The clamp raises the effective speed on
 * the very longest files instead of letting the preview become a minute-long
 * wait; the worst case in this corpus is 467 px/s, and the typical strip
 * (aspect ≈ 13 at a 220px column, 2 821px of overflow) lands at the ceiling and
 * pans in 14 s.
 *
 * ── WHAT THIS MODULE DOES NOT DECIDE ────────────────────────────────────────
 * The loop, the hold at each end and the transform property all live in
 * `ui/GalleryTile.vue` as CSS, because they are paint: one `@keyframes` on
 * `transform: translate3d`, inside a `prefers-reduced-motion: no-preference`
 * gate, driven by `[data-state='ready']`. This file only answers "is this a
 * long page, how far does it travel, and how long does one leg take".
 *
 * ── WHY `fit` IS AN INPUT ───────────────────────────────────────────────────
 * In `fixed` + `contain` the whole file already fits the square cell, so there
 * is no overflow to reveal and a pan would be a pan of nothing. `contain` is
 * therefore rejected here rather than in the stylesheet: it is a fact about the
 * geometry this module computes, and a tile that asked for a plan would get
 * `null`, which is the same answer as "not long".
 */

import type { Fit, GalleryFile } from '../types'

/**
 * `height / width` above which a still is a PAGE rather than a picture. See the
 * header: above 21/9 it is server-cropped; 3.0 is where the tile holds a
 * fragment and the pan is unambiguously a pan.
 */
export const PAN_MIN_ASPECT = 3

/** CSS pixels per second of the RENDERED image — the speed the eye sees.
 *
 * 240, and the history matters because both neighbours were tried on the live
 * wall (1440×900, a 220px column, a typical page is ~2 380 px of travel):
 * 200 px/s made one leg 11.9 s (too long — «средняя скорость» is not "hold the
 * hover for half a minute"), 320 px/s made it 7.4 s (owner, 2026-11-28: «чуть
 * медленнее»). 240 sits between them at 9.9 s per leg, which reads as a slow
 * skim rather than either a wait or a flick.
 */
export const PAN_SPEED_PX_PER_S = 240

/** Floor for one leg, so a barely-long source still reads as motion. */
export const PAN_MIN_DURATION_MS = 2600

/**
 * Ceiling for one leg. Proportionality would make the corpus' longest strip
 * (6 535px of overflow at a 220px column) take 20s even at 320 px/s; this is
 * where that becomes a skim instead of a wait. Note the honest cost of a
 * ceiling: past it the speed is no longer constant, and the longest strip pans
 * at ~467 px/s while an ordinary page pans at 240.
 */
export const PAN_MAX_DURATION_MS = 14000

/** One tile's pan: how far the rendered original travels, and how long one leg takes. */
export interface PanPlan {
  /** Positive CSS pixels the original is translated upward, `0` when there is no overflow. */
  readonly distancePx: number
  /** Duration of ONE leg (top → bottom); the tile alternates, so a loop is twice this. */
  readonly durationMs: number
}

/** The three fields the test needs and nothing else, so a fixture stays cheap. */
type StillShape = Pick<GalleryFile, 'type' | 'width' | 'height'>

/**
 * True when this row is a LONG STILL the pan should run on.
 *
 * A video is never one — the `<video>` IS its hover layer and the server does
 * not crop a clip's still (`services/thumbnail.py:46-51` preserves the clip's
 * ratio), so there is nothing hidden to pan to.
 *
 * `0/0` is NORMAL in this schema (the column default, and what a failed PIL
 * probe writes — `media_helpers.py:245`), so a non-positive pair is "unknown",
 * never "infinitely tall": the guard is the same two-part test the layout
 * modules use.
 */
export function isLongStill(item: StillShape): boolean {
  if (item.type !== 'image') return false
  if (!Number.isFinite(item.width) || !Number.isFinite(item.height)) return false
  if (!(item.width > 0) || !(item.height > 0)) return false
  return item.height / item.width >= PAN_MIN_ASPECT
}

/**
 * One leg's duration for `distancePx`, `distance / speed` clamped to
 * `[PAN_MIN_DURATION_MS, PAN_MAX_DURATION_MS]`.
 *
 * Total: a non-finite or non-positive distance answers the floor, so one bad row
 * cannot put `NaN` into a style string (which a browser drops silently).
 */
export function panDurationMs(distancePx: number): number {
  if (!Number.isFinite(distancePx) || !(distancePx > 0)) return PAN_MIN_DURATION_MS
  const raw = (distancePx / PAN_SPEED_PX_PER_S) * 1000
  return Math.min(PAN_MAX_DURATION_MS, Math.max(PAN_MIN_DURATION_MS, raw))
}

/**
 * The pan for one tile, or `null` when there is none.
 *
 * `boxWidth` / `boxHeight` are the MEDIA box in CSS pixels — the tile's own
 * `Placement` (`core/layout/masonry.ts`), which the packer computed from the
 * capped ratio and the column width. Nothing is measured: the rendered height of
 * the original at `width: 100%` is `boxWidth × item.height / item.width`, and the
 * travel is the difference between that and the box. `GalleryTile.vue` passes
 * those two numbers and writes the answer into `--gv-pan-distance` /
 * `--gv-pan-duration`.
 *
 * `null` for: a video, a source at or below the threshold, `0/0`, `contain` (the
 * whole file is already inside the box), and a non-positive box.
 */
export function planLongPagePan(
  item: StillShape,
  boxWidth: number,
  boxHeight: number,
  fit: Fit,
): PanPlan | null {
  if (fit !== 'cover') return null
  if (!isLongStill(item)) return null
  if (!Number.isFinite(boxWidth) || !(boxWidth > 0)) return null
  if (!Number.isFinite(boxHeight) || !(boxHeight > 0)) return null

  const renderedHeight = (boxWidth * item.height) / item.width
  const distancePx = renderedHeight - boxHeight
  if (!(distancePx > 0)) return null

  return { distancePx, durationMs: panDurationMs(distancePx) }
}
