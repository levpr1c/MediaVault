import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { cssBlock, declaration, readUi, readUiDir, stripComments } from './galleryCss'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — THE APP HEADER MUST STAY VISIBLE AND HIT-TESTABLE ON
 * `/mediavault/gallery-v2`. Fixed 2026-10-12, measured the same day.
 *
 * THE DEFECT, AS MEASURED IN CHROMIUM AT 1440px.
 * `header.app-header` was `position: static`, `z-index: auto`, 1440×56 at
 * y=0, and its children were laid out and "visible" — `SPAN.brand-wordmark`
 * at [54,16,112,23], `SPAN.mv-nav-label` "Gallery" at [230,17,46,21]. It was
 * never hidden. It was COVERED: `document.elementFromPoint(x, 28)` returned
 * `DIV.blob.blob--a → DIV.v2c-bg → DIV.gv-stack → MAIN.mv-main`, and the
 * header was nowhere in that chain.
 *
 * WHY. `header.app-header` and `<main class="mv-main">` are FLEX SIBLINGS in
 * `.mv-shell` (`MediaVaultApp.vue:30` / `:46`, a `height: 100vh` column), so
 * `.mv-main` already begins 56px down and the gallery's FLOW was never wrong.
 * What was wrong is the one box in the gallery that is anchored to the
 * VIEWPORT instead of to the gallery: `.v2c-bg` is `position: fixed; inset: 0`
 * (`GalleryBackground.vue`). `.gv-stack` is a positioned stacking context, so
 * it paints at step 8 of the root's paint order — after the static header's
 * background (step 4) and its text (step 5) — and its fixed child therefore
 * wins the whole 0..56 band.
 *
 * THE FALSE BELIEF THAT PRODUCED IT is recorded in `ui/GalleryView.vue` and is
 * worth repeating here, because the fix is a direct consequence of it: an
 * earlier paragraph of that file claimed `position: relative` on `.gv-stack`
 * made it "the CONTAINING BLOCK" for the fixed background layer. It does not. A
 * containing block for a `position: fixed` descendant comes from `transform`,
 * `perspective`, `filter`, `backdrop-filter`, `will-change` or `contain` — and
 * `position: relative` is none of them. Every one of the real properties was
 * rejected: `filter`/`backdrop-filter` are banned outright in this build, and
 * `contain: paint` would additionally re-anchor the sidebar's own fixed drawer
 * and scrim and resize a viewport-sized field to the height of the whole
 * gallery, which makes the field scroll away.
 *
 * So the field stays viewport-anchored and viewport-SIZED, and its `inset`
 * clears the header by the header's measured height. That is a duplicated
 * number, deliberately — `shared/**` and `MediaVaultApp.vue` are both off
 * limits to this view — and duplication is only acceptable while it is
 * GUARDED, which is what the first test below is for: it reads the header off
 * disk and fails the moment the two numbers stop agreeing.
 *
 * WHAT THIS SUITE CANNOT DO. happy-dom has no layout engine and no paint
 * order, so nothing here can observe that the header is hit-testable. What it
 * can observe is the source-level cause, and the cause is what survived
 * `type-check`, 103 test files and a 13/13 gate-harness run.
 * ═══════════════════════════════════════════════════════════════ */

const APP_HEADER = readFileSync(join(import.meta.dirname, '..', 'shared', 'AppHeader.vue'), 'utf8')
const ui = readUiDir()

/** `.app-header`'s own height, read from the shell — never restated here. */
const headerBlock = cssBlock(APP_HEADER, '.app-header')
const bgBlock = cssBlock(readUi('GalleryBackground.vue') ?? '', '.v2c-bg')
const stackBlock = cssBlock(readUi('GalleryView.vue') ?? '', '.gv-stack')
const viewBlock = cssBlock(readUi('GalleryView.vue') ?? '', '.gv-view')

/** A length as a number, or NaN — never `NaN !== NaN`, so a malformed value
 *  fails instead of passing. The unit is optional: `inset` spells a zero edge bare. */
function px(value: string | null): number {
  const m = /^(-?[\d.]+)(?:px)?$/.exec((value ?? '').trim())
  return m ? Number(m[1]) : NaN
}

/** `inset: 56px 0 0` → [56, 0, 0] (top, then the 3/4-value shorthand forms). */
function insetParts(value: string | null): number[] {
  return (value ?? '')
    .trim()
    .split(/\s+/)
    .map((part) => px(part))
}

