/**
 * Every tunable of the page-change flight, in ONE object.
 *
 * ── TWO GESTURES, ONE FLIGHT SKELETON ────────────────────────────────────────
 * `motion` picks the gesture; the phases are the same three beats either way.
 *
 * `deform` (DEFAULT — the owner's «та самая анимация слайда», restored from
 * `978ad5e` / `7bcde72`):
 *   1. `leave`  — the PICTURE slides aside inside its own card, a third of the
 *                 wall tilts and a quarter flips on its Y axis, and each tile
 *                 starts `--gv-step` after its left neighbour. It contracts first
 *                 (`--gv-fx-shrink`) and only then defocuses
 *                 (`--gv-fx-blur-delay` + `--gv-blur-in`): «уменьшение, ПОТОМ блюр».
 *   2. `morph`  — ONE frame: the page swaps under a still-opaque blurred ghost of
 *                 the outgoing picture, and every tile's picture jumps to the
 *                 OPPOSITE vector (`--gv-fx-in`) so the next photo arrives from the
 *                 side the last one did not leave by. The jump cannot be seen: the
 *                 plot is covered by an opaque copy of itself and both live inside
 *                 `.gv-media`, so they move together.
 *   3. `reveal` — the picture slides back to rest, unblurs and brightens, on the
 *                 same wave.
 *
 * `veil` (the blur-morph that replaced the deform in `b384a65`, kept selectable):
 * the same three beats with no travel at all — contract + defocus, swap, lift.
 *
 * There is no accent colour anywhere in either: a picture leaves, the page changes
 * under its blur, the next picture arrives.
 *
 * ── WHY NOTHING HERE CAN OVERLAP, AND WHAT THAT REPLACES ─────────────────────
 * This flight used to interpolate every tile's `width` / `height` / `transform`
 * from the old pack to the new one, and the arithmetic for that is sound in
 * principle: `masonry.ts` packs a column as `y_next = y + height + extraHeight +
 * gap` with `x`, `width` and a slot's column identical on both pages, so under ONE
 * shared `t` two stacked tiles keep
 *
 *   y_below(t) − y_above(t) − height_above(t)
 *     = (1 − t) · (extra + WALL_GAP) + t · (extra′ + WALL_GAP)  ≥  WALL_GAP
 *
 * The invariant is a property of one shared `t`, and a per-tile GEOMETRY delay
 * breaks it — that is the overlap this flight shipped twice (24 px, 78 pairs).
 * Measured further in Firefox 158, even a shared `t` does not hold in a browser:
 * `transform` is interpolated on the compositor while `height` is a main-thread
 * layout property, and at 90 tiles the two timelines parted company — 44
 * overlapping frame-samples, worst 102 px. So THE PACK IS NOT ANIMATED AT ALL any
 * more: it is replaced in one frame inside `morph`.
 *
 * What both gestures animate instead is `.gv-media` — a box that is `inset: 0`
 * INSIDE a card clipped by `overflow: hidden`, and NOT a member of the pack. Its
 * scale, its slide, its tilt, its flip, its filter and its opacity are paints
 * within a box whose placement never changes, so they can neither close a gap in
 * the pack nor open one. That is why `deform`'s per-tile `step` is legal where a
 * per-tile geometry delay is not: it delays a paint, not a placement. `stagger`
 * (the geometry clamp) stays 0 and structurally must.
 *
 * ── WHAT IS *NOT* HERE ───────────────────────────────────────────────────────
 * No CSS literal in this file and no duration in a stylesheet: everything below is
 * projected to custom properties by {@link gridTransitionVars} and written inline
 * on the wall. A number written twice is a number that will disagree with itself.
 */


/** Which way the reader moved. Drives the per-tile DOM order and nothing else. */
export type Direction = 'next' | 'prev'

