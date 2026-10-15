/**
 * Preview aspect ratio — the 9:21 rule.
 *
 * PURE AND SIDE-EFFECT-FREE. No `.vue`, no Pinia, no `window`, no DOM, no
 * timers, no `Math.random`, no `Date.now`. Same input ⇒ same output, forever.
 *
 * ── THE RULE ────────────────────────────────────────────────────────────────
 * The brief (todo 5a): "Preview keeps its source aspect ratio; anything taller
 * than 9:21 is top-cropped to 9:21. Not applied in Fixed mode."
 *
 * Decoded, and this is the part that is easy to invert:
 *   • the ratio is `width / height`, so `9:21` is `9 / 21 ≈ 0.428571`;
 *   • "taller than 9:21" means `height > width · 21/9`, i.e. `w/h` is SMALLER
 *     than `9/21` — a 9:24 (0.375) and a 9:120 (0.075) are both *below* it;
 *   • therefore the clamp is a FLOOR (`Math.max`), never a cap.
 *
 * Writing `Math.min` here is the single most likely bug in the whole build: it
 * turns "9:16 passes through untouched" into "9:16 is destroyed and everything
 * wide becomes 9:21", and the failure is invisible on a screenshot of mostly
 * portrait art. `thumb-ratio.spec.ts` pins the direction with 9:24 / 9:120 and
 * the failure is demonstrated by inverting the clamp there.
 *
 * ── WHY 0.428571 AND NOT THE REFERENCE GALLERY'S 0.55 ────────────────────────
 * The real gallery clamps to `ASPECT_MIN = 0.55`
 * (`MediaVault/static/vue/src/components/masonryWallLayout.ts:15`, used by
 * `clampAspect` at `:70-79`). That number exists to bound CSS grid-row spans
 * there, not to describe a preview crop. This mockup's brief mandates 9:21, so
 * the floor here is `9/21`. The divergence is DELIBERATE and is recorded here
 * so an implementer reading the reference does not "fix" it back to 0.55.
 *
 * ── THE EPSILON ─────────────────────────────────────────────────────────────
 * A 9:21 source measured at large pixel sizes (e.g. 1080×2520) yields a `w/h`
 * that differs from `9/21` in the last ULPs. Without a tolerance, that noise
 * would decide whether the item is floored or passed through, and the answer
 * would change with the source resolution — a layout that shifts when the seed
 * changes. So the floor is `RATIO_FLOOR - EPSILON`: the clamp may fall at most
 * one epsilon below the nominal ratio, which is far below anything renderable,
 * and it makes "exactly 9:21" stable at every scale.
 */

/** The 9:21 preview floor: `width / height` for a 9-wide, 21-tall frame. */
export const RATIO_FLOOR = 9 / 21

/**
 * Fallback for media with no usable intrinsic size (`0×0` probe files — the
 * seed emits six of them deliberately). Square is the safe neutral: it claims
 * neither portrait nor landscape, and it never trips the 9:21 floor.
 */
export const DEFAULT_RATIO = 1

/** Tolerance around {@link RATIO_FLOOR} so float noise cannot flip the rule. */
export const EPSILON = 1e-6

/**
 * The display ratio for one media item, already capped for preview.
 *
 * @param width  Intrinsic pixel width.  Non-finite or `≤ 0` ⇒ {@link DEFAULT_RATIO}.
 * @param height Intrinsic pixel height. Non-finite or `≤ 0` ⇒ {@link DEFAULT_RATIO}.
 * @returns `width / height` when that is at least `RATIO_FLOOR - EPSILON`;
 *          otherwise the floor. Never `NaN`, never negative, never `Infinity`.
 *
 * The returned value is what the layout packer divides by, so the 9:21 top-crop
 * is performed by SIZING THE BOX at the capped ratio and letting `object-fit:
 * cover` with `object-position: top` reveal the top of a taller source — not by
 * re-measuring anything at paint time.
 */
export function getThumbRatio(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return DEFAULT_RATIO
  if (width <= 0 || height <= 0) return DEFAULT_RATIO
  return Math.max(width / height, RATIO_FLOOR - EPSILON)
}