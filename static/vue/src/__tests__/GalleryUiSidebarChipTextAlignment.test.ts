import { describe, expect, it } from 'vitest'

import { cssBlock, declaration, readUi, stripComments } from './galleryCss'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — SIDEBAR CHIP TEXT IS FLUSH LEFT, IN EVERY CHIP.
 *
 * THE SYMPTOM, AS THE OWNER REPORTED IT: a screenshot of the tag
 * panel in which chips sit at different left edges — some reading as
 * flush left, some as visibly indented, one group looking tighter than
 * the one above it. Read as «центровка по левому краю у текста в
 * сайдбаре».
 *
 * THE MECHANISM. This chip is a `<button>` (`GallerySidebar.vue:189-200`),
 * and `text-align` is an INHERITED property whose inherited value is
 * `start` — but `<button>` never reaches inheritance, because the UA
 * stylesheet gives the element its own alignment. Both engines ship the
 * same declaration in the same rule that also carries
 * `border: 2px outset buttonborder`, and THIS FILE ALREADY DOCUMENTS THAT
 * HALF OF THE SAME RULE: see the `border: none` paragraph at
 * `GallerySidebar.css:429-436`, which exists because a `<button>` with no
 * `border` in the rule kept the UA's outset edge. The border was
 * repaired; `text-align: center`, from the identical UA rule, was not.
 * So `.gv-chip` computed `text-align: center` on every chip.
 *
 * WHY A CENTRED CHIP IS VISIBLE ONLY ON SOME OF THEM. A chip is a flex
 * item of `.gv-chips` with `width: auto`, so its used width is its own
 * content width and centring has no slack to consume — the defect is
 * invisible on a short tag. It appears exactly where the box is WIDER
 * than the text: `max-width: 100%` plus `overflow-wrap: anywhere` (the
 * non-truncation contract below) let a long label shrink into the panel
 * and wrap, and every one of those lines is then centred inside the
 * chip's full-width box. A wrapped chip therefore starts its first line
 * to the RIGHT of the chips beside it, which is the "some left, some
 * centred" pattern in the screenshot — the labels are not at different
 * alignments, they are at different INSETS inside boxes of different
 * widths.
 *
 * NOT A FLEX-GAP EFFECT. The chip is not a flex container: neither
 * `GallerySidebar.css` nor the global `corners.css:60-71` gives
 * `.gv-chip` a `display` that flexifies, and the `(N)` is an inline
 * `<span>` after a literal space in the template's own text node, not a
 * flex child. NOT THE INLINE PAINT: `sidebarChipPaint`
 * (`use-gallery-sidebar-groups.ts:468-488`) writes `cursor`, `fontSize`,
 * `padding`, `color`, `background` and `-webkit-text-stroke` and no
 * alignment. NOT THE CONTAINER: `.gv-chips` (`:413-417`) declares
 * `display/flex-wrap/gap` only, and the suite below asserts it declares
 * no `justify-content` and no `text-align`, so nothing upstream can
 * re-centre the run after this declaration lands.
 *
 * WHERE THE FIX BELONGS, AND WHY NOT HIGHER. The chip answers for itself
 * in its own sheet, which is the precedent its sibling already set:
 * `BUTTON.gv-tile` states `text-align: left` on itself at
 * `GalleryTile.vue:552` for the same UA reason. Pushing it onto the
 * gallery-wide `.gv-view :deep(button)` rule instead would silently
 * re-align the pager's numbers and the toolbar's toggles — controls
 * another owner is mid-edit on, and controls whose centring may be the
 * intent rather than the leak.
 *
 * WHAT THIS SUITE CANNOT DO. happy-dom has no cascade and no UA
 * stylesheet, so nothing here can assert what a browser paints; it
 * asserts the source-level cause, which is what survived `type-check`,
 * a full green vitest run and a 13/13 gate-harness run on the way to
 * this defect.
 * ═══════════════════════════════════════════════════════════════ */

const SIDEBAR_CSS = readUi('GallerySidebar.css')
const chip = (): string => cssBlock(SIDEBAR_CSS, '.gv-chip')

/** The `<template>` of an SFC: script, style and HTML comments all cut first. */
function templateOf(file: string): string {
  return (readUi(file) ?? '')
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
}

