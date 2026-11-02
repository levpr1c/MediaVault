/**
 * Every tunable of the page-change flight, in ONE object.
 *
 * ── THE FLIGHT, AND WHERE EACH NUMBER SITS ───────────────────────────────────
 *   1. `leave`  — the WHOLE CARD melts into its own blur: a full-strength
 *                 blurred copy of the photograph the card is LEAVING rises over
 *                 the card (veil `opacity` 0 → 1) while the photograph itself
 *                 recedes to `shrinkScale` and softens to `blurMax` inside it.
 *                 Staggered in DOM order, which is left to right on `next`.
 *   2. `peak`   — the hold, and the swap. Nothing moves: the page (photographs
 *                 AND pack) is replaced on ONE frame here, while every card is
 *                 opaque behind its own blur, so the patch can never be read as
 *                 a shape, an edge or half a swapped photograph.
 *   3. `arrive` — the blur resolves into the next photographs: the veil fades
 *                 and the new photograph sharpens from the same blur on the same
 *                 curve, in the same order.
 *
 * There is no accent colour anywhere in this flight: a photograph melts into a
 * blur of itself, the page changes inside that blur, and the blur resolves into
 * the next photograph. Colour extraction, its cache, its fallback and the oklch
 * morph are all gone.
 *
 * ── NO INTER-PHASE OVERLAP, AND THAT IS A RULE ───────────────────────────────
 * An earlier revision ran two overlapping pairs — a shrink with a blur-in
 * starting at 55% of it, expressed as the `blurOverlap` fraction. There is no
 * such fraction now, and none may be re-added: starting `peak` before every card
 * has reached veil opacity 1 would swap the page while some card is still
 * translucent, which is the one way to show a torn frame. The three phases are
 * strictly sequential; the only fraction-shaped tunable left is the stagger
 * clamp in {@link transitionStep}.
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
    /** The melt: the veil rises, the photograph recedes and softens under it. */
    readonly leave: number
    /** The hold at full blur. A JS timer only — it is never published to CSS. */
    readonly peak: number
    /** The resolve: the veil fades, the next photograph sharpens. */
    readonly arrive: number
  }
  /** Delay added per card, in DOM order (reversed on `prev`). */
  readonly stagger: number
  /** Ceiling for the WHOLE wave: `stagger` collapses to `maxStagger / (n - 1)`. */
  readonly maxStagger: number
  /**
   * How far the photograph recedes INSIDE its veil, 1 → this. Kept near 1 on
   * purpose: the ring the recede opens per side is `(1 - scale) / 2 · W`, and it
   * has to stay narrower than the softening the same curve has already applied to
   * the photograph's own edge — otherwise the card's plate shows through instead
   * of a blur of the photograph.
   */
  readonly shrinkScale: number
  /**
   * The veil's blur, the photograph's peak blur AND the base of the veil's bleed
   * (`inset: calc(var(--gv-blur) * -2)`). One number, three uses, so a retune can
   * never leave the bleed behind the radius it exists to hide.
   */
  readonly blurMax: number
  readonly easing: {
    /** The melt — accelerates into the peak, where motion stops dead. */
    readonly leave: string
    /** The resolve — the photograph develops early and settles. */
    readonly arrive: string
  }
  /** Blur left on the photograph when it has fully arrived. `0` = resolved. */
  readonly revealBlur: number
  /** The whole flight collapses to two crossfade legs of this length. */
  readonly reducedMs: number
  /** How long `peak` waits for the next page's images to decode. */
  readonly preloadTimeout: number
  /** Move focus to the first card when the flight lands. */
  readonly focus: boolean
}

export const GRID_TRANSITION: TransitionConfig = {
  durations: { leave: 380, peak: 120, arrive: 620 },
  stagger: 16,
  maxStagger: 160,
  shrinkScale: 0.9,
  blurMax: 16,
  easing: {
    leave: 'cubic-bezier(0.4, 0, 1, 1)',
    arrive: 'cubic-bezier(0.22, 1, 0.36, 1)',
  },
  revealBlur: 0,
  reducedMs: 200,
  preloadTimeout: 260,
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
    '--gv-scale': `${config.shrinkScale}`,
    '--gv-blur': `${config.blurMax}px`,
    '--gv-reveal-blur': `${config.revealBlur}px`,
    '--gv-ease-out': config.easing.leave,
    '--gv-ease-reveal': config.easing.arrive,
  }
}
