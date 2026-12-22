import { describe, expect, it } from 'vitest'

import { atRuleBody, cssBlock, declaration, readUi, readUiDir, stripComments } from './galleryCss'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — FORM CONTROLS IN THE GALLERY MUST COMPUTE THE OWNER'S
 * BODY FONT. Fixed 2026-10-12, measured the same day.
 *
 * THE DEFECT, AS MEASURED IN CHROMIUM AT 1440px: 59 of the gallery's form
 * controls computed `Noto Sans`. The inheritance chain was unbroken and
 * correct the whole way down — `.gv-stack`, `.gv-view`, `.gv-main`,
 * `.gv-wall` each computed `Medeo Sans, sans-serif` — and then BROKE at
 * `BUTTON.gv-tile`, which computed `Noto Sans`. The worst offender by count
 * is `BUTTON.gv-chip`: every tag chip in the sidebar, dozens of them. Also
 * `BUTTON.gv-scrim`, the pager's step/number buttons and the toolbar
 * toggles. A scan of every author rule for the tile returned
 * `directRules: []` — nothing in the subtree set a family on it. That empty
 * result IS the diagnosis: these elements have no rule of their own, and
 * they still come out in the wrong font.
 *
 * WHY. `font-family` is an inherited property, and `<button>` / `<input>` /
 * `<select>` / `<textarea>` are FORM CONTROLS: the UA stylesheet assigns the
 * platform UI font through a `font` SHORTHAND, and a shorthand assignment
 * outranks inheritance, so the chain stops dead at each one. `--font` was
 * never the problem — it is declared once (`mediavault/style.css:66`) and it
 * resolves, and Medeo Sans is genuinely loaded at six weights. Nothing
 * editable in the token layer can fix this, because inheritance is not the
 * mechanism that applies to these elements at all. A control only follows the
 * page when something SELECTS it and says so.
 *
 * WHY IT IS ASSERTED HERE AND NOT IN THE TWO EXISTING FONT SUITES.
 * `GalleryUiFontPurity.test.ts` polices WHICH family values may be declared;
 * `GalleryUiFontTokenFallbacks.test.ts` polices that a `var(--font…)` read
 * carries a fallback literal. Both passed with 59 controls in the wrong font,
 * because both are about the value a declaration says and neither asks whether
 * anything SELECTS a form control at all. That gap is the third defect: a
 * correct family, correctly tokenised, correctly fallbacked, applied to zero
 * of the elements that needed it.
 *
 * WHAT THIS SUITE CANNOT DO. happy-dom has no cascade and resolves no custom
 * properties, so nothing here can assert what a browser PAINTS. It asserts the
 * source-level cause instead — and the cause is what survived `type-check`,
 * 103 test files and a 13/13 gate-harness run.
 * ═══════════════════════════════════════════════════════════════ */

const ui = readUiDir()
const view = stripComments(readUi('GalleryView.vue') ?? '')

/** The root rule's body, found through its FIRST arm — it is a comma list. */
const controlRule = atRuleBody(view, '.gv-view :deep(button)')

/** The four element types the UA stylesheet gives a `font` shorthand to. */
const CONTROL_TYPES = ['button', 'input', 'select', 'textarea'] as const

/**
 * The `<template>` of an SFC, for asking what ELEMENT a class sits on.
 *
 * `<script>` and `<style>` are cut first because both are brace-heavy: a raw
 * search for `<button` would match nothing and a raw search for a class name
 * would match its own declaration in a stylesheet.
 */
function templateOf(file: string): string {
  return (readUi(file) ?? '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '')
}

describe('gallery ui/: form controls are SELECTED, so they can follow the page', () => {
  it('the gallery root binds the body token to every form control type', () => {
    expect(controlRule, 'the .gv-view form-control rule not found in ui/GalleryView.vue').not.toBe('')
    for (const type of CONTROL_TYPES) {
      expect(view, `no .gv-view :deep(${type}) arm — a <${type}> gets the UA font`).toContain(
        `.gv-view :deep(${type})`,
      )
    }
    expect(
      declaration(controlRule, 'font-family'),
      'the token form, matching what .gv-view declares one rule above',
    ).toBe("var(--font, 'Medeo Sans', sans-serif)")
  })

  it('every arm crosses the child-component boundary, or the rule selects nothing', () => {
    // `:deep()` is not stylistic here, it is the whole mechanism. A scoped SFC
    // rule compiles to `.gv-view <compound>[data-v-<this component>]`, and the
    // chips, the tiles and the pager buttons are rendered by CHILD components
    // whose internals carry THEIR scope id — never this one. Dropping `:deep()`
    // leaves a rule that matches `.gv-view` alone and reads as correct in review,
    // so the regression is asserted rather than left to the next reader's care.
    expect(view).not.toMatch(/\.gv-view\s+(?:button|input|select|textarea)\s*[,{]/)
    // Proof the crossing is necessary rather than defensive: the controls the
    // defect was measured on are declared by components this rule does not live in.
    expect(view, '.gv-tile must not be rendered by the view that holds the rule').not.toContain('gv-tile')
    // `.gv-tile` itself is a `<div role="listitem">` since 2026-11-09 (a `<button>`
    // may not contain the caption's chip buttons), so the CONTROL on a tile is the
    // picture button inside it. That is the element the UA `font` shorthand hits.
    expect(templateOf('GalleryTile.vue')).toMatch(/<button[\s\S]{0,160}class="gv-tile__hit"/)
  })

  it('does NOT reset font-size at the root, because a type selector would outrank the controls', () => {
    // `font-size: inherit` on `button` beats `.gv-btn`'s own `14px`
    // (`SettingsToolbar.css:123`) on specificity, so adding it here would silently
    // restyle every control in the gallery. The family is the defect; the size is
    // a separate question each control answers for itself, and this suite pins
    // that the answer is still there.
    expect(declaration(controlRule, 'font-size'), 'the root must not restate the size').toBeNull()
    expect(declaration(cssBlock(readUi('SettingsToolbar.css') ?? '', '.gv-btn'), 'font-size')).toBe('14px')
  })

  it('the controls this defect was measured on are all form controls, in the components named', () => {
    // Named rather than enumerated by scanning: a scan proves nothing today,
    // because the fix is a TYPE selector and the chips are `.gv-chip`, not
    // `button`. Naming the three measured classes pins the two facts the fix
    // leans on — they are `<button>`s, and they are rendered by child components.
    // `.gv-tile` was in this list while the tile ITSELF was the button; since
    // 2026-11-09 the tile is a `<div role="listitem">` and the control is the
    // picture button inside it, which is the element the shorthand costs.
    const measured: [string, string][] = [
      ['gv-chip', 'GallerySidebar.vue'],
      ['gv-tile__hit', 'GalleryTile.vue'],
      // `.gv-scrim` was the third row until 2026-12-08, when the phone drawer it
      // belonged to was deleted. The rule it proved — a form control needs a family
      // of its own — still holds, and the search block's clear button is the
      // nearest surviving `<button>` in that component.
      ['gsb-clear', 'GallerySidebarSearch.vue'],
    ]
    for (const [cls, file] of measured) {
      expect(templateOf(file), `${file} must render .${cls} on a <button>`).toMatch(
        new RegExp(`<button[\\s\\S]{0,200}class="[^"]*${cls}`),
      )
    }
    // And no control type the UA shorthands is unmentioned by the root rule.
    const arms = (view.match(/\.gv-view :deep\(/g) ?? []).length
    expect(arms, 'one :deep() arm per covered control type, no more').toBe(CONTROL_TYPES.length)
  })
})
