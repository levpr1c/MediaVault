import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it, afterEach } from 'vitest'

import { mount, type VueWrapper } from '@vue/test-utils'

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
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — the three card styles are DISTINGUISHABLE on a tile, the
 * `simple` reveal is reachable from a keyboard, and `below` is
 * packed rather than overlapped.
 *
 * ── GATE TIERS USED HERE (see README-gates.md) ─────────────────
 *  · MOUNTED: the mode attribute, the caption's presence and box, the
 *    chip buttons, focusability, the accessibility tree. These fail
 *    when the reader stops reading.
 *  · `contract snapshot:` the painter — which selector each mode
 *    branches on and the declarations it paints. There is no computed
 *    style under this vitest config, so the sheet is the artefact.
 *  · PURE FUNCTION: §3 calls the packer/match controller directly.
 *
 * ── THE THREE ORIGINAL DEFECTS ─────────────────────────────────
 *   1. NOT DISTINGUISHABLE — a resolved mode that paints one thing is
 *      the same user-visible outcome as no reader at all.
 *   2. HOVER-ONLY — `:focus-within` never matched because the revealed
 *      chips were non-focusable spans. happy-dom has no pseudo-class
 *      engine, so the MECHANISM is asserted: real buttons, focusable,
 *      inside the tile, and the selector list that ties the reveal to
 *      them.
 *   3. `below` OVERLAPS — a caption hanging below the packer's box is
 *      invisible to it, so the occupied height has to reach the packer.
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

const CAPTION = GALLERY_BELOW_CAPTION_HEIGHT

/** Four equal-ratio items in a known four-column container. */
const FOUR_COLUMNS = { containerWidth: 904, targetWidth: 220, gap: WALL_GAP } as const
const SQUARES: readonly number[] = [1, 1, 1, 1, 1, 1, 1, 1]

/** The measured tile: 277px wide, a 199px image, a 28px caption row (below). */
const IMAGE_HEIGHT = 199
const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 277, height: IMAGE_HEIGHT, column: 0 }

const ROW: GalleryFile = {
  path: 'gallery/row-0.jpg',
  name: 'row-0.jpg',
  tags: '1girls,ass,blush,breasts,closed_eyes',
  type: 'image',
  width: 1000,
  height: 1500,
  mtime: 1_700_000_000,
  source_site: null,
  fetched: true,
}

/** `photo` is a META tag in the live corpus — the tile must never render it. */
const META_ROW: GalleryFile = { ...ROW, tags: 'photo' }

function mountTile(cardStyle: (typeof GALLERY_STYLE_MODES)[number], item: GalleryFile = ROW): VueWrapper {
  const wrapper = mount(GalleryTile, {
    attachTo: document.body,
    props: {
      item,
      placement: PLACEMENT,
      fit: 'cover',
      priority: false,
      categories: {},
      cardStyle,
    },
  })
  mounted.push(wrapper)
  return wrapper
}

const mounted: VueWrapper[] = []

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

/** Every row in the same column, in DOM order — the only pairs that can collide. */
function columnOf(layout: MasonryLayout, column: number): number[] {
  return layout.placements.filter((p) => p.column === column).map((p) => p.index)
}

/* ── 1 · THREE DISTINGUISHABLE MODES ────────────────────────────────── */

