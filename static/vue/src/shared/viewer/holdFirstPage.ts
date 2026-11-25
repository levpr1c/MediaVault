/**
 * holdFirstPage — the reader's first-frame reservation.
 *
 * ── THE DEFECT THIS EXISTS FOR (measured 2026-11-25, Firefox, 1440x900, live) ──
 * Both mediavault entry points flipped their state to `ready` the moment
 * `/api/comics/get` answered, so the viewer mounted before any page existed as a
 * bitmap. `ComicViewer` draws pages with `max-width/height: 100%; height: auto`,
 * which is correct — but an `<img>` with no intrinsic size paints 0x0, so the first
 * painted frame of the reader was an empty plate with a spinner. On the modal path
 * the plate was ALSO being clipped by a transformed ancestor (see `ComicViewer`'s
 * `.cv-root` header), so the "empty" frame was 894x47 with the toolbar across the
 * middle of the screen.
 *
 * ── WHY A DECODE HOLD, AND NOT A RESERVED RATIO ──────────────────────────────
 * `/api/comics/get` returns `[{page_number, path}]` and nothing else — there is no
 * width/height anywhere in the comic payload (the `comics` / `comic_pages` tables
 * carry no dimensions; only the *page files* in `files` do, and not through this
 * endpoint). A reserved ratio would therefore be a guess, and a wrong guess is the
 * same reflow one frame later. So the surface is held until the real bitmap is
 * decodable, and the `<img>` the viewer then mounts is served from the decoded
 * image cache with its intrinsic size already known: the first frame it paints is
 * the frame the page is in.
 *
 * ── NOTHING HERE CAN TRAP THE READER ─────────────────────────────────────────
 * A 404, a decode error, a stalled request or a DOM without `decode()` all resolve.
 * The 2s cap is the same order as the modal's own entrance animation plus a cold
 * page read; past it the viewer shows its own state instead of a spinner that never
 * ends. The promise settles ONCE — `load`, `error`, `decode` and the timer race,
 * and the first one wins.
 */
export function holdForFirstPage(filePath: string | undefined, timeoutMs = 2000): Promise<void> {
  if (!filePath) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const img = new Image()
    let settled = false
    let timer = 0
    const done = (): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      resolve()
    }
    img.addEventListener('load', done, { once: true })
    img.addEventListener('error', done, { once: true })
    img.src = `/api/media?path=${encodeURIComponent(filePath)}`
    timer = window.setTimeout(done, timeoutMs)
    // Guarded: a build (or a test DOM) without `decode()` must not turn the hold
    // into a hang, and must not throw before the listeners have had their chance.
    const decoded = img.decode?.()
    if (decoded && typeof decoded.then === 'function') void decoded.then(done, done)
  })
}
