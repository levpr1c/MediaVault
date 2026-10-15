/**
 * Density → column TARGET width, in CSS pixels. THE ONLY COPY.
 *
 * ── WHY IT LIVES HERE AND NOT IN THE STORE ──────────────────────────────────
 * Two modules want this table: the store, which owns `density`, and
 * `use-grid-layout.ts`, which turns it into a column count. They used to carry
 * a literal each, and a duplicated literal is a divergence waiting to happen —
 * the store could say `260` while the packer believed `220` and the only
 * symptom would be a toolbar tooltip disagreeing with the rendered wall.
 *
 * So the table is declared once, in the pure layout layer (no Pinia, no Vue,
 * no DOM — importing it must not drag the store's 1260-row seed generation in
 * behind it), and both sides import THIS object:
 *
 *   • `store/gallery.ts` re-exports it as `DENSITY_TARGET_WIDTH`, unchanged
 *     name, so `GalleryGrid.vue`, `GalleryEmptyState.vue`, `SettingsToolbar.vue`
 *     and the store spec keep their import path.
 *   • `use-grid-layout.ts` imports it directly as the default density map.
 *
 * `gallery.spec.ts` and `use-grid-layout.spec.ts` both assert this table, and
 * `gallery.spec.ts` additionally asserts the store's re-export is this very
 * object by identity — so a future second copy fails a spec instead of
 * quietly drifting.
 *
 * ── THE VALUES ──────────────────────────────────────────────────────────────
 * Legacy's `--thumb-col-width` ladder: S = 160px, M = 220px, L = 300px
 * (`static/vue/src/…/density.ts:11-15`, contract-asserted at
 * `DensityContract.test.ts:148`, and written to the gallery root at
 * `gallery.js:656`). 220 is also the `:root` fallback of the custom property
 * itself (`mediavault.css:7`), and the number legacy's own `calcColumnCount`
 * falls back to when the property cannot be read (`gallery.js:566`).
 */

import type { Density } from '../types'

export const DENSITY_TARGET_WIDTH: Readonly<Record<Density, number>> = { s: 160, m: 220, l: 300 }