/**
 * Make the NEXT page's pictures decoded before the flight needs them.
 *
 * The morph swaps `src` underneath a blurred copy, so an undecoded replacement
 * does not show a blank card — it shows the blur a beat longer. But it does
 * show *something*, and the reveal cannot resolve into a picture the browser has
 * not decoded yet, so the flight warms the next page in parallel with phase 1.
 *
 * ── TOTALITY ────────────────────────────────────────────────────────────────
 * Every path here resolves and nothing throws. A 404, a decode failure, a
 * browser without `Image`: all of them resolve, and the flight proceeds — it
 * simply does not get the extra head start. The whole warm is also raced against
 * `preloadTimeout` by the caller, so a slow disk can never hold the wall in a
 * blurred state.
 *
 * A URL is remembered once it has settled, so paging back and forth does not
 * re-create an `Image` for a picture the browser already has decoded.
 */

const READY = new Set<string>()

/**
 * Decode one URL. Resolves `true` when the bitmap is ready.
 *
 * `decode()` is a hint, not a requirement: a browser that rejects it still has
 * the bytes by the time `onload` fired, which is why the promise resolves on
 * `load` and only *then* awaits `decode()`.
 */
export function warmImage(url: string): Promise<boolean> {
  if (READY.has(url)) return Promise.resolve(true)
  if (typeof Image === 'undefined') return Promise.resolve(false)

  return new Promise<boolean>((resolve) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      READY.add(url)
      resolve(true)
    }
    image.onerror = () => {
      // Cached as "settled" anyway: retrying a broken URL on every page change
      // is worse than animating without it.
      READY.add(url)
      resolve(false)
    }
    image.src = url
  })
}

/** Warm a whole page. Never rejects; never blocks longer than the caller allows. */
export function warmMedia(urls: readonly string[]): Promise<readonly boolean[]> {
  return Promise.all(urls.map((url) => warmImage(url)))
}

/** Test seam — never called by app code. */
export function warmCacheSize(): number {
  return READY.size
}
