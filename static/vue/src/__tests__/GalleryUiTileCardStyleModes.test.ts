import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { cssBlock, declaration, readUi, stripComments, stripSfcComments } from './galleryCss'
import {
  WALL_GAP,
  computeMasonry,
  extraHeightAt,
  type MasonryLayout,
} from '../mediavault/views/gallery/core/layout/masonry'
import {
  FIXED_GAP,
  computeGridGeometry,
} from '../mediavault/views/gallery/core/layout/use-grid-layout'
import { GALLERY_BELOW_CAPTION_HEIGHT } from '../mediavault/views/gallery/ui/use-gallery-card-style'
import { GALLERY_STYLE_MODES } from '../shared/galleryCardStyle'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — the three card styles are DISTINGUISHABLE on a tile, the
 * `simple` reveal is reachable from a keyboard, and `below` is
 * packed rather than overlapped.
 *
 * Three separate defects, three separate rows, because they fail
 * independently and a screenshot shows none of them.
 *
 *   1. NOT DISTINGUISHABLE. `shared/galleryCardStyle.ts`'s own header
 *      records the port's state: «The mockup's tile renders its
 *      metadata strip unconditionally (`.gv-meta`), so the card /
 *      simple / below choice is currently a SETTINGS-SIDE setting with
 *      no reader in the gallery». A reader that resolves but paints
 *      one thing has the same user-visible outcome as no reader at
 *      all, so the modes are asserted as three DISTINCT SOURCE
 *      STATES, not as three names in an enum.
 *
 *   2. HOVER-ONLY. The KB writes the defect down: the chips were
 *      non-focusable `<span>`s revealed by `:focus-within`, so the
 *      pseudo never matched anything a keyboard could reach, and in
 *      the DEFAULT style a tile's tags had no path at all. happy-dom
 *      has no layout and no pseudo-class engine, so this row asserts
 *      the MECHANISM: the reveal's selector list, the focusable root,
 *      and the accessibility tree.
 *
 *   3. `below` OVERLAPS. Tiles are `position: absolute` at a
 *      `--gv-x` / `--gv-y` the packer wrote, and the packer advances a
 *      column by the box height it derived from the aspect ratio. A
 *      caption hanging below the box is invisible to every layer
 *      except the browser's paint order, so it lands ON the next row.
 *      The fix is not `z-index` — that decides who wins the overlap,
 *      not whether it happens. The occupied height has to reach the
 *      packer, and these rows check that it does, numerically and at
 *      source level.
 * ═══════════════════════════════════════════════════════════════ */

const TILE = readUi('GalleryTile.vue')
const GRID = readUi('GalleryGrid.vue')
/**
 * SFC comments stripped WHOLE — `/* *\/` blocks AND whole-line `//` runs — before
 * anything is matched. The gallery's prose quotes the code it explains (including
 * the banned `window.innerWidth` it says is never read), so an ABSENCE assertion
 * over raw source finds the thing it forbids in the sentence forbidding it.
 */
const TILE_CSS = stripSfcComments(TILE)
const GRID_CSS = stripSfcComments(GRID)
const TILE_TEMPLATE = stripSfcComments(TILE)
const GRID_TEMPLATE = stripSfcComments(GRID)

const CAPTION = GALLERY_BELOW_CAPTION_HEIGHT

/** Four equal-ratio items in a known four-column container. */
const FOUR_COLUMNS = { containerWidth: 904, targetWidth: 220, gap: WALL_GAP } as const
const SQUARES: readonly number[] = [1, 1, 1, 1, 1, 1, 1, 1]

/** Every row in the same column, in DOM order — the only pairs that can collide. */
function columnOf(layout: MasonryLayout, column: number): number[] {
  return layout.placements.filter((p) => p.column === column).map((p) => p.index)
}

/* ── 1 · THREE DISTINGUISHABLE MODES ────────────────────────────────── */

