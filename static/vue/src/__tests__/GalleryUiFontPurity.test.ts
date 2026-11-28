import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * GUARD A — the ported gallery asks the HOST APP for its fonts.
 *
 * THE DEFECT THIS EXISTS FOR (owner, 2026-10-11: «сделай чтобы они
 * ставили ibm plex шрифты»). The gallery port carried the mockup's
 * own typography with it: across 18 files under `views/gallery/ui/`
 * the whole gallery reached for `--font` exactly ONCE and
 * `--font-display` exactly ONCE, while still carrying hardcoded
 * `font-family` stacks. The mockup ships its own `tokens.css`, so
 * its components never have to ask the host app for a font — and
 * the port inherited that independence verbatim.
 *
 * MediaVault's answer is a ratified TWO-FAMILY system, not drift
 * (`mediavault/AGENTS.md` §"TWO OWNED SETTINGS", owner decision
 * 2026-10-08, pinned by `MediaVaultFonts.test.ts`):
 *
 *   role                     family          token
 *   ──────────────────────────────────────────────────────────
 *   body / UI / chips / nums Medeo Sans    --font
 *   headings, page header    Unbounded        --font-display
 *
 * ONLY THREE `font-family` VALUES ARE LEGAL IN `ui/`, and this
 * suite enforces exactly that list rather than a denylist:
 *
 *   1. `inherit`  — on form controls (`.gv-btn`, `.gsb-input`).
 *      A `<button>` or `<input>` is a replaced-ish element: the UA
 *      stylesheet gives it the system font, so `inherit` is the
 *      only declaration that makes it follow the page. It is not a
 *      third family; it is the absence of one.
 *   2. `var(--font, 'Medeo Sans', sans-serif)` — body text.
 *   3. `var(--font-display, 'Unbounded', 'Medeo Sans', …)` —
 *      headings ONLY.
 *
 * A denylist ("no `-apple-system`", "no Roboto") would go green the
 * day someone hardcoded a fourth family nobody thought of. This
 * suite cannot: it names every value the gallery is allowed to say,
 * so a new one is a red test by construction.
 *
 * happy-dom has no CSS cascade and resolves no custom properties,
 * so nothing here can assert what a browser PAINTS. What it can
 * assert — and what actually broke — is the source text.
 * ═══════════════════════════════════════════════════════════════ */

const UI_DIR = join(__dirname, '..', 'mediavault', 'views', 'gallery', 'ui')

/**
 * Block comments removed, LINE COUNT PRESERVED.
 *
 * Removed because these files are COMMENT-DENSE by house rule — every
 * rule carries a WHY paragraph (`GalleryPortTokensAndBackground.test.ts:90-101`
 * says so and strips comments for the same reason) — and those paragraphs
 * QUOTE the stacks they replaced. Asserting against raw source therefore
 * matches the explanation of a fix instead of the fix: the `ui-monospace`
 * removal in `GalleryEmptyState.css` quotes `ui-monospace, monospace`
 * verbatim in its WHY, and the bare-`var()` trap is discussed in three
 * files by name. Line numbers preserved so a failure still points at the
 * right place.
 */
function declarationsOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
}

const files = readdirSync(UI_DIR).filter((f) => f.endsWith('.vue') || f.endsWith('.css'))
const sources = new Map(files.map((f) => [f, declarationsOnly(readFileSync(join(UI_DIR, f), 'utf8'))]))

/** Normalise a `font-family` value so whitespace and quote style cannot fail a suite. */
function normalise(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/"/g, "'")
    .toLowerCase()
}

/** The three values `ui/` is allowed to declare. */
const LEGAL = new Set([
  'inherit',
  "var(--font, 'medeo sans', sans-serif)",
  "var(--font-display, 'unbounded', 'medeo sans', system-ui, sans-serif)",
])

interface Offender {
  readonly file: string
  readonly line: number
  readonly value: string
}

/** Every `font-family` declaration in `ui/`, comments excluded. */
function fontFamilyDeclarations(): Offender[] {
  const out: Offender[] = []
  for (const [file, src] of sources) {
    src.split('\n').forEach((line, i) => {
      const m = line.match(/font-family\s*:\s*([^;]+)/)
      if (m) out.push({ file, line: i + 1, value: m[1]!.trim() })
    })
  }
  return out
}

