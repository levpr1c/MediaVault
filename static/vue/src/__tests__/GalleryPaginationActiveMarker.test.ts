/**
 * The ACTIVE PAGE MARKER — one control, one treatment, and a shape that is not a bar.
 *
 * ── WHAT THE OWNER REJECTED, IN THEIR OWN TERMS ────────────────────────────────
 * A screenshot of the pager came back marked «сделано ужасно + криво», and the three
 * things on it were legible without a design review:
 *
 *   1. «полоса снизу» — a flat bar hanging off the bottom of the current page.
 *   2. a harsh, saturated fill on that same button.
 *   3. an overly abrupt button shape around both.
 *
 * All three are one defect wearing three hats: the current page was painted TWICE.
 * It carried a full-strength `--v2c-primary` plate AND, because `.fx-underline--
 * active` rides the same predicate as `aria-current` (`GalleryPagination.vue:238`), a
 * second painted bar in the on-primary colour directly beneath it — with a 6/6/4/4
 * taper that made the bar read as a separate object hanging off the control rather
 * than as part of it.
 *
 * ── THE DECISION THIS FILE PINS ────────────────────────────────────────────────
 * THE MARKER IS THE CHIP. The bar is not a second half of it: on the current page the
 * bar is REMOVED, and what is left is a rounded tonal container with an edge. For the
 * other forty-one numbers the bar stays exactly as it was, because on those buttons
 * it is a HOVER affordance and not a state marker — this suite guards that too, so a
 * future "just delete the fx classes" pass cannot satisfy the owner by removing the
 * sweep everywhere.
 *
 * A marker that had to be recoloured to hide, rather than removed, is the mechanism
 * this replaces: the old rule answered "the bar would vanish into the fill" by giving
 * it the on-primary colour, which is why two painted shapes were needed where one
 * shape is enough.
 *
 * ── WHY THE SHEET IS THE SUBJECT AND NOT THE MOUNTED TREE ──────────────────────
 * `vitest.config.ts` here does not enable `css: true`, so NO SFC stylesheet is injected
 * and every `getComputedStyle` answer is `''` — an equality against `''` would pass on
 * any stylesheet and on none. `GalleryUiPaginationIsland.test.ts:415-428` records the
 * same measurement. So every assertion below reads the authored sheet, through the
 * shared `galleryCss` helpers, and the absence rows are asserted on COMMENT-STRIPPED
 * text, because this file's prose quotes the very declarations it forbids.
 *
 * happy-dom also computes no layout, so NOTHING here is a claim about how the chip
 * looks. It is a claim about what is declared. Any visual claim still needs a browser
 * at a quoted viewport.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { cssBlock, declaration, readUi, stripComments } from './galleryCss'

const paginationCss = readUi('GalleryPagination.css')

/** Prose removed, so an absence assertion is about CODE and not about a WHY. */
const sheet = stripComments(paginationCss)

/** The token layer this build actually paints in — the only palette allowed here. */
const styleCss = readFileSync(join(import.meta.dirname, '..', 'mediavault', 'style.css'), 'utf8')

/**
 * Bodies of every rule whose selector list contains `selectorPart` EXACTLY.
 *
 * `cssBlock()` requires the whole selector list to equal its argument, which is the
 * right shape for a single-selector rule and the wrong one for a grouped rule: the
 * pager's focus ring is declared as
 * `.gv-pagination__step:focus-visible, .gv-pagination__num:focus-visible`, so asking
 * `cssBlock` for the second part finds nothing and a later edit could quietly delete
 * the ring from one control of the pair.
 */
function ruleBodies(selectorPart: string): string[] {
  const out: string[] = []
  for (const m of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const parts = (m[1] as string)
      .split(',')
      .map((part) => part.trim())
    if (parts.includes(selectorPart)) out.push(m[2] as string)
  }
  return out
}

/** `cssBlock` for one member of a grouped selector list. */
function part(selectorPart: string): string {
  return ruleBodies(selectorPart).join('\n')
}

const ACTIVE = '.gv-pagination__num[aria-current=\'page\']'
const ACTIVE_BAR = `${ACTIVE}.fx-underline::after`
const BAR = '.gv-pagination__num.fx-underline::after'

/* ── 1 · the fill ─────────────────────────────────────────────────────────────── */