describe('card style · three modes, three paint states', () => {
  it('the tile carries the resolved mode as an attribute the stylesheet can branch on', () => {
    expect(TILE_TEMPLATE).toMatch(/:data-card-style="cardStyle"/)
    expect(TILE_TEMPLATE).toMatch(/cardStyle\?: GalleryStyleMode/)
  })

  it('the mode prop is the SHARED triad, and the grid threads it down', () => {
    expect(TILE_TEMPLATE).toMatch(/GalleryStyleMode/)
    expect(GRID_TEMPLATE).toMatch(/:card-style="cardStyle"/)
    expect(GRID_TEMPLATE).toMatch(/from '@\/shared\/galleryCardStyle'|useGalleryCardStyle/)
  })

  it('each of the three modes has its OWN selector, so none is "whatever the base says"', () => {
    for (const mode of GALLERY_STYLE_MODES) {
      expect(TILE_CSS, `no rule branches on [data-card-style='${mode}']`).toContain(
        `.gv-tile[data-card-style='${mode}']`,
      )
    }
  })

  it('CARD is a permanent strip — opaque, at rest, with no interaction required', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='card'] .gv-meta")
    expect(declaration(rule, 'opacity')).toBe('1')
    expect(declaration(rule, 'transform')).toBe('none')
    // No hover/focus qualifier anywhere in the selector: this one is not waiting
    // for an event.
    expect(rule).not.toBe('')
    expect(TILE_CSS).not.toMatch(/\[data-card-style='card'\][^{]*:(hover|focus)/)
  })

  it('SIMPLE hides the strip at rest and shows it on interaction', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    expect(declaration(rule, 'opacity')).toBe('0')
  })

  it('BELOW re-anchors the strip under the box instead of over it', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta")
    // `inset: auto 0 auto 0` clears the base `inset: auto 0 0 0`, whose `bottom: 0`
    // would otherwise pin the caption to the tile's bottom edge — i.e. overlay it.
    expect(declaration(rule, 'inset')).toBe('auto 0 auto 0')
    expect(declaration(rule, 'background')).not.toContain('gradient')
  })

  it('BELOW does not win the overlap with a z-index', () => {
    // `z-index` decides who paints on top of a collision; it does not prevent one.
    // The collision is prevented by the packer (see §3), and a `z-index` added here
    // would be the tell that someone papered over it instead.
    expect(cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta")).not.toMatch(/z-index/)
  })

  it('BELOW reserves MEASURED height, and the sheet has no clamp left to be inert', () => {
    // TWO STALE-PIN REWRITES' WORTH OF HISTORY, 2026-10-14.
    //
    // v1 read `.gv-tile[data-card-style='below'] .gv-chips { flex-wrap: nowrap }`
    // and was titled "because the packer's reservation is a constant". `nowrap`
    // cropped at the box edge and left two of four tags visible.
    //
    // v2 replaced it with `-webkit-line-clamp` scoped by `[data-chip-lines]` — and
    // that was INERT. Measured in Chromium at 1440x900, `below`, 90 tiles / 344
    // chips: computed `display` of `.gv-chips` is `flow-root`, not `-webkit-box`,
    // so the clamp counted nothing and `overflow: hidden` did the cropping.
    // 66/90 tiles clipped at `s`, 42/90 at `m`, 69/90 at `l`.
    //
    // v3 drops the clamp. The owner's rule is "content must NOT be dropped" and
    // "never text-overflow a tag away", and a clamp drops content by design, so
    // the row is bounded by nothing except its own content and its box is sized
    // from a `ResizeObserver` measurement of exactly that
    // (`use-gallery-caption-measure.ts`). What this row protects now is the
    // absence: a clamp re-introduced under any spelling would read like a
    // guarantee and crop the fourth tag again.
    const strip = cssBlock(TILE_CSS, '.gv-chips')
    expect(declaration(strip, '-webkit-line-clamp')).toBeNull()
    expect(declaration(strip, '-webkit-box-orient')).toBeNull()
    expect(declaration(strip, 'display')).toBe('block')
    // No declared height: a box sized by anything but its content could not be
    // measured into the reservation.
    expect(declaration(strip, 'height')).toBeNull()
    expect(declaration(strip, 'max-height')).toBeNull()
    expect(TILE_CSS).not.toMatch(/-webkit-line-clamp/)
    expect(TILE_CSS).not.toMatch(/\[data-chip-lines='\d'\]\s*\.gv-chips/)
    // And `nowrap` stays gone rather than left in place as a no-op.
    expect(TILE_CSS).not.toMatch(/flex-wrap:\s*nowrap/)
  })

})

