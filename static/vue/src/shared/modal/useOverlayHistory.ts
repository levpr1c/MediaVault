import { onUnmounted, watch } from 'vue'

/**
 * `useOverlayHistory` — makes one overlay a history entry, so Back closes it.
 *
 * ── THE PROBLEM IT SOLVES ───────────────────────────────────────────────────
 * An overlay that only exists in component state is invisible to the browser.
 * Back therefore does not close it: it leaves the page (or, on a screen with
 * earlier entries, teleports to a previous route) while the modal is still on
 * the screen being unmounted with the route it belonged to. The reader pressed
 * "back" and lost their place instead of losing the dialog.
 *
 * ── THE CONTRACT (mirrors `lightbox/mount.ts`, which lane B owns) ─────────────
 *   * opening PUSHES one marker entry — one per open, never one per render;
 *   * the browser Back pops that entry and the `popstate` listener closes the
 *     overlay WITHOUT touching history again (the entry is already gone);
 *   * closing through the UI (X, Escape, backdrop) goes `history.back()`, which
 *     consumes our own entry, so the next Back still does what the reader
 *     expects. The `ownsEntry` flag flips before `back()` so the resulting
 *     `popstate` cannot close an overlay that is already closing.
 *
 * ── WHAT IT DELIBERATELY DOES NOT DO ────────────────────────────────────────
 * It never rewrites the URL: the marker lives in `history.state`, the address
 * stays the page's own. It does not stack overlays either — one open overlay,
 * one entry; a second overlay would need its own instance and its own close
 * ordering, which no screen in this repo has yet.
 *
 * ── UNMOUNT WHILE OPEN ──────────────────────────────────────────────────────
 * The entry is left behind rather than "cleaned up" with `history.back()`: the
 * overlay can disappear because the ROUTE changed, and calling `back()` there
 * would fight the navigation the reader just made. A leftover marker entry
 * costs one Back press that lands on the same address, which is the same
 * trade-off the lightbox already makes.
 */
export function useOverlayHistory(
  open: () => boolean,
  close: () => void,
  key = 'mvOverlay',
): void {
  let ownsEntry = false

  function onPopstate(): void {
    if (!ownsEntry) return
    ownsEntry = false
    close()
  }

  watch(open, (isOpen) => {
    if (isOpen) {
      if (ownsEntry) return
      ownsEntry = true
      try {
        window.history.pushState({ [key]: true }, '')
      } catch {
        // A history write can be refused (file://, sandboxed iframe). The
        // overlay still opens and closes; only Back stops reaching it.
        ownsEntry = false
      }
      return
    }
    if (!ownsEntry) return
    ownsEntry = false
    try {
      window.history.back()
    } catch {
      // No history to step over — nothing to undo.
    }
  })

  window.addEventListener('popstate', onPopstate)
  onUnmounted(() => window.removeEventListener('popstate', onPopstate))
}
