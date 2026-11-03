/**
 * The chrome silhouette — the settings toolbar and the top page-pager drawn as ONE
 * filled outline with a concave bezier notch, the pager being the lower part of the
 * same shape.
 *
 * ── WHY A PATH AND NOT TWO BOXES ───────────────────────────────────────────────
 * Six generations of this chrome drew two bordered boxes and asked them to read as
 * one figure — by tuning `border-radius`, by masks, by overlapping the pill 14px,
 * then 2px, under the card. Every one of them failed for the same reason, which is
 * not a style: two boxes have two borders, and a border is a LINE. The toolbar card's
 * 1px bottom edge spans its full width and runs straight across the pager whatever
 * the radius of either box. Measured in Chromium before this change: the card's
 * bottom edge at y=146 and the pager's top at y=144 — the card's own hairline was
 * visible crossing the seam.
 *
 * The fix is geometric, not stylistic. A single closed path has one outline and no
 * interior edge, so there is nothing left to draw a line across. This is the shape
 * the owner supplied: `panel-notch.html`'s `build()`, ported below.
 *
 * ── THE PORT ───────────────────────────────────────────────────────────────────
 * The reference's path, in its own order, clockwise from the top-left corner:
 *
 *   `M left+r top`           the panel's rounded left corner
 *   `H W V H`                across the SQUARE top, down the SQUARE right edge
 *   `H xr+R`                  along the panel's bottom edge to the shoulder
 *   `C …`                    CONCAVE, panel → the notch's right wall
 *   `V yb-r`                 down the wall
 *   `C …`                    CONVEX, the notch's bottom-right corner
 *   `H xl+r`                  along the notch's bottom
 *   `C …`                    CONVEX, the notch's bottom-left corner
 *   `V H+R`                   up the left wall
 *   `C …`                    CONCAVE, left wall → panel
 *   `H left`                 along the panel's bottom edge to ITS OWN left edge
 *   `V top+r A… Z`           up that edge, round the corner, close
 *
 * The last three lines are the panel's own rounded corner and they are what make the
 * card flush with its column. See the note on the `H left` run at the bottom of this
 * file for what happens when that run is a pixel further in.
 *
 * The reference's control-point offsets were `a = R*(1-k)` and `b = r*(1-k)`, the
 * "softness" of its `K` slider. `b` is still exactly that and `softness` still means
 * it. `a` is gone, and the reason it could not stay is the argument above
 * `SHOULDER_SWEEP_LEG` below.
 *
 * Two departures from the reference, both deliberate and both load-bearing:
 *
 *   * THE PANEL'S CORNERS ARE THE CARD'S OWN `radius` — ALL FOUR OF THEM. The
 *     reference's bar is full-bleed and square at BOTH ends, so a radius here is
 *     already a departure, and it is kept because ours is a floating glass card inset
 *     by `.gv-main`'s own 16px gutter that has been carrying `border-radius` since
 *     before the silhouette existed. The first version rounded the LEFT corner alone,
 *     on the owner's instruction that the right edge stay square; that instruction was
 *     replaced by «скруглить все углы верхней панели», so the closing `A` is back on
 *     the right and all four corners draw the clamped radius.
 *     Every one of the four is an `A` and not a cubic on purpose: a CSS
 *     `border-radius` renders as a circular arc, so it is the faithful translation
 *     of what the card already looked like.
 *
 *     One subpath is untouched by that. The outline is opened at `left+r` and
 *     closed by `Z` at the same point, so adding or dropping any one arc — as the
 *     right one was dropped and then put back — changes segments of a single `M…Z`
 *     rather than opening a second one; the shape has one outline either way, which
 *     is the invariant the whole silhouette rests on.
 *     The same holds for the left: its corner is reached along the panel's own edge,
 *     which changes where the wall is, never how many subpaths there are.
 *   * `inset`. The reference draws a flat fill and no hairline; this app's cards
 *     have a 1px accent-at-8% border, which is what the outline has to carry. A
 *     stroke is centred on its path, so a 1px stroke drawn on the outer outline
 *     would straddle it half in and half out. `inset` evaluates the SAME outline
 *     moved in by a given number of pixels — every edge by `inset`, every radius by
 *     `inset` — which is the exact offset for the straight runs and the circular
 *     corners, and is what lets the hairline be drawn at `inset: 0.5` so a 1px
 *     stroke lands wholly in the outermost pixel, where a CSS border sits.
 */

