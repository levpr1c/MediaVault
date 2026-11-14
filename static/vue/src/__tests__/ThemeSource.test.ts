/**
 * `shared/themeSource.ts` — THE ONE READ OF THE LIVE UI THEME — plus the four
 * call sites that must pass it to the chip helper.
 *
 * ── WHAT WENT WRONG WITHOUT IT ──────────────────────────────────────────────
 * `tagChipWash` / `tagChipStyle` take a `theme: 'dark' | 'light'` argument that
 * defaults to `'dark'`, because their paint is INLINE and an inline `color`
 * outranks every `[data-theme="light"]` block in the cascade. Every gallery call
 * site omitted it, so the SAME chip computed byte-identical in both themes —
 * measured live: `rgb(213,110,110)` on a white panel, ~2.8:1, which reads as a
 * pale label inside a dark halo. The owner's report was «такой обводка у тегов,
 * она чёрная… должна быть другой: чёрная для чёрной темы, белая для белой».
 *
 * ── WHY THE CALL-SITE HALF IS ASSERTED OFF SOURCE ───────────────────────────
 * The defect was an ARGUMENT NOBODY PASSED, and happy-dom cannot see it: a
 * component renders the dark ink and the light ink with the same three
 * declarations, so "did this file pass the theme?" has no DOM answer. The suite
 * therefore reads the four files and pins the exact call, the same way
 * `GalleryTileChipSidebarGeometry` pins declarations it cannot render. A rename
 * that drops the argument goes red here instead of silently on a light screen.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { THEME_ATTRIBUTE, readUiTheme, syncUiTheme, uiTheme } from '../shared/themeSource'

const SRC = join(import.meta.dirname, '..')

function source(relative: string): string {
  try {
    return readFileSync(join(SRC, relative), 'utf8')
  } catch {
    return ''
  }
}

/** Let a `MutationObserver` callback run; it is delivered as a microtask. */
function flushObserver(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

beforeEach(() => {
  document.documentElement.removeAttribute(THEME_ATTRIBUTE)
  syncUiTheme()
})

afterEach(() => {
  document.documentElement.removeAttribute(THEME_ATTRIBUTE)
  syncUiTheme()
})

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE ATTRIBUTE IS THE SOURCE — including every degenerate case
 * ═══════════════════════════════════════════════════════════════════ */

describe('themeSource · reads <html data-theme>', () => {
  it('an ABSENT attribute is DARK, because that is what the stylesheets do', () => {
    // Dark is `:root` in all five builds and light is the opt-in override, so a
    // document with no attribute is painted dark. Guessing `light` here is the
    // one wrong answer available.
    expect(document.documentElement.hasAttribute(THEME_ATTRIBUTE)).toBe(false)
    expect(readUiTheme()).toBe('dark')
    expect(uiTheme.value).toBe('dark')
  })

  it('`light` is the only value that means light', () => {
    document.documentElement.setAttribute(THEME_ATTRIBUTE, 'light')
    expect(readUiTheme()).toBe('light')
    syncUiTheme()
    expect(uiTheme.value).toBe('light')
    // Anything else — a stale value, a typo, a future third theme this app does
    // not have — falls back to the base theme rather than to a colour nobody
    // measured a floor for.
    for (const other of ['dark', 'sepia', '', 'LIGHT']) {
      document.documentElement.setAttribute(THEME_ATTRIBUTE, other)
      expect(readUiTheme()).toBe('dark')
    }
  })

  it('follows the attribute without being asked, so a flip repaints', async () => {
    // The writers of this attribute (`AppHeader` via `shared/fx/themeWave.ts`,
    // `portal/setup/wizard.ts:203`) know nothing about this module. One observer
    // instead of two call-site notifications. The third writer named here until
    // 2026-11-15 (`shell/utils.ts`, the deleted base.html theme toggle) went with
    // the template.
    document.documentElement.setAttribute(THEME_ATTRIBUTE, 'light')
    await flushObserver()
    expect(uiTheme.value).toBe('light')

    document.documentElement.setAttribute(THEME_ATTRIBUTE, 'dark')
    await flushObserver()
    expect(uiTheme.value).toBe('dark')

    document.documentElement.removeAttribute(THEME_ATTRIBUTE)
    await flushObserver()
    expect(uiTheme.value).toBe('dark')
  })

  it('`syncUiTheme()` is the same read, synchronously, for a same-tick caller', () => {
    // The observer is a microtask, so a script that flips the attribute and
    // measures in the same tick would otherwise read the old value.
    document.documentElement.setAttribute(THEME_ATTRIBUTE, 'light')
    expect(syncUiTheme()).toBe('light')
    expect(uiTheme.value).toBe('light')
  })

  it('does not react to any OTHER attribute on <html>', async () => {
    // `attributeFilter` is load-bearing: the portal writes `lang`, `data-role`
    // and `data-permissions` on this element at boot. Observing all attributes
    // would wake the callback for each of them and, worse, make a future
    // `data-theme`-shaped value look authoritative.
    document.documentElement.setAttribute('data-role', 'god')
    await flushObserver()
    expect(uiTheme.value).toBe('dark')
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · EVERY CALL SITE PASSES IT — the half no DOM test can see
 * ═══════════════════════════════════════════════════════════════════ */

describe('themeSource · the chip helper receives the theme at every call site', () => {
  const CALL_SITES: ReadonlyArray<[string, string]> = [
    [
      'mediavault/views/gallery/ui/use-gallery-sidebar-groups.ts',
      'tagChipWash(colour, selected, CHIP_ALPHA, uiTheme.value)',
    ],
    [
      'mediavault/components/ContentSearchCard.vue',
      'tagChipWash(color, isSelected(tag), 0.08, uiTheme.value)',
    ],
    [
      'content-mgmt/components/tabs/FilesTab.vue',
      'tagChipStyle(tagColor(tag), isSelected(tag), { theme: uiTheme.value })',
    ],
    [
      'content-mgmt/components/ComicPageViewer.vue',
      "tagChipStyle(props.tagColor?.(tag) ?? '#ccc', isSelected(tag), { theme: uiTheme.value })",
    ],
  ]

  it.each(CALL_SITES)('%s passes the live theme', (file, call) => {
    const src = source(file)
    expect(src).not.toBe('')
    expect(src).toContain(call)
  })

  it.each(CALL_SITES)('%s imports the theme from the shared module, not the DOM', (file) => {
    // One module, no per-component sniffing: a second `getAttribute('data-theme')`
    // in a component is the duplication this file exists to delete.
    const src = source(file)
    expect(src).toMatch(/import\s*\{\s*uiTheme\s*\}\s*from\s*'[@/.\w]*shared\/themeSource'/)
    expect(src).not.toContain('dataset.theme')
    expect(src).not.toContain("getAttribute('data-theme')")
  })

  it('the gallery tile keeps its own measured ground instead of the page theme', () => {
    // `LightboxPanel.vue` reads the LUMINANCE OF ITS OWN PANEL rather than the
    // page attribute, because that panel keeps its dark glass in both themes.
    // Pinned so nobody "unifies" it onto `themeSource` and darkens the neutral
    // ink to ~1.9:1 on a ground that never turned light.
    const src = source('components/LightboxPanel.vue')
    expect(src).not.toContain('shared/themeSource')
    expect(src).toContain('panelTheme')
  })
})