/* ── 2 · THE REVEAL IS KEYBOARD-REACHABLE ───────────────────────────── */

describe('card style · simple mode is reachable without a mouse', () => {
  const SIMPLE_REVEAL =
    ".gv-tile[data-card-style='simple']:hover .gv-meta,\n.gv-tile[data-card-style='simple']:focus-within .gv-meta"

  it('the reveal rule lists BOTH :hover and :focus-within', () => {
    // The exact selector list. If a future edit drops the focus arm, the reveal
    // becomes hover-only again and this row goes red — which is the defect the KB
    // records as already having happened once.
    //
    // `:focus-within` and not `:focus-visible` since 2026-11-09: `.gv-tile` is a
    // `<div role="listitem">` now (its picture is a `<button>` of its own, because
    // the caption's chips are buttons and a button may not be inside a button), and
    // a div can never match `:focus-visible`. The container-level question is "is a
    // keyboard user standing on ANY control of this tile?" — see the row below.
    expect(TILE_CSS).toContain(SIMPLE_REVEAL)
    expect(cssBlock(TILE_CSS, SIMPLE_REVEAL).trim()).toBe('opacity: 1;\n  transform: translateY(0);')
  })

  it('the reveal is NOT hover-only, in any spelling', () => {
    const revealRules = [...TILE_CSS.matchAll(/(\.gv-tile\[data-card-style='simple'\][^{]*\.[a-z-]+)\s*\{/g)].map(
      (m) => m[1] as string,
    )
    const interactive = revealRules.filter((s) => s.includes('.gv-meta'))
    expect(interactive.length).toBeGreaterThan(0)
    for (const selector of interactive) {
      if (selector.includes(':hover')) expect(selector, `hover-only reveal: ${selector}`).toMatch(
        /:focus-within/,
      )
    }
  })

  it('the focused element is INSIDE the tile, and every control there is a real <button>', () => {
    // The recorded defect was `:focus-within` driven by non-focusable chips, so
    // the pseudo never matched anything a keyboard could reach. That precondition
    // is gone, not ignored: the tile holds exactly the controls a keyboard can
    // land on — the picture button and one button per chip — and `:focus-within`
    // is therefore the correct container-level question.
    //
    // The tile itself must NOT be a button any more either: that is what made the
    // chips invalid HTML in the first place.
    expect(TILE_TEMPLATE).toMatch(/<div[\s\S]{0,200}class="gv-tile"/)
    expect(TILE_TEMPLATE).toMatch(/<button[\s\S]{0,160}class="gv-tile__hit"[\s\S]{0,200}type="button"/)
    expect(TILE_TEMPLATE).toMatch(/<button[\s\S]{0,200}class="gv-chip"[\s\S]{0,200}type="button"/)
    // …and no `<button>` wraps another `<button>`, which is the invariant both of
    // those rows exist to protect. Counted from the template's own tag stream,
    // with HTML comments removed — this file's prose quotes the markup it explains.
    const markup = TILE_TEMPLATE.replace(/<!--[\s\S]*?-->/g, '')
    const tags = [...markup.matchAll(/<(\/?)(button)\b/g)].map((m) => m[1] as string)
    let depth = 0
    let nested = false
    for (const closing of tags) {
      if (closing === '/') depth -= 1
      else {
        if (depth > 0) nested = true
        depth += 1
      }
    }
    expect(nested, 'a nested <button> is back in GalleryTile.vue').toBe(false)
  })

  it('the revealed strip is in the accessibility tree, not just on screen', () => {
    // `aria-hidden` was correct while the strip was permanent decoration. With a
    // keyboard-driven reveal it would be a sighted-only affordance: the tags appear
    // on focus and no assistive technology is told they exist.
    const meta = TILE_TEMPLATE.match(/<span[^>]*class="gv-meta"[\s\S]{0,200}?>/)?.[0] ?? ''
    expect(meta).not.toBe('')
    expect(meta).not.toMatch(/aria-hidden/)
    expect(TILE_TEMPLATE).not.toMatch(/aria-hidden="true"[^>]*class="gv-meta"|class="gv-meta"[^>]*aria-hidden/)
  })

  it('the hidden state does not remove the strip from the tree', () => {
    // `display: none` / `visibility: hidden` on the rest state would make the
    // reveal unreachable for a screen reader and untabbable for a keyboard — the
    // precise shape of the defect this row exists to keep fixed.
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    expect(declaration(rule, 'display')).toBeNull()
    expect(declaration(rule, 'visibility')).toBeNull()
  })

  it('the reveal animates, and the animation is inside a reduced-motion gate', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    const transition = declaration(rule, 'transition') ?? ''
    expect(transition).toMatch(/opacity/)
    expect(transition).toMatch(/var\(--ease-out,/)
    expect(gateBlocks(TILE)).toContain('.gv-meta')
  })

  /* --------------------------------------------------------------------
   * STALE-PIN REWRITE, 2026-10-14, the owner's «слишком резко».
   *
   * This row used to assert `var(--transition,` — which is `--transition: 0.2s ease`
   * (`mediavault/style.css:55`), i.e. the 200ms the owner rejected. A token whose
   * value RESOLVES cannot be lengthened by changing the declaration's fallback: the
   * fallback is dead code the moment the token exists, so `var(--transition, 0.36s
   * ease)` would still compute to 200ms and the row would read as a change while
   * changing nothing. The assertion is therefore INVERTED from "names the token" to
   * "states the duration", which is the stronger claim: it pins the number a reader
   * would measure, and it fails if the reveal is ever snapped back to the token.
   *
   * The EASING stays a token (`--ease-out`, `GalleryView.vue:284`) — that is a
   * design-system value and this build's contract is `var(--token, <literal>)`.
   * Only the DURATION is local, and it is local because the reveal is not a control
   * feedback: it is a large surface appearing under a pointer.
   */
  it('the reveal is SLOWER than the control token — 360ms, not `--transition`’s 200ms', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    const transition = declaration(rule, 'transition') ?? ''
    // Both properties, one number, stated rather than inherited.
    for (const property of ['opacity', 'transform']) {
      expect(transition, `${property} must carry an explicit duration`).toMatch(
        new RegExp(`${property}\\s+([\\d.]+)m?s`),
      )
    }
    const durations = [...transition.matchAll(/(?:opacity|transform)\s+([\d.]+)m?s/g)].map((m) =>
      Number.parseFloat(m[1] as string),
    )
    expect(durations).toEqual([360, 360])
    // …and it must NOT have fallen back to the token, or the number above is a
    // fallback that no browser will ever resolve.
    expect(transition).not.toMatch(/var\(--transition/)
    // The build's own token is 0.2s, so 360ms is 1.8× the rejected value: long
    // enough that the strip arrives rather than snaps, short enough that leaving a
    // tile does not feel stuck (the SAME transition runs in reverse on pointer-out).
    expect(360 / 200).toBeGreaterThan(1.5)
  })

  it('the reveal TRAVELS less than it used to — 3px, not 6px', () => {
    const rest = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    expect(declaration(rest, 'transform')).toBe('translateY(3px)')
    // The trigger still lands it exactly on its resting place — no residual offset,
    // which would leave the scrim a pixel off the tile's bottom edge.
    const shown = cssBlock(
      TILE_CSS,
      ".gv-tile[data-card-style='simple']:hover .gv-meta,\n.gv-tile[data-card-style='simple']:focus-within .gv-meta",
    )
    expect(declaration(shown, 'transform')).toBe('translateY(0)')
    // Half the old travel over 1.8× the time: peak velocity drops from 30px per
    // 100ms to 8.3, a 3.6× softening from the two numbers alone.
    expect(3 / 360).toBeLessThan(6 / 200)
  })
})

/* ── 3 · `below` IS PACKED, NOT OVERLAPPED ──────────────────────────── */

describe('card style · below mode feeds its height into the packer', () => {
  it('extraHeightAt is total — bad input reserves nothing', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0]) {
      expect(extraHeightAt([bad], 0), `${bad} must reserve nothing`).toBe(0)
    }
    expect(extraHeightAt(undefined, 0)).toBe(0)
    expect(extraHeightAt([], 0)).toBe(0)
    expect(extraHeightAt([10], 5)).toBe(0)
    expect(extraHeightAt([10], 0)).toBe(10)
  })

  it('the NEXT tile in a column starts one gutter below the caption, not the image', () => {
    const layout = computeMasonry(SQUARES, { ...FOUR_COLUMNS, extraHeights: SQUARES.map(() => CAPTION) })
    for (const column of [0, 1, 2, 3]) {
      const [, second] = columnOf(layout, column)
      const first = layout.placements[0]!
      const below = layout.placements[second]!
      expect(below.y).toBe(first.y + first.height + CAPTION + WALL_GAP)
    }
  })

  it('the wall is tall enough to hold EVERY caption it reserved', () => {
    // Two rows deep, so the wall grows by two captions and not one: each tile in
    // the column carries its own, and the second one's caption is the lowest pixel
    // in the column. Asserting `+1 × CAPTION` here would pin a wall that clips its
    // own last row by 28px.
    const captioned = computeMasonry(SQUARES, {
      ...FOUR_COLUMNS,
      extraHeights: SQUARES.map(() => CAPTION),
    })
    const plain = computeMasonry(SQUARES, FOUR_COLUMNS)
    expect(captioned.containerHeight).toBe(plain.containerHeight + 2 * CAPTION)
  })

  it('NOTHING OVERLAPS — the invariant the whole mechanism exists for', () => {
    const captioned = computeMasonry(SQUARES, {
      ...FOUR_COLUMNS,
      extraHeights: SQUARES.map(() => CAPTION),
    })
    for (let column = 0; column < 4; column += 1) {
      const rows = captioned.placements
        .filter((p) => p.column === column)
        .sort((a, b) => a.y - b.y)
      for (let i = 1; i < rows.length; i += 1) {
        const above = rows[i - 1]!
        const thisRow = rows[i]!
        const aboveBottom = above.y + above.height + CAPTION
        expect(thisRow.y, `column ${column} row ${i}`).toBeGreaterThanOrEqual(aboveBottom)
        expect(thisRow.y, `column ${column} row ${i}`).toBeGreaterThan(aboveBottom - WALL_GAP)
      }
      const lowest = rows[rows.length - 1]!
      expect(lowest.y + lowest.height + CAPTION).toBeLessThanOrEqual(captioned.containerHeight)
    }
  })

  it('OMITTING the field changes nothing — every pinned placement is unchanged', () => {
    // The field is additive. If this row goes red, a regression has leaked into
    // `card` / `simple` — the two modes that 96% of the corpus actually renders.
    expect(computeMasonry(SQUARES, { ...FOUR_COLUMNS, extraHeights: [] })).toEqual(
      computeMasonry(SQUARES, FOUR_COLUMNS),
    )
    expect(computeMasonry(SQUARES, { ...FOUR_COLUMNS, extraHeights: undefined })).toEqual(
      computeMasonry(SQUARES, FOUR_COLUMNS),
    )
  })

  it('a tile with NO caption reserves nothing, so the wall carries no dead band', () => {
    // `below` + a tile whose tags are all `META_TAGS` is most of the live corpus.
    const mixed = computeMasonry(SQUARES, { ...FOUR_COLUMNS, extraHeights: [0, CAPTION, 0, 0, 0, CAPTION, 0, 0] })
    const plain = computeMasonry(SQUARES, FOUR_COLUMNS)
    // The second row of column 0 is item 4, which has no caption: unchanged.
    expect(mixed.placements[4]!.y).toBe(plain.placements[4]!.y)
    // …and item 1's caption did move item 5 in column 1.
    expect(mixed.placements[5]!.y).toBe(plain.placements[5]!.y + CAPTION)
  })

  it('FIXED mode reserves it too — a caption the packer ignored would overlap there as well', () => {
    const base = { ratios: SQUARES, containerWidth: 1200, gridMode: 'fixed' as const, targetWidth: 220, fit: 'cover' as const }
    const plain = computeGridGeometry(base)
    const captioned = computeGridGeometry({ ...base, extraHeights: SQUARES.map(() => CAPTION) })
    // Row 1 starts one caption lower, and no row of the fixed grid overlaps either.
    expect(captioned.placements[4]!.y).toBe(plain.placements[4]!.y + CAPTION)
    expect(captioned.placements[4]!.y).toBeGreaterThanOrEqual(
      captioned.placements[0]!.y + captioned.placements[0]!.height + CAPTION,
    )
    // Eight items over four columns = two rows, so the wall grows by two captions.
    expect(captioned.containerHeight).toBe(plain.containerHeight + 2 * CAPTION)
  })

  it('the grid DERIVES the reservation from the mode and hands it to the packer', () => {
    // STALE-PIN REWRITE, 2026-10-14: the RHS of `cardStyle.value === 'below'` is
    // no longer a ternary over `galleryCaptionHeight(galleryCaptionLinesFor(…))`.
    // It is an early return, and the branch that used to be the truth is now the
    // FALLBACK behind a measured strip height. The premise — only `below` reserves
    // anything, and the reservation reaches the packer — is unchanged.
    expect(GRID_CSS).toMatch(/if \(cardStyle\.value !== 'below'\) return NO_CAPTION/)
    expect(GRID_CSS).toMatch(/extraHeights/)
    expect(GRID_TEMPLATE).toMatch(/useGridLayout\(\{[\s\S]*?extraHeights,/)
  })

  it('the TILE box includes the caption, from the same resolver the packer used', () => {
    // STALE-PIN REWRITE, 2026-10-14. This row pinned `GALLERY_BELOW_CAPTION_HEIGHT`
    // in the tile, and the tile no longer names it: `captionHeight` now calls
    // `galleryCaptionHeightFor`, which returns the tile's MEASURED strip height
    // when one exists and that constant only as the pre-measure estimate. The
    // invariant the row protects — one answer, two consumers — is unchanged and
    // stronger, so the pin moves to the resolver both halves share.
    expect(TILE_TEMPLATE).toMatch(/galleryCaptionHeightFor\(props\.stripHeight, captionLines\.value\)/)
    expect(TILE_TEMPLATE).toMatch(/height: `\$\{props\.placement\.height \+ captionHeight\.value\}px`/)
    // …and the grid builds `extraHeights` from the same resolver.
    expect(GRID_CSS).toMatch(/captionHeightForPath\(measured, item\.path, galleryCaptionLinesFor\(store\.density, item\)\)/)
  })

  it('the caption is positioned at the image bottom, inline, from the Placement', () => {
    expect(TILE_TEMPLATE).toMatch(/top: `\$\{props\.placement\.height\}px`/)
    expect(TILE_TEMPLATE).toMatch(/height: `\$\{captionHeight\.value\}px`/)
  })

  it('a mode flip repacks the wall — the reservation is watched, not just passed', () => {
    const layout = readFileSync(
      join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'core', 'layout', 'use-grid-layout.ts'),
      'utf8',
    )
    expect(stripComments(layout)).toMatch(/extraHeights:\s*options\.extraHeights\?\.value/)
    expect(stripComments(layout)).toMatch(/\(\) => options\.extraHeights\?\.value/)
  })
})