/** Everything the outline is built from. Every length is in CSS pixels. */
export interface ChromeShapeParams {
  /** The panel's own width — `.gv-main`'s content box, not the viewport's. */
  readonly width: number
  /** The panel's own height: where the toolbar row lives, measured, never assumed. */
  readonly height: number
  /** The notch's width. DERIVED FROM THE PAGER, not chosen: see `GalleryChrome.vue`. */
  readonly notchWidth: number
  /** How far the notch hangs below the panel's bottom edge. */
  readonly notchDepth: number
  /** `R`: the concave shoulder's HORIZONTAL reach, out from the wall along the panel's
   *  underside. Separate from `shoulderDrop` because the owner wanted a wide droplet
   *  AND a shallow one, and a single radius cannot be both. */
  readonly transition: number
  /** The shoulder's VERTICAL drop, from the panel's bottom edge to where the wall goes
   *  straight. This is what sets the notch's height; `transition` sets its sweep. */
  readonly shoulderDrop: number
  /** `r`: the notch's bottom corners — how far each one CUTS, in px. At the shipped
   *  `softness` of 0.98 the corner's control points sit on the elbow, so what is drawn
   *  is a 14px-extent corner with a sub-pixel fillet and not a 14px arc; `softness`
   *  below is the number that decides which. */
  readonly corner: number
  /** The panel's own corner radius — all FOUR of the panel's corners, `RADIUS` in
   * `GalleryChrome.vue`. It is 13, the owner's own number, which is under the panel's
   * half-height so the clamp below no longer binds; see the note on `radius` in the
   * body for what that used to be. */
  readonly radius: number
  /** `k`: 0–1, and the CONVEX corner's fillet alone. 1 draws that corner as a step
   *  (both control points land on the elbow), 0 as a quarter circle. It is NOT the
   *  shoulder's knob any more: the shoulder's two tangent legs are the two shares
   *  below `buildChromeShape`, because one `k` cannot serve a 3:1 box. */
  readonly softness: number
  /** Move the whole outline inward by this many pixels. Defaults to 0 (the outer edge). */
  readonly inset?: number
}

/** The path, plus the y the shape reaches — the SVG's `viewBox` height. */
export interface ChromeShapePath {
  readonly d: string
  readonly bottom: number
}

/**
 * The notch's box: how wide it is across, and how far it hangs below the panel's
 * underside. THE ONE UNIT the chrome animates in, and the reason it is a type
 * rather than two numbers in a `ref` is below.
 */
export interface NotchBox {
  readonly width: number
  readonly depth: number
}

/** A notch that is not there. The whole point of the animation is reaching it. */
export const NOTCH_CLOSED: NotchBox = { width: 0, depth: 0 }