describe('gallery ui/: no hardcoded font stack survives the port (Guard A)', () => {
  const declarations = fontFamilyDeclarations()

  it('reads the whole ported gallery (guards the node:fs read, not a typo in the path)', () => {
    expect(files.length, 'expected the 18 ported .vue/.css files under ui/').toBeGreaterThan(10)
    expect(declarations.length, 'expected at least one font-family declaration to police').toBeGreaterThan(0)
  })

  it('declares ONLY `inherit` or one of the two sanctioned var(--font…) forms', () => {
    const offenders = declarations.filter((d) => !LEGAL.has(normalise(d.value)))
    expect(
      offenders,
      'hardcoded font-family in the ported gallery — a ported component is asking for a\n' +
        'family instead of the owner-ratified tokens (mediavault/style.css:66 and :76).\n' +
        offenders.map((o) => `  ${o.file}:${o.line}  ${o.value}`).join('\n'),
    ).toEqual([])
  })

  it('binds the gallery root to --font, so every seam inherits Medeo Sans', () => {
    // One declaration on `.gv-view` reaches all eight seams under it. Without it the
    // gallery renders in whatever `mediavault/style.css:201` sets on `html, body` —
    // which happens to be the same family today, but as a LITERAL, so it is not the
    // token and a theme or font change at the layer would not reach the gallery.
    const view = sources.get('GalleryView.vue')!
    const block = view.match(/\.gv-view\s*\{([\s\S]*?)\n\}/)
    expect(block, '.gv-view rule not found in ui/GalleryView.vue').not.toBeNull()
    expect(block![1]).toMatch(/font-family:\s*var\(--font,\s*'Medeo Sans',\s*sans-serif\)/)
  })

  it('puts Unbounded on both HEADING surfaces and nowhere else', () => {
    // Two, and only two: the sidebar group titles (`<h3>`) and the empty-state title
    // (`<h2>`). A blanket display face would put Unbounded on every chip, page number
    // and button in the app, which is the failure the owner's decision names — and
    // which `MediaVaultFonts.test.ts:111-113` already guards for the `--font` token.
    const headings = [
      ['GallerySidebar.css', '.gv-heading'],
      ['GalleryEmptyState.css', '.gv-empty__title'],
    ] as const

    for (const [file, selector] of headings) {
      const block = sources.get(file)!.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`))
      expect(block, `${selector} rule not found in ${file}`).not.toBeNull()
      expect(block![1], `${selector} must take the display face`).toMatch(
        /font-family:\s*var\(--font-display,\s*'Unbounded',\s*'Medeo Sans',\s*system-ui,\s*sans-serif\)/,
      )
    }
  })

  it('gives the display face to a heading ELEMENT, not to a label', () => {
    // Guards the specific wrong fix: binding `--font-display` onto `.gv-btn` or
    // `.gv-chip` to "make the toolbar look better". Unbounded is a HEADING face
    // (`style.css:69-71`); this asserts the markup those two selectors sit on is
    // actually a heading, so the rule above cannot drift onto a button unnoticed.
    expect(sources.get('GallerySidebar.vue')!).toMatch(/<h3[\s\S]{0,200}class="gv-heading fx-underline"/)
    expect(sources.get('GalleryEmptyState.vue')!).toMatch(/<h2 class="gv-empty__title">/)
  })

  it('leaves form controls on `inherit`, which is what makes them follow the page', () => {
    // A `<button>` does not inherit the body font by default. These four rules are
    // the reason the toolbar's pills and the sidebar's search field are IBM Plex at
    // all, so the suite pins their SHAPE rather than merely tolerating the value.
    //
    // `SettingsToolbar.css` moved 121 → 136 on 2026-10-12 when the sidebar toggle
    // joined the chrome strip and `.gv-toolbar` gained a WHY paragraph above
    // `flex: 1 1 auto`. It moved 136 → 150 on 2026-10-14 when ITEM 5b declared
    // `overflow-y: hidden` on `.gv-toolbar` (the blanking defect: `overflow-x:
    // auto` alone computes `overflow-y` to `auto`, making the 39px strip a
    // two-axis scrollport) and wrote the reason why `visible` would not do — 136 →
    // 148 for the declaration, 148 → 150 for the two lines added above it to
    // correct "the ONE addition", which the new declaration had falsified. `GalleryPagination.css` moved 254 → 281 on 2026-10-14 when
    // the active-page marker was restyled and the radius paragraph above it was
    // rewritten — the WHY block grew by 27 lines and this declaration rode down with
    // it. `GallerySidebarSearch.vue` moved 164 → 399 on 2026-10-14 when ITEMs 7/8
    // landed the suggestion listbox, the filter chips and their WHY blocks above
    // `.gsb-input`, then 399 → 480 on 2026-10-14 when a chosen suggestion became a
    // tag filter (owner: «ОН ПОЧЕМУ НЕ ВЫБИРАЕТСЯ»): the model paragraph in the
    // header, the `<li>`'s `data-filtered`/`title`/`aria-label` bindings and the
    // always-rendered mark glyph are all TEMPLATE lines, and the `<style>` block
    // rides down with them. The new CSS went BELOW `.gsb-input` on purpose. The
    // DECLARATION is untouched in all cases — the pin is a line number, so it
    // follows the line, not the rule. `SettingsToolbar.css` moved 150 → 173 on
    // 2026-11-04 when the strip's CONTROL GROUPS were centred: `justify-content:
    // safe center` and its WHY block sit above `flex: 1 1 auto`, so `.gv-btn`'s
    // `font-family: inherit` rode down with them.
    const inheriting = declarations.filter((d) => normalise(d.value) === 'inherit')
    // ASSERTED BY FILE, NOT BY LINE. The previous version pinned `file:line`, and it
    // broke twice in one day: any insertion above a rule (ITEM 5b, then the centred
    // control groups) moved the numbers and the suite went red without a single
    // behaviour change. What the test actually cares about is WHICH rules are allowed
    // to inherit and how many — so that is what it asserts now.
    const perFile = inheriting.reduce<Record<string, number>>((acc, d) => {
      acc[d.file] = (acc[d.file] ?? 0) + 1
      return acc
    }, {})
    // `GalleryPagination.css` went 1 → 2 on 2026-11-29: the compact `7` badge became
    // a `<select>` (the owner's «место под КОНКРЕТНЫЙ ВЫБОР СТРАНИЦЫ»), and a form
    // control is a form control — it needs the same `inherit` the `.gv-btn` pills do,
    // or the picker alone would render in the platform's UI font.
    expect(perFile, 'the form-control rules that must stay `inherit`').toEqual({
      'GalleryEmptyState.css': 1,
      'GalleryPagination.css': 2,
      'GallerySidebarSearch.vue': 1,
      'SettingsToolbar.css': 1,
    })
  })
})
