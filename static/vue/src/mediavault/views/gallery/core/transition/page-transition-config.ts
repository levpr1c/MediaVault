/**
 * Every tunable of the page-change flight, in ONE object.
 *
 * The phases are driven by `data-phase` on the wall (see
 * `ui/GalleryGrid.vue`), and the numbers below are published to CSS as custom
 * properties, so this file is the only place a duration is written down.
 *
 * ── THE ORDER THE OWNER ASKED FOR, AND WHERE EACH NUMBER SITS ────────────────
 *
 *   1. the PHOTO shrinks            scale 1 → `scaleMin`        (`shrink`)
 *   2. THEN it blurs                blur 0 → `blurMax`          (`blurDelay` + `blur`)
 *   3. at peak blur: src SWAPS      —                            (end of phase `out`)
 *      and the CARD transforms      width/height/transform       (`durations.reshape`)
 *   4. the photo grows + unblurs     reverse of 1–2               (`durations.in`)
 *
 * `durations.out` must be >= `blurDelay + blur`, because the src swap is
 * scheduled at the end of `out`: if the blur has not finished by then, the new
 * photograph lands while the old one is still legible and the change is visible.
 */
export interface PageTransitionConfig {
  readonly durations: {
    /** Phase 1 total — long enough to cover `shrink` AND `blurDelay + blur`. */
    readonly out: number
    /** Phase 2, the card morph (width / height / transform). */
    readonly reshape: number
    /** Phase 3, grow + unblur. */
    readonly in: number
  }
  /** Media scale-down. Starts immediately at phase `out`. */
  readonly shrink: number
  /** Media dim. Runs with `shrink`, so the photo fades before it blurs. */
  readonly dim: number
  /** How long `out` waits before the blur starts — this is the "0.1–0.2 s later". */
  readonly blurDelay: number
  /** Blur ramp. `blurDelay + blur` must be <= `durations.out`. */
  readonly blur: number
  /** Per-slot stagger. Clamped so the whole wave never exceeds `staggerMax`. */
  readonly stagger: number
  readonly staggerMax: number
  /** Fraction of the stagger the morph uses — the wave is carried by 1 and 3. */
  readonly morphStagger: number
  readonly blurMax: number
  readonly scaleMin: number
  /** Scale the extra cards leave / enter with when the page has a different count. */
  readonly cardEnterScale: number
  readonly easing: {
    /** Card morph. */
    readonly morph: string
    /** Grow / unblur. */
    readonly enter: string
    /** Shrink / dim. */
    readonly out: string
  }
  readonly preloadTimeout: number
  readonly focus: boolean
}

export const PAGE_TRANSITION: PageTransitionConfig = {
  durations: { out: 300, reshape: 420, in: 320 },
  shrink: 200,
  dim: 200,
  blurDelay: 130,
  blur: 170,
  stagger: 24,
  staggerMax: 200,
  morphStagger: 0.35,
  blurMax: 12,
  scaleMin: 0.82,
  cardEnterScale: 0.94,
  easing: {
    morph: 'cubic-bezier(0.65, 0, 0.35, 1)',
    enter: 'cubic-bezier(0.22, 1, 0.36, 1)',
    out: 'cubic-bezier(0.4, 0, 1, 1)',
  },
  preloadTimeout: 900,
  focus: true,
}

export function resolvePageTransition(
  override?: Partial<PageTransitionConfig>,
): PageTransitionConfig {
  if (override === undefined) return PAGE_TRANSITION
  return {
    ...PAGE_TRANSITION,
    ...override,
    durations: { ...PAGE_TRANSITION.durations, ...override.durations },
    easing: { ...PAGE_TRANSITION.easing, ...override.easing },
  }
}

/**
 * The config as CSS custom properties. Written inline on the wall element once,
 * so a rule in `GalleryGrid.vue` never restates a number this file owns.
 */
export function pageTransitionVars(config: PageTransitionConfig): Record<string, string> {
  return {
    '--gv-out': `${config.durations.out}ms`,
    '--gv-reshape': `${config.durations.reshape}ms`,
    '--gv-in': `${config.durations.in}ms`,
    '--gv-shrink': `${config.shrink}ms`,
    '--gv-dim': `${config.dim}ms`,
    '--gv-blur-delay': `${config.blurDelay}ms`,
    '--gv-blur-dur': `${config.blur}ms`,
    '--gv-step': `${config.stagger}ms`,
    '--gv-step-morph': `${config.stagger * config.morphStagger}ms`,
    '--gv-blur': `${config.blurMax}px`,
    '--gv-scale': `${config.scaleMin}`,
    '--gv-card-scale': `${config.cardEnterScale}`,
    '--gv-ease-morph': config.easing.morph,
    '--gv-ease-enter': config.easing.enter,
    '--gv-ease-out': config.easing.out,
  }
}