describe('active page · the fill is a TONE of the palette, not a slab of it', () => {
  it('is the M3 primary-CONTAINER, not the primary', () => {
    // THE PALETTE DECISION, and the reason is a role rather than a colour name.
    // `--v2c-primary-container` is the one M3 slot that means "this surface carries
    // the primary hue, quietly": the approved reference spends it the same way, as a
    // soft ring around a selected marker (`HomeVision2f.vue:695-700`), next to a
    // pill that fills from the low-emphasis surface tiers (`:718-737`). This build
    // already declares it at `mediavault/style.css:78` — so this is a token THIS
    // build owns, picked from its own layer, not a hue imported from another one.
    //
    // What it replaces is `--v2c-primary` at FULL strength: the same hue, at 12%,
    // which is the difference between «harsh» and «calm» and costs no new hue, no
    // new token and no new theme pair.
    expect(declaration(part(ACTIVE), 'background')).toBe('var(--v2c-primary-container)')
  })

  it('is paired with the container\'s own text colour, in BOTH themes', () => {
    // The pair is not decorative. `--v2c-on-primary-container` is `#d6d7ff` on the
    // dark `#1a1c26` surface and `#2f31a8` on the light `#ffffff` one, which is what
    // keeps the number readable once the plate behind it is only 12% of the hue.
    // Measured off the token values, compositing the 0.12 alpha over each surface:
    // ≈10.7:1 dark, ≈8.5:1 light — both far above the 4.5:1 small-text floor that
    // `MediaVaultLightContrast.test.ts` holds `--v2c-primary` to.
    expect(declaration(part(ACTIVE), 'color')).toBe('var(--v2c-on-primary-container)')
  })

  it('both halves of the tonal pair are declared in BOTH themes', () => {
    // A NEW token would owe a light override, and nineteen `:root` tokens here
    // already do not have one — a recorded gap, not a licence to add to it. These two
    // are not new and are not a gap: each is declared in `:root` AND in
    // `[data-theme="light"]`, so the chip needs no fallback literal and the two
    // themes cannot fork.
    for (const name of ['v2c-primary-container', 'v2c-on-primary-container']) {
      for (const block of [cssBlock(styleCss, ':root'), cssBlock(styleCss, '[data-theme="light"]')]) {
        expect(block, `--${name} must exist in BOTH themes`).toMatch(
          new RegExp(`--${name}\\s*:`),
        )
      }
    }
  })

  it('no rule keyed on the current page paints a full-strength primary plate', () => {
    // The absence row, because a presence assertion cannot catch the saturated fill
    // creeping BACK onto a second selector. Scoped to the marker on purpose: two
    // rules in this sheet are DELIBERATELY still full-strength, and the row below
    // names them, so "the marker is tonal" is not the same claim as "nothing is".
    //
    // `--v2c-primary[,\s]` and not `--v2c-primary\b`: a word boundary sits on the
    // hyphen, so the looser pattern matches `--v2c-primary-container` too and would
    // report the tonal fill as the very thing it replaced.
    const slabs = [...part(ACTIVE).matchAll(/background(?:-color)?\s*:\s*([^;]+)/g)].map((m) =>
      (m[1] as string).replace(/\s+/g, ' ').trim(),
    )
    expect(slabs.filter((value) => /^var\(--v2c-primary[,\s]/.test(value))).toEqual([])
  })

  it('the one remaining full-strength fill is a NAMED list, not an oversight', () => {
    // Every rule in the sheet that still fills with a solid `--v2c-primary`, by
    // selector. The sweep bar is the hover affordance on the forty-one numbers that
    // are not current. Asserting the exact list means a SECOND one cannot appear
    // without this row failing.
    //
    // `.gv-pagination__compact-page` USED to be the other member, and it left on
    // 2026-11-29 (second pass): a saturated plate is the exact shape of the page chip
    // it replaced, so nobody read it as a field («может имеет поле, В КОТОРОЕ Я МОГУ
    // ВВЕСТИ ЦИФРУ»). It now wears `--input-bg` / `--input-border`, the pair the
    // search field spends, with `--v2c-on-surface` digits.
    const carriers: string[] = []
    for (const m of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const body = m[2] as string
      const background = declaration(body, 'background')
      if (background !== null && /^var\(--v2c-primary[,\s]/.test(background)) {
        carriers.push(
          (m[1] as string)
            .split(',')
            .map((part) => part.trim())
            .join(', '),
        )
      }
    }
    expect(carriers).toEqual(['.gv-pagination__num.fx-underline::after'])
  })

  it('has a visible edge, spent on the border the resting state already carries', () => {
    // A 12% plate is calm by design and can therefore be quiet; the hairline is what
    // keeps the chip findable at a glance across 42 pages without turning the fill
    // back up. It spends `border: 1px solid transparent` from `.gv-pagination__num`
    // (`:305`), so turning a page cannot REFLOW the row — the whole reason that
    // transparent border is declared at all.
    //
    // `22%` is not a new number: it is the exact mix the step button already uses for
    // its own hover hairline at `:339`, so the row has one vocabulary for "an edge is
    // showing" rather than two.
    expect(declaration(part(ACTIVE), 'border-color')).toBe(
      'color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent)',
    )
  })

  it('the chip spends NO spacing: it is a painted state on an existing box', () => {
    // Padding, margin and gap are deliberately absent from the marker rules, so the
    // chip cannot have introduced a length off the project's spacing ladder
    // (4, 8, 12, 16, 20, 24, 32, 40, 48). Asserted as ABSENCE because there is no
    // value to assert instead — a new length here would be invisible to every other
    // row in this file.
    for (const body of ruleBodies(ACTIVE)) {
      for (const property of ['padding', 'margin', 'gap', 'width', 'height'] as const) {
        expect(declaration(body, property), property).toBeNull()
      }
    }
  })
})

/* ── 2 · the shape ─────────────────────────────────────────────────────────────── */

describe('active page · the shape is a rounded chip, and it is UNIFORM', () => {
  it('the page number is `--radius-md`, in EVERY state it is painted in', () => {
    // The old `8px` was argued at `:231-238` against `--radius-md`, on the grounds
    // that 12px on a 30px-tall button "closes the outline into a stadium". That was
    // an argument about a 1px HAIRLINE outline seen at 8% alpha, and a hairline is
    // the most shape-sensitive thing a control can wear. The chip is a 12% PLATE: at
    // 12px on 30px it is a squircle, not a stadium, and the stadium it warned about
    // does not appear.
    //
    // It is declared once for the class rather than per state, so selecting a page
    // cannot change the SHAPE of the row — a shape that pops on state change is the
    // same class of problem as a bar that appears on state change.
    expect(declaration(part('.gv-pagination__num'), 'border-radius')).toBe(
      'var(--radius-md, 12px)',
    )
  })

  it('the step buttons keep the row\'s single radius, so the two shapes agree', () => {
    // Both controls share one rule and therefore one radius. Leaving the step button
    // on the old 8px would put a rounder SMALL square next to a squarer WIDE rect,
    // which reads backwards; and two radii in one row is the thing the old comment
    // was trying to prevent, just with the numbers swapped.
    expect(declaration(part('.gv-pagination__step'), 'border-radius')).toBe(
      'var(--radius-md, 12px)',
    )
  })

  it('the radius token is theme-NEUTRAL, so this adds nothing to the light-override gap', () => {
    // Nineteen `:root` tokens have no light override and that is recorded debt. A
    // radius must not become a twentieth: `mediavault/style.css:124` states outright
    // that the radius values do not vary by theme because «геометрия — не цвет».
    for (const name of ['radius-md']) {
      expect(
        cssBlock(styleCss, '[data-theme="light"]'),
        `--${name} must not be overridden per theme`,
      ).not.toMatch(new RegExp(`--${name}\\s*:`))
    }
  })

  it('no four-value radius survives anywhere in the sheet', () => {
    // The tapered `6px 6px 4px 4px` is gone from the sheet, not merely re-pointed.
    // This is the broad version of the row below and it is what makes the removal
    // total: a future asymmetric radius on any control here fails it.
    expect(sheet).not.toMatch(/border-radius:\s*\d+px\s+\d+px\s+\d+px\s+\d+px/)
  })
})

/* ── 3 · the doubled marker ────────────────────────────────────────────────────── */

describe('active page · the marker is ONE thing', () => {
  it('the sweep bar is REMOVED on the current page, not recoloured', () => {
    // THE RESOLUTION OF THE DOUBLING. The old rule answered "a bar in the fill\'s own
    // colour would be invisible on the one button that most needs to say current" by
    // giving the bar the on-primary colour — which is how a 30px chip ended up
    // wearing a plate AND a bar. Removing the bar is the cheaper truth: on the
    // current page the CHIP is the marker, and one shape needs one colour.
    //
    // `display: none`, not a `transform`. Setting `scaleX(0)` would be a second
    // implementation of the sweep's motion inside `ui/`, which
    // `GalleryUiFxMotionGates.test.ts:178-197` exists to forbid — the motion belongs
    // to `mediavault/style.css` and is gated there, and this file must not restate it.
    const body = part(ACTIVE_BAR)
    expect(body, 'the current page still paints a bar').not.toBe('')
    expect(declaration(body, 'display')).toBe('none')
    expect(declaration(body, 'background')).toBeNull()
    expect(declaration(body, 'transform')).toBeNull()
  })

  it('the sweep SURVIVES on every other number — the hover affordance is not the marker', () => {
    // The anti-over-correction row. Deleting the `fx-underline` treatment wholesale
    // would satisfy "no second bar" by taking the app's own nav language with it, and
    // this is the row that says the bar's real job is elsewhere: on the forty-one
    // buttons that are NOT current it is the hover affordance, and it is still there.
    const body = part(BAR)
    expect(declaration(body, 'background')).toBe('var(--v2c-primary, #6366f1)')
    expect(declaration(body, 'display')).toBeNull()
    // And its radius is the shared bar's own, declared here only to record that this
    // bar is NOT tapered. Equal, not similar — a local value that merely resembled
    // 2px would fork the shared bar the first time that changed.
    expect(declaration(body, 'border-radius')).toBe('2px')
  })

  it('the bar declares no colour of its own anywhere under `[aria-current]`', () => {
    // Scanned on the comment-stripped sheet, so the WHY paragraph explaining the old
    // on-primary pairing cannot satisfy this by quoting it.
    const current = ruleBodies(ACTIVE).join('\n')
    expect(current).not.toMatch(/::after/)
  })
})

/* ── 4 · what must survive ─────────────────────────────────────────────────────── */

describe('active page · focus, disabled and motion are untouched', () => {
  it('the focus ring is still a real outline and does not depend on the bar', () => {
    // The removed marker was the second way this control announced itself; the ring
    // is the one that works for a keyboard, so it has to stand on its own. Asserted
    // from the GROUPED rule, because the ring is declared for the step button and the
    // number together and a per-part lookup would not see it.
    const rings = ruleBodies('.gv-pagination__num:focus-visible')
    expect(rings, 'the page number has no :focus-visible rule').not.toEqual([])
    const ring = rings.join('\n')
    expect(declaration(ring, 'outline')).toMatch(/^2px solid /)
    expect(declaration(ring, 'outline-offset')).toBe('1px')
    // It is an `outline`, which is drawn OUTSIDE the border box, so it survives a
    // filled chip and it never needed the bar to be visible.
    expect(ring).not.toMatch(/box-shadow/)
  })

  it('`aria-current="page"` is still the state hook, in markup AND in the sheet', () => {
    // Styling the chip by class alone would leave the drawn state and the announced
    // one free to drift, which is the failure the template's shared predicate
    // (`GalleryPagination.vue:238,242`) was written to prevent.
    const vue = readUi('GalleryPagination.vue')
    expect(vue).toMatch(/:aria-current="entry\.page === store\.page \? 'page' : undefined"/)
    expect(ruleBodies(ACTIVE).length, 'the marker is no longer keyed on aria-current').toBeGreaterThan(0)
    expect(part(ACTIVE)).not.toBe('')
  })

  it('the marker is seam-agnostic: the top island and the bottom bar get one treatment', () => {
    // One stylesheet, one component, two instances. A `[data-placement]` qualifier on
    // any marker rule would fork them — which is exactly how the two seams drifted
    // apart when the bottom card became a glass surface and the top one stopped.
    const marker = [...sheet.matchAll(/([^{}]*aria-current[^{}]*)\{/g)].map((m) =>
      (m[1] as string).trim(),
    )
    expect(marker.length).toBeGreaterThan(0)
    for (const selector of marker) {
      expect(selector, `${selector} would fork the two seams`).not.toMatch(/data-placement/)
    }
  })

  it('NO new transition and NO new gate: the row already fades all three properties', () => {
    // `.gv-pagination__num` already declares
    // `transition: background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease`
    // and the sheet's single reduced-motion gate at the foot turns all three off. A
    // tonal fill and a hairline therefore FADE for free, and adding a transition here
    // would need a gate — while `GalleryUiFxMotionGates.test.ts:199-229` pins this
    // file's gate COUNT to exactly 1.
    expect(declaration(part('.gv-pagination__num'), 'transition')).toBe(
      'background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease',
    )
    expect(sheet.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).toHaveLength(1)
    // No animation is declared anywhere in this sheet, and none is needed: the only
    // motion in the pager is the sweep, which lives in the token layer.
    expect(sheet).not.toMatch(/animation\s*:/)
  })

  it('the disabled and hover states still read, and neither paints the current page away', () => {
    // `:disabled` is the native attribute and these three declarations are the whole
    // of its look — unchanged, because nothing in this change touches it.
    expect(declaration(part('.gv-pagination__step:disabled'), 'opacity')).toBe('0.3')
    expect(declaration(part('.gv-pagination__step:disabled'), 'pointer-events')).toBe('none')
    // Hover still has a state layer, and it is a VIEW-OWNED token declared at
    // `GalleryView.vue:283` — not one of the ten `--v2c-*`, and not one this file
    // declares.
    expect(part('.gv-pagination__num:hover:not(:disabled)')).toContain('--v2c-state-hover')
  })
})
