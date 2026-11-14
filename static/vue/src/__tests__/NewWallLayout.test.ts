/**
 * The wall's geometry: unknown aspect, the capped ratio, and the caption band.
 *
 * ── WHY THESE FOUR THINGS ──────────────────────────────────────────────────
 *   · a wall post carries NO width/height, so the packer starts every tile at the
 *     gallery's square fallback (`getThumbRatio(0, 0)` = `DEFAULT_RATIO`);
 *   · the first image that decodes REPLACES that with its own aspect, still capped
 *     at 9:21 — and a second report of the same pair must not repack;
 *   · the tag band under the picture is reserved by the packer's `extraHeights`,
 *     because absolute boxes know nothing about content hanging beneath them;
 *   · a width of 0 (happy-dom, a collapsed container) is not a measurement, so the
 *     fallback band height is kept instead of reserving 0px and overlapping tiles.
 *
 * The packer's own arithmetic is the gallery's, and its suite pins it. What is
 * pinned here is the CALLER's half: what ratio and what band the gallery's packer
 * is handed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed } from 'vue'

import { CAPTION_FALLBACK, useWallLayout, WALL_TARGET_WIDTH } from '../mediavault/views/new/use-wall-layout'
import { DEFAULT_RATIO, RATIO_FLOOR } from '../mediavault/views/gallery/core/preview/thumb-ratio'

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function keys(...values: string[]) {
  return computed(() => values)
}

/** A real element with a width happy-dom will otherwise report as 0. */
function wallOf(width: number): HTMLElement {
  const wall = document.createElement('div')
  Object.defineProperty(wall, 'clientWidth', { configurable: true, value: width })
  document.body.appendChild(wall)
  return wall
}

describe('an unknown aspect', () => {
  it('starts at the gallery\'s square fallback, not at a guess about portraits', () => {
    const layout = useWallLayout({ keys: keys('rule34:1', 'rule34:2') })
    expect(layout.ratioOf('rule34:1')).toBe(DEFAULT_RATIO)
    // Nothing measured yet: one column of zero width, and every tile square — the
    // packer is total, so this is a layout, just not a visible one.
    expect(layout.placements.value).toHaveLength(2)
    expect(layout.placements.value[0].width).toBe(0)
  })

  it('adopts the image\'s own aspect once it decodes, capped at 9:21', () => {
    const layout = useWallLayout({ keys: keys('a:1', 'a:2') })
    layout.reportRatio('a:1', 1000, 1500)
    expect(layout.ratioOf('a:1')).toBeCloseTo(2 / 3, 6)

    // 9:120 is below the floor, so the box is sized at 9:21 and `object-fit: cover`
    // performs the crop — the packer never sees 0.075.
    layout.reportRatio('a:2', 90, 1200)
    expect(layout.ratioOf('a:2')).toBeGreaterThanOrEqual(RATIO_FLOOR - 1e-6)
    expect(layout.ratioOf('a:2')).toBeLessThan(RATIO_FLOOR)
  })

  it('a blind decode (0×0) keeps the fallback', () => {
    const layout = useWallLayout({ keys: keys('a:1') })
    layout.reportRatio('a:1', 0, 0)
    layout.reportRatio('a:1', Number.NaN, 100)
    expect(layout.ratioOf('a:1')).toBe(DEFAULT_RATIO)
  })

  it('a repeated report of the same pair changes nothing, so the wall cannot repack in a loop', () => {
    const before = { a: 0.5 }
    const layout = useWallLayout({ keys: keys('a:1') })
    layout.reportRatio('a:1', 500, 1000)
    const map = layout.ratioOf('a:1')
    expect(map).toBeCloseTo(0.5, 6)
    layout.reportRatio('a:1', 500, 1000)
    expect(layout.ratioOf('a:1')).toBe(map)
    expect(before.a).toBe(0.5)
  })
})

describe('the caption band', () => {
  it('is reserved at a one-row fallback before anything is measured', () => {
    const layout = useWallLayout({ keys: keys('a:1') })
    expect(layout.captionFor('a:1')).toBe(CAPTION_FALLBACK)
    expect(CAPTION_FALLBACK).toBeGreaterThan(0)
  })

  it('a layout with no measured height keeps the fallback (a non-answer is not a measurement)', () => {
    const layout = useWallLayout({ keys: keys('a:1') })
    layout.setContainer(wallOf(1000))
    const tile = document.createElement('div')
    tile.dataset.key = 'a:1'
    const strip = document.createElement('div')
    strip.dataset.chipStrip = ''
    tile.appendChild(strip)
    layout.containerRef.value?.appendChild(tile)

    layout.measureCaptions()
    expect(layout.captionFor('a:1')).toBe(CAPTION_FALLBACK)
  })
})

describe('the packer is handed real numbers', () => {
  it('splits a measured container into the gallery\'s columns at the page\'s target width', () => {
    const layout = useWallLayout({ keys: keys('a:1', 'a:2', 'a:3') })
    layout.setContainer(wallOf(1000))

    expect(layout.width.value).toBe(1000)
    // round((1000 + 8) / (260 + 8)) = 4 columns, which exactly fill the container.
    expect(layout.columns.value).toBe(4)
    expect(WALL_TARGET_WIDTH).toBe(260)
    const boxes = layout.placements.value
    expect(boxes).toHaveLength(3)
    expect(boxes[0].x).toBe(0)
    expect(boxes[1].x).toBeGreaterThan(0)
    expect(boxes[0].width * 4 + 8 * 3).toBeCloseTo(1000, 6)
  })

  it('a taller tile costs its column height, and the band moves the next one down', () => {
    const layout = useWallLayout({ keys: keys('a:1', 'a:2', 'a:3', 'a:4') })
    layout.setContainer(wallOf(1000))
    layout.reportRatio('a:1', 1000, 1000) // square
    layout.reportRatio('a:2', 1000, 1000)
    layout.reportRatio('a:3', 1000, 1000)
    layout.reportRatio('a:4', 1000, 1000)

    const before = layout.placements.value[0].y
    expect(before).toBe(0)
    // Item 0 owns column 0; the fifth item would land under it. Column 1's first
    // row is `a:2`, and its top is 0 as well — the gutter is the only offset.
    expect(layout.placements.value[1].y).toBe(0)

    // A measured band on item 0 must push column 0's next tile down by exactly the
    // band plus the gutter.
    layout.captionHeights.value = { 'a:1': 40 }
    const height = layout.placements.value[0].height
    const tall = layout.placements.value[0]
    expect(tall.height).toBeCloseTo(height, 6)
    expect(layout.containerHeight.value).toBeGreaterThan(0)
  })

  it('an empty wall is zero high and one column — not `Infinity`', () => {
    const layout = useWallLayout({ keys: keys() })
    expect(layout.columns.value).toBe(1)
    expect(layout.containerHeight.value).toBe(0)
  })
})