/**
 * WHICH page-change gesture the wall plays. One config, two gestures, and the
 * DEFAULT is the restored one.
 *
 *   `deform` — the owner's «та самая анимация слайда»: every picture slides aside
 *              (and some tilt or flip) INSIDE its own card on a wave, blurs, the
 *              page swaps under the blur, and the arriving picture slides in from
 *              the opposite side. Restored from `978ad5e` / `7bcde72`, whose
 *              per-tile variants were dropped in `b384a65`.
 *   `veil`   — the blur-morph that replaced it: the picture contracts and
 *              defocuses with no travel at all, the page swaps, the blur lifts.
 *              Kept selectable, never forced.
 *
 * BOTH are safe to run because NEITHER animates the pack: the deform travels
 * `.gv-media`, which is `inset: 0` inside a `overflow: hidden` card and is not a
 * member of the pack, and the veil animates only the picture's scale and filter.
 * The pack itself is replaced in one frame. See the header: the geometry proof
 * belongs to a box morph, and this file no longer has one to prove.
 */
export type PageChangeMotion = 'deform' | 'veil'

/**
 * The deform gesture's own numbers. All of them feed the PICTURE, never the box:
 * `travel` / `lift` / `tilt` become a per-tile `--gv-fx`, `scale` is what
 * `--gv-scale` resolves to in this mode, and the three durations are the
 * «shrink, THEN blur» order the owner asked for — the contraction and the slide
 * start first, the defocus joins `blurDelay` later, and `shrink + blurDelay +
 * blur` has to fit inside `durations.leave` or the swap would land on a picture
 * that is still sharp.
 */
export interface DeformMotion {
  /** Px the picture slides aside inside its clipped card. */
  readonly travel: number
  /** Px of vertical lift for the third variant. */
  readonly lift: number
  /** Degrees of tilt for the third variant. */
  readonly tilt: number
  /**
   * Milliseconds between two NEIGHBOURING tiles of the wave — the number the old
   * flight called `stagger`. It delays `transform`, `opacity` and `filter` on the
   * PICTURE, so it cannot open a gap in the pack or close one: what is delayed is
   * a paint inside a box that has already been placed.
   */
  readonly step: number
  /** Ceiling for the whole wave, in ms. The clamp is `min(step, maxSpan/(n−1))`. */
  readonly maxSpan: number
  /** The picture's scale at the deepest point of the gesture. */
  readonly scale: number
  /** The contraction + slide leg, in ms. */
  readonly shrink: number
  /** How long `leave` waits before the defocus starts — the «shrink, THEN blur» gap. */
  readonly blurDelay: number
  /** The defocus ramp, in ms. `shrink` ⇒ `blurDelay + blur` must fit in `leave`. */
  readonly blur: number
}

