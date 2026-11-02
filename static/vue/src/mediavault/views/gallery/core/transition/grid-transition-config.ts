/**
 * Every tunable of the page-change flight, in ONE object.
 *
 * ── THE FLIGHT, IN THREE BEATS ───────────────────────────────────────────────
 *   1. `leave`  — the whole CARD contracts and dissolves into a blur of itself:
 *                 `.gv-tile` takes `scale(--gv-scale)` (photograph, plate, caption
 *                 row and badge together) while a full-strength blurred copy of
 *                 the photograph the card is LEAVING rises over it as a veil
 *                 (`opacity` 0 → 1). The contraction has no delay; only the
 *                 defocus is staggered, in DOM order, which is left to right on
 *                 `next`.
 *   2. `peak`   — the hold. Nothing moves — every transition is `none` — and in
 *                 this window three things happen that must never be seen as
 *                 motion: the next page decodes (bounded), the page is swapped
 *                 (photographs AND pack) in ONE patch with the veil re-sourced to
 *                 the ARRIVING photograph, and the caption heights of the page
 *                 that just mounted are measured SYNCHRONOUSLY so the pack that
 *                 first reaches the screen is already the settled one.
 *   3. `arrive` — the cards expand back to their own boxes while the new
 *                 photographs develop out of their own blur: the veil fades and
 *                 the photograph underneath is already sharp, so this is a
 *                 focus-pull rather than a crossfade between two pictures.
 *
 * There is no accent colour anywhere in this flight: a card pulls back into a
 * blur of itself, the page changes inside that blur, and the blur resolves into
 * the next photograph. Colour extraction, its cache, its fallback and the oklch
 * morph are all gone.
 *
 * ── NO INTER-PHASE OVERLAP, AND THAT IS A RULE ───────────────────────────────
 * An earlier revision ran two overlapping pairs — a shrink with a blur-in
 * starting at 55% of it, expressed as the `blurOverlap` fraction. There is no
 * such fraction now, and none may be re-added: starting `peak` before every card
 * has finished contracting would swap the page while some card is still moving,
 * which is the one way to show a torn frame. The three phases are strictly
 * sequential; the only fraction-shaped tunable left is the stagger clamp in
 * {@link transitionStep}.
 *
 * ── WHAT IS *NOT* HERE ───────────────────────────────────────────────────────
 * No CSS literal in this file and no duration in a stylesheet: everything below
 * is projected to custom properties by {@link gridTransitionVars} and written
 * inline on the wall. A number written twice is a number that will disagree with
 * itself. `durations.peak` is the one exception in KIND rather than in value: it
 * is a JS hold with no CSS counterpart, so it is the one duration that gets no
 * custom property — during a phase in which every transition is `none` the
 * stylesheet has nothing to time.
 */

/** Which way the reader moved. Drives the stagger order and nothing else. */
export type Direction = 'next' | 'prev'

