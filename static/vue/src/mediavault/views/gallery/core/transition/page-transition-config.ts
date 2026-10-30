export interface PageTransitionConfig {
  readonly durations: {
    readonly out: number
    readonly reshape: number
    readonly in: number
  }
  readonly overlap: number
  readonly stagger: number
  readonly staggerMax: number
  readonly blurMax: number
  readonly scaleMin: number
  readonly cardEnterScale: number
  readonly easing: {
    readonly morph: string
    readonly enter: string
  }
  readonly preloadTimeout: number
  readonly focus: boolean
}

export const PAGE_TRANSITION: PageTransitionConfig = {
  durations: { out: 300, reshape: 500, in: 400 },
  overlap: 90,
  stagger: 28,
  staggerMax: 260,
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
