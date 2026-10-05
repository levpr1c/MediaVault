// ─── Wall sizing: fixed cell vs justified rows (view-local pref) ────────────
// `V2JustifiedWall` takes `sizing: 'fixed' | 'rows'`; this module owns the
// CHOICE between them and its persistence — nothing else, and in particular not
// the shared gallery store (D-STORE: `stores/useGallery.ts` is read-only for
// view code, and its `GalleryLayout` is `masonry | bento`).
//
// It deliberately does not live in `components/gallery/density.ts`: that file is
// COMMITTED, shared with gen1, and holds the legacy-parity `mediavault_thumb_size`
// key whose value must stay a numeric WIDTH. Wall sizing is a v2-only
// presentation choice, so it gets its own key next to the view that owns it.
//
// Persisted VERBATIM as the prop value, so what is on disk is exactly what the
// wall renders (`data-sizing="rows"` on the grid root). Absent / unreadable /
// unknown values collapse to `fixed` — the same default the prop declares, so a
// corrupt entry can never put the wall into a model the user did not pick, and
// `?layout=bento` in the URL keeps winning over a stored `rows` because the
// store's layout branch is checked first (see useV2Toolbar.layoutModes).

/** Tile sizing model of the justified wall. */
export type WallSizing = 'fixed' | 'rows'

/** localStorage key; the stored value IS a WallSizing. */
export const WALL_SIZING_STORAGE_KEY = 'mediavault_v2_wall_sizing'

/** Normalize a stored/raw value to a WallSizing; null when unknown. */
export function normalizeWallSizing(value: unknown): WallSizing | null {
  return value === 'fixed' || value === 'rows' ? value : null
}

/** Read the persisted choice; `fixed` when absent/invalid/unavailable. */
export function readStoredWallSizing(): WallSizing {
  try {
    return normalizeWallSizing(localStorage.getItem(WALL_SIZING_STORAGE_KEY)) ?? 'fixed'
  } catch {
    return 'fixed'
  }
}

/** Persist the choice verbatim. Never throws (private mode = live only). */
export function storeWallSizing(sizing: WallSizing): void {
  try {
    localStorage.setItem(WALL_SIZING_STORAGE_KEY, sizing)
  } catch {
    /* storage unavailable (private mode) — sizing still applies live */
  }
}