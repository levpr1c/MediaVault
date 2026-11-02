/**
 * Every tunable of the page-change flight, in ONE object.
 *
 * ── THE FLIGHT, IN THREE BEATS ───────────────────────────────────────────────
 *   1. `leave`  — the PHOTOGRAPH contracts inside a card that does not move.
 *                 `.gv-media` takes `scale(--gv-scale)` AND `blur(--gv-blur)` on
 *                 one curve; `.gv-tile` keeps its own box, so the plate and the
 *                 caption row stay exactly where they are and the ring that opens
 *                 around the picture is the card's plate — never a second, dimmer
 *                 copy of the picture itself. Same duration, same curve and no
 *                 per-tile GEOMETRY offset for every tile: see `stagger` and
 *                 `swapStagger` below.
 *   2. `morph`  — the swap AND the travel, on ONE frame. The page is replaced
 *                 (photographs AND pack together), the outgoing photograph is kept
 *                 on every slot as `.gv-ghost` under a still-opaque blurred
 *                 picture, and every box glides from the old pack to the new one on
 *                 one shared curve. The ghost dissolves across the phase, so the
 *                 reader sees one soft picture fade into another rather than a cut.
 *   3. `reveal` — the photograph returns to 1 and the blur resolves to
 *                 `--gv-reveal-blur`; the new pack is what is left.
 *
 * There is no accent colour anywhere in this flight: a picture pulls back into a
 * blur of itself, the page changes under that blur, and the blur resolves into the
 * next photograph.
 *
 * ── WHY SMOOTH BOXES CANNOT OVERLAP (do not re-add a geometry stagger) ───────
 * `masonry.ts` packs a column as `y_next = y + height + extraHeight + gap`, with
 * `x = column · (colWidth + gap)` and `width = colWidth`. A page change changes
 * only `height`, `extraHeight` and the running `y` cursor — `columns`, `colWidth`
 * and a slot's column are container- and index-derived, so they are identical on
 * both pages. Interpolate EVERY tile's `y` and `height` with ONE function of time
 * `t` — same duration, same easing, NO per-tile delay — and two stacked tiles sit
 * at
 *
 *   y_below(t) − y_above(t) − height_above(t)
 *     = (1 − t) · (extra + WALL_GAP) + t · (extra′ + WALL_GAP)
 *     ≥ WALL_GAP
 *
 * because `extra ≥ 0` on both pages. Cross-column pairs cannot collide at all:
 * their `x` and `width` never change, so their separation is the constant
 * `WALL_GAP`. The invariant is therefore a property of ONE SHARED `t`, not of the
 * pack being valid — and a per-tile geometry delay is precisely what breaks it.
 * That is the overlap this flight shipped twice before; `stagger` is 0 and stays 0.
 *
 * The other preconditions, all of them true in `core/layout` and `syncPlacements`:
 * both packs are computed from the SAME caption-height map (the settle makes the
 * incoming one measured before it paints); a `leaving` slot keeps its old box and
 * only fades, so it never joins the travel; a slot the page GREW into has no old
 * box to travel from and simply appears where it is.
 *
 * ── WHAT IS *NOT* HERE ───────────────────────────────────────────────────────
 * No CSS literal in this file and no duration in a stylesheet: everything below is
 * projected to custom properties by {@link gridTransitionVars} and written inline
 * on the wall. A number written twice is a number that will disagree with itself.
 */

/** Which way the reader moved. Drives the per-tile DOM order and nothing else. */
export type Direction = 'next' | 'prev'

