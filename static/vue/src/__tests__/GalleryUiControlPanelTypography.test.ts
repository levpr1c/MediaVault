import { describe, expect, it } from 'vitest'

import { readUi, stripComments } from './galleryCss'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — THE CONTROL PANEL'S SMALL TEXT IS THE LIGHTER FACE.
 *
 * THE OWNER'S WORDS, 2026-10-14: «Unvounded для ЗАГОЛОВКА ТАМ,
 * для лого, а не для писанины». Unbounded is for HEADINGS and the
 * logo; the controls a reader actually reads all day — the strip's
 * pills, the page numbers, the `Prev`/`Next` words, the `7 / 42`
 * badge, the `(N)` on every tag chip — are IBM Plex Sans.
 *
 * The scope was agreed EXPLICITLY and narrowly, after the owner was
 * asked whether the sidebar's group titles should move too. They said
 * no. So this suite is deliberately two-sided: it pins the small text
 * to `--font` AND pins the two headings plus the wordmark to
 * `--font-display`. A one-sided suite would let a "fix" that swapped
 * the whole build to IBM Plex pass, which is the failure the owner's
 * sentence rules out («для лого»).
 *
 * IT DOES NOT REOPEN THE `inherit` DECISION. `.gv-btn`,
 * `.gv-pagination__step` and `.gv-pagination__num` say
 * `font-family: inherit`, and that is the correct mechanism for a form
 * control: `<button>` is handed the platform UI font by a UA `font`
 * SHORTHAND, and a shorthand outranks inheritance, so only a
 * declaration on the control itself follows the page. Those three are
 * additionally pinned, by exact file:line, in
 * `GalleryUiFontPurity.test.ts:161-183`. This suite asserts that pin's
 * premise still holds rather than re-deciding it.
 *
 * THE ONE GAP THIS EXISTS FOR. `.gv-chip-count` — the `(363)` on each
 * tag chip, the densest run of small text in the whole control panel —
 * carried NO family declaration of its own. It was IBM Plex Sans only
 * because `.gv-view :deep(button)` (`GalleryView.vue:371-376`) reaches
 * `BUTTON.gv-chip`. That is a cross-component coupling resting on a
 * TYPE selector, and `GalleryUiFormControlFonts.test.ts:80-92`
 * documents exactly how silently it fails: drop `:deep()` and the rule
 * matches `.gv-view` alone, "and would read as correct in review".
 *
 * WHY THE SURFACES ARE ENUMERATED AND NOT SCANNED. The chip, the page
 * number and the toolbar pill also exist as spans on a tile's meta
 * strip (`GalleryTile.vue:520-524`), where they are NOT form controls.
 * A scan could not tell the two apart; naming the class in the sheet
 * that owns the control can.
 *
 * WHAT THIS CANNOT DO. happy-dom has no cascade and resolves no custom
 * properties, so nothing here asserts what a browser PAINTS. It
 * asserts the source, which is the layer the owner's complaint is
 * answerable at. `.gv-heading-count` — the `(363)` inside
 * `artist (363)` — is deliberately ABSENT from the small-text table:
 * it is a span inside the group `<h3>`, it inherits Unbounded from
 * there, and the owner said the group headings stay.
 * ═══════════════════════════════════════════════════════════════ */

/** `mediavault/style.css:66`, quoted. */
const BODY = "var(--font, 'IBM Plex Sans', sans-serif)"
/** `mediavault/style.css:76`, quoted, Unbounded FIRST. */
const DISPLAY = "var(--font-display, 'Unbounded', 'IBM Plex Sans', system-ui, sans-serif)"

/**
 * Every `font-family` value declared by any rule whose SELECTOR LIST
 * contains `selector`.
 *
 * A selector can appear in more than one rule, and one of them can be a
 * COMMA LIST — `.gv-pagination__step,\n.gv-pagination__num` shares one
 * declaration between both, and `cssBlock()`'s `selector\\s*\\{`
 * requirement cannot see that. So this walks rules rather than blocks,
 * and splits the prelude on commas before testing for a membership.
 *
 * Nesting works out for free: `[^{}]*` cannot cross a `{`, so a rule
 * inside `@media` / `@supports` is matched on its own prelude.
 */
function familiesFor(file: string, selector: string): string[] {
  const clean = stripComments(readUi(file))
  const out: string[] = []
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (m[1] as string)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (!selectors.includes(selector)) continue
    const declared = /(?:^|[;{\s])font-family\s*:\s*([^;]+)/.exec(m[2] as string)
    if (declared) out.push((declared[1] as string).replace(/\s+/g, ' ').trim())
  }
  return out
}

/** The token a surface binds, or `null` when it binds none. */
function familyOf(file: string, selector: string): string | null {
  return familiesFor(file, selector).at(0) ?? null
}

/**
 * The control-panel small text, named.
 *
 * `.gv-btn` covers the strip's pills AND the sidebar toggle's sibling
 * row; `.gv-pagination__compact-page` is the `7` badge inside
 * `⟨ 7 / 42 ⟩`; `.gv-more` is the 10px "show more" note.
 */
const SMALL_TEXT: readonly [string, string][] = [
  ['SettingsToolbar.css', '.gv-btn'],
  ['GalleryPagination.css', '.gv-pagination__step'],
  ['GalleryPagination.css', '.gv-pagination__num'],
  ['GalleryPagination.css', '.gv-pagination__compact'],
  ['GalleryPagination.css', '.gv-pagination__compact-page'],
  ['GallerySidebar.css', '.gv-chip'],
  ['GallerySidebar.css', '.gv-chip-count'],
  ['GallerySidebar.css', '.gv-more'],
]

