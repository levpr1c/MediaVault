/**
 * The `show_gallery_tags` vocabulary — the three ways tile tags can be placed.
 *
 * ── WHY THIS FILE EXISTS, AND WHY IT IS NOT A GALLERY HOOK ───────────────────
 * It used to be exported from `mediavault/views/gallery/useGalleryMetaStrip.ts`,
 * and the SETTINGS build imported it from there — `settings/stores/useSettingsStore.ts`
 * and `settings/components/GalleryCardStyleToggle.vue`. Two SPA bundles reaching
 * into a third's view directory for a type and a validator was the actual defect;
 * the settings build simply happened to be the only consumer, so the coupling
 * looked harmless until the gallery was replaced wholesale and took the settings
 * build's type-check down with it.
 *
 * `src/shared/` is the documented home for a capability more than one build uses,
 * so that is where it lives now. Nothing about the three values changed: they are
 * transcribed from the BACKEND, which is the only authority for them.
 *
 * ── THE VALUES ARE THE BACKEND'S, NOT OURS ───────────────────────────────────
 * `src/app/services/settings_ops.py:49`:
 *
 *     _GALLERY_TAG_STYLE_MODES = frozenset({'card', 'simple', 'below'})
 *
 * and `normalize_gallery_tag_style` (`:52-64`) accepts a bool UNCHANGED (the
 * legacy representation) or one of those three strings verbatim, rejecting
 * everything else — `bool()` is deliberately not applied, because a non-empty
 * string is always truthy, so `'below'` would collapse to `'card'` and the junk
 * `'true'`/`'1'` with it.
 *
 * The ORDER here is the order `GalleryCardStyleToggle.OPTIONS` renders in, not a
 * set order: the toggle shows all three and `GALLERY_STYLE_MODES.length` is
 * asserted against the rendered option count, so it has to be an array.
 *
 * ── WHAT THIS DOES NOT CLAIM ─────────────────────────────────────────────────
 * Nothing in the gallery reads these. The mockup's tile renders its metadata strip
 * unconditionally (`GalleryTile.vue`'s `.gv-meta`), so the `card` / `simple` /
 * `below` choice is currently a SETTINGS-SIDE setting with no reader in the
 * gallery — see the report: that is a consequence of the wholesale replacement,
 * recorded rather than papered over, and the settings UI is left exactly as it was
 * because it is not this stage's to redesign.
 */

/** Where tile tags are placed. Mirrors `settings_ops.py:49` exactly. */
export type GalleryStyleMode = 'card' | 'simple' | 'below'

/** All three, in render order. Never derive this with `Object.keys`. */
export const GALLERY_STYLE_MODES: readonly GalleryStyleMode[] = ['card', 'simple', 'below']

/**
 * Narrow an untrusted value — a `settings.json` on disk, or a response body.
 *
 * Deliberately STRICT: `'card'` and `'simple'` are accepted, everything else is
 * not, including the legacy booleans. The bool translation is the caller's job and
 * belongs there, because `useSettingsStore.galleryCardStyle` has to distinguish
 * "absent" (the `config.py:186` default of `simple`) from "present and false",
 * and a validator that swallowed both would collapse the two.
 */
export function isGalleryStyleMode(value: unknown): value is GalleryStyleMode {
  return typeof value === 'string' && (GALLERY_STYLE_MODES as readonly string[]).includes(value)
}