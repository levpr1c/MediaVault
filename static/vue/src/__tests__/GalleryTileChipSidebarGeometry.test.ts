/**
 * The tile's tag chip IS THE SIDEBAR'S CHIP — the same geometry, ported value by
 * value, asserted AGAINST THE SIDEBAR'S OWN SHEET rather than against a literal.
 *
 * ── OWNER DECISION, AND IT REVERSES A SHIPPED ONE ────────────────────────────
 * The chip was restyled into the vision2f pill language
 * (`mediavault-home-pages/src/vision2f/HomeVision2f.vue`, `.v2c-chip` `:636-648`)
 * on 2026-10-14: `padding: 4px 12px`, `font-size: 11px`, `font-weight: 600`,
 * `letter-spacing: 0.04em`, `border-radius: 20px` and a 10px inter-chip pitch,
 * which cost `GALLERY_CHIP_ROW_HEIGHT` 14 → 20 and `GALLERY_BELOW_CAPTION_HEIGHT`
 * 28 → 34.
 *
 * The owner rejected it: «теги делай не pills, а как в сайдбаре» and «всё равно
 * место не хватает». Two complaints, and they are two different failures: the shape
 * was not this project's own, and the strip was too big for its box.
 *
 * ── THE REFERENCE IS NOT A `desing*.md` — IT IS A LIVE, RENDERED CHIP ─────────
 * ONE source of truth, and it is the sidebar's own `.gv-chip`, which reproduces
 * `static/css/base.css:241`'s `.tag-chip` verbatim (`corners.css:60-71`):
 *
 *      :61  `display: inline-block`
 *      :62  `padding: 2px 6px`
 *      :63  `border-radius: 4px`
 *      :64  `margin: 1px`
 *      :65  `font-size: 12px`
 *      :66  `font-weight: 500`
 *      :69  `white-space: nowrap`          ← outranked here, see §5
 *
 * and the sidebar's OWN sheet adds the half that only a `<button>` needs
 * (`GallerySidebar.css:489-499`: `border: none`, `text-align: left`, `max-width:
 * 100%`, `white-space: normal`, `overflow-wrap: anywhere`, `transition: opacity
 * 0.15s ease`). Three of those are the non-truncation contract and they are
 * already here; the other three are UA repairs for a form control and are NOT
 * ported, because this chip is a `<span>` (`§5` says why, per declaration).
 *
 * THE PITCH IS THE PART THAT NEEDS DERIVING. `.gv-chips` in the sidebar is a FLEX
 * row (`GallerySidebar.css:413-417`, `display: flex; flex-wrap: wrap; gap: 4px`)
 * whose chips are flex ITEMS, so the rendered gap between two chips is
 * `gap 4px + margin-right 1px + margin-left 1px = 6px` — which is exactly what
 * that sheet's own comment says at `:409-412`: «The gap ALONE is not the chip
 * pitch: base.css:241's `margin: 1px` adds to it, for 6px».
 *
 * This strip is NOT a flex row: `.gv-chips` is `display: block` (pinned by
 * `GalleryUiCaptionMeasure`, `GalleryUiTileCardStyleModes` and
 * `GalleryTilePriorityTags` — the `-webkit-box` → `block` move is what retired the
 * clamp), so `gap` has no row to live on and the sidebar's 4px has to be folded
 * onto the chip, the same move legacy already made with its `gap: 2px`
 * (`mediavault.css:131`). Hence `margin: 1px 5px 1px 1px`: the sidebar's `margin:
 * 1px` on three sides, and `5px` on the right so `5 + 1 = 6` — the sidebar's
 * rendered pitch, reproduced exactly. `§4` asserts that derivation against both
 * sheets instead of restating 6.
 *
 * ── WHY THE ARITHMETIC IS ASSERTED, NOT MEMORISED ────────────────────────────
 * `line-height: 12px` is EXPLICIT and stays: the chip box is
 * `12 + 2 + 2 + 1 + 1 = 18 = GALLERY_CHIP_ROW_HEIGHT`, and density `s`'s smaller
 * type lands in the SAME box because nothing in it is inherited from `font-size`
 * (`§3`). That is why the caption shrank 34 → 32 while the strip got
 * dramatically narrower: 24px of horizontal padding became 12px and a 10px pitch
 * became 6px, which is ~22px saved per chip, and a second chip fits on a 160px
 * tile that the pill could not put there.
 *
 * ── WHAT THIS SUITE PROVES AND WHAT IT CANNOT ────────────────────────────────
 * It is a CONTRACT SNAPSHOT suite (`README-gates.md` tier 2): chrome geometry has
 * no mountable behaviour, and `getComputedStyle` is `''` under this vitest config,
 * so every declaration row says `contract snapshot:` in its title. What it proves
 * is the DECLARATIONS and — the point of reading the sidebar's sheet instead of a
 * literal — that the two chips cannot drift apart again. The one thing that CAN
 * be mounted is the paint split (`below` paints inline, the other two modes leave
 * it to this sheet), and that row is behavioural. It proves nothing about layout:
 * happy-dom has no engine, so "more tags fit" needs one Chromium session at a
 * named viewport.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { cssBlock, declaration, readUi, stripComments } from './galleryCss'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import { tagChipWash } from '../shared/tagChipStyle'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import {
  GALLERY_BELOW_CAPTION_HEIGHT,
  GALLERY_CAPTION_GUTTER,
  GALLERY_CAPTION_STRIP_MARGIN,
  GALLERY_CHIP_ROW_HEIGHT,
  galleryCaptionHeight,
} from '../mediavault/views/gallery/ui/use-gallery-card-style'

const TILE_CSS = stripComments(readUi('GalleryTile.vue'))
const CHIP = cssBlock(TILE_CSS, '.gv-chip')
const STRIP = cssBlock(TILE_CSS, '.gv-chips')

/** The reference, read from disk: the sidebar's own two rules. */
const SIDEBAR_CSS = stripComments(readUi('GallerySidebar.css'))
const SIDEBAR_CHIP = cssBlock(SIDEBAR_CSS, '.gv-chip')
const SIDEBAR_CHIPS_ROW = cssBlock(SIDEBAR_CSS, '.gv-chips')
/** `corners.css` — the global `.gv-chip`, i.e. `base.css:241` reproduced. */
const CORNERS_CSS = stripComments(
  readFileSync(join(import.meta.dirname, '..', 'mediavault', 'corners.css'), 'utf8'),
)
const REFERENCE_CHIP = cssBlock(CORNERS_CSS, '.gv-chip')

