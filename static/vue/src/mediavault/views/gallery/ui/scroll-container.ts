/**
 * scroll-container.ts — THE ONE WALK THAT FINDS WHAT ACTUALLY SCROLLS.
 *
 * Both callers arrived at the same question within one pass:
 * `use-gallery-chrome-autohide.ts` has to listen to the box that scrolls, and
 * `GalleryPagination.vue` has to move that box when a page change has to open the
 * new page from its own beginning. A second copy of the walk would be the second
 * answer to "which box scrolls" that this gallery's rules forbid.
 *
 * ── WHY THE SCROLLER IS FOUND, NEVER NAMED ───────────────────────────────────
 * The gallery does not scroll. MEASURED on the running app: `document.scrollingElement`
 * reports `scrollHeight === innerHeight` (900), while `.mv-main` — the shell's
 * routed container — reports 2283 in an 844 box. `.mv-main` belongs to
 * `MediaVaultApp.vue`, and a gallery file that named it would hard-code a class the
 * shell owns; the day the shell wraps the routed view one level deeper, the name
 * would still be somewhere in the DOM and the behaviour would silently attach to
 * the wrong box. Reading `overflow-y` is the same question the browser asks.
 *
 * ── WHY THERE IS NO OFFSET HELPER HERE ANY MORE ──────────────────────────────
 * A `layoutOffsetWithin(el, scroller)` lived here for one revision, summing
 * `offsetTop` up the `offsetParent` chain, on the assumption that `offsetTop` is
 * the LAYOUT position. It is not: for a `position: sticky` box the used position
 * includes the sticky adjustment, and Firefox reports it — MEASURED on the live
 * 1440x900 page with the bar pinned at the top of a 1438.5px scroll: the chrome's
 * own `offsetTop` came back as **1439**, its distance from the scrollport top, not
 * the 16px it occupies in the flow. `scrollIntoView` is poisoned the same way (a
 * pinned bar is "already visible", so the call is a no-op; with the bar away it
 * moves by the transform, 114px). Both were tried and both are wrong for the same
 * reason, which is why the page change scrolls to the container's own top instead
 * — a number nothing can taint. See `GalleryPagination.vue` for the receipt.
 */

/** The `overflow-y` values that make a box a scroll container. */
const SCROLLS_Y = new Set(['auto', 'scroll', 'overlay'])

/**
 * The nearest scroll container above `from`, or `null` when there is none.
 *
 * `from` itself is skipped: every caller here is asking about a box that must NOT
 * be a scroller (the chrome, whose scroll position it is reacting to).
 *
 * The box's SIZE is deliberately not part of the test. `scrollHeight > clientHeight`
 * is true only once content has painted, and the chrome mounts while the gallery is
 * still fetching its first page — a discovery step that waited for content would
 * attach late, or never on an empty gallery. `overflow-y: auto` on a box that cannot
 * scroll is harmless: no events arrive.
 */
export function scrollParentOf(from: HTMLElement | null): HTMLElement | null {
  if (from === null || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return null
  }
  let node: HTMLElement | null = from.parentElement
  while (node !== null) {
    const { overflowY } = window.getComputedStyle(node)
    if (SCROLLS_Y.has(overflowY)) return node
    node = node.parentElement
  }
  return null
}

/**
 * ── THE DOCUMENT IS A SCROLL CONTAINER TOO (2026-12-08) ──────────────────────
 * `scrollParentOf` only ever returns an ELEMENT. That was the whole story while
 * the shell was `.mv-shell { height: 100vh }` with `.mv-main { overflow-y: auto }`:
 * the page never scrolled, so the element walk always found the box.
 *
 * On a PHONE it no longer is, and it must not be. Owner: «я скроллю просто
 * страницу галерею, и у меня не убирается нижняя панель [браузера]… надо, чтобы
 * когда страница закончилась, убиралась панель». Chrome/Safari collapse their
 * retractable toolbar on the DOCUMENT's scroll only — an inner `overflow-y: auto`
 * box that wraps the whole page keeps it pinned forever. So the phone shell lets
 * the document scroll (`MediaVaultApp.vue`), the element walk finds nothing, and
 * every consumer of this module (chrome autohide, the pager's scroll-to-top, the
 * wall's warm gate, the comics catalog) has to work against `window` instead.
 *
 * ── ONE SHAPE FOR BOTH, SO NO CALLER BRANCHES ───────────────────────────────
 * The union is hidden behind three questions each consumer already asks: where am
 * I, go to the top, tell me when it moves. `subscribe` returns its own
 * unsubscribe, so the hooks keep their symmetric mount/unmount shape.
 */
export interface ScrollSource {
  /** Current vertical offset of the scrolling viewport. */
  readonly scrollTop: () => number
  /** Put the beginning of the content at the top of the scrollport. */
  readonly reset: () => void
  /** Listen for movement; the returned function detaches exactly this listener. */
  readonly subscribe: (onScroll: () => void) => () => void
}

function elementSource(element: HTMLElement): ScrollSource {
  return {
    scrollTop: () => element.scrollTop,
    reset: () => {
      element.scrollTop = 0
    },
    subscribe: (onScroll) => {
      element.addEventListener('scroll', onScroll, { passive: true })
      return () => element.removeEventListener('scroll', onScroll)
    },
  }
}

/**
 * The document's own scrollport. `document.scrollingElement` is the element the
 * browser actually moves (`<html>` in standards mode), but the EVENT a listener
 * must use is the window's: scroll events do not bubble, and the document's is
 * dispatched at the window, not at `<html>`.
 */
function documentSource(): ScrollSource | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  const scrolling = (document.scrollingElement as HTMLElement | null) ?? document.documentElement
  return {
    scrollTop: () => (typeof window.scrollY === 'number' ? window.scrollY : scrolling.scrollTop),
    reset: () => {
      try {
        window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
      } catch {
        scrolling.scrollTop = 0
      }
    },
    subscribe: (onScroll) => {
      window.addEventListener('scroll', onScroll, { passive: true })
      return () => window.removeEventListener('scroll', onScroll)
    },
  }
}

/**
 * Whatever actually scrolls `from`: the nearest element scroller, else the
 * document, else `null` when there is nothing to listen to at all.
 */
export function scrollSourceOf(from: HTMLElement | null): ScrollSource | null {
  const element = scrollParentOf(from)
  if (element !== null) return elementSource(element)
  return documentSource()
}
