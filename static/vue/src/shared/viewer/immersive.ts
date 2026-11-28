/**
 * ─── «ЭТО ТЕЛЕФОН?» — ОДНО ПОНЯТИЕ НА ЧИТАЛКУ И НА ОБОЛОЧКУ ──────────────────
 *
 * The reader and the route shell that wraps it have to agree on ONE question:
 * «is this a phone?». Two files need the answer (the shared reader and the
 * mediavault route), so the answer lives here — a query string and a way to ask
 * it synchronously, plus the reactive wrapper the project already owns.
 *
 * ── THE QUERY, AND WHY IT IS NOT ONLY A WIDTH ───────────────────────────────
 * The project's phone breakpoint is `(max-width: 599.98px)` — it is the one the
 * gallery's sidebar, `MobileChrome` and the reader's own phone block use. But a
 * width-only question answers «no» to a phone held in landscape (844x390): the
 * viewport is WIDE, and the reader would keep the site header, the chrome card
 * and the bottom bar over a 390px-tall screen — the exact case the owner
 * photographed. So the query is the width breakpoint OR a viewport too short to
 * be a desktop window:
 *
 *     (max-width: 599.98px), (max-height: 599.98px)
 *
 * A desktop window shorter than 600px is a rare shape and is treated as a
 * phone-sized surface anyway — the immersive reader is the right call there.
 *
 * ── WHY `matchMedia` AND NEVER `window.innerWidth` ───────────────────────────
 * `window.innerWidth` is BANNED project-wide and 12 suites assert its
 * absence: a width read in JS is a width read at the wrong moment (it does not
 * follow a container, and it does not follow a rotation until the next paint).
 * `matchMedia` is the platform's own answer and it is what the gallery's
 * `use-gallery-mobile-view.ts` and `use-gallery-chrome-autohide.ts` already use.
 *
 * ── WHY THE SEED IS READ SYNCHRONOUSLY ──────────────────────────────────────
 * `useMediaQuery` learns the answer in `onMounted`, so a component that only
 * read the ref would paint ONE FRAME with the desktop answer — on a phone that
 * frame is a chrome bar over the page, i.e. the exact flash the owner would
 * see. The seed below reads `matchMedia` at setup time, so the FIRST render is
 * already the right one; `useMediaQuery` then keeps it in sync.
 */
import { useMediaQuery } from '../../composables/useMediaQuery'

/** The phone, in EITHER orientation. See the module docstring. */
export const PHONE_VIEWPORT_QUERY = '(max-width: 599.98px), (max-height: 599.98px)'

/**
 * The synchronous answer, for the first render and for anything that cannot
 * wait for a mount (a seed value, a guard).
 */
export function phoneViewportNow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia(PHONE_VIEWPORT_QUERY).matches
  } catch {
    // A broken `matchMedia` (an old engine, a hostile stub) must not take the
    // reader down: the desktop answer is the safe one — the chrome stays.
    return false
  }
}

/**
 * The reactive answer, seeded with the synchronous one so the first paint is
 * already correct. Re-reads on every change (a rotation, a resize, a window
 * dragged across the breakpoint).
 */
export function usePhoneViewport(): ReturnType<typeof useMediaQuery> {
  return useMediaQuery(PHONE_VIEWPORT_QUERY, phoneViewportNow())
}