export interface TransitionConfig {
  /** Per-TILE, not per-wall: every tile runs all three, on one shared curve. */
  readonly durations: {
    /** The contraction AND the defocus: the picture pulls back and blurs, together. */
    readonly leave: number
    /**
     * The swap and the travel. Published as `--gv-morph` because it is not a JS
     * timer only: it is the transition duration of the tiles' `width`, `height` and
     * `transform`, of the wall's own height, and of the ghost's fade — so the JS
     * wait and the CSS move cannot drift apart.
     *
     * The outgoing photograph's fade runs across this whole phase: the crossfade is
     * fixed at full length, there is no fraction knob for it.
     */
    readonly morph: number
    /** The resolve: the picture returns to 1 and the blur lifts to `revealBlur`. */
    readonly reveal: number
  }
  /**
   * ALWAYS `0`, AND THAT IS THE RULE, NOT A TUNING.
   *
   * Per-tile GEOMETRY delay is what produced the overlap defect, twice. With one
   * shared `t` the gap between two stacked tiles interpolates between two
   * non-negative numbers and can never fall below `WALL_GAP`; with a per-tile delay
   * it can, because the upper tile is still growing while the lower one has already
   * moved up. See the header for the arithmetic.
   *
   * The key survives as the GEOMETRY clamp: nothing reads it to publish a CSS
   * token any more — `--gv-step` is `swapStagger`'s, below — and nothing needs it
   * to. The distinction matters: a per-tile delay on the SWAP is the owner's
   * gesture, a per-tile delay on the PACK is the defect.
   */
  readonly stagger: number
  /**
   * The ceiling the wave used to be clamped to. Inert while `stagger` is `0`
   * (`transitionStep` returns `0` for any count), kept so the clamp keeps one shape
   * and a future reader cannot mistake `stagger` for unbounded.
   */
  readonly maxStagger: number
  /**
   * THE SWAP STAGGER — milliseconds between two NEIGHBOURING VISIBLE tiles, and
   * the ONLY stagger in this flight.
   *
   * It is for the VISIBLE REPLACEMENT and the BLUR RESOLVE only: the ghost's
   * dissolve in `morph` and the picture's `filter`/`transform` in `reveal`.
   * **GEOMETRY IS NEVER STAGGERED** — not `width`, not `height`, not a tile's
   * `transform`, and not `leave`, which stays one simultaneous gesture. A per-tile
   * GEOMETRY delay is what produced the overlap/gap defect, twice: with one shared
   * `t` the gap between two stacked tiles interpolates between two non-negative
   * numbers and cannot fall below `WALL_GAP`; with a per-tile delay the upper tile
   * is still growing while the lower one has already moved up. See `stagger` and
   * the header for the arithmetic.
   *
   * The wave spans `swapStagger × (visibleCount − 1)`, and `visibleCount` is what
   * is ON SCREEN — not what is mounted. The owner's rule is `5 ms × the photo's
   * number` over the photos the reader can see, so ten tiles span ~45 ms and the
   * ninety mounted ones do not stretch it. Only the wall knows which tiles those
   * are, so it computes the span and hands it back through
   * `GridTransitionOptions.waveMs`, which is what keeps `morph`/`reveal` from
   * flipping to `idle` while the last tile is still mid-transition.
   */
  readonly swapStagger: number
  /**
   * How far the PHOTOGRAPH contracts inside its card — `.gv-media`, which is
   * `inset: 0` in all three card styles.
   *
   * It is not the card that shrinks: the card's own box, its plate and its caption
   * row are static for the whole flight, which is the entire difference between this
   * gesture and the previous one. Scaling the card moved the caption with the
   * picture and left the wall's background showing through the gutter; scaling the
   * picture inside a static card keeps the pack visibly intact while the subject
   * recedes.
   *
   * It is a uniform contraction about the picture's own centre with ONE shared
   * value, so it cannot create an overlap — and because it is a paint transform on a
   * box that is not a member of the pack, it cannot open a gap in the pack either.
   * What the number decides is how much of the card's plate shows around the
   * picture: `0.9` leaves a 5 % ring on every edge.
   */
  readonly shrinkScale: number
  /**
   * The photograph's deepest blur, in px — `filter: blur(--gv-blur)` on `.gv-media`
   * in `leave`, frozen at the same value through `morph`.
   *
   * It is applied to the PICTURE, not to a copy of it laid over the card, so what
   * the reader sees dissolving is the photograph they were looking at. The price is
   * honest: a real Gaussian on every visible media box, unlike pass 2's constant
   * radius on a veil. It buys the gesture the owner asked for (§3 of the spec) —
   * the blur has to arrive slowly and stay up while the page changes underneath it.
   */
  readonly blurMax: number
  readonly easing: {
    /** The contraction and the defocus — accelerates out, lands softly. */
    readonly leave: string
    /** The travel. THE SAME CURVE FOR EVERY TILE, with no delay of any kind. */
    readonly morph: string
    /** The resolve — the picture returns early, the blur lifts gently. */
    readonly reveal: string
  }
  /**
   * Blur left on the photograph when the flight has fully landed. `0` = resolved.
   * Published as `--gv-reveal-blur` and read by the `reveal` rule; the key documents
   * that the resolve ends sharp.
   */
  readonly revealBlur: number
  /** The whole flight collapses to two fade legs of this length, with no travel. */
  readonly reducedMs: number
  /**
   * The budget for the next page's images to decode. It is spent as the tail of
   * `leave` — the picture contracts whether or not the page is ready, and the swap
   * frame waits for the remainder. A cold disk can therefore only delay the swap,
   * never let it paint undecoded pictures.
   */
  readonly preloadTimeout: number
  /** Move focus to the first tile when the flight lands. */
  readonly focus: boolean
}

