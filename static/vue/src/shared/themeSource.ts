/**
 * THE ONE READ OF THE LIVE UI THEME — `<html data-theme>`, for inline paint.
 *
 * ── WHY THIS MODULE EXISTS ───────────────────────────────────────────────────
 * Dark is the base theme (`:root` in every build) and light is an opt-in
 * `[data-theme="light"]` override, so CSS follows the attribute by itself. A
 * colour written INLINE does not: an inline `color` outranks every `[data-theme]`
 * block in the cascade, which is why `shared/tagChipStyle.ts` takes the theme as
 * an argument at all. That argument defaulted to `'dark'` and every gallery call
 * site omitted it, so a chip computed the SAME ink on a white panel as on a black
 * one — measured 2.73:1 on the light gallery, where the dark-ground ink reads as
 * the black halo the owner described: «такой обводка у тегов, она чёрная… чёрная
 * для чёрной темы, белая для белой».
 *
 * ── ONE SOURCE, TWO WRITERS ─────────────────────────────────────────────────
 * The attribute is flipped in two places, and both of them write
 * `<html data-theme>`: `shared/AppHeader.vue` through `shared/fx/themeWave.ts`,
 * and the portal's self-heal (`portal/setup/wizard.ts:203`). A third writer —
 * the base.html theme toggle that lived in `shell/utils.ts:107` — went with that
 * template on 2026-11-15. Neither survivor owns a store, so this module does not
 * ask them to change: it OBSERVES the attribute. That keeps the direction of the
 * dependency one-way (theme source lives where the attribute lives) and makes the
 * module usable from a build that has no header at all.
 *
 * ── DEFAULTS ────────────────────────────────────────────────────────────────
 * Absent attribute → `'dark'`, because that is what the stylesheets do (dark is
 * `:root`). No `document` (a unit test on a pure helper, a future SSR pass) →
 * `'dark'` as well; nothing here throws on either.
 *
 * ── THE OBSERVER IS ASYNC, AND `syncUiTheme()` IS THE ESCAPE HATCH ──────────
 * `MutationObserver` delivers its callback as a microtask, so code that flips the
 * attribute and reads `uiTheme.value` in the same tick sees the OLD value. Test
 * suites and one-shot measuring scripts call `syncUiTheme()` to re-read
 * synchronously; component code does not need it, because a flip is always a
 * user gesture and a render has happened by the time anything is painted.
 */

import { ref } from 'vue'

/** The two themes this app has. Same union `tagChipStyle.ts` measures against. */
export type UiTheme = 'dark' | 'light'

/** The attribute every build's stylesheet keys its light override off. */
export const THEME_ATTRIBUTE = 'data-theme'

/**
 * Read the attribute, RIGHT NOW, with every degenerate case folded into `'dark'`.
 * Exported so a caller can ask the DOM a question without subscribing to it.
 */
export function readUiTheme(): UiTheme {
  if (typeof document === 'undefined') return 'dark'
  const root = document.documentElement
  if (!root) return 'dark'
  return root.getAttribute(THEME_ATTRIBUTE) === 'light' ? 'light' : 'dark'
}

/**
 * The live theme, as a ref so Vue re-renders the inline paint that depends on it.
 * READ IT; do not write it (writing it would not change the stylesheets).
 */
export const uiTheme = ref<UiTheme>(readUiTheme())

/** Re-read the attribute into `uiTheme`. Returns the value it settled on. */
export function syncUiTheme(): UiTheme {
  const next = readUiTheme()
  if (uiTheme.value !== next) uiTheme.value = next
  return next
}

/**
 * Keep `uiTheme` in step with the attribute. `attributeFilter` is not an
 * optimisation — it also stops the observer from waking up for `data-role`,
 * `lang` and every other attribute the portal writes on `<html>` at boot.
 */
function followDocumentTheme(): void {
  if (typeof document === 'undefined') return
  if (typeof MutationObserver === 'undefined') return
  const root = document.documentElement
  if (!root) return
  new MutationObserver(() => {
    syncUiTheme()
  }).observe(root, { attributes: true, attributeFilter: [THEME_ATTRIBUTE] })
}

followDocumentTheme()
