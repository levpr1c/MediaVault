/**
 * use-gallery-mobile-view.ts — the gallery's phone breakpoint, and the drawer
 * state a phone has to start from.
 *
 * ── THE BREAKPOINT IS ONE LITERAL, IN ONE PLACE ─────────────────────────────
 * `(max-width: 599.98px)` is the same literal `GallerySidebar.css` switches its
 * drawer on (`@media (max-width: 599.98px)`) and the `600px` block above it is
 * the 0.02 sliver that resolves to the desktop column. This hook is the JS half
 * of that query, and `window.innerWidth` is never read — the project bans it and
 * twelve suites assert its absence.
 *
 * ── WHY THE DRAWER IS CLOSED ON A PHONE ────────────────────────────────────
 * `sidebarOpen` is persisted in the prefs envelope, which is right on desktop
 * (the column keeps its state between visits) and wrong on a phone: a drawer
 * restored open covers a 360px wall almost completely, and the wall is the
 * page. So the first phone render closes it — once, through the store's own
 * `toggleSidebar()` — and after that the toggle in `MobileChrome.vue` owns the
 * state exactly as the desktop toggle does. No second holder is introduced:
 * `use-gallery-sidebar-toggle.ts` remains the only reader/writer seam.
 *
 * The watch is `immediate`, which matters because `useMediaQuery` starts from
 * its `false` default and only learns the real match on mount.
 */

import { watch, type Ref } from 'vue'

import { useMediaQuery } from '../../../../composables/useMediaQuery'
import { useGallerySidebarToggle } from './use-gallery-sidebar-toggle'

export interface GalleryMobileView {
  /** `true` below 600px: the compact bar replaces the desktop silhouette. */
  readonly phone: Ref<boolean>
}

export function useGalleryMobileView(): GalleryMobileView {
  const phone = useMediaQuery('(max-width: 599.98px)', false)
  const { open, toggle } = useGallerySidebarToggle()

  watch(
    phone,
    (isPhone) => {
      // Closing on ENTRY to the phone layout only. Toggling back to desktop must
      // not reopen a sidebar the reader closed, and it must not close one they
      // left open — desktop's persisted state is theirs.
      if (isPhone && open.value) toggle()
    },
    { immediate: true },
  )

  return { phone }
}
