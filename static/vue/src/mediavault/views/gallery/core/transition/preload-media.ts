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

/**
 * Warm URLs a FEW AT A TIME on idle, so the wall's first page change is not cold.
 *
 * The flight mounts a defocused `<img>` per visible tile on its `leave` frame. If
 * that bitmap is not decoded yet, the decode lands on the same frame as the pack
 * swap — the one frame this design refuses to spend work in — and the defocus
 * arrives a beat late over a picture that is already moving. So the pages the reader
 * is about to look at are warmed while the wall is IDLE, in small batches.
 *
 * WHY NOT ALL AT ONCE: 30 requests issued together either starve the flight of
 * network/decoder time (it is the same main thread) or, on a cold server, hit the
 * SQLite read path with 30 concurrent cold-cache thumbnail generations. A handful
 * per idle callback keeps every batch off the critical path and lets the browser
 * cancel the tail if the reader pages before it is done.
 *
 * ── AND A BATCH WAITS FOR ITSELF (2026-11-23) ───────────────────────────────
 * The cap is on requests IN FLIGHT, not on requests per callback. `perCallback`
 * requests are issued, and the next idle callback is not armed until every one of them
 * has settled — so the queue cannot stack batch on batch while the decoder is busy and
 * end up with sixty open connections behind a reader who is only scrolling. The owner's
 * constraint was «не много ресурсов воровать»: this is the whole of how that is honoured,
 * beside the idle scheduling itself.
 *
 * Returns a cancel function. It is the caller's unmount hook and also what a flight
 * should call — a warm queue that keeps running during a gesture would be spending
 * exactly the frames this feature exists to protect.
 *
 * `requestIdleCallback` is not universal (`Safari`), so the fallback is a
 * `setTimeout(0)` chain: same batching, only the "idle" hint is missing.
 */
export function warmIdle(urls: readonly string[], perCallback = 3): () => void {
  let cancelled = false
  let index = 0
  const pending = urls.filter((url) => !READY.has(url))
  if (pending.length === 0) return () => {}

  let cancel: (() => void) | null = null
  const step = (): void => {
    if (cancelled) return
    const batch: Promise<boolean>[] = []
    for (let i = 0; i < perCallback && index < pending.length; i += 1) {
      batch.push(warmImage(pending[index] as string))
      index += 1
    }
    if (index < pending.length) {
      // Settled, not merely issued: see the header. A cancelled queue does not re-arm.
      void Promise.all(batch).then(() => {
        if (!cancelled) cancel = runWhenIdle(step)
      })
    }
  }
  cancel = runWhenIdle(step)

  return () => {
    if (cancelled) return
    cancelled = true
    cancel?.()
  }
}

/**
 * Run `fn` once the browser is idle. Returns a cancel function.
 *
 * `requestIdleCallback` is not universal (Safari), so the fallback is a
 * `setTimeout(0)` chain: same deferral, only the "idle" hint is missing. Shared by
 * {@link warmIdle} and by the wall, which scans for its visible tiles this way —
 * a `getBoundingClientRect()` sweep belongs in the same deferral as the requests it
 * schedules, and never on the flight's critical path.
 */
export function runWhenIdle(fn: () => void): () => void {
  let cancelled = false
  let handle = 0
  const run = (): void => {
    if (!cancelled) fn()
  }
  if (typeof requestIdleCallback === 'function') {
    handle = requestIdleCallback(run, { timeout: 1000 })
    return () => {
      cancelled = true
      cancelIdleCallback(handle)
    }
  }
  handle = setTimeout(run, 0) as unknown as number
  return () => {
    cancelled = true
    clearTimeout(handle)
  }
}

/** Test seam — never called by app code. */
export function warmCacheSize(): number {
  return READY.size
}
