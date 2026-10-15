/**
 * PORTED 2026-10-11 from `gallery-mockup/src/core/layout/masonry.spec.ts`.
 * Only the import paths and the fixture corpus changed; every assertion below is
 * the mockup's, because `core/layout/masonry.ts` is a BYTE-IDENTICAL port (diff 0).
 *
 * ── THE FIXTURE ──────────────────────────────────────────────────────────────
 * `containerWidth = 904`, `targetWidth = 220`, `gap = 8` ⇒ 4 columns of exactly
 * 220px: `(904 + 8) / (220 + 8)` is exactly `4`, and `4·220 + 3·8 = 904`. Every
 * expected number below is therefore an exact literal in IEEE-754 rather than a
 * `toBeCloseTo`, and `220` is a real density target rather than an arbitrary
 * one.
 *
 * ── WHAT THIS FILE IS ABOUT ──────────────────────────────────────────────────
 * Legacy splits a page into columns before any height is known
 * (`_colArrays[i % _cols]`, `gallery.js:344-352`), so columns end at DIFFERENT
 * heights and that is the layout, not a defect. Everything below pins THAT:
 * the round-robin cycle, the boundary widths where `round` and `floor` disagree,
 * the ragged column bottoms, the unchanged `colWidth / getThumbRatio` height,
 * the non-overlap invariant, and `columnCount`'s totality.
 */

import { describe, expect, it } from 'vitest'

import { getThumbRatio } from '../mediavault/views/gallery/core/preview/thumb-ratio'
import { WALL_GAP, columnCount, computeMasonry } from '../mediavault/views/gallery/core/layout/masonry'

/** The 4-column geometry above, as a ready-made options object. */
const FOUR_COLUMNS = { containerWidth: 904, targetWidth: 220, gap: WALL_GAP } as const

/** Density M's shipped target, so the specs read as production geometry. */
const TARGET = 220

/** Per-column bottom edge (the lowest tile's `y + height`) for a packed layout. */
function columnBottoms(placements: readonly { column: number; y: number; height: number }[], columns: number): number[] {
  const bottoms = new Array<number>(columns).fill(0)
  for (const placement of placements) {
    const bottom = placement.y + placement.height
    const current = bottoms[placement.column] ?? 0
    bottoms[placement.column] = Math.max(current, bottom)
  }
  return bottoms
}