export const GRID_TRANSITION: TransitionConfig = {
  durations: { leave: 380, morph: 320, reveal: 320 },
  stagger: 0,
  maxStagger: 0,
  swapStagger: 5,
  shrinkScale: 0.9,
  blurMax: 16,
  easing: {
    leave: 'cubic-bezier(0.4, 0, 0.2, 1)',
    morph: 'cubic-bezier(0.4, 0, 0.2, 1)',
    reveal: 'cubic-bezier(0.22, 1, 0.36, 1)',
  },
  revealBlur: 0,
  reducedMs: 200,
  preloadTimeout: 420,
  focus: true,
}

export function resolveGridTransition(override?: Partial<TransitionConfig>): TransitionConfig {
  if (override === undefined) return GRID_TRANSITION
  return {
    ...GRID_TRANSITION,
    ...override,
    durations: { ...GRID_TRANSITION.durations, ...override.durations },
    easing: { ...GRID_TRANSITION.easing, ...override.easing },
  }
}

/**
 * The per-tile GEOMETRY stagger for a wave of `count` tiles.
 *
 * Always `0`, because `stagger` is `0` — a per-tile geometry delay is forbidden
 * (see {@link TransitionConfig.stagger} and the header). The clamp stays so the
 * number has exactly one source: `min(stagger, maxStagger / (n - 1))` is `0` for
 * every page size and every override that keeps `stagger` at its shipped value.
 * `1` or `0` tiles have nothing to stagger against, so the answer is `0` there too.
 *
 * THIS IS NOT THE STEP THE STYLESHEET USES. `--gv-step` is
 * {@link TransitionConfig.swapStagger} — the wave over the visible replacement —
 * and the two numbers are deliberately separate, because one is legal and the
 * other is the defect.
 */
export function transitionStep(config: TransitionConfig, count: number): number {
  if (!Number.isFinite(count) || count < 2) return 0
  return Math.min(config.stagger, config.maxStagger / (count - 1))
}

/**
 * The config projected to CSS custom properties, written inline on the wall.
 *
 * `--gv-step` is `swapStagger` and NOT `transitionStep`: the stylesheet multiplies
 * a tile's VISIBLE RANK by it, on the ghost's dissolve and on the picture's blur
 * resolve, and on nothing else. Publishing the geometry clamp here would be the
 * wrong number under the right name.
 */
export function gridTransitionVars(config: TransitionConfig): Record<string, string> {
  return {
    // FROZEN NAMES. `--gv-shrink` / `--gv-reveal` / `--gv-ease-out` /
    // `--gv-ease-reveal` predate the phase rename and are whitelisted by
    // `GalleryPortTokensAndBackground.test.ts`; the CSS reads them. The mapping to
    // the honest config keys is here, in one place, and nowhere else.
    '--gv-shrink': `${config.durations.leave}ms`,
    // `--gv-morph` and `--gv-ease-morph` are back: they were dropped together with
    // the pass-2 hold, and `morph` is now both the swap AND the travel, so the
    // boxes, the wall's height and the ghost's fade all need the duration and the
    // curve the JS waits on.
    '--gv-morph': `${config.durations.morph}ms`,
    '--gv-reveal': `${config.durations.reveal}ms`,
    // The WAVE: `--gv-i` is a tile's rank among the tiles ON SCREEN, and this is
    // the gap between neighbours — owner's rule, 5 ms × the photo's number. It is
    // read by EXACTLY two rules: the ghost's dissolve in `morph` and the picture's
    // `filter`/`transform` in `reveal`. Never by a geometry property, never by
    // `leave`. Keep writing it: the stylesheet's `calc(var(--gv-i, 0) *
    // var(--gv-step, 5ms))` falls back to the same 5ms if the token ever stops
    // being written, and a wall with no step would drop the wave silently.
    '--gv-step': `${config.swapStagger}ms`,
    // The PICTURE's scale: read by the `leave` / `morph` rules on `.gv-media`, not
    // by `.gv-tile`'s. The card never scales in this flight — scaling it moved the
    // caption and the plate with the photograph instead of opening a ring of the
    // card's own surface around it.
    '--gv-scale': `${config.shrinkScale}`,
    '--gv-blur': `${config.blurMax}px`,
    '--gv-reveal-blur': `${config.revealBlur}px`,
    '--gv-ease-out': config.easing.leave,
    '--gv-ease-morph': config.easing.morph,
    '--gv-ease-reveal': config.easing.reveal,
  }
}