export interface TransitionConfig {
  /** Per-CARD, not per-wall: every card runs all three, offset by the stagger. */
  readonly durations: {
    /** The contraction: the card pulls back to `shrinkScale` and its veil rises. */
    readonly leave: number
    /**
     * The hold at full blur — the swap AND the settle both happen inside it. A JS
     * timer only: it is never published to CSS. It also absorbs the settle's one
     * forced layout as a LATE frame rather than a visible move, because nothing
     * is animating while it runs.
     */
    readonly peak: number
    /** The expansion: the card returns to its box and its veil resolves. */
    readonly arrive: number
  }
  /** Delay added per card, in DOM order (reversed on `prev`). */
  readonly stagger: number
  /** Ceiling for the WHOLE wave: `stagger` collapses to `maxStagger / (n - 1)`. */
  readonly maxStagger: number
  /**
   * How far the CARD pulls back — the whole `.gv-tile` box, not the photograph
   * inside it, so the caption row, the plate and the badge contract with the
   * picture and the space that opens around them is the wall's own background.
   *
   * It is a uniform contraction about each card's own centre with ONE shared
   * value, so it cannot create an overlap: two boxes separated by a gutter `g`
   * stay separated by `g + (1 - k) · (w₁ + w₂) / 2`, and the gutter grows by the
   * same amount on both sides of every shared edge. What the number actually
   * decides is therefore how much background becomes visible — 8px → ~36px at
   * density `l` (277px track) — which is why it is the single lever for softening
   * the whole gesture. Do not compensate for it with a gap change in the packer.
   */
  readonly shrinkScale: number
  /**
   * The veil's blur AND the base of the veil's bleed
   * (`inset: calc(var(--gv-blur) * -2)`). One number, two uses, so a retune can
   * never leave the bleed behind the radius it exists to hide. It is now the ONLY
   * radius in the flight: the photograph is never filtered, so no Gaussian is
   * ever re-rasterised per frame.
   */
  readonly blurMax: number
  readonly easing: {
    /** The contraction — leaves slowly and lands on its own new size. */
    readonly leave: string
    /** The expansion — the card returns early and settles. */
    readonly arrive: string
  }
  /**
   * Blur left on the photograph when it has fully arrived. `0` = resolved.
   * Kept, and still published as `--gv-reveal-blur`, although nothing reads it
   * any more: the picture is no longer blurred in place, and deleting a
   * published token is churn in a whitelisted list. The key documents that the
   * resolve ends sharp.
   */
  readonly revealBlur: number
  /** The whole flight collapses to two crossfade legs of this length. */
  readonly reducedMs: number
  /**
   * How long `peak` waits for the next page's images to decode. Budgeted as the
   * hold PLUS at most this much again, because the veil is re-sourced to the
   * arriving photograph at the swap: a cold page must not resolve into undecoded
   * pictures, and a long wait here is a longer hold, which is invisible.
   */
  readonly preloadTimeout: number
  /** Move focus to the first card when the flight lands. */
  readonly focus: boolean
}

export const GRID_TRANSITION: TransitionConfig = {
  durations: { leave: 300, peak: 220, arrive: 300 },
  stagger: 12,
  maxStagger: 120,
  shrinkScale: 0.9,
  blurMax: 16,
  easing: {
    leave: 'cubic-bezier(0.4, 0, 0.2, 1)',
    arrive: 'cubic-bezier(0.22, 1, 0.36, 1)',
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
 * The per-card stagger actually used for a wave of `count` cards.
 *
 * One number for the whole wave, clamped so the last card never starts later
 * than `maxStagger`. `1` or `0` cards have nothing to stagger against, so the
 * answer is `0` — not `stagger`, which would delay the only card on screen.
 */
export function transitionStep(config: TransitionConfig, count: number): number {
  if (!Number.isFinite(count) || count < 2) return 0
  return Math.min(config.stagger, config.maxStagger / (count - 1))
}

/**
 * The config projected to CSS custom properties, written inline on the wall.
 *
 * `stepMs` is passed rather than derived: the JS and the CSS must agree on the
 * CLAMPED stagger, and the whole `prev`-direction bug an earlier flight carried
 * came from publishing the ceiling here while the JS waited on the clamped value.
 */
export function gridTransitionVars(
  config: TransitionConfig,
  stepMs: number,
): Record<string, string> {
  return {
    // FROZEN NAMES. `--gv-shrink` / `--gv-reveal` / `--gv-ease-out` /
    // `--gv-ease-reveal` predate the phase rename and are whitelisted by
    // `GalleryPortTokensAndBackground.test.ts`; the CSS reads them. The mapping to
    // the honest config keys is here, in one place, and nowhere else.
    '--gv-shrink': `${config.durations.leave}ms`,
    '--gv-reveal': `${config.durations.arrive}ms`,
    '--gv-step': `${stepMs}ms`,
    // The CARD's scale: read by `.gv-tile`'s transform in `GalleryGrid.vue`, not
    // by `.gv-media`'s. Scaling the media box pulled the photograph in from all
    // four edges and exposed the plate and a second blurred copy of the picture
    // behind it; scaling the card's own box — the one that also contains the
    // caption — cannot do that.
    '--gv-scale': `${config.shrinkScale}`,
    '--gv-blur': `${config.blurMax}px`,
    '--gv-reveal-blur': `${config.revealBlur}px`,
    '--gv-ease-out': config.easing.leave,
    '--gv-ease-reveal': config.easing.arrive,
  }
}