describe('columnCount', () => {
  it('uses legacy\'s 8px wall gutter', () => {
    expect(WALL_GAP).toBe(8)
  })

  it('fits 4 columns from the half-stride up to the next half-stride', () => {
    // (904 + 8) / (220 + 8) = 4 exactly ⇒ 4 columns of exactly 220px.
    expect(columnCount(904, TARGET, WALL_GAP)).toBe(4)
    // 4 columns span the quotient band [3.5, 4.5); 1017 is the last width in
    // it, and 1018 lands exactly on 4.5 and becomes 5.
    expect(columnCount(1017, TARGET, WALL_GAP)).toBe(4)
    expect(columnCount(1018, TARGET, WALL_GAP)).toBe(5)
    // 903 + 8 = 911, 911 / 228 = 3.995… → 4, because `round` accepts a stride
    // that is 99.5% paid for. `floor` would answer 3 here.
    expect(columnCount(903, TARGET, WALL_GAP)).toBe(4)
    // Below 3.5 strides the answer is 3.
    expect(columnCount(789, TARGET, WALL_GAP)).toBe(3)
  })

  it('is `round`, not `floor` — pinned at every width where they disagree', () => {
    // Each row is a width that lands at or past the half-stride, where `floor`
    // drops a column that `round` keeps. Two of the four sit EXACTLY on `.5`,
    // so this also pins the tie direction (JS `Math.round` is half-up).
    const disagreements: ReadonlyArray<readonly [number, number, number]> = [
      // containerWidth, round says, floor says
      [334, 2, 1], // (334 + 8) / 228 = 1.5 exactly
      [400, 2, 1], // 408 / 228 = 1.789…
      [790, 4, 3], // (790 + 8) / 228 = 3.5 exactly
      [1020, 5, 4], // 1028 / 228 = 4.508…
    ]
    for (const [containerWidth, rounded, floored] of disagreements) {
      const stride = (containerWidth + WALL_GAP) / (TARGET + WALL_GAP)
      // Control: the fixture really is a disagreement, or the row proves nothing.
      expect(Math.floor(stride)).toBe(floored)
      expect(Math.round(stride)).toBe(rounded)
      expect(Math.abs(stride % 1)).toBeGreaterThanOrEqual(0.5)
      expect(columnCount(containerWidth, TARGET, WALL_GAP)).toBe(rounded)
    }
  })

  it('produces columns NARROWER than the target where `round` rounds up', () => {
    // The documented consequence of the half-up tie, pinned so it cannot be
    // "fixed" by quietly reverting to `floor`. 334px cannot pay for two 220px
    // columns, and `round` gives it two anyway.
    expect(columnCount(334, TARGET, WALL_GAP)).toBe(2)
    const layout = computeMasonry([1], { containerWidth: 334, targetWidth: TARGET, gap: WALL_GAP })
    expect(layout.colWidth).toBe(163)
    expect(layout.colWidth).toBeLessThan(TARGET)
    // The wall still exactly fills the container, so nothing overflows.
    expect(layout.colWidth * layout.columns + WALL_GAP * (layout.columns - 1)).toBe(334)
  })

  it('never returns less than 1 for a container narrower than one stride', () => {
    expect(columnCount(100, TARGET, WALL_GAP)).toBe(1)
    expect(columnCount(0, TARGET, WALL_GAP)).toBe(1)
  })

  it('is total — every container width yields a finite integer of at least 1', () => {
    // The defect pinned here: `stride` was guarded but `containerWidth` was not,
    // so `columnCount(NaN, 260)` returned `NaN` and `columnCount(Infinity, 260)`
    // returned `Infinity`. That is strictly worse than a dropped CSS
    // declaration, because `computeMasonry` does `new Array<number>(columns)`,
    // which throws `RangeError: Invalid array length`. Legacy's own
    // `calcColumnCount` has NEITHER guard — do not port that backwards.
    //
    // `NaN > 0` is false, so the non-finite case shares ONE branch with the
    // narrower-than-one-column case above: both collapse to 1 — which is also
    // what a not-yet-measured container already gets (`GalleryEmptyState`
    // initialises its width to `0`).
    for (const containerWidth of [Number.NaN, Infinity, -Infinity, -50, -1, 0, 0.5, 100, 904]) {
      const columns = columnCount(containerWidth, TARGET, WALL_GAP)
      expect(Number.isInteger(columns)).toBe(true)
      expect(columns).toBeGreaterThanOrEqual(1)
    }
    // The collapse named per input, so a failure says which one moved.
    expect(columnCount(Number.NaN, TARGET, WALL_GAP)).toBe(1)
    expect(columnCount(Infinity, TARGET, WALL_GAP)).toBe(1)
    expect(columnCount(-Infinity, TARGET, WALL_GAP)).toBe(1)
    expect(columnCount(-50, TARGET, WALL_GAP)).toBe(1)
    expect(columnCount(0, TARGET, WALL_GAP)).toBe(1)
    // And the stride half of the same two-part guard: a target that cannot pay
    // for a column at all (zero, negative, `NaN`, `±Infinity`) collapses to 1.
    // `targetWidth: 0` is deliberately NOT here — with `gap = 8` its stride is a
    // perfectly usable 8, so it legitimately yields many narrow columns.
    expect(columnCount(904, -WALL_GAP, WALL_GAP)).toBe(1)
    expect(columnCount(904, -20, WALL_GAP)).toBe(1)
    expect(columnCount(904, Number.NaN, WALL_GAP)).toBe(1)
    expect(columnCount(904, Number.POSITIVE_INFINITY, WALL_GAP)).toBe(1)
  })

  it('returns 1 when the container is exactly one target wide', () => {
    expect(columnCount(220, TARGET, WALL_GAP)).toBe(1)
  })
})