/** The headings and the logo, which KEEP Unbounded. */
const HEADINGS: readonly [string, string][] = [
  ['GallerySidebar.css', '.gv-heading'],
  ['GalleryEmptyState.css', '.gv-empty__title'],
]

describe("owner's 2026-10-14 call · Unbounded is for headings and the logo, not the writing", () => {
  it('every small-text surface is on --font, `inherit`, or inherits it — never the display face', () => {
    const offenders = SMALL_TEXT.filter(([file, sel]) =>
      familiesFor(file, sel).some((v) => v.includes('--font-display')),
    ).map(([file, sel]) => `${file} ${sel}`)

    expect(
      offenders,
      'Unbounded on small text is exactly what the owner asked to remove.\n' +
        '«Unvounded для ЗАГОЛОВКА ТАМ, для лого, а не для писанины» — a display face\n' +
        'belongs on `.gv-heading` and `.gv-empty__title` and on the wordmark, nowhere else.',
    ).toEqual([])
  })

  it('the chip counters state the body token themselves rather than trusting the root rule', () => {
    // The dense run of small text in the panel. `.gv-chip-count` was a span with no
    // family of its own, IBM Plex Sans purely because `.gv-view :deep(button)`
    // reaches `BUTTON.gv-chip` across the component boundary.
    expect(
      familyOf('GallerySidebar.css', '.gv-chip-count'),
      '.gv-chip-count must say var(--font, …) on itself. A span inside a <button>\n' +
        "inherits the button's computed family, which is correct today only because\n" +
        'GalleryView.vue:371-376 selects form controls with a :deep() type selector —\n' +
        'the coupling GalleryUiFormControlFonts.test.ts:80-92 records as silently\n' +
        'breakable. The group heading keeps its own face; the chip count does not.',
    ).toBe(BODY)
  })

  it('the counter restates ONLY the family — the left-aligned run is untouched', () => {
    // `GalleryUiSidebarChipTextAlignment.test.ts:98-104` guards the alignment fix,
    // and this rule is in the same block. A count that became `display: inline-block`
    // or picked up a `margin` would silently re-centre the chip run.
    const clean = stripComments(readUi('GallerySidebar.css'))
    const rule = /\.gv-chip-count\s*\{([^}]*)\}/.exec(clean)?.[1] ?? ''
    expect(rule, '.gv-chip-count rule not found').not.toBe('')
    for (const property of ['text-align', 'display', 'justify-content', 'margin', 'padding', 'flex']) {
      expect(new RegExp(`(?:^|[;{}\\s])${property}\\s*:`).test(rule), `.gv-chip-count must not declare ${property}`).toBe(false)
    }
  })

  it('the headings keep Unbounded, Unbounded FIRST — the owner declined to move these', () => {
    for (const [file, selector] of HEADINGS) {
      expect(familyOf(file, selector), `${selector} must keep the display face`).toBe(DISPLAY)
    }
  })

  it('the wordmark keeps Unbounded', () => {
    // `shared/BrandWordmark.vue`, outside the gallery subtree and therefore outside
    // `ui/` — the one heading surface a gallery-scoped suite would otherwise miss.
    const wordmark = stripComments(readUi('../../../../shared/BrandWordmark.vue'))
    expect(wordmark, 'BrandWordmark.vue not readable').not.toBe('')
    expect(wordmark).toMatch(/font-family:\s*var\(--font-display\s*\)/)
  })
})

describe('the two families themselves are untouched', () => {
  it('no small-text surface hardcodes a family instead of going through a token', () => {
    const offenders = SMALL_TEXT.flatMap(([file, sel]) =>
      familiesFor(file, sel)
        .filter((v) => v !== 'inherit' && !v.startsWith('var(--font'))
        .map((v) => `${file} ${sel}: ${v}`),
    )
    expect(offenders, 'a literal family here is a third opinion about the face').toEqual([])
  })

  it('the form controls keep `inherit`, which is the mechanism that makes them follow the page', () => {
    // Not a re-decision: this is the premise of `GalleryUiFontPurity.test.ts:161-183`,
    // which pins the same four by file:line. Asserted here because it is the reason
    // this suite does NOT ask `.gv-btn` or the pager buttons to name a token.
    for (const sel of ['.gv-btn', '.gv-pagination__step', '.gv-pagination__num']) {
      const file = sel === '.gv-btn' ? 'SettingsToolbar.css' : 'GalleryPagination.css'
      expect(familyOf(file, sel), `${sel} must stay on \`inherit\``).toBe('inherit')
    }
  })

  it('no new weight and no new font source: the two imports and the two tokens stand', () => {
    const style = readUi('../../../style.css')
    expect(style, 'mediavault/style.css not readable').not.toBe('')
    // The owner banned a new token, a Google Fonts link and a new `@font-face`; this
    // asserts the imports are still the two ratified npm packages at the same weights.
    expect(style).toContain("@import '@ibm/plex-sans/css/ibm-plex-sans-all.min.css';")
    for (const weight of ['400', '600', '700']) {
      expect(style, `Unbounded ${weight} must still be imported`).toContain(`@import '@fontsource/unbounded/${weight}.css';`)
    }
    expect(style, 'no @font-face may be introduced').not.toContain('@font-face')
    expect(style, 'no remote font may be introduced').not.toMatch(/fonts\.googleapis|fonts\.gstatic/)
    // Both tokens, still declared, still in their recorded order — compared on
    // whitespace-collapsed source because `:root` is written unspaced (`:66`, `:76`).
    const flat = style.replace(/\s+/g, '')
    expect(flat, '--font must still be the body token (style.css:66)').toContain("--font:'IBMPlexSans',sans-serif")
    expect(flat, '--font-display must still be Unbounded FIRST (style.css:76)').toContain(
      "--font-display:'Unbounded','IBMPlexSans',system-ui,sans-serif",
    )
  })
})