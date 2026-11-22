/**
 * chrome-autohide.ts — WHEN THE CHROME BAR LEAVES, AND WHEN IT COMES BACK.
 *
 * ── THE OWNER'S SENTENCE ─────────────────────────────────────────────────────
 * «Если я скроллю вниз, то тулбар убирается, я чуток вверх поднимаю — тулбар
 * показывается. Хочу, чтобы сайдбар можно было убрать всегда: не надо закреплять,
 * просто показывать сразу, когда скроллю вверх.»
 *
 * Read carefully, that is TWO requirements and one refusal. The refusal is "pin
 * it always" — a bar that never leaves was offered and declined. The two
 * requirements are the direction pair: it leaves while he reads DOWNWARDS, and it
 * is back on the FIRST UPWARD PIXEL, with no threshold and without waiting for the
 * bar's own height to be re-scrolled.
 *
 * ── WHY THERE WAS NOTHING TO FIX, ONLY SOMETHING TO ADD ──────────────────────
 * Measured on the running app before this module existed: no `scroll` listener
 * anywhere under `views/gallery/`, no `data-scrolled`, nothing. The toolbar was
 * not "hiding on scroll" — it lived in the page's own scroller (`.mv-main`, the
 * only `overflow-y: auto` box in the chain) and rode out of view like any other
 * content. Scrolling up therefore revealed it only once the reader had undone the
 * whole distance, which is exactly the «чуток вверх» complaint. This module is the
 * missing half: a DIRECTION, where there used to be only position.
 *
 * ── THE STATE: THREE NUMBERS, AND EACH ONE EARNED ────────────────────────────
 *   `hidden`  — the bar is away. The only field the view renders.
 *   `last`    — the scrollTop of the previous event. It exists so an UPWARD move
 *               can be recognised while the bar is away: `hidden` alone cannot
 *               tell "still going down past where it left" from "coming back",
 *               and an implementation that measures downward travel from the
 *               point the bar LEFT never sees the return (the reader is still
 *               below that point).
 *   `shown`   — the scrollTop at which the bar last became visible. Downward
 *               travel is measured from HERE, not from `last`, so a reader who
 *               wiggles up and down by a few pixels does not refill the
 *               accumulator one nudge at a time and hide the bar on a jitter of
 *               the same size as the threshold.
 *
 * ── THE TWO THRESHOLDS, AND WHY ONLY ONE OF THEM IS A THRESHOLD ──────────────
 * DOWN has a threshold (`hideAfterPx`); UP has NONE, deliberately — `top < last`
 * is one pixel, and one pixel is what the owner asked for. The asymmetry is the
 * whole design: a bar that is hard to dismiss is annoying, a bar that is hard to
 * summon is broken. `topZonePx` is the second term and belongs to neither
 * direction: inside the first screen the bar is simply ALWAYS there, so the
 * opening screen looks exactly as it did and a 2px nudge at rest can never hide
 * anything.
 *
 * ── PURE, AND THEREFORE TESTABLE WITHOUT A SCROLL ────────────────────────────
 * No DOM, no Vue, no timers, no listener — the contract of `core/`. The caller
 * feeds it `element.scrollTop`; every threshold case (down, one upward pixel, the
 * top zone, a hidden bar still travelling down) is a function call.
 */

/**
 * How far from the top of the scroller the bar is simply not allowed to leave.
 *
 * 24px is the spacing ladder's own step, and the number is not a guess about the
 * bar: it is about the FIRST SCREEN. The owner's «first screen looks unchanged»
 * is a requirement, and a bar that leaves on the first 4px of a trackpad nudge
 * would make the gallery appear to have no toolbar at all on arrival.
 */
export const CHROME_TOP_ZONE_PX = 24

/**
 * How much DOWNWARD travel, measured from the point the bar was last visible,
 * dismisses it.
 *
 * 16px — one ladder step, and about a sixth of the bar's own 98px column at
 * 1440x900. The owner asked for «past a small distance»; the two numbers this
 * could have been are "the bar's own height" (rejected explicitly: «не надо…
 * ждать») and "a thumb's accidental jitter" (2–4px), and this is between them:
 * one real wheel tick past the top zone dismisses it, and a wobble does not.
 */
export const CHROME_HIDE_AFTER_PX = 16

/** What the resolver remembers between two scroll events. */
export interface ChromeAutohideState {
  /** The bar is away. */
  readonly hidden: boolean
  /** scrollTop of the previous event — the UP detector. */
  readonly last: number
  /** scrollTop at which the bar last became visible — the DOWN baseline. */
  readonly shown: number
}

/** The bar, visible, anchored at a scroll position. Also the mount state. */
export function chromeShownAt(scrollTop: number): ChromeAutohideState {
  const at = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0
  return { hidden: false, last: at, shown: at }
}

/** The state the gallery starts in: visible, at the top, nothing travelled. */
export const CHROME_SHOWN = chromeShownAt(0)

/**
 * One scroll event, resolved. Total by construction: every branch returns a
 * state, so the caller can feed it any `scrollTop` a browser reports (including
 * the fractional, the negative and the `NaN` a detached box can produce) without
 * a guard of its own.
 *
 * The order of the branches is the design, not an optimisation:
 *
 *   1. inside the top zone  → visible, and the down-baseline is the top zone
 *      itself, so leaving it costs the full `hideAfterPx` and not a hair;
 *   2. any upward movement  → visible immediately, and the baseline moves to
 *      HERE, which is what makes the next dismissal cost the same 16px again
 *      instead of firing on the first pixel back down;
 *   3. no movement          → the state is already the answer (a scroll event can
 *      fire with an unchanged offset when the content shrinks);
 *   4. downwards            → dismissed once the bar is away OR the travel from
 *      the baseline reaches the threshold. `state.hidden ||` is load-bearing: an
 *      already-hidden bar must not be re-shown by its own continued descent.
 */
export function resolveChromeAutohide(
  state: ChromeAutohideState,
  scrollTop: number,
  topZonePx: number = CHROME_TOP_ZONE_PX,
  hideAfterPx: number = CHROME_HIDE_AFTER_PX,
): ChromeAutohideState {
  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0
  const zone = Math.max(0, topZonePx)
  const after = Math.max(0, hideAfterPx)

  if (top <= zone) return { hidden: false, last: top, shown: top }
  if (top < state.last) return { hidden: false, last: top, shown: top }
  if (top === state.last) return state

  const travelled = top - Math.min(state.shown, top)
  return { hidden: state.hidden || travelled >= after, last: top, shown: state.shown }
}