describe('computeMasonry — round-robin placement', () => {
  it('lands item i in column i % columns', () => {
    // 11 items over 4 columns, unequal heights, so nothing about this could be
    // satisfied by accident: the sequence IS the algorithm.
    const ratios = [1, 16 / 9, 9 / 16, 9 / 21, 1, 4 / 5, 1, 16 / 9, 1, 1, 9 / 21]
    const layout = computeMasonry(ratios, FOUR_COLUMNS)
    expect(layout.columns).toBe(4)
    expect(layout.placements.map((placement) => placement.column)).toEqual([
      0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2,
    ])
    for (const [index, placement] of layout.placements.entries()) {
      expect(placement.column).toBe(index % 4)
      expect(placement.index).toBe(index)
    }
  })

  it('cycles an all-equal fixture 0,1,2,3,0,1,2,3 — the same order `floor`+shortest produced', () => {
    // With equal heights the round-robin cycle and a shortest-column packer
    // agree, so this row alone proves nothing. It is here as the CONTROL for
    // the two specs below: if one of them ever started passing vacuously, the
    // discriminator would have stopped discriminating.
    const layout = computeMasonry([1, 1, 1, 1, 1, 1, 1, 1], FOUR_COLUMNS)
    expect(layout.placements.map((placement) => placement.column)).toEqual([0, 1, 2, 3, 0, 1, 2, 3])
  })

  it('sends item 4 to column 0 even though column 2 is the SHORT one', () => {
    // NO REBALANCING. Item 2 is a 16:9 landscape tile, so column 2 is 96.25px
    // shorter than every other column at the moment item 4 is placed. A
    // shortest-column packer would take column 2; round-robin takes `4 % 4 = 0`.
    const layout = computeMasonry([1, 1, 16 / 9, 1, 1, 1, 1, 1], FOUR_COLUMNS)
    expect(layout.placements[4]?.column).toBe(0)
    expect(layout.placements[4]?.y).toBe(220 + WALL_GAP)
  })

  it('leaves the short column short — the ragged bottom IS the layout', () => {
    // A 9:21 tile in column 0 and a 16:9 tile in column 2, then plain squares.
    // Column bottoms come out [741.33, 448, 351.75, 448] — a 389.58px spread.
    // A shortest-column packer does NOT produce those numbers: it spends its
    // third item filling column 2 before it ever stacks under the 9:21 tile, so
    // its wall is shorter AND its column bottoms differ. This row is the one
    // that fails under that mutation; the two above only fail on placement.
    const tall = 220 / (9 / 21)
    const layout = computeMasonry([9 / 21, 1, 16 / 9, 1, 1, 1, 1, 1], FOUR_COLUMNS)
    const bottoms = columnBottoms(layout.placements, 4)
    expect(bottoms[0]).toBe(tall + WALL_GAP + 220)
    expect(bottoms[2]).toBe(351.75)
    expect(Math.min(...bottoms)).toBe(351.75)
    expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeGreaterThan(380)
    // The wall is as tall as the TALLEST column, which is the only height that
    // has to be right — it is the element's own height.
    expect(layout.containerHeight).toBe(bottoms[0])
  })

  it('does not drain a TALL column either — item 4 stacks under the 9:21 tile', () => {
    // The mirror of the spec above: a shortest-column packer would route item 4
    // into one of the short columns and leave column 0 with a single tall tile.
    // Round-robin stacks it, so the tall column grows past all of them.
    const layout = computeMasonry([9 / 21, 1, 1, 1, 1, 1, 1, 1], FOUR_COLUMNS)
    const tall = 220 / (9 / 21)
    expect(layout.placements[4]?.column).toBe(0)
    expect(layout.placements[4]?.y).toBe(tall + WALL_GAP)
    expect(columnBottoms(layout.placements, 4)[0]).toBe(tall + WALL_GAP + 220)
    expect(Math.min(...columnBottoms(layout.placements, 4))).toBe(448)
  })

  it('stacks tiles in a column at exactly one gutter apart', () => {
    // One column forces every item to sit under the previous one, which is the
    // only place the gap arithmetic between stacked tiles is observable.
    const layout = computeMasonry([1, 1], { containerWidth: 220, targetWidth: TARGET, gap: WALL_GAP })
    expect(layout.columns).toBe(1)
    const first = layout.placements[0]
    const second = layout.placements[1]
    expect(first?.y).toBe(0)
    expect(second?.y).toBe((first?.y ?? 0) + (first?.height ?? 0) + WALL_GAP)
  })

  it('never overlaps two tiles, in any column, for any fixture', () => {
    // The invariant round-robin has to keep without a comparator: consecutive
    // items in a column are consecutive indices, so each y is the previous
    // bottom plus exactly one gutter.
    const fixtures: readonly (readonly number[])[] = [
      [1, 1, 1, 1, 1, 1, 1, 1, 1],
      [16 / 9, 9 / 21, 1, 9 / 16, 4 / 5, 1, 1, 16 / 9, 9 / 21],
      [9 / 21, 1, 16 / 9, 1, 1, 1, 16 / 9, 1, 1, 1, 1, 1],
    ]
    for (const ratios of fixtures) {
      const layout = computeMasonry(ratios, FOUR_COLUMNS)
      const stacks: number[][] = Array.from({ length: layout.columns }, () => [])
      for (const placement of layout.placements) stacks[placement.column]?.push(placement.index)
      stacks.forEach((stack, column) => {
        for (let i = 1; i < stack.length; i += 1) {
          const above = layout.placements[stack[i - 1] ?? -1]
          const below = layout.placements[stack[i] ?? -1]
          if (above === undefined || below === undefined) throw new Error(`missing placement in column ${column}`)
          expect(below.y).toBeGreaterThanOrEqual(above.y + above.height)
          expect(below.y).toBe(above.y + above.height + WALL_GAP)
        }
      })
    }
  })
})