export interface TransitionConfig {
  /**
   * The gesture. `deform` is the default because it is the one the owner asked
   * for by name; `veil` is the blur-morph it replaced and stays available.
   */
  readonly motion: PageChangeMotion
  /**
   * The deform gesture's numbers. Read ONLY while `motion` is `deform`, and
   * published to CSS by {@link gridTransitionVars}.
   */
  readonly deform: DeformMotion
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
   * moved up. The pack is now replaced in one frame, so there is no interpolation
   * left to protect — and the key still stays `0`, because it is the flag that says
   * «geometry is never on a delay» to anyone who reintroduces a travel.
   *
   * The distinction matters and is the whole design: a per-tile delay on the PACK
   * is the defect, a per-tile delay on a PAINT is the gesture (`deform.step` below,
   * and `swapStagger` for the veil).
   */
  readonly stagger: number
  /**
   * The ceiling the wave used to be clamped to. Inert while `stagger` is `0`
   * (`transitionStep` returns `0` for any count), kept so the clamp keeps one shape
   * and a future reader cannot mistake `stagger` for unbounded.
   */
  readonly maxStagger: number
  /**
   * THE VEIL'S WAVE — milliseconds between two NEIGHBOURING VISIBLE tiles, applied
   * to the ghost's dissolve in `morph` and the picture's blur resolve in `reveal`.
   *
   * **GEOMETRY IS NEVER STAGGERED** — not `width`, not `height`, not a tile's
   * `transform`. The pack is replaced in one frame (see the header for the
   * browser measurement that ended the travel), so a delayed placement would be a
   * delayed snap: a card landing after its neighbours under a blur that has already
   * lifted.
   *
   * The wave spans `swapStagger × (visibleCount − 1)`, and `visibleCount` is what
   * is ON SCREEN — not what is mounted. The owner's rule is `5 ms × the photo's
   * number` over the photos the reader can see, so ten tiles span ~45 ms and the
   * ninety mounted ones do not stretch it. Only the wall knows which tiles those
   * are, so it computes the span and hands it back through
   * `GridTransitionOptions.waveMs`, which is what keeps `morph`/`reveal` from
   * flipping to `idle` while the last tile is still mid-transition.
   *
   * `deform` uses its own, longer wave (`deform.step`) and this number is then
   * read only by the ghost's dissolve — which both gestures share.
   */
  readonly swapStagger: number
  /**
   * How far the PHOTOGRAPH contracts inside its card in the `veil` gesture —
   * `.gv-media`, which is `inset: 0` in all three card styles. (The `deform`
   * gesture reads its own, slightly deeper `deform.scale`; {@link
   * gridTransitionVars} publishes whichever one the active mode uses, so the
   * stylesheet only ever sees one `--gv-scale`.)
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
    /** The morph — in `veil` it is the ghost's fade, in `deform` a frozen frame. */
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
  // THE OWNER'S OWN GESTURE IS THE DEFAULT. «я бы хотел юзать ту с деформациями,
  // которая у нас была для смены через пагинацию» — so `deform`, and `veil` is
  // one field away rather than deleted.
  motion: 'deform',
  deform: {
    travel: 34,
    lift: 14,
    tilt: 7,
    step: 20,
    maxSpan: 160,
    scale: 0.86,
    shrink: 200,
    blurDelay: 130,
    blur: 170,
  },
  // `leave` is 300 because that is exactly `deform.shrink + blurDelay + blur`:
  // the swap must land on a picture that is already fully defocused, and a longer
  // phase would leave the last 80 ms with nothing moving.
  durations: { leave: 300, morph: 320, reveal: 320 },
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
  preloadTimeout: 420,
  focus: true,
}

