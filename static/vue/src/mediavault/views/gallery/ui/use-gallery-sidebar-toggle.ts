/**
 * The gallery sidebar's open state, read from its ONE holder — the view-local half
 * of the toggle `GalleryView.vue` renders.
 *
 * ── WHERE `open` LIVES ───────────────────────────────────────────────────────
 * In the Pinia store: `sidebarOpen` (`stores/useGallery.ts:228`), flipped by the
 * store's own `toggleSidebar()` (`:372-375`), which also persists it into the
 * `mv-mockup-settings` envelope (`core/store/prefs.ts`). There is deliberately NO
 * local `ref` here and no second copy anywhere: a second holder is how a toggle and
 * a panel disagree, and this file is a reader plus a single call, not a holder.
 *
 * ── WHY A HOOK AND NOT A CALL IN THE VIEW ────────────────────────────────────
 * `GalleryView.vue` is the assembly seam — it decides WHERE panels sit, and the
 * store is read-only to view code. The differing behaviour (which ref, which
 * setter) belongs in a view-local hook under `views/gallery/`, which is this file.
 * `GallerySidebar.vue` already reads the same holder (`open = computed(() =>
 * store.sidebarOpen)`) and already calls the same setter from its scrim (`:134`),
 * so this hook adds a second CALLER, never a second owner.
 *
 * ── PERSISTENCE: ALREADY ANSWERED, NO NEW KEY ────────────────────────────────
 * `toggleSidebar()` persists on every flip, and `readPrefs()` restores it at store
 * construction — so the collapsed state survives a reload with nothing added here.
 * A `mediavault_*` key of its own (the `density.ts` pattern) would be a second
 * envelope for one boolean the store already carries; the whole point of the prefs
 * envelope is that there is one.
 */

import { computed, type ComputedRef } from 'vue'

import { useGalleryStore } from '../../../stores/useGallery'

export interface GallerySidebarToggle {
  /** The store's `sidebarOpen`, read live. `true` = the panel is in the row. */
  readonly open: ComputedRef<boolean>
  /** The store's own setter — the only writer this view may call. */
  toggle: () => void
}

export function useGallerySidebarToggle(): GallerySidebarToggle {
  const store = useGalleryStore()
  const open = computed<boolean>(() => store.sidebarOpen)

  function toggle(): void {
    store.toggleSidebar()
  }

  return { open, toggle }
}