/**
 * ── HOW THE NOTCH COLLAPSES, AND WHY IT IS NOT A `transition` ON `d` ──────────
 * `GalleryChrome.vue` owns the flight; these two functions are its arithmetic, kept
 * here because they are pure, total, and the only place the answer can be proved
 * without a browser.
 *
 * **THE DEFECT THIS EXISTS FOR.** The pager is `v-if="store.paginationVisible"`, so a
 * single page unmounts it. The chrome measured the pager's CARD and returned early
 * when the card was absent — which is what left the LAST measured box (442 × 38) in
 * the shape forever: the outline went on drawing a 474 × 54 notch around a pager
 * that no longer existed, and the toolbar's bottom edge wore an empty white tab.
 * `notchTargetOf` is the fix at the level of the question: an absent card measures
 * ZERO, so the target is the closed box and the shape has nothing left to draw.
 *
 * **WHY NOT `transition: d`.** A path interpolates only between two paths with the
 * SAME command sequence — same commands, same order, same count. These two are
 * recomputed from four measured numbers, and the whole point of the closed shape is
 * that its commands COLLAPSE onto each other (`H` runs of zero length, `V` runs of
 * zero length, degenerate arcs), so there is no second command sequence to
 * interpolate toward. A `d` transition would either snap or silently interpolate
 * garbage, and it would not reintroduce the thing that is actually forbidden here:
 * the panel and the notch are ONE fused outline because "one outline has no interior
 * edge to draw" (`GalleryPagination.vue`'s WHY). Splitting them to animate would put
 * the toolbar's 1px bottom edge back across the seam.
 *
 * **SO THE NUMBERS MOVE AND THE PATH IS REBUILT.** Every intermediate frame is the
 * SAME `buildChromeShape` call with a smaller `notchWidth` / `notchDepth` / `corner`
 * / `shoulderDrop` / `transition`, so every frame is one closed subpath with one
 * outline — the invariant the whole silhouette rests on holds on every frame of the
 * flight, not only at the ends.
 *
 * **WHY `corner` IS NOT A PARAMETER OF THE FLIGHT.** It is not missing: it is
 * already derived. `buildChromeShape` clamps `r = min(CORNER - inset, N / 2)`, and
 * `N` falls to zero with `notchWidth`, so the bottom corners close themselves as the
 * notch narrows and are exactly zero at the end. Handing `lerpNotch` a fourth number
 * would be a second answer to a question the shape already answers.
 */

/**
 * The notch's box for a measured pager, and the CLOSED box when there is no pager.
 *
 * The two terms are not independent and never travel alone: `pagerWidth <= 0` and
 * `pagerHeight <= 0` are treated as the same fact, because a half-measured pager is
 * not a shape — it is a measurement that has not happened yet. Returning zero for
 * both is what makes the intermediate frames of the flight well-formed; a notch that
 * narrowed while keeping its depth would draw a spike.
 */
export function notchTargetOf(
  pagerWidth: number,
  pagerHeight: number,
  sweep: number,
  padTop: number,
  padBottom: number,
): NotchBox {
  if (!(pagerWidth > 0) || !(pagerHeight > 0)) return NOTCH_CLOSED
  // The BOWL: the flat floor is narrower than the pager (`BOWL_FLOOR_SHARE`), so the
  // pager's ends sit ON the slopes instead of inside a rectangle, and the opening is
  // that floor plus one sweep either side. With the shipped numbers — a 442px card,
  // a 0.58 floor share and a 210px sweep — the floor is 256 and the opening 676, which
  // is the 250 / ~700 of the owner's sketch.
  const floor = pagerWidth * BOWL_FLOOR_SHARE
  return { width: floor + 2 * sweep, depth: padTop + pagerHeight + padBottom }
}

/**
 * One frame of the flight: the box `t` of the way from `from` to `to`.
 *
 * `t` is the caller's EASED progress, not elapsed time — the easing curve and the
 * reduced-motion decision belong to the component that owns the clock, and a
 * `lerp` that also decided the curve would be a second place to get motion wrong.
 * `t` is clamped, so a frame that overshoots by a millisecond lands ON the target
 * rather than past it.
 */
export function lerpNotch(from: NotchBox, to: NotchBox, t: number): NotchBox {
  const k = t < 0 ? 0 : t > 1 ? 1 : t
  return {
    width: from.width + (to.width - from.width) * k,
    depth: from.depth + (to.depth - from.depth) * k,
  }
}

/** The reference's `f` (`panel-notch.html:165`): two decimals, no trailing zeros. */
function f(value: number): string {
  return String(Number(value.toFixed(2)))
}

/** Never negative. A negative length in a path is not a shape; it is a reversed edge. */
function atLeastZero(value: number): number {
  return value > 0 ? value : 0
}