describe('gallery ui/: the gallery clears the app header it is nested inside', () => {
  it('reads the shell off disk, and its header is a fixed-height flex sibling', () => {
    // Guards the `node:fs` read, not a typo in the path — and pins the SHAPE the
    // whole arrangement depends on: a fixed height (so "clear it by that height"
    // is a real statement) on an element that is a sibling of `.mv-main`, so the
    // gallery's own flow is not offset a second time by anything of ours.
    expect(headerBlock, '.app-header rule not found in shared/AppHeader.vue').not.toBe('')
    expect(px(declaration(headerBlock, 'height')), 'header height must be a px value').toBeGreaterThan(0)
    expect(declaration(headerBlock, 'position'), 'this guard assumes a static header').toBeNull()
    const shell = readFileSync(join(import.meta.dirname, '..', 'mediavault', 'MediaVaultApp.vue'), 'utf8')
    const header = shell.indexOf('<AppHeader')
    const main = shell.indexOf('<main class="mv-main"')
    expect(header, 'MediaVaultApp renders the shared header').toBeGreaterThan(-1)
    expect(main, 'MediaVaultApp renders .mv-main').toBeGreaterThan(-1)
    expect(header, 'the header must be a SIBLING above .mv-main, not a wrapper around it').toBeLessThan(main)
  })

  it("the gallery's background layer starts BELOW the header, at the header's own height", () => {
    // THE REGRESSION. `inset: 0` put the background layer's box at the viewport top and
    // it painted over the header. The top inset is now the header's measured
    // height, read from `shared/AppHeader.vue` rather than copied into this file —
    // so a header resize is a RED test here, not a silently re-occluded page.
    expect(bgBlock, '.v2c-bg rule not found in ui/GalleryBackground.vue').not.toBe('')
    const [top] = insetParts(declaration(bgBlock, 'inset'))
    expect(top, "the background layer must not start at y=0 — that is the occluded header").toBe(
      px(declaration(headerBlock, 'height')),
    )
    expect(top).toBeGreaterThan(0)
  })

  it('clears the header and nothing else — the field still fills the scrollport', () => {
    // A top inset that also shrank the left, right or bottom would hide the fix
    // behind a band. The clearance is a top EDGE: everything below it is still
    // `--v2c-bg`, which is why the gallery's own background remains full-bleed.
    const parts = insetParts(declaration(bgBlock, 'inset'))
    expect(parts.length, 'expected a 3- or 4-value inset shorthand').toBeGreaterThanOrEqual(3)
    expect(parts.slice(1).every((v) => v === 0), 'right/bottom/left must stay 0').toBe(true)
  })

  it('is GEOMETRY, not paint order: the gallery never reaches into the shell', () => {
    // The band-aid this guard exists to refuse. `header.app-header` is static, so
    // the tempting one-liner is to raise it — which cannot be done without styling
    // the shell from inside the gallery, and which would also leave the field
    // painting UNDER a header that is supposed to be opaque. A negative z-index on
    // the gallery root is the same move from the other side: it hides the field
    // behind the header's background rather than moving it out of the way.
    const offenders = [...ui.entries()]
      .filter(([, src]) => /(^|[\s,>+~])(?:header\.app-header|\.app-header|\.mv-shell|\.mv-main)\b/.test(stripComments(src)))
      .map(([file]) => file)
    expect(offenders, `the gallery must not restyle the shell it lives in: ${offenders.join(', ')}`).toEqual([])
    for (const [name, block] of [['.gv-stack', stackBlock], ['.gv-view', viewBlock]] as const) {
      const z = declaration(block, 'z-index')
      expect(z === null || Number(z) >= 0, `${name} must not go behind the header with z-index: ${z}`).toBe(true)
    }
    // And the band itself is what it always was: a fixed layer painted inside the
    // gallery's own stacking context, which is the only reason it is visible at all
    // (`GalleryPortTokensAndBackground.test.ts:239`).
    expect(declaration(bgBlock, 'position')).toBe('fixed')
    expect(declaration(bgBlock, 'z-index')).toBe('-1')
    expect(declaration(stackBlock, 'isolation')).toBe('isolate')
  })

  it('does not also book the header height in the gallery FLOW (the double-count)', () => {
    // The other wrong fix, and the one the sidebar already retired once:
    // `--gsb-flow-top` was 92px and had to come back out
    // (`GalleryPortTokensAndBackground.test.ts:299-313`). `.mv-shell` is a
    // `height: 100vh` flex column, so `.mv-main` ALREADY starts below the header;
    // adding `margin-top: 56px` here would push the gallery 56px too low and make
    // the wall's bottom unreachable. The clearance is a PAINT offset on the one
    // viewport-anchored box, and only on that box.
    for (const [name, block] of [['.gv-stack', stackBlock], ['.gv-view', viewBlock]] as const) {
      expect(declaration(block, 'margin-top'), `${name} must carry no header offset`).toBeNull()
      expect(declaration(block, 'padding-top'), `${name} must carry no header offset`).toBeNull()
    }
  })
})