describe('card style · three modes, three paint states', () => {
  it('the tile carries the resolved mode as an attribute, and every mode renders its caption', () => {
    for (const mode of GALLERY_STYLE_MODES) {
      const wrapper = mountTile(mode)
      // The reader resolves to a mode: if the binding is removed, this is `undefined`
      // and the whole feature is back to "a settings value with no consumer".
      expect(wrapper.get('.gv-tile').attributes('data-card-style'), mode).toBe(mode)
      // …and the caption strip is rendered in ALL three modes. `simple` hides it by
      // opacity, not by `v-if`; `below` moves it. Neither may remove it.
      expect(wrapper.find('.gv-meta').exists(), mode).toBe(true)
      expect(wrapper.findAll('.gv-chip').length, mode).toBeGreaterThan(0)
      wrapper.unmount()
    }
  })

  it('the caption box grows by the reserved row only in `below`', () => {
    const card = mountTile('card').get('.gv-tile').attributes('style') ?? ''
    const below = mountTile('below').get('.gv-tile').attributes('style') ?? ''
    // The packer's box is the media box in the two overlay modes…
    expect(card).toContain(`height: ${IMAGE_HEIGHT}px`)
    // …and media + caption in `below`, so the next tile is placed below the caption.
    expect(below).toContain(`height: ${IMAGE_HEIGHT + CAPTION}px`)
    expect(below).toContain(`--gv-y: 0px`)
  })

  it('contract snapshot: each of the three modes has its OWN selector', () => {
    for (const mode of GALLERY_STYLE_MODES) {
      expect(TILE_CSS, `no rule branches on [data-card-style='${mode}']`).toContain(
        `.gv-tile[data-card-style='${mode}']`,
      )
    }
  })

  it('contract snapshot: CARD is a permanent strip — opaque, at rest, no interaction required', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='card'] .gv-meta")
    expect(declaration(rule, 'opacity')).toBe('1')
    expect(declaration(rule, 'transform')).toBe('none')
    expect(rule).not.toBe('')
    expect(TILE_CSS).not.toMatch(/\[data-card-style='card'\][^{]*:(hover|focus)/)
  })

  it('contract snapshot: SIMPLE hides the strip at rest and shows it on interaction', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    expect(declaration(rule, 'opacity')).toBe('0')
  })

  it('the caption is anchored at the image bottom in `below`, and only there', () => {
    const meta = mountTile('below').get('.gv-meta').attributes('style') ?? ''
    expect(meta).toContain(`top: ${IMAGE_HEIGHT}px`)
    expect(meta).toContain(`height: ${CAPTION}px`)
    // The overlay modes publish no `top` — the base rule owns their position.
    expect(mountTile('card').get('.gv-meta').attributes('style') ?? '').not.toContain('top:')
    // contract snapshot: `inset: auto 0 auto 0` clears the base `bottom: 0`, which
    // would else pin the caption to the tile's bottom edge — i.e. overlay it.
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta")
    expect(declaration(rule, 'inset')).toBe('auto 0 auto 0')
    expect(declaration(rule, 'background')).not.toContain('gradient')
  })

  it('contract snapshot: BELOW does not win the overlap with a z-index', () => {
    expect(cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta")).not.toMatch(/z-index/)
  })

  it('BELOW renders its chips, and no clamp can crop one', () => {
    // v2 of this guard was a `-webkit-line-clamp` scoped by `[data-chip-lines]` — INERT,
    // because `display` on `.gv-chips` is `flow-root`, so `overflow: hidden` did the
    // cropping (66/90 tiles at `s`). The owner's rule is "content must NOT be dropped".
    // The strip carries at most one chip per family slot (4), so the assertion is that
    // every chip the picker chose reaches the DOM — not that the CSV has N segments.
    const wrapper = mountTile('below')
    const chips = wrapper.findAll('.gv-chip')
    expect(chips.length).toBeGreaterThan(0)
    for (const chip of chips) {
      expect(ROW.tags.split(',').map((t) => t.trim())).toContain(chip.attributes('data-tag'))
    }
    // contract snapshot: a clamp re-introduced under any spelling would read like a
    // guarantee and crop the fourth tag again.
    const strip = cssBlock(TILE_CSS, '.gv-chips')
    expect(declaration(strip, '-webkit-line-clamp')).toBeNull()
    expect(declaration(strip, '-webkit-box-orient')).toBeNull()
    expect(declaration(strip, 'display')).toBe('block')
    expect(declaration(strip, 'height')).toBeNull()
    expect(declaration(strip, 'max-height')).toBeNull()
    expect(TILE_CSS).not.toMatch(/-webkit-line-clamp/)
    expect(TILE_CSS).not.toMatch(/\[data-chip-lines='\d'\]\s*\.gv-chips/)
    expect(TILE_CSS).not.toMatch(/flex-wrap:\s*nowrap/)
  })
})

/* ── 2 · THE REVEAL IS KEYBOARD-REACHABLE ───────────────────────────── */