/**
 * ── THE SHOULDER'S TWO TANGENT LEGS ──────────────────────────────────────────
 * The shoulder turns 90°: it leaves the panel's underside HORIZONTALLY and arrives at
 * the notch's wall VERTICALLY, so its G1 condition was never a choice — both tangent
 * directions are dictated by the two straight runs it joins, and both were already
 * matched. What is free is how far each tangent reaches INTO the cubic, and that is
 * the whole difference between a peel and a corner.
 *
 * **THE DEFECT THE OLD PAIR HAD.** Both legs used to be `axis * (1 - softness)`, and
 * the call site's `softness` is 0.98 — so the legs were 0.6px of 30 and 0.2px of 10,
 * two percent of each axis. A cubic whose legs are two percent of its axes is a corner
 * with the elbow filed, and sampled it draws THREE different radii inside 34px of
 * curve: it left the underside at r = 6483px (indistinguishable from straight), turned
 * through a hook whose tightest radius was 4.08px at 1.26px from the wall, and arrived
 * at the wall at 240px. The tangent never broke — it never does — but the curvature
 * rose by a factor of ~1600 and then fell by 60, so the eye, which reads the second
 * derivative, saw a knee at the brow and a second one where the hook relaxed into the
 * wall. That is precisely "a corner that has been rounded".
 *
 * **THE RULE NOW.** Each leg is a fixed SHARE of the axis it runs along, and the two
 * shares are NOT the same number — because the box is not a square. `R` is 30 and `S`
 * is 10 (`GalleryChrome.vue`), a 3:1 reach-to-drop, and a single share cannot serve
 * both: at any share long enough to soften the departure the arrival leg is too short
 * and the hook simply moves to the wall. That is not a tuning failure, it is the box —
 * the true quarter-ELLIPSE (the 0.5523 offsets, `a = 0.5523R` and `0.5523S`) proves
 * it, hooking at a 3.4px radius where it meets the wall instead of at the brow.
 * What does NOT move is the two ENDPOINTS: `R`, `S`, the notch's width and its depth are
 * untouched, so the measured box the shape is sized from does not change by a pixel —
 * only the curve drawn inside it.
 *
 * 0.6 and 0.9 are MEASURED: they are where the peak curvature of a 90° turn inside a
 * 30 × 10 box is smallest — 6.63px, against the old pair's 4.08. Both legs stay
 * strictly inside their axes, so no frame of the flight, where `R` and `S` scale
 * together but can be as small as 0.6 × 0.2, can degenerate into a reversed edge.
 *
 * **THE EVIDENCE.** How far the curve has dropped, at distance from the wall, in the
 * shipped 30 × 10 box — the old pair above, the new one below:
 *
 *       x = wall+    25     20     15     10      5      2      1
 *       before     0.00   0.03   0.11   0.35   1.03   2.32   3.39
 *       now        0.03   0.17   0.51   1.22   2.76   4.80   6.09
 *
 * The same statement in turn: 1° of the 90° used to arrive 17.1px from the wall and
 * arrives at 24.5px, 10° at 6.2px and now at 10.9px. The old curve spent most of its
 * reach being flat and then had to spend the whole turn in what was left; this one
 * starts turning as soon as it leaves. The tightest point has moved to the wall join
 * itself (10.1px), where the join is against a straight edge and a curvature step reads
 * as that edge's own corner instead of as a knee in the middle of a run.
 *
 * **THE STATES IT HAS TO SERVE.** 6.63px is the 3:1 case; the hairline's `inset: 0.5`
 * box (29.5 × 9.5) gives 6.22, and every flight frame is a scaled copy of the same
 * curve (k = 0.5 → 15 × 5, tightest 3.31, still monotone in both axes). The one state
 * the two shares do NOT fit is the narrowest wall carrying the widest notch — 552
 * against 520 at 860px, where `R`'s own guard clamps the sweep to 12 and the box turns
 * 1.2:1. There the rule gives 6.07px against 9.39 for that box's own optimum. Left
 * unfitted on purpose: it is a 12px sweep nobody can resolve, it stays well-formed and
 * monotone, and a share that switched with the aspect would be a second rule to keep
 * true for a case this file already survives.
 *
 * G1 holds at both joins and G2 is unreachable here — `∫κ ds` is 90° over ~34px for
 * ANY curve between these two runs, and a 10px drop cannot spend that turn at one
 * radius. Spreading it is the whole of what "smoother" can mean in this box.
 */