export function resolveGridTransition(override?: Partial<TransitionConfig>): TransitionConfig {
  if (override === undefined) return GRID_TRANSITION
  return {
    ...GRID_TRANSITION,
    ...override,
    durations: { ...GRID_TRANSITION.durations, ...override.durations },
    deform: { ...GRID_TRANSITION.deform, ...override.deform },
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
 * The gap between two NEIGHBOURING tiles of the `deform` wave, in ms.
 *
 * This is the one stagger the restored gesture is built on, and it is legal for
 * exactly the reason {@link transitionStep}'s is not: it delays a `transform` /
 * `filter` / `opacity` on `.gv-media`, which is `inset: 0` INSIDE a clipped card
 * and is not a member of the pack. Nothing that has a placement is on a delay, so
 * no two boxes can be at different points of an interpolation and no gap can
 * shrink below `WALL_GAP`.
 *
 * Clamped like the old flight clamped it (`min(step, maxSpan / (n − 1))`), so a
 * wall with thirty tiles on screen does not spend 600 ms waiting for the wave:
 * the ceiling is the number that matters, the step is only its preference.
 */
export function deformStepFor(config: TransitionConfig, count: number): number {
  if (!Number.isFinite(count) || count < 2) return 0
  return Math.min(config.deform.step, config.deform.maxSpan / (count - 1))
}

/** The two per-tile transform vectors of one deform variant. */
export interface DeformVectors {
  /** Where the picture slides TO on its way out. Read in `leave`. */
  readonly out: string
  /** Where the arriving picture starts FROM. Read in `morph`. */
  readonly back: string
}

/**
 * The per-tile deformation, restored from the flight that had it (`978ad5e`,
 * «у каждой плитки свой --gv-fx: слайд, спин, переворот под блюром»).
 *
 * FOUR VARIANTS, chosen by the tile's rank in the visible wave, so the wall reads
 * as a wave with variety rather than as one synchronised move:
 *
 *   0  slide right        1  slide left
 *   2  rise + tilt        3  flip on its Y axis
 *
 * `out` and `back` are the SAME vector with the opposite sign — the picture leaves
 * to one side and the next one arrives from the other. That pair is what turns
 * the gesture into a slide-THROUGH rather than a bounce: the swap frame writes
 * `back` while the card is at full blur and the outgoing copy is still opaque, so
 * the change of side is invisible, and `reveal` then travels from `back` to rest.
 *
 * Every vector carries ALL FOUR transform functions (`translate3d`, `rotate`,
 * `rotateY`, `scale`), even the ones a variant leaves at zero, so two values can
 * be interpolated FUNCTION BY FUNCTION. A variant that emitted only
 * `translateX(34px)` against a rest of `translate(0,0) scale(1)` would fall back
 * to matrix interpolation, and a mirrored `rotateY` cannot be expressed that way.
 *
 * Deterministic, never random: the rank is stable for a slot across a flight, so
 * a card keeps its variant while it moves instead of re-rolling mid-air.
 */
export function deformVectorFor(rank: number, config: TransitionConfig): DeformVectors {
  const { travel, lift, tilt } = config.deform
  const flat = 'translate3d(0, 0, 0) rotate(0deg)'
  switch (((rank % 4) + 4) % 4) {
    case 0:
      return {
        out: `translate3d(${travel}px, 0, 0) rotate(0deg) rotateY(0deg)`,
        back: `translate3d(${-travel}px, 0, 0) rotate(0deg) rotateY(0deg)`,
      }
    case 1:
      return {
        out: `translate3d(${-travel}px, 0, 0) rotate(0deg) rotateY(0deg)`,
        back: `translate3d(${travel}px, 0, 0) rotate(0deg) rotateY(0deg)`,
      }
    case 2:
      return {
        out: `translate3d(0, ${lift}px, 0) rotate(${tilt}deg) rotateY(0deg)`,
        back: `translate3d(0, ${-lift}px, 0) rotate(${-tilt}deg) rotateY(0deg)`,
      }
    default:
      return {
        out: `${flat} rotateY(180deg)`,
        back: `${flat} rotateY(-180deg)`,
      }
  }
}

/**
 * The config projected to CSS custom properties, written inline on the wall.
 *
 * `--gv-step` here is `swapStagger` — the VEIL's wave over the visible
 * replacement. The wall re-publishes the same token with the CLAMPED deform step
 * while `motion` is `deform`, because only the wall knows how many tiles are on
 * screen; publishing the unclamped `deform.step` here would hand CSS a longer wave
 * than the JS waits for, which is the defect the previous flight shipped (29 slots
 * at 24 ms = 696 ms of delay against a 500 ms wait).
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
    //
    // ONE number, chosen by the mode: the deform gesture pulls back a little
    // further (`deform.scale`) than the veil does, and the stylesheet must not
    // learn about two of them.
    '--gv-scale': `${config.motion === 'deform' ? config.deform.scale : config.shrinkScale}`,
    '--gv-blur': `${config.blurMax}px`,
    '--gv-reveal-blur': `${config.revealBlur}px`,
    // THE DEFORM'S THREE CLOCKS. `--gv-fx-shrink` is the contraction + slide leg,
    // `--gv-fx-blur-delay` is the head start the defocus gives it (the owner's
    // «уменьшение, ПОТОМ блюр»), and `--gv-blur-in` is the defocus ramp itself.
    // `shrink + blurDelay + blur` must fit inside `--gv-shrink`.
    '--gv-fx-shrink': `${config.deform.shrink}ms`,
    '--gv-fx-blur-delay': `${config.deform.blurDelay}ms`,
    '--gv-blur-in': `${config.deform.blur}ms`,
    '--gv-ease-out': config.easing.leave,
    '--gv-ease-morph': config.easing.morph,
    '--gv-ease-reveal': config.easing.reveal,
  }
}