/* ── THE META-TAG GATE THE TILE STILL DEPENDS ON ────────────────────── */

describe('card style · no tile grows a bare `photo` pill', () => {
  it('the chip list still goes through the repo predicate, not a local filter', () => {
    // STALE-PIN REWRITE, 2026-10-14. This row used to assert
    // `.filter(isRenderableTag)` in the TILE. The META-tag gate has not gone
    // anywhere — it moved into `pickPriorityTags`
    // (`use-gallery-priority-tags.ts`), which applies the same predicate — and the
    // tile now delegates to it instead of keeping a second copy of the rule plus
    // a five-chip cap on top. Asserting the copy would pin the duplication.
    expect(TILE_TEMPLATE).toMatch(/pickPriorityTags\(props\.item, props\.categories\)/)
    expect(TILE_TEMPLATE).not.toMatch(/\.filter\(isRenderableTag\)/)
    // …and the predicate is genuinely still applied, in the one place that owns it.
    expect(readUi('use-gallery-priority-tags.ts')).toMatch(/!isRenderableTag\(tag\)/)
  })

  it('~96% of the corpus has no renderable tag, so "no chips" is not a failure', () => {
    // `src/app/config.py:43` `META_TAGS`, gated in
    // `use-gallery-sidebar-groups.ts`. A guard that asserted "every tile has chips"
    // would be asserting the corpus is different from what it is.
    const groups = readUi('use-gallery-sidebar-groups.ts')
    expect(groups).toContain("new Set(['sound', 'animated', 'photo', 'video', 'gif'])")
    const photoOnly = 'photo'.split(',').filter((t) => t.trim() !== '')
    for (const tag of photoOnly) {
      expect(groups.includes(`'${tag}'`)).toBe(true)
    }
  })
})