describe('card style · simple mode is reachable without a mouse', () => {
  const SIMPLE_REVEAL =
    ".gv-tile[data-card-style='simple']:hover .gv-meta,\n.gv-tile[data-card-style='simple']:focus-within .gv-meta"

  it('contract snapshot: the reveal rule lists BOTH :hover and :focus-within', () => {
    // `:focus-within` and not `:focus-visible` (2026-11-09): `.gv-tile` is a
    // `<div role="listitem">` now, and a div can never match `:focus-visible`. The
    // container-level question is "is a keyboard user standing on ANY control of
    // this tile?" — which the next row proves is a real question.
    expect(TILE_CSS).toContain(SIMPLE_REVEAL)
    expect(cssBlock(TILE_CSS, SIMPLE_REVEAL).trim()).toBe('opacity: 1;\n  transform: translateY(0);')
  })

  it('contract snapshot: the reveal is NOT hover-only, in any spelling', () => {
    const revealRules = [...TILE_CSS.matchAll(/(\.gv-tile\[data-card-style='simple'\][^{]*\.[a-z-]+)\s*\{/g)].map(
      (m) => m[1] as string,
    )
    const interactive = revealRules.filter((s) => s.includes('.gv-meta'))
    expect(interactive.length).toBeGreaterThan(0)
    for (const selector of interactive) {
      if (selector.includes(':hover'))
        expect(selector, `hover-only reveal: ${selector}`).toMatch(/:focus-within/)
    }
  })

  it('every control in the tile is a real, focusable <button>, and none nests', () => {
    const wrapper = mountTile('simple')
    // The tile itself must NOT be a button: that is what made the chips invalid HTML.
    expect(wrapper.get('.gv-tile').element.tagName).toBe('DIV')
    expect(wrapper.get('.gv-tile').attributes('role')).toBe('listitem')

    expect(wrapper.get('.gv-tile__hit').element.tagName).toBe('BUTTON')
    expect(wrapper.get('.gv-tile__hit').attributes('type')).toBe('button')
    const chips = wrapper.findAll('.gv-chip')
    expect(chips.length).toBeGreaterThan(0)
    for (const chip of chips) {
      expect(chip.element.tagName, chip.text()).toBe('BUTTON')
      expect(chip.attributes('type'), chip.text()).toBe('button')
    }

    // No `<button>` wraps another `<button>`, which is the invariant both of those
    // rows exist to protect — read off the real rendered tree, not the template text.
    for (const button of wrapper.element.querySelectorAll('button')) {
      expect(button.querySelector('button'), 'a nested <button> is back').toBeNull()
    }

    // And the chips are a real focus stop, so `:focus-within` has something to match.
    const chip = chips[0]!.element as HTMLElement
    chip.focus()
    expect(document.activeElement).toBe(chip)
    expect(wrapper.get('.gv-tile').element.contains(chip)).toBe(true)
  })

  it('the revealed strip is in the accessibility tree, not just on screen', () => {
    const meta = mountTile('simple').get('.gv-meta')
    expect(meta.attributes('aria-hidden')).toBeUndefined()
    // The chips are content too — a filterable vocabulary tag, announced as a toggle.
    const chip = mountTile('simple').get('.gv-chip')
    expect(chip.attributes('aria-pressed')).toBe('false')
    expect(chip.attributes('aria-label')).toBeTruthy()
  })

  it('contract snapshot: the hidden state does not remove the strip from the tree', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    expect(declaration(rule, 'display')).toBeNull()
    expect(declaration(rule, 'visibility')).toBeNull()
  })

  it('contract snapshot: the reveal animates inside a reduced-motion gate', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    const transition = declaration(rule, 'transition') ?? ''
    expect(transition).toMatch(/opacity/)
    expect(transition).toMatch(/var\(--ease-out,/)
    expect(gateBlocks(TILE)).toContain('.gv-meta')
  })

  it('contract snapshot: the reveal is 360ms with 3px of travel, not `--transition`’s 200ms/6px', () => {
    // The owner's «слишком резко». The duration is stated locally because a `var()`
    // fallback cannot lengthen a token that resolves; the easing stays a token.
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta")
    const transition = declaration(rule, 'transition') ?? ''
    const durations = [...transition.matchAll(/(?:opacity|transform)\s+([\d.]+)m?s/g)].map((m) =>
      Number.parseFloat(m[1] as string),
    )
    expect(durations).toEqual([360, 360])
    expect(transition).not.toMatch(/var\(--transition/)
    expect(declaration(rule, 'transform')).toBe('translateY(3px)')
    const shown = cssBlock(TILE_CSS, SIMPLE_REVEAL)
    expect(declaration(shown, 'transform')).toBe('translateY(0)')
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

  it('contract snapshot: the grid watches the reservation so a mode flip repacks', () => {
    // The wiring itself (`captionHeightForPath` → `extraHeights` → the packer) is
    // exercised directly in `GalleryUiCaptionMeasure`; what cannot be mounted cheaply
    // is the WATCH, which is why the two reads below stay as a sheet-level pin.
    const layout = stripComments(
      readUiFile('../mediavault/views/gallery/core/layout/use-grid-layout.ts'),
    )
    expect(layout).toMatch(/extraHeights:\s*options\.extraHeights\?\.value/)
    expect(layout).toMatch(/\(\) => options\.extraHeights\?\.value/)
  })
})

/* ── THE META-TAG GATE THE TILE STILL DEPENDS ON ────────────────────── */

describe('card style · no tile grows a bare `photo` pill', () => {
  it('a meta tag never becomes a chip', () => {
    // 2728 of 2832 live rows carry no real tag: rendering raw `files.tags` shows a
    // useless `photo` pill on ~96% of cards. The predicate lives in
    // `pickPriorityTags`; this row proves it is applied to the rendered DOM.
    const wrapper = mountTile('card', META_ROW)
    expect(wrapper.findAll('.gv-chip')).toHaveLength(0)
    // …and a real tag beside a meta tag survives.
    const mixed = mountTile('card', { ...ROW, tags: 'photo,alpha' })
    const labels = mixed.findAll('.gv-chip').map((chip) => chip.text())
    expect(labels).toContain('alpha')
    expect(labels).not.toContain('photo')
  })
})

/* ── THE FALLBACKS THE TILE DEPENDS ON ─────────────────────────────── */

describe('card style · the gallery’s own geometry inputs are untouched', () => {
  it('the placement is published as --gv-x / --gv-y, not an inline transform', () => {
    const style = mountTile('card', ROW).get('.gv-tile').attributes('style') ?? ''
    expect(style).toContain('--gv-x: 0px')
    expect(style).toContain('--gv-y: 0px')
    expect(style).not.toContain('translate3d')
  })

  it('the masonry gap the captions are separated by is still the packer’s own', () => {
    expect(WALL_GAP).toBe(8)
    expect(FIXED_GAP).toBe(12)
  })
})

/** Read a sibling source file. Kept local so `readUi` stays `ui/`-only. */
function readUiFile(relative: string): string {
  return readFileSync(join(import.meta.dirname, relative), 'utf8')
}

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