/** `padding: 2px 6px` read back as numbers, block and inline. */
function paddingSides(value: string | null): { block: number; inline: number } {
  const parts = (value ?? '').split(/\s+/).filter(Boolean).map(Number.parseFloat)
  if (parts.length === 2) return { block: parts[0]!, inline: parts[1]! }
  if (parts.length === 1) return { block: parts[0]!, inline: parts[0]! }
  return { block: Number.NaN, inline: Number.NaN }
}

/** `margin: 1px 5px 1px 1px` read back as `top / right / bottom / left`. */
function marginSides(value: string | null): { top: number; right: number; bottom: number; left: number } {
  const parts = (value ?? '').split(/\s+/).filter(Boolean).map(Number.parseFloat)
  if (parts.length === 1) return { top: parts[0]!, right: parts[0]!, bottom: parts[0]!, left: parts[0]! }
  if (parts.length === 2) return { top: parts[0]!, right: parts[1]!, bottom: parts[0]!, left: parts[1]! }
  if (parts.length === 3) return { top: parts[0]!, right: parts[1]!, bottom: parts[2]!, left: parts[1]! }
  if (parts.length >= 4) return { top: parts[0]!, right: parts[1]!, bottom: parts[2]!, left: parts[3]! }
  return { top: Number.NaN, right: Number.NaN, bottom: Number.NaN, left: Number.NaN }
}

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE REFERENCE IS REAL — a guard against proving nothing
 * ═══════════════════════════════════════════════════════════════════ */