describe('computeMasonry geometry', () => {
  it('reports containerHeight 448 — the lowest tile bottom, with no trailing gutter', () => {
    // Eight ratio-1 tiles at 220px in four columns: row 1 bottoms at 220, row 2
    // tops at 228 and bottoms at 448. The tallest column top is 456, which
    // carries one gutter more than the wall is tall.
    const layout = computeMasonry([1, 1, 1, 1, 1, 1, 1, 1], FOUR_COLUMNS)
    expect(layout.containerHeight).toBe(448)
    const bottoms = layout.placements.map((placement) => placement.y + placement.height)
    expect(Math.max(...bottoms)).toBe(448)
    expect(layout.containerHeight).toBe(Math.max(...bottoms))
  })

  it('sets every x to column · (colWidth + gap) within 1e-9', () => {
    // containerWidth 903 ⇒ 4 columns of 219.75, so this is a real float check
    // rather than an exact-arithmetic one.
    const layout = computeMasonry([1, 16 / 9, 9 / 16, 1, 1], { containerWidth: 903, targetWidth: TARGET, gap: WALL_GAP })
    expect(layout.columns).toBe(4)
    for (const placement of layout.placements) {
      expect(Math.abs(placement.x - placement.column * (layout.colWidth + WALL_GAP))).toBeLessThanOrEqual(1e-9)
    }
  })

  it('fills the container exactly: colWidth · columns + gap · (columns − 1) === containerWidth', () => {
    for (const containerWidth of [904, 903, 1440, 800]) {
      const layout = computeMasonry([1], { containerWidth, targetWidth: TARGET, gap: WALL_GAP })
      const filled = layout.colWidth * layout.columns + WALL_GAP * (layout.columns - 1)
      expect(Math.abs(filled - containerWidth)).toBeLessThanOrEqual(1e-9)
    }
  })

  it('still sizes height at colWidth / getThumbRatio, cap included', () => {
    // The height formula is UNCHANGED by the round-robin port. `getThumbRatio`
    // is called on real pixel sizes so the 9:21 floor is exercised, not a
    // hand-written ratio that happens to be already-capped.
    const sources: ReadonlyArray<readonly [number, number]> = [
      [1080, 2520], // 9:21 — at the floor
      [1080, 5760], // 9:120 — capped UP to the floor, which is what bounds the tile
      [1080, 1920], // 9:16 — passes through
      [1600, 900], // 16:9 — passes through
    ]
    const ratios = sources.map(([width, height]) => getThumbRatio(width, height))
    // 9:120 measures 0.1875 raw and is capped UP to the 9:21 floor; 9:21 sits
    // there already. So the two rows agree to within the module's epsilon, not
    // bit-for-bit — which is exactly why `getThumbRatio` subtracts it.
    expect(ratios[1]).toBeGreaterThanOrEqual(9 / 21 - 1e-6)
    expect(ratios[1]).toBeLessThan(9 / 21 + 1e-6)
    expect(ratios[0]).toBeGreaterThanOrEqual(9 / 21 - 1e-6)
    expect(ratios[0]).toBeLessThan(9 / 21 + 1e-6)

    const layout = computeMasonry(ratios, FOUR_COLUMNS)
    layout.placements.forEach((placement, index) => {
      const ratio = ratios[index] ?? 1
      expect(placement.width).toBe(layout.colWidth)
      expect(Math.abs(placement.height - layout.colWidth / ratio)).toBeLessThanOrEqual(1e-9)
    })
    // And the capped 9:120 tile comes out 21/9 as tall as it is wide — the 9:21
    // crop, reached through the packer rather than through the image. The
    // tolerance is loose because `getThumbRatio`'s epsilon lives in RATIO
    // space: 220 / (9/21 - 1e-6) misses 220 / (9/21) by ≈ 0.0012px.
    expect(layout.placements[1]?.height).toBeCloseTo(layout.colWidth / (9 / 21), 2)
  })

  it('returns an empty layout with height 0 for no items, without throwing', () => {
    expect(() => computeMasonry([], FOUR_COLUMNS)).not.toThrow()
    const layout = computeMasonry([], FOUR_COLUMNS)
    expect(layout.columns).toBe(4)
    expect(layout.colWidth).toBe(220)
    expect(layout.containerHeight).toBe(0)
    expect(layout.placements).toEqual([])
  })

  it('packs a single item in a single column at containerWidth 220', () => {
    const layout = computeMasonry([9 / 21], { containerWidth: 220, targetWidth: TARGET, gap: WALL_GAP })
    expect(layout.columns).toBe(1)
    expect(layout.colWidth).toBe(220)
    expect(layout.placements).toHaveLength(1)
    expect(layout.placements[0]?.column).toBe(0)
    expect(layout.placements[0]?.x).toBe(0)
  })

  it('stays finite for a zero, negative or NaN ratio instead of dividing by zero', () => {
    const layout = computeMasonry([0, Number.NaN, -1], FOUR_COLUMNS)
    expect(Number.isFinite(layout.containerHeight)).toBe(true)
    expect(layout.containerHeight).toBeGreaterThan(0)
    for (const placement of layout.placements) {
      expect(Number.isFinite(placement.height)).toBe(true)
      // Unusable ratios degrade to the neutral square, so all three are 1×1 cells.
      expect(placement.height).toBe(layout.colWidth)
    }
  })

  it('does not throw on a non-finite container width, and collapses to one column', () => {
    // The reason the width guard matters at all: `new Array<number>(columns)` is
    // a `RangeError` for a non-finite length, so before the guard a bad width
    // THREW instead of returning a bad number. `GalleryEmptyState` calls
    // `computeMasonry` directly, so it bypasses the `Number.isFinite` gate
    // `computeGridGeometry` applies to the measured width.
    for (const containerWidth of [Number.NaN, Infinity, -Infinity, -50]) {
      expect(() => computeMasonry([1, 1, 1], { containerWidth, targetWidth: TARGET, gap: WALL_GAP })).not.toThrow()
      const layout = computeMasonry([1, 1, 1], { containerWidth, targetWidth: TARGET, gap: WALL_GAP })
      expect(layout.columns).toBe(1)
      expect(layout.placements).toHaveLength(3)
    }
  })

  it('falls back to WALL_GAP when the option is omitted', () => {
    const withDefault = computeMasonry([1, 1, 1, 1, 1], { containerWidth: 904, targetWidth: TARGET })
    const withExplicit = computeMasonry([1, 1, 1, 1, 1], { containerWidth: 904, targetWidth: TARGET, gap: WALL_GAP })
    expect(withDefault).toEqual(withExplicit)
    expect(columnCount(904, TARGET)).toBe(4)
  })
})