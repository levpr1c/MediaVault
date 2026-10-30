/**
 * All tunable numbers for the gallery page-change transition, in one place.
 *
 * The three phases are deliberately separate durations because they answer three
 * different questions: how long the OLD media takes to leave, how long the CARD
 * BOX takes to become its new shape, and how long the NEW media takes to arrive.
 * They overlap by `overlap` so the gesture reads as one movement rather than
 * three queued animations.
 *
 * Every number here is safe to edit on its own — nothing else in the transition
 * derives a duration from another field except the stagger CAP, which is applied
 * as `min(stagger, staggerMax / (n - 1))`, so the total wave can never exceed
 * `staggerMax` no matter how many cards a page holds.
 */
export interface PageTransitionConfig {
  readonly durations: {
    /** Phase 1 — media shrinks and dims (NO blur: blur is phase 2's job). */
    readonly out: number
    /** Phase 1b — media blurs up to `blurMax` right before the swap. */
    readonly blur: number
    /** Phase 2 — the card box morphs to the new placement. */
    readonly reshape: number
    /** Phase 3 — the new media grows, unblurs and brightens. */
    readonly in: number
  }
  /** How much phase 2 starts before phase 1 ends, in milliseconds. */
  readonly overlap: number
  /** Per-card stagger step, in milliseconds. */
  readonly stagger: number
  /** Hard ceiling on the WHOLE wave's stagger, in milliseconds. */
  readonly staggerMax: number
  /** Blur applied to the media at the deepest point, in pixels. */
  readonly blurMax: number
  /** Media scale at the deepest point. */
  readonly scaleMin: number
  /** Scale a card enters/leaves at when the page SIZE changes. */
  readonly cardEnterScale: number
  readonly easing: {
    /** Phase 2 (box morph). */
    readonly morph: string
    /** Phase 1 and 3 (media). */
    readonly enter: string
  }
  /** Give up waiting for decode after this long and swap anyway. */
  readonly preloadTimeout: number
  /** Above this many cards the wave's stagger is compressed by `staggerMax`. */
  readonly focus: boolean
}

export const PAGE_TRANSITION: PageTransitionConfig = {
  durations: { out: 350, blur: 160, reshape: 600, in: 500 },
  overlap: 90,
  stagger: 32,
  staggerMax: 300,
  blurMax: 14,
  scaleMin: 0.82,
  cardEnterScale: 0.94,
  easing: {
    morph: 'cubic-bezier(0.65, 0, 0.35, 1)',
    enter: 'cubic-bezier(0.22, 1, 0.36, 1)',
  },
  preloadTimeout: 900,
  focus: true,
}

/** Resolve a caller override against the defaults, merging the nested objects. */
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