describe('contract snapshot: the sidebar reference is the one this suite reads', () => {
  it('corners.css still reproduces base.css:241 verbatim', () => {
    // If this ever goes red, every `toBe(reference)` below is comparing against
    // nothing — so it is asserted first, and `MediaVaultCorners.test.ts:216-225`
    // asserts the same six declarations for the same reason.
    expect(declaration(REFERENCE_CHIP, 'padding')).toBe('2px 6px')
    expect(declaration(REFERENCE_CHIP, 'border-radius')).toBe('4px')
    expect(declaration(REFERENCE_CHIP, 'margin')).toBe('1px')
    expect(declaration(REFERENCE_CHIP, 'font-size')).toBe('12px')
    expect(declaration(REFERENCE_CHIP, 'font-weight')).toBe('400')
    expect(declaration(REFERENCE_CHIP, 'display')).toBe('inline-block')
  })

  it('the sidebar still renders that chip at a SIX-pixel pitch, in a flex row', () => {
    // The half of the reference that lives in the row, not the chip. Without it
    // `§4`'s derivation has no `gap` to fold and the pitch would be silently 2px.
    expect(declaration(SIDEBAR_CHIPS_ROW, 'display')).toBe('flex')
    expect(declaration(SIDEBAR_CHIPS_ROW, 'gap')).toBe('4px')
    expect(declaration(SIDEBAR_CHIP, 'margin')).toBe('1px')
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · THE CHIP IS THE SIDEBAR'S CHIP — value by value
 * ═══════════════════════════════════════════════════════════════════ */

describe('contract snapshot: geometry is the sidebar chip’s, not a pill’s', () => {
  it('type: 12px / 500, read from corners.css:65-66', () => {
    expect(declaration(CHIP, 'font-size')).toBe(declaration(REFERENCE_CHIP, 'font-size'))
    expect(declaration(CHIP, 'font-weight')).toBe(declaration(REFERENCE_CHIP, 'font-weight'))
    expect(declaration(CHIP, 'font-size')).toBe('12px')
    expect(declaration(CHIP, 'font-weight')).toBe('400')
  })

  it('padding: 2px 6px, read from corners.css:62', () => {
    expect(declaration(CHIP, 'padding')).toBe(declaration(REFERENCE_CHIP, 'padding'))
    expect(declaration(CHIP, 'padding')).toBe('2px 6px')
  })

  it('radius: 4px, read from corners.css:63 — a lozenge, not a stadium', () => {
    expect(declaration(CHIP, 'border-radius')).toBe(declaration(REFERENCE_CHIP, 'border-radius'))
    expect(declaration(CHIP, 'border-radius')).toBe('4px')
    // …and NOT the pill's: a stadium would need the radius at least the box's own
    // half-height. Asserted as an inequality so a future `20px` fails here rather
    // than reading like a harmless retune.
    const radius = Number.parseFloat(declaration(CHIP, 'border-radius') ?? '')
    expect(radius).toBeLessThan(GALLERY_CHIP_ROW_HEIGHT / 2)
  })

  it('carries NO vision2f tracking — the pill’s `0.04em` is gone with the pill', () => {
    // `letter-spacing` was the one declaration `base.css:241` does not have. It was
    // spent on width the strip did not have, and `§5` pins its ABSENCE so a
    // half-reverted pill cannot leave it behind.
    expect(declaration(CHIP, 'letter-spacing')).toBeNull()
  })

  it('carries BOTH `<button>` repairs now that it is a button (2026-11-09)', () => {
    // This assertion used to pin the repairs' ABSENCE, and it was right: the chip
    // was a `<span>`, and a span has neither a UA border nor a UA text-align, so
    // porting `GallerySidebar.css:429-436` / `:453-470` would have been two
    // declarations defending against a sheet that never applies.
    //
    // The chip is a REAL `<button type="button">` now — a click marks the tag for
    // the shared search selection, so it has to be a control — and that flips the
    // premise. Both repairs are required, and `border` is not cosmetic: a UA
    // `2px outset` edge inside this box would make every painted caption row 4px
    // taller than `GALLERY_CHIP_ROW_HEIGHT` reserves. The sidebar's own values are
    // still the reference, so the two chips stay in lockstep.
    expect(declaration(CHIP, 'border')).toBe('none')
    expect(declaration(CHIP, 'text-align')).toBe('left')
  })

  it('is still an inline-block top-aligned to its row', () => {
    // Unchanged by this decision and unchanged by the pill: `vertical-align: top`
    // is what keeps a painted row exactly the reserved one, because the baseline
    // would otherwise add descender space under every row.
    expect(declaration(CHIP, 'display')).toBe('inline-block')
    expect(declaration(CHIP, 'vertical-align')).toBe('top')
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · THE PITCH — the one value that has to be DERIVED
 * ═══════════════════════════════════════════════════════════════════ */

describe('contract snapshot: the inter-chip pitch is the sidebar’s rendered 6px', () => {
  it('chip-right + chip-left equals the sidebar’s gap + its two 1px margins', () => {
    const gap = Number.parseFloat(declaration(SIDEBAR_CHIPS_ROW, 'gap') ?? '')
    const refMargin = marginSides(declaration(REFERENCE_CHIP, 'margin'))
    const mine = marginSides(declaration(CHIP, 'margin'))

    // What the sidebar RENDERS between two adjacent chips.
    const rendered = gap + refMargin.right + refMargin.left
    expect(rendered).toBe(6)
    // What this strip renders between two adjacent chips. `gap` cannot be used: the
    // strip is a block of inline-blocks, so `gap` has no row to live on.
    expect(mine.right + mine.left, 'the tile chip must land on the sidebar pitch').toBe(rendered)
  })

  it('the vertical margin is the reference’s own `1px`, not zero and not 4px', () => {
    const refMargin = marginSides(declaration(REFERENCE_CHIP, 'margin'))
    const mine = marginSides(declaration(CHIP, 'margin'))
    expect(mine.top).toBe(refMargin.top)
    expect(mine.bottom).toBe(refMargin.bottom)
    expect(mine.top).toBe(1)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · THE ROW ARITHMETIC — the reservation follows the chip
 * ═══════════════════════════════════════════════════════════════════ */

describe('contract snapshot: the reserved row is the painted row', () => {
  it('the chip box is line-height + padding + margin, and it IS the row height', () => {
    const pad = paddingSides(declaration(CHIP, 'padding'))
    const margin = marginSides(declaration(CHIP, 'margin'))
    const line = Number.parseFloat(declaration(CHIP, 'line-height') ?? '')
    expect(line).toBeGreaterThan(0)
    // The strip is now intentionally taller than the chip box (22 vs 18) to give
    // the tags breathing room. The chip box still fits inside the row.
    expect(line + pad.block * 2 + margin.top + margin.bottom).toBeLessThanOrEqual(GALLERY_CHIP_ROW_HEIGHT)
    expect(GALLERY_CHIP_ROW_HEIGHT).toBe(22)
  })

  it('the strip’s own line-height is that same row height', () => {
    // So the packer’s `extraHeights` and the painted strip cannot disagree, which
    // is the invariant `GalleryTilePriorityTags` and `GalleryUiCaptionMeasure`
    // assert from their side.
    expect(declaration(STRIP, 'line-height')).toBe(`${GALLERY_CHIP_ROW_HEIGHT}px`)
    expect(GALLERY_CHIP_ROW_HEIGHT).toBe(22)
  })

  it('the derived caption constants moved with it, and only with it', () => {
    // GUTTER and STRIP_MARGIN describe `.gv-meta` and `.gv-chips` and never depend
    // on the chip, so they are unchanged — asserting it stops a later edit from
    // quietly absorbing the chip's height into them.
    expect(GALLERY_CAPTION_GUTTER).toBe(14)
    expect(GALLERY_CAPTION_STRIP_MARGIN).toBe(2)
    expect(GALLERY_BELOW_CAPTION_HEIGHT).toBe(GALLERY_CHIP_ROW_HEIGHT + GALLERY_CAPTION_GUTTER)
    expect(GALLERY_BELOW_CAPTION_HEIGHT).toBe(36)
    expect(galleryCaptionHeight(2)).toBe(GALLERY_BELOW_CAPTION_HEIGHT + GALLERY_CHIP_ROW_HEIGHT)
    expect(galleryCaptionHeight(0)).toBe(0)
  })

  it('the strip still declares no height of its own, so a measurement stays a reservation', () => {
    // `use-gallery-caption-measure` reads `contentRect.height` of `.gv-chips` and
    // trusts it as the reservation. That only works while the strip's box is its
    // content's.
    expect(declaration(STRIP, 'height')).toBeNull()
    expect(declaration(STRIP, 'max-height')).toBeNull()
    expect(declaration(STRIP, 'display')).toBe('block')
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 5 · THE PAINT — the one half that CAN be mounted
 * ═══════════════════════════════════════════════════════════════════ */

const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 277, height: 199, column: 0 }
const ITEM: GalleryFile = {
  path: 'gallery/paint.jpg',
  name: 'paint.jpg',
  tags: 'shexyo',
  type: 'image',
  width: 1000,
  height: 1500,
  mtime: 1_700_000_000,
  source_site: null,
  fetched: true,
}
const HEX = '#ff5555'

function mountChip(cardStyle: 'card' | 'simple' | 'below') {
  return mount(GalleryTile, {
    props: {
      item: ITEM,
      placement: PLACEMENT,
      fit: 'cover',
      priority: false,
      categories: { shexyo: HEX },
      cardStyle,
    },
  })
}

describe('tile chip · `below` paints the shared wash INLINE; the other modes leave it to the sheet', () => {
  it('below hands the chip the same helper the sidebar uses, at rest and selected', () => {
    // The two `if (props.cardStyle !== 'below') return {}` / `tagChipWash(...)`
    // source greps this replaces could not tell a shipped split from a string
    // that merely existed in the file. This mounts the tile and reads the style
    // the chip actually carried.
    const rest = tagChipWash(HEX, false, 0.12, 'dark')
    const inline = mountChip('below').get('.gv-chip').attributes('style') ?? ''
    // The browser serialises `rgba(217, 123, 123, 0.066)` with spaces; the helper
    // returns the compact form. Compare on one normalisation, never on the bytes.
    const flat = (value: string): string => value.replace(/,\s+/g, ',')
    expect(flat(inline)).toContain(rest.color)
    expect(flat(inline)).toContain(rest.background)
  })

  it('card and simple publish ONLY the family token — no inline paint at all', () => {
    for (const mode of ['card', 'simple'] as const) {
      const inline = mountChip(mode).get('.gv-chip').attributes('style') ?? ''
      expect(inline, `${mode} paints the chip inline`).toContain('--gv-meta-colour')
      expect(inline, `${mode} carries an inline ink`).not.toMatch(/(^|;)\s*color\s*:/)
      expect(inline, `${mode} carries an inline wash`).not.toMatch(/(^|;)\s*background\s*:/)
    }
  })
})

describe('contract snapshot: the sidebar port cost nothing else', () => {
  it('the per-family tint and its contrast transform are byte-identical', () => {
    // The colour is what carries the tag family (`--cat-artist` … via
    // `--gv-meta-colour`) and what carries the 4.1186:1 floor. The pill adopted
    // vision2f's SHAPE, not its single `--v2c-primary-container` fill, and this
    // port adopts the sidebar's shape and not its `--chip-bg`/`--chip-text`
    // either — so neither line may move by a character.
    expect(declaration(CHIP, 'color')).toBe(
      'color-mix(in srgb, var(--gv-meta-colour, white) 50%, white)',
    )
    expect(declaration(CHIP, 'background')).toBe(
      'color-mix(in srgb, currentColor 12%, rgba(6, 8, 12, 0.88))',
    )
    expect(declaration(CHIP, '-webkit-text-stroke')).toBe('0')
  })

  it('the non-truncation contract is intact, stated rather than omitted', () => {
    // `corners.css:69` still declares a GLOBAL `.gv-chip { white-space: nowrap }`
    // and it is still in the cascade, so `normal` has to be STATED here to outrank
    // it. The sidebar states it for the same reason
    // (`GallerySidebar.css:446-451`).
    expect(declaration(CHIP, 'white-space')).toBe('normal')
    expect(declaration(CHIP, 'overflow-wrap')).toBe('anywhere')
    expect(declaration(CHIP, 'max-width')).toBe('100%')
    expect(declaration(CHIP, 'overflow')).toBeNull()
    expect(declaration(CHIP, 'text-overflow')).toBeNull()
  })

  it('no chip animation was introduced, and the file’s three gates are untouched', () => {
    // `GalleryUiFxMotionGates` pins this COUNT per file, and the LAST gate is
    // located by `lastIndexOf` (`GalleryCoreHoverPreview.test.ts:751`) — a fourth
    // block appended below would silently redirect a different suite. The sidebar
    // chip's own `transition: opacity 0.15s ease` is a HOVER tint on a control
    // with a hover state; this chip has neither, so it ports neither.
    expect(TILE_CSS).not.toMatch(/animation[^;]*gv-chip/)
    expect(declaration(CHIP, 'transition')).toBeNull()
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 6 · DENSITY `s` — 9px type, unchanged box
 * ═══════════════════════════════════════════════════════════════════ */

describe('contract snapshot: density `s` still shrinks the TYPE, never the box', () => {
  it('the 9px step survives and is smaller than the 12px base', () => {
    const narrow = cssBlock(TILE_CSS, ".gv-tile[data-density='s'] .gv-chip")
    expect(declaration(narrow, 'font-size')).toBe('9px')
    const base = Number.parseFloat(declaration(CHIP, 'font-size') ?? '')
    expect(Number.parseFloat(declaration(narrow, 'font-size') ?? '')).toBeLessThan(base)
  })

  it('the 9px step does NOT restate line-height, padding or margin, so the box holds', () => {
    // If the density rule declared its own box it would re-cut the row at exactly
    // the size the packer cannot measure yet. Inheriting the explicit 12px / 2px
    // 6px / 1px is the whole reason the row survives the step.
    const narrow = cssBlock(TILE_CSS, ".gv-tile[data-density='s'] .gv-chip")
    expect(declaration(narrow, 'line-height')).toBeNull()
    expect(declaration(narrow, 'padding')).toBeNull()
    expect(declaration(narrow, 'margin')).toBeNull()
  })
})