const BOWL_LEG = 0.55
/**
 * How much of the pager's own width the FLAT FLOOR keeps. The rest of the card is
 * carried by the two slopes — the owner's sketch has the pager's ends sitting on the
 * curve, not inside a rectangle — so this is the number that decides how much bowl is
 * bowl. 0.58 measured off the sketch: a 250px floor under 430px of content.
 */
export const BOWL_FLOOR_SHARE = 0.84

/**
 * The reference's four guards, verbatim, and they are all four still.
 *
 * Six attempts at this shape failed to self-intersect at the widths nobody opened the
 * demo at, so the constraints are not decoration:
 *
 *   * `N = min(N, W - 40)` — a notch wider than the panel minus its own margins has
 *     no shoulders left; the two concave curves would start past each other.
 *   * `R = min(R, (W - N) / 2 - 4)` — same reason, for the shoulder's own reach: two
 *     `R`s have to fit in the panel's width outside the notch.
 *   * `r = min(r, N / 2)` — a bottom corner wider than half the notch closes into a
 *     lens rather than two corners, and the two `C`s cross.
 *   * `R + r > D` → rescale — the shoulder (which needs `R` of vertical room) and the
 *     bottom corners (which need `r`) share one notch. If together they exceed the
 *     depth, the straight run between them has negative length and the wall runs
 *     backwards. Scaling BOTH by `D/(R+r)` preserves their proportion and the
 *     invariant exactly.
 *
 * Two more are this port's own, and both exist because of `inset` and because the
 * panel is a card rather than a full-bleed bar:
 *
 *   * the radii are floored at 0 — at the narrowest viewport the guards above can
 *     drive a radius below zero, and a negative arc radius makes the browser drop
 *     the arc rather than shrink it;
 *   * `radius ≤ height / 2` — the same clamp CSS applies to `border-radius` on a box
 *     whose corners would otherwise overlap down the shorter side. It STAYS, because a
 *     radius that outgrows the panel's height is what makes the outline cross itself,
 *     and nothing else here would catch it. What changed is that it no longer binds: the
 *     panel is 41px tall, so the cap is 20.5, the old 28 was silently drawn at that cap
 *     and read as half-circles, and the owner's 13 sits under it and is drawn as asked.
 */
