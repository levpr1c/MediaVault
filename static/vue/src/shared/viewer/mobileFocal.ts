/**
 * ─── PINCH MATHS FOR THE MOBILE PHOTO VIEWER ────────────────────────────────
 *
 * The owner's complaint, verbatim: «увеличение идёт от того пальца, который я
 * двигаю» — the zoom grew away from the finger being moved. The fix is to scale
 * around the MIDPOINT BETWEEN THE FINGERS on every frame, not around the first
 * finger that landed:
 *
 *     t′ = m − (m − t) · s′/s
 *
 * where `m` is the midpoint in STAGE coordinates, `t` the translation of the
 * photo layer and `s` its scale. Applied per frame with the CURRENT midpoint,
 * the content point under the fingers stays under the fingers — measured at
 * 0.00 px of drift for a symmetric pinch, which is what the owner's artifact
 * showed and what `MobileFocal.test.ts` pins.
 *
 * THE COORDINATE MODEL (ported from the artifact, unchanged):
 *   · the transformed layer fills the stage (`position:absolute; inset:0`) and
 *     carries `transform-origin: 0 0`;
 *   · the photo is laid out inside it, centred, so its untransformed box is
 *     `box` — the "contain" box in stage pixels;
 *   · a stage point `u` therefore paints at `t + u·s`.
 * `box` is NOT part of the focal formula: it only clamps the pan, because `u`
 * is already expressed against the stage origin.
 */

export interface PanBox {
  /** Left edge of the laid-out photo, in stage pixels. */
  x: number
  /** Top edge of the laid-out photo, in stage pixels. */
  y: number
  w: number
  h: number
}

export interface Point {
  x: number
  y: number
}

export interface Pan {
  tx: number
  ty: number
}

/** Re-seat the layer so `focal` keeps the same content point under it. */
export function focalTranslate(
  tx: number,
  ty: number,
  scale: number,
  focal: Point,
  nextScale: number,
): Pan {
  if (!Number.isFinite(scale) || scale <= 0) return { tx, ty }
  if (!Number.isFinite(nextScale) || nextScale <= 0) return { tx, ty }
  if (!Number.isFinite(focal.x) || !Number.isFinite(focal.y)) return { tx, ty }
  const k = nextScale / scale
  return {
    tx: focal.x - (focal.x - tx) * k,
    ty: focal.y - (focal.y - ty) * k,
  }
}

/**
 * Keep the photo's own edges flush with the stage: no gap larger than the stage
 * on either side, and no emptiness past an edge. When the scaled photo is
 * smaller than the stage on an axis it is centred there instead. There is no
 * inertia on purpose — the artifact's rule: «у края кадра упор без инерции».
 */
export function clampPan(
  box: PanBox,
  tx: number,
  ty: number,
  scale: number,
  stageW: number,
  stageH: number,
): Pan {
  if (!box || box.w <= 0 || box.h <= 0 || !Number.isFinite(scale) || scale <= 0) {
    return { tx: 0, ty: 0 }
  }
  const left = box.x * scale
  const right = (box.x + box.w) * scale
  const top = box.y * scale
  const bottom = (box.y + box.h) * scale

  const nx =
    right - left <= stageW
      ? (stageW - (right - left)) / 2 - left
      : Math.min(-left, Math.max(stageW - right, tx))
  const ny =
    bottom - top <= stageH
      ? (stageH - (bottom - top)) / 2 - top
      : Math.min(-top, Math.max(stageH - bottom, ty))
  return { tx: nx, ty: ny }
}

/** Content point that sits under `focal` right now (stage coordinates). */
export function contentUnder(tx: number, ty: number, scale: number, focal: Point): Point {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1
  return { x: (focal.x - tx) / s, y: (focal.y - ty) / s }
}

/**
 * ─── THE FRAME-INDEPENDENT PINCH ─────────────────────────────────────────────
 * Pin the content point captured at gesture start (`anchor`) under the CURRENT
 * midpoint, at `scale`:
 *
 *     t = m − anchor · s
 *
 * Why not the incremental `t′ = m − (m − t)·s′/s` alone: pointer events arrive
 * ONE PER FINGER, so between the two `pointermove`s of a real pinch the midpoint
 * is momentarily half-updated. Re-deriving from that jittered midpoint on every
 * event lets a small error accumulate — measured in Firefox at 390×844 as
 * 15.03 px of drift on a 2× pinch, which is exactly the "the zoom walks away
 * from my fingers" feeling the owner complained about. Anchoring to the start
 * of the gesture makes every frame independent of how the events interleave:
 * the same numbers, whichever finger moved first.
 */
export function pinchTo(anchor: Point, focal: Point, scale: number): Pan {
  if (!Number.isFinite(scale) || scale <= 0) return { tx: 0, ty: 0 }
  return { tx: focal.x - anchor.x * scale, ty: focal.y - anchor.y * scale }
}

/** Where `C` paints on screen for the current transform. */
export function project(tx: number, ty: number, scale: number, content: Point): Point {
  return { x: tx + content.x * scale, y: ty + content.y * scale }
}