/* ── THE BANS THAT SURVIVE THIS WORK ────────────────────────────────── */

describe('card style · the project bans are still bans', () => {
  it('neither tile nor grid reads the banned viewport width', () => {
    expect(TILE_CSS).not.toMatch(/innerWidth/)
    expect(GRID_CSS).not.toMatch(/innerWidth/)
  })

  it('no backdrop blur on a tile surface, in any mode', () => {
    expect(TILE_CSS).not.toMatch(/backdrop-filter|backdrop-blur/)
  })

  it('no `prefers-color-scheme` and no infinite radius', () => {
    expect(TILE_CSS).not.toMatch(/prefers-color-scheme/)
    expect(TILE_CSS).not.toMatch(/9999px/)
  })

  it('no `max-width` cap on the wall or the tile box', () => {
    // `min(1060px, …)` is what killed gen4 and what gen1 fought.
    expect(GRID_CSS).not.toMatch(/max-width/)
    const tile = cssBlock(TILE_CSS, '.gv-tile')
    expect(declaration(tile, 'max-width')).toBeNull()
  })
})

/* ── THE FALLBACKS THE TILE DEPENDS ON ─────────────────────────────── */

describe('card style · the gallery’s own geometry inputs are untouched', () => {
  it('the placement is still published as --gv-x / --gv-y, not an inline transform', () => {
    expect(TILE_TEMPLATE).toMatch(/'--gv-x': `\$\{props\.placement\.x\}px`/)
    expect(TILE_TEMPLATE).toMatch(/'--gv-y': `\$\{props\.placement\.y\}px`/)
    expect(TILE_TEMPLATE).not.toMatch(/transform:\s*`translate3d/)
  })

  it('the masonry gap the captions are separated by is still the packer’s own', () => {
    expect(WALL_GAP).toBe(8)
    expect(FIXED_GAP).toBe(12)
  })

  it('the wall still hands the packer its container height inline', () => {
    expect(GRID_TEMPLATE).toMatch(/height: `\$\{wallHeight\.value\}px`/)
  })
})

/** Every `@media (prefers-reduced-motion: reduce)` body in a file, joined. */
function gateBlocks(source: string): string {
  const clean = stripComments(source)
  const out: string[] = []
  let at = clean.indexOf('@media (prefers-reduced-motion: reduce)')
  while (at !== -1) {
    const open = clean.indexOf('{', at)
    let depth = 0
    for (let i = open; i < clean.length; i += 1) {
      if (clean[i] === '{') depth += 1
      else if (clean[i] === '}' && --depth === 0) {
        out.push(clean.slice(open + 1, i))
        break
      }
    }
    at = clean.indexOf('@media (prefers-reduced-motion: reduce)', at + 1)
  }
  return out.join('\n')
}
