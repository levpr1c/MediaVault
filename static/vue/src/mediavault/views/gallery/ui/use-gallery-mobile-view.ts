/**
 * use-gallery-mobile-view.ts — the gallery's phone breakpoint.
 *
 * ── THE BREAKPOINT IS ONE LITERAL, IN ONE PLACE ─────────────────────────────
 * `(max-width: 599.98px)` is the same literal `GallerySidebar.css` uses for its
 * `display: none` block and `MobileChrome.css` uses for the compact bar. The
 * `600px` block just above it in both sheets is the 0.02 sliver that resolves to
 * the desktop layout. This hook is the JS half of that query, and
 * `window.innerWidth` is never read — the project bans it and twelve suites
 * assert its absence.
 *
 * ── THE DRAWER-CLOSE WRITE IS GONE (2026-12-08) ─────────────────────────────
 * This hook used to close a drawer restored open from the desktop prefs: on a
 * 360px screen that drawer covered the wall, so closing it on entry was a
 * correction. The owner then removed the phone sidebar entirely («Side Bar
 * мобильный должен быть убран вообще»), and the write lost its subject — worse,
 * it kept its side effect: `toggleSidebar()` PERSISTS, so every phone visit wrote
 * `sidebarOpen: false` into the shared prefs and the reader's desktop column was
 * closed the next time they opened it, for a drawer that no longer exists. A
 * correction that changes a state nobody can see is not a correction.
 *
 * What remains is what the name says: the breakpoint, read from the media query,
 * never sniffed. The sidebar's own state is still `use-gallery-sidebar-toggle.ts`,
 * the only reader/writer seam, and the sidebar component still hosts the two
 * mirrors that must exist exactly once — it is simply not drawn below 600px.
 */

import { type Ref } from 'vue'

import { useMediaQuery } from '../../../../composables/useMediaQuery'

export interface GalleryMobileView {
  /** `true` below 600px: the compact bar replaces the desktop silhouette. */
  readonly phone: Ref<boolean>
}

export function useGalleryMobileView(): GalleryMobileView {
  const phone = useMediaQuery('(max-width: 599.98px)', false)
  return { phone }
}