describe('sidebar chips · the text is flush left in every chip', () => {
  it('the chip states `text-align: left` itself, because a <button> never inherits it', () => {
    expect(chip(), '.gv-chip rule not found in GallerySidebar.css').not.toBe('')
    expect(
      declaration(chip(), 'text-align'),
      'the UA stylesheet centres <button> text; without this the run is centred inside each chip box',
    ).toBe('left')
  })

  it('the chip is a <button>, so the UA alignment is in play and no other sheet can answer for it', () => {
    // Mechanism, pinned rather than assumed: the fix only makes sense on a form
    // control, and it belongs to THIS sheet because no ancestor's rule could
    // reach the chip's own line box with more than inherited weight.
    const tpl = templateOf('GallerySidebar.vue')
    expect(tpl).toMatch(/<button[\s\S]{0,240}class="gv-chip"/)
    expect(tpl, 'the count is an inline span in the chip\'s own text run, not a flex child').toMatch(
      /\{\{ chip\.label \}\}\s*<span class="gv-chip-count">/,
    )
  })

  it('the count keeps riding the same left-aligned run — restyled by nothing', () => {
    const count = cssBlock(SIDEBAR_CSS, '.gv-chip-count')
    expect(count, '.gv-chip-count rule not found').not.toBe('')
    for (const property of ['text-align', 'display', 'justify-content', 'margin', 'padding', 'flex']) {
      expect(declaration(count, property), `.gv-chip-count must not declare ${property}`).toBeNull()
    }
  })

  it('no competing lever: the container distributes nothing and the chip is not a flex box', () => {
    const wrap = cssBlock(SIDEBAR_CSS, '.gv-chips')
    expect(wrap, '.gv-chips rule not found').not.toBe('')
    expect(declaration(wrap, 'justify-content')).toBeNull()
    expect(declaration(wrap, 'text-align')).toBeNull()
    expect(declaration(wrap, 'align-items')).toBeNull()
    expect(declaration(chip(), 'display')).toBeNull()
    expect(declaration(chip(), 'justify-content')).toBeNull()
  })
})

describe('sidebar chips · what the alignment fix must not cost', () => {
  it('the non-truncation contract is still stated, outranking corners.css:69', () => {
    // `corners.css:60-71` still declares a GLOBAL `.gv-chip { white-space: nowrap }`
    // that is in the cascade. Silence here inherits it, so `normal` must be STATED —
    // and a `text-align` change is exactly the edit that tempts a `nowrap` re-add,
    // which would clip the very lines that made the defect visible.
    expect(declaration(chip(), 'white-space')).toBe('normal')
    expect(declaration(chip(), 'overflow-wrap')).toBe('anywhere')
    expect(declaration(chip(), 'max-width')).toBe('100%')
    expect(declaration(chip(), 'text-overflow')).toBeNull()
    expect(declaration(chip(), 'overflow')).toBeNull()
  })

  it('chip widths are untouched: the sheet declares none, and the paint owns the box', () => {
    // A width declared here would be the second, lazier answer to the same
    // screenshot — it would fix the inset by resizing the chip rather than by
    // aligning its text. The inline paint's `padding` is likewise not restated:
    // an inline declaration outranks this sheet anyway.
    expect(declaration(chip(), 'width')).toBeNull()
    expect(declaration(chip(), 'min-width')).toBeNull()
    expect(declaration(chip(), 'padding')).toBeNull()
    expect(declaration(cssBlock(SIDEBAR_CSS, '.gv-chips'), 'gap')).toBe('4px')
  })

  it('the click target and its selected ring are unchanged', () => {
    const tpl = templateOf('GallerySidebar.vue')
    expect(tpl).toMatch(/<button[\s\S]{0,240}class="gv-chip"[\s\S]{0,400}type="button"/)
    expect(tpl).toMatch(/aria-pressed="isSelected\(chip\.tag\)"/)
    expect(tpl).toMatch(/@click="onChipClick\(chip\.tag\)"/)
    // The handler still keys on the RAW tag, never on `chip.label` — read from the
    // whole file, because the handler lives in `<script setup>`, which `templateOf`
    // strips.
    expect(readUi('GallerySidebar.vue')).toMatch(
      /function onChipClick\(tag: string\)[\s\S]{0,200}store\.toggleTag\(tag\)/,
    )
    expect(cssBlock(SIDEBAR_CSS, ".gv-chip[aria-pressed='true']")).not.toBe('')
    expect(stripComments(SIDEBAR_CSS)).toMatch(/outline:\s*2px solid var\(--v2c-primary\)/)
  })
})