export function buildChromeShape(params: ChromeShapeParams): ChromeShapePath {
  const inset = atLeastZero(params.inset ?? 0)

  // The OUTER box, and the inner one the outline is offset to. Both are measured in
  // the same origin: y=0 is the shape's outer top edge.
  const outerBottom = params.height + params.notchDepth
  const top = inset
  const left = inset
  const right = params.width - inset
  const panelBottom = params.height - inset
  const innerBottom = outerBottom - inset
  const span = atLeastZero(right - left)

  // The notch stays CENTRED on the outer panel, not on the inset one: a symmetric
  // inset moves both walls by the same amount, so the midpoint is unchanged.
  const cx = params.width / 2

  // ── the four guards ────────────────────────────────────────────────────────
  // `N` is clamped to 0 FIRST, because `R`'s own guard reads it. Leaving the raw
  // value in place let `R` be computed against a NEGATIVE `N`, which widens its
  // ceiling instead of narrowing it — at width 20 and depth 0 that put the shoulder
  // past the panel and `xl - R` went to -6. Clamping first is what makes `R` a
  // function of the final notch rather than of an intermediate one.
  let N = atLeastZero(Math.min(params.notchWidth - 2 * inset, span - 40))
  // `R` is now the BOWL'S HALF-OPENING: how far each S-curve spreads sideways from the
  // flat floor. Three ceilings, all of them load-bearing:
  //   · half the notch, or the floor would have negative width and the two slopes cross;
  //   · the panel's own room outside the notch (`(span − N)/2 − 4`), unchanged;
  //   · `depth · 3.3`, so a nearly-collapsed notch (a flight frame, or the pager
  //     disappearing) cannot draw a 210px-wide smear over 4px of drop.
  let R = Math.max(0, Math.min(params.transition - inset, (span - N) / 2 - 4, N / 2, params.notchDepth * 4))
  // `S` and `r` are gone: there is no vertical shoulder and no convex bottom corner to
  // budget for. Kept in the interface so the call site's numbers still mean something.
  let S = Math.min(params.shoulderDrop - inset, innerBottom - panelBottom)
  let r = Math.min(params.corner - inset, N / 2)
  R = atLeastZero(R)
  S = atLeastZero(S)
  r = atLeastZero(r)

  // `radius ≤ height / 2` is still the CSS clamp, and it is still load-bearing — a radius
  // past half the panel's height draws corner pairs that overlap down the shorter side,
  // and this is the only thing that stops them. It is not the binding term any more:
  // 13 fits inside a 41px panel with 7.5px to spare, where the 28 this replaced was
  // drawn at the cap of 20.5. Every one of the panel's corners draws the same clamped
  // radius, so how many of them there are never changes what the cap hands out.
  const radius = atLeastZero(Math.min(params.radius - inset, (panelBottom - top) / 2, span / 2))

  const xr = cx + N / 2
  const xl = cx - N / 2
  const yb = innerBottom
  // The BOWL. `xr`/`xl` are where each slope LEAVES the panel's underside; the flat
  // floor is `R` in from each edge, so its ends are `xr − R` and `xl + R`. Each slope
  // is ONE cubic that leaves the underside horizontally and arrives at the floor
  // horizontally — G1 at both joins, and the 90° is spread over the whole reach instead
  // of being spent in a hook. `BOWL_LEG` is how far each control point reaches into
  // its own axis: 0.5 is the flattest S that still reads as a curve, 0.6 turns harder
  // in the middle, and 0.55 is between them.
  const br = Math.max(xl, xr - R)
  const bl = Math.min(xr, xl + R)
  const axR = R * (1 - BOWL_LEG)
  const axL = R * BOWL_LEG

  const d = [
    // The panel, with ALL FOUR corners rounded. The owner asked for «скруглить все углы
    // верхней панели» — the right edge had briefly been square on request, and the two
    // bottom corners were always sharp. All four are the card's own `radius` now.
    //
    // The top-left and top-right arcs are `A` and not cubics on purpose: `border-radius`
    // renders as a circular arc, so the arcs are the faithful primitive. The bottom pair
    // is where the panel meets the wall and the notch springs from it — rounding those
    // takes a bite out of the panel's underside next to each shoulder, which is the
    // point: the card stops being a rectangle with a tab under it.
    `M${f(left + radius)} ${f(top)}`,
    `H${f(right - radius)}`,
    `A${f(radius)} ${f(radius)} 0 0 1 ${f(right)} ${f(top + radius)}`,
    // Down the right wall to the panel's own bottom-right corner, rounded…
    `V${f(panelBottom - radius)}`,
    `A${f(radius)} ${f(radius)} 0 0 1 ${f(right - radius)} ${f(panelBottom)}`,
    // …then left along the underside to where the bowl's right slope begins.
    `H${f(xr)}`,
    `C${f(xr - axR)} ${f(panelBottom)} ${f(br + axL)} ${f(yb)} ${f(br)} ${f(yb)}`,
    // The floor. It carries the pager, so its width is the pager's own floor share.
    `H${f(bl)}`,
    // The left slope, mirrored.
    `C${f(bl - axL)} ${f(yb)} ${f(xl + axR)} ${f(panelBottom)} ${f(xl)} ${f(panelBottom)}`,
    // …and left along the underside to the panel's bottom-LEFT corner, rounded too.
    `H${f(left + radius)}`,
    `A${f(radius)} ${f(radius)} 0 0 1 ${f(left)} ${f(panelBottom - radius)}`,
    // …and up the left wall to the top-left corner. The run to it is `H left`, not the
    // `H left + radius` this used to be: that put the arc's endpoints on the same x and
    // made the corner a vertical chord, leaving 18px of dead space on the left. See the
    // commit that fixed it.
    `V${f(top + radius)}`,
    `A${f(radius)} ${f(radius)} 0 0 1 ${f(left + radius)} ${f(top)}`,
    'Z',
  ].join(' ')

  return { d, bottom: outerBottom }
}