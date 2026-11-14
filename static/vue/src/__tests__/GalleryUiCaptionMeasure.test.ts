/**
 * GUARD — the `below` caption is sized by a MEASUREMENT, not by a chip count.
 *
 * ── THE DEFECT THIS SUITE EXISTS FOR ─────────────────────────────────────────
 * Measured in Chromium at 1440x900, `below`, 90 tiles / 344 chips on one page:
 *
 *   density `s` 160px → 66/90 tiles clipped, 131 tags invisible
 *   density `m` 220px → 42/90 tiles clipped,  72 tags invisible
 *   density `l` 300px → 69/90 tiles clipped, 144 tags invisible
 *   worst case    → 1 of 4 chips visible
 *
 * Two causes, and the second is the one a suite can catch:
 *
 *   (a) `CHIPS_PER_LINE = { s: 2, m: 3, l: 4 }` derived the line count from a chip
 *       COUNT against the density TARGET width. The real track at `l` is 277px,
 *       not 300px, and `kono_subarashii_sekai_ni_shukufuku_wo!` is ~150px wide —
 *       so count-based line math could not be right, and `declaredLines ->
 *       paintedRows` was correct for 21 of 87 tiles at `s`.
 *   (b) `-webkit-line-clamp` was DECLARED and INERT: the computed `display` of
 *       `.gv-chips` is `flow-root`, not `-webkit-box`, so nothing clamped. The
 *       strip wrapped to four rows inside a box reserved for two, and `overflow:
 *       hidden` did the cropping — which is why a screenshot shows an ellipsis
 *       and no visible clamp.
 *
 * The owner's rule is "content must NOT be dropped" and "never text-overflow a
 * tag away". So the fix is measurement, and the clamp goes: a box sized from the
 * painted strip cannot crop it.
 *
 * ── WHAT HAPPENS HERE, AND WHAT STILL NEEDS A BROWSER ────────────────────────
 * happy-dom has no layout engine. NOTHING below can prove that a chip's bottom
 * is inside its strip's box — that is a paint assertion and it is exactly what
 * 1326 green tests could not see. What this suite CAN prove, and does:
 *
 *   1. the arithmetic — measured height wins, estimate is the fallback, a tile
 *      with no chips reserves nothing even when a stale measurement exists;
 *   2. the batching — thirty readings become ONE update, and an unchanged
 *      reading produces NO update at all;
 *   3. NO REPACK LOOP, by simulation: a stand-in for the browser's line breaking
 *      is driven against the real packer, and the loop converges on the FIRST
 *      measurement pass, with the caption width byte-identical across passes;
 *   4. the STRUCTURE — the sheet declares no clamp at all, so there is no
 *      declared-but-inert declaration left to fool the next reader.
 *
 * The unprovable residue is named at the bottom of this file.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp, defineComponent, h } from 'vue'

import { cssBlock, declaration, readUi, stripSfcComments } from './galleryCss'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import {
  GALLERY_CAPTION_STRIP_MARGIN,
  GALLERY_CHIP_ROW_HEIGHT,
  galleryCaptionHeight,
  galleryCaptionHeightFor,
  galleryCaptionLinesFor,
} from '../mediavault/views/gallery/ui/use-gallery-card-style'
import {
  captionHeightForPath,
  dropStripHeight,
  mergeStripHeights,
  normalizeStripHeight,
  paintScaleY,
  useGalleryCaptionMeasure,
  type CaptionStripHeights,
} from '../mediavault/views/gallery/ui/use-gallery-caption-measure'
import {
  WALL_GAP,
  computeMasonry,
  extraHeightAt,
  type Placement,
} from '../mediavault/views/gallery/core/layout/masonry'
import { DENSITY_TARGET_WIDTH } from '../mediavault/views/gallery/core/layout/density'
import type { Density, GalleryFile } from '../mediavault/views/gallery/core/types'

const TILE = readUi('GalleryTile.vue')
const TILE_CSS = stripSfcComments(TILE)
const TILE_TEMPLATE = stripSfcComments(TILE)
const GRID = stripSfcComments(readUi('GalleryGrid.vue'))
const CARD_STYLE = stripSfcComments(readUi('use-gallery-card-style.ts'))

/** One painted chip row, in CSS pixels. Mirrors `.gv-chips`' `line-height`. */
const ROW = GALLERY_CHIP_ROW_HEIGHT
/** `.gv-meta`'s horizontal padding in `below` — 6px a side. */
const CAPTION_PADDING_X = 12
/** The chip's own `margin-right`, legacy's `gap: 2px`. */
const CHIP_GAP = 2

const EMPTY: CaptionStripHeights = new Map()

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE ARITHMETIC — measured height wins, estimate is the fallback
 * ═══════════════════════════════════════════════════════════════════ */

describe('caption measure · the measured strip height is the source of truth', () => {
  it('with no measurement the ESTIMATE is used, unchanged', () => {
    // The pre-measure first paint. This is the exact old behaviour, so the
    // wall is never blank while the observer is still warming up.
    expect(galleryCaptionHeightFor(undefined, 1)).toBe(galleryCaptionHeight(1))
    expect(galleryCaptionHeightFor(undefined, 2)).toBe(galleryCaptionHeight(2))
  })

  it('a MEASUREMENT beats the estimate even when it is far from it', () => {
    // The defect, as an inequality. `CHIPS_PER_LINE` said density `l` was one
    // line (28px) for four chips; the real strip painted four rows (58px). If the
    // estimate still won here, the whole measurement would be decorative.
    expect(galleryCaptionHeightFor(4 * ROW, 1)).toBe(4 * ROW + GALLERY_CAPTION_STRIP_MARGIN)
    expect(galleryCaptionHeightFor(4 * ROW, 1)).toBeGreaterThan(galleryCaptionHeight(1))
    // …and in the other direction too, so no dead band survives a measurement.
    expect(galleryCaptionHeightFor(ROW, 2)).toBe(ROW + GALLERY_CAPTION_STRIP_MARGIN)
    expect(galleryCaptionHeightFor(ROW, 2)).toBeLessThan(galleryCaptionHeight(2))
  })

  it('a MEASUREMENT is the strip plus its own margin, and the sheet says so', () => {
    expect(GALLERY_CAPTION_STRIP_MARGIN).toBe(2)
    expect(declaration(cssBlock(TILE_CSS, '.gv-chips'), 'margin-top')).toBe(`${GALLERY_CAPTION_STRIP_MARGIN}px`)
    // One row + the margin is the whole caption box, with no slack in either.
    expect(galleryCaptionHeightFor(ROW, 1)).toBe(ROW + GALLERY_CAPTION_STRIP_MARGIN)
  })

  it('a chip-less tile reserves NOTHING, whatever a stale measurement says', () => {
    // ~96% of the live corpus has no renderable tag at all (`META_TAGS`,
    // `src/app/config.py:43`), so this is the COMMON case and a dead band under
    // every one of those tiles is a 28px-per-tile hole in the wall.
    expect(galleryCaptionHeightFor(undefined, 0)).toBe(0)
    expect(galleryCaptionHeightFor(0, 0)).toBe(0)
    expect(galleryCaptionHeightFor(999, 0)).toBe(0)
    expect(extraHeightAt([galleryCaptionHeightFor(999, 0)], 0)).toBe(0)
  })

  it('an unusable measurement falls back rather than reserving garbage', () => {
    // `0` is what happy-dom reports and what a `display: none` ancestor reports,
    // so it must NOT be read as "the strip is zero tall" — that would reserve
    // nothing and clip every chip.
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(galleryCaptionHeightFor(bad, 2), `${bad}`).toBe(galleryCaptionHeight(2))
    }
  })

  it('the resolver is path-keyed, so a tile reads ITS OWN height', () => {
    const heights: CaptionStripHeights = new Map([
      ['gallery/a.jpg', 3 * ROW],
      ['gallery/b.jpg', ROW],
    ])
    expect(captionHeightForPath(heights, 'gallery/a.jpg', 1)).toBe(3 * ROW + GALLERY_CAPTION_STRIP_MARGIN)
    expect(captionHeightForPath(heights, 'gallery/b.jpg', 9)).toBe(ROW + GALLERY_CAPTION_STRIP_MARGIN)
    // An absent path is the estimate, not `0`.
    expect(captionHeightForPath(heights, 'gallery/never-measured.jpg', 2)).toBe(galleryCaptionHeight(2))
    expect(captionHeightForPath(EMPTY, 'gallery/a.jpg', 2)).toBe(galleryCaptionHeight(2))
  })

  it('normalisation is TOTAL and quantised, so a jittery value cannot repack', () => {
    expect(normalizeStripHeight(30)).toBe(30)
    expect(normalizeStripHeight(30.5)).toBeCloseTo(30.5, 5)
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined, null, '30', {}]) {
      expect(normalizeStripHeight(bad), `${String(bad)}`).toBe(0)
    }
    // Chromium's internal LayoutUnit is 1/64px. Snapping to it means a value the
    // browser itself cannot represent differently collapses to ONE number, so a
    // sub-pixel wobble can never become a second repack.
    expect(normalizeStripHeight(30.001)).toBe(normalizeStripHeight(30.004))
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · BATCHING — thirty readings, one update
 * ═══════════════════════════════════════════════════════════════════ */

describe('caption measure · readings are coalesced and de-duplicated', () => {
  it('an UNCHANGED batch returns the SAME map object, so nothing is emitted', () => {
    const once = mergeStripHeights(EMPTY, new Map([['a', 30]]))
    const twice = mergeStripHeights(once, new Map([['a', 30]]))
    // Identity, not equality: `extraHeights` is watched BY REFERENCE by
    // `use-grid-layout`, so an equal-but-new array would repack the whole wall
    // for nothing.
    expect(twice).toBe(once)
    expect(mergeStripHeights(once, new Map())).toBe(once)
  })

  it('a CHANGED batch returns a NEW map, and only the changed key moves', () => {
    const before = mergeStripHeights(EMPTY, new Map([['a', 30], ['b', 14]]))
    const after = mergeStripHeights(before, new Map([['a', 30], ['b', 56]]))
    expect(after).not.toBe(before)
    expect(after.get('a')).toBe(30)
    expect(after.get('b')).toBe(56)
    // The old map is untouched — a caller still holding it sees the old value.
    expect(before.get('b')).toBe(14)
  })

  it('a ZERO reading removes the entry rather than storing a lie', () => {
    // An empty strip measures 0. Storing `path -> 0` would be indistinguishable
    // from "measured, and it really is nothing", and would suppress a later
    // good reading through the unchanged-batch check.
    const withEntry = mergeStripHeights(EMPTY, new Map([['a', 30]]))
    const without = mergeStripHeights(withEntry, new Map([['a', 0]]))
    expect(without).not.toBe(withEntry)
    expect(without.has('a')).toBe(false)
  })

  it('dropping an unmounted path returns the same object when it was never there', () => {
    const map = mergeStripHeights(EMPTY, new Map([['a', 30]]))
    expect(dropStripHeight(map, 'zzz')).toBe(map)
    const dropped = dropStripHeight(map, 'a')
    expect(dropped).not.toBe(map)
    expect(dropped.size).toBe(0)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · THE COMPOSABLE — one observer, one frame, one update
 * ═══════════════════════════════════════════════════════════════════ */

interface Observed {
  readonly target: Element
  readonly height: number
}

/**
 * A `ResizeObserver` that fires only when the spec says so, and an rAF that only
 * runs when the spec says so. It fakes the PLATFORM, not the code under test —
 * the composable's own batching, dedup and teardown run untouched.
 *
 * `emit` delivers only to OBSERVED targets, which is what makes "nothing is
 * delivered after teardown" fall out of the model rather than out of a flag: a
 * real observer never reports an element it is not watching, and a real observer
 * is reusable after `disconnect()` — which is exactly what `invalidate()` does.
 */
class FakeResizeObserver {
  static last: FakeResizeObserver | null = null

  /** How many times `disconnect()` was called — the teardown receipt. */
  disconnects = 0
  readonly observed = new Set<Element>()

  private readonly callback: (entries: readonly ResizeObserverEntry[]) => void

  constructor(callback: (entries: readonly ResizeObserverEntry[]) => void) {
    this.callback = callback
    FakeResizeObserver.last = this
  }

  observe(target: Element): void {
    this.observed.add(target)
  }

  unobserve(target: Element): void {
    this.observed.delete(target)
  }

  disconnect(): void {
    this.disconnects += 1
    this.observed.clear()
  }

  emit(readings: readonly Observed[]): void {
    const watched = readings.filter((reading) => this.observed.has(reading.target))
    if (watched.length === 0) return
    this.callback(
      watched.map((reading) => ({
        target: reading.target,
        contentRect: { height: reading.height },
      })) as unknown as readonly ResizeObserverEntry[],
    )
  }
}

let pendingFrames: FrameRequestCallback[] = []
let emitted = 0

/** Run every queued frame callback once — ONE repack per frame, by construction. */
function flushFrames(): void {
  const queued = pendingFrames
  pendingFrames = []
  for (const frame of queued) frame(0)
}

interface Harness {
  readonly measure: ReturnType<typeof useGalleryCaptionMeasure>
  readonly observer: FakeResizeObserver
  readonly app: ReturnType<typeof createApp>
  unmount(): void
}

function mountMeasure(): Harness {
  const created: ReturnType<typeof useGalleryCaptionMeasure>[] = []
  const app = createApp(
    defineComponent({
      setup() {
        created.push(useGalleryCaptionMeasure())
        return () => h('div')
      },
    }),
  )
  app.mount(document.createElement('div'))
  return {
    measure: created[0]!,
    observer: FakeResizeObserver.last!,
    app,
    unmount: () => app.unmount(),
  }
}

let harness: Harness | null = null

beforeEach(() => {
  pendingFrames = []
  emitted = 0
  vi.stubGlobal(
    'ResizeObserver',
    class extends FakeResizeObserver {
      constructor(callback: (entries: readonly ResizeObserverEntry[]) => void) {
        super(callback)
      }
    },
  )
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    pendingFrames.push(cb)
    return pendingFrames.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {
    pendingFrames = []
  })
})

afterEach(() => {
  harness?.unmount()
  harness = null
  vi.unstubAllGlobals()
})

describe('caption measure · one observer, one frame, one packer update', () => {
  it('THIRTY tile readings become ONE published update', () => {
    harness = mountMeasure()
    const elements = Array.from({ length: 30 }, (_, i) => document.createElement('span'))
    elements.forEach((el, i) => harness!.measure.register(el, `gallery/${i}.jpg`))
    expect(harness.observer.observed.size).toBe(30)

    // Every one of them reports in the same frame, as a browser does after a
    // single layout pass.
    harness.observer.emit(elements.map((target, i) => ({ target, height: 14 * (1 + (i % 4)) })))
    // Nothing is published before the frame runs.
    expect(harness.measure.heights.value.size).toBe(0)
    flushFrames()
    expect(harness.measure.heights.value.size).toBe(30)
    expect(harness.measure.heights.value.get('gallery/3.jpg')).toBe(56)
  })

  it('a reading that changes NOTHING publishes nothing', () => {
    harness = mountMeasure()
    const a = document.createElement('span')
    const b = document.createElement('span')
    harness.measure.register(a, 'a')
    harness.measure.register(b, 'b')
    harness.observer.emit([
      { target: a, height: 28 },
      { target: b, height: 42 },
    ])
    flushFrames()
    const settled = harness.measure.heights.value

    // A second pass with the same numbers — what a repack that moved nothing
    // would produce. Publishing here is an infinite repack loop.
    harness.observer.emit([
      { target: a, height: 28 },
      { target: b, height: 42 },
    ])
    flushFrames()
    expect(harness.measure.heights.value).toBe(settled)
  })

  it('an UNMOUNTED tile is unobserved and its reading is dropped', () => {
    harness = mountMeasure()
    const keep = document.createElement('span')
    const gone = document.createElement('span')
    harness.measure.register(keep, 'keep.jpg')
    harness.measure.register(gone, 'gone.jpg')
    harness.observer.emit([
      { target: keep, height: 28 },
      { target: gone, height: 28 },
    ])
    flushFrames()
    expect(harness.measure.heights.value.size).toBe(2)

    harness.measure.register(null, 'gone.jpg')
    flushFrames()
    expect(harness.measure.heights.value.size).toBe(1)
    expect(harness.measure.heights.value.has('gone.jpg')).toBe(false)
    expect(harness.observer.observed.has(gone)).toBe(false)
  })

  it('a DENSITY change drops every reading and re-observes what is still mounted', () => {
    // A density change does not re-create the tiles — the `:key` is the path —
    // so their function refs are never re-invoked. Clearing without re-observing
    // would leave the wall permanently unmeasured; NOT clearing would leave it
    // reserving the PREVIOUS width's heights.
    harness = mountMeasure()
    const el = document.createElement('span')
    harness.measure.register(el, 'a.jpg')
    harness.observer.emit([{ target: el, height: 56 }])
    flushFrames()
    expect(harness.measure.heights.value.get('a.jpg')).toBe(56)

    harness.measure.invalidate()
    expect(harness.measure.heights.value.size).toBe(0)
    expect(harness.observer.disconnects).toBe(1)
    expect(harness.observer.observed.has(el)).toBe(true)

    // …and the strip is measured again at the new width, in ONE update.
    harness.observer.emit([{ target: el, height: 28 }])
    flushFrames()
    expect(harness.measure.heights.value.get('a.jpg')).toBe(28)
  })

  it('UNMOUNT disconnects the observer and cancels the queued frame', () => {
    harness = mountMeasure()
    const el = document.createElement('span')
    harness.measure.register(el, 'a.jpg')
    harness.observer.emit([{ target: el, height: 28 }])
    // The frame has NOT run yet — unmounting here must not publish afterwards.
    expect(pendingFrames.length).toBe(1)
    const app = harness.app
    app.unmount()
    harness = null
    expect(pendingFrames.length).toBe(0)
    expect(FakeResizeObserver.last?.disconnects).toBe(1)
    // Nothing is watched any more, so a late delivery has nowhere to go.
    expect(FakeResizeObserver.last?.observed.size).toBe(0)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · NO REPACK LOOP — the geometry invariant, simulated
 * ═══════════════════════════════════════════════════════════════════ */

/**
 * A stand-in for the browser's line breaking: chips are laid left to right and
 * wrap when the next one will not fit. It is deliberately crude — the loop
 * argument does not need the real metrics, it needs a height that DEPENDS ONLY
 * on `(chip widths, strip width)`. That is the whole invariant.
 */
function paintStripHeight(chipWidths: readonly number[], stripWidth: number): number {
  if (chipWidths.length === 0) return 0
  let rows = 1
  let used = 0
  for (const width of chipWidths) {
    if (used > 0 && used + width > stripWidth) {
      rows += 1
      used = width + CHIP_GAP
    } else {
      used += width + CHIP_GAP
    }
  }
  return rows * ROW
}

/** The measured corpus: real-shaped tags, including the one from the report. */
const CHIPS = [
  [70, 52, 96, 74],
  [150], // `kono_subarashii_sekai_ni_shukufuku_wo!`
  [70, 52],
  [96],
  [],
  [52, 74, 70, 96],
  [150, 52],
  [40],
] as const

const CORPUS: readonly GalleryFile[] = CHIPS.map((widths, i) => ({
  path: `gallery/row-${i}.jpg`,
  name: `row-${i}.jpg`,
  tags: 'shexyo,bleach,inoue_orihime,1girl',
  type: 'image',
  width: 1000,
  height: 1500,
  mtime: 1_700_000_000,
  source_site: null,
  fetched: true,
}))

/**
 * THE WHOLE LOOP, driven by the real packer: estimate → pack → measure → merge →
 * pack → … until a merge changes nothing.
 *
 * @returns how many times the measurement actually MOVED the reservation (the
 *   number of repacks the observer caused), and the caption width per pass. A
 *   second move is the loop the owner asked to be ruled out.
 */
function settle(density: Density, containerWidth: number): { updates: number; widths: number[] } {
  let heights: CaptionStripHeights = EMPTY
  let extra = CORPUS.map((item) => galleryCaptionHeight(galleryCaptionLinesFor(density, item)))
  const widths: number[] = []
  let updates = 0

  for (let pass = 0; pass < 6; pass += 1) {
    const layout = computeMasonry(
      CORPUS.map(() => 1),
      { containerWidth, targetWidth: DENSITY_TARGET_WIDTH[density], gap: WALL_GAP, extraHeights: extra },
    )
    widths.push(layout.colWidth)

    const stage = new Map<string, number>()
    CORPUS.forEach((item, index) => {
      const placement: Placement = layout.placements[index]!
      stage.set(item.path, paintStripHeight(CHIPS[index]!, placement.width - CAPTION_PADDING_X))
    })

    const next = mergeStripHeights(heights, stage)
    if (next === heights) return { updates, widths }
    heights = next
    updates += 1
    extra = CORPUS.map((item) => captionHeightForPath(heights, item.path, galleryCaptionLinesFor(density, item)))
  }
  return { updates, widths }
}

describe('caption measure · the feedback loop terminates in ONE pass', () => {
  for (const density of ['s', 'm', 'l'] as const) {
    it(`${density}: one measurement pass, and the caption width never moves`, () => {
      const { updates, widths } = settle(density, 1440)
      // ONE repack caused by measurement. A second would mean the measurement
      // feeds back into the width, which feeds back into the measurement.
      expect(updates).toBe(1)
      // The invariant itself, stated as a fact about the packer: the caption's
      // width is `colWidth`, and `colWidth` depends on the container width, the
      // gap and the column COUNT — none of which is `extraHeights`. So repacking
      // cannot change the width, and a loop cannot close.
      expect(new Set(widths).size).toBe(1)
      const withExtras = computeMasonry(CORPUS.map(() => 1), {
        containerWidth: 1440,
        targetWidth: DENSITY_TARGET_WIDTH[density],
        gap: WALL_GAP,
        extraHeights: CORPUS.map(() => 42),
      })
      const withoutExtras = computeMasonry(CORPUS.map(() => 1), {
        containerWidth: 1440,
        targetWidth: DENSITY_TARGET_WIDTH[density],
        gap: WALL_GAP,
      })
      expect(withExtras.colWidth).toBe(withoutExtras.colWidth)
      expect(withExtras.placements.map((p) => p.x)).toEqual(withoutExtras.placements.map((p) => p.x))
    })
  }

  it('the settle is a READ, not a measurement of its own output — twice is the same map', () => {
    // §6's guarantee in one assertion. `settleCaptions()` reads the incoming
    // page's strips synchronously in the swap frame; the observer then delivers
    // exactly those heights two to four frames later. If the second read produced
    // a NEW map, `use-grid-layout` would repack the wall after the flight had
    // landed — the 46px jump this pass exists to delete — and if a caption's
    // height ever starts depending on something the settle changes, the read
    // becomes an input to its own answer and the wall can repack forever.
    //
    // Identity is the whole contract: `mergeStripHeights` hands back the object
    // it was given when nothing moved, so an unchanged read is a no-op by
    // construction rather than by a special case in `measureNow`.
    harness = mountMeasure()
    const heights = [56, 28, 42]
    const strips = heights.map((height, index) => {
      const strip = document.createElement('span')
      // happy-dom has no layout engine, so the rect is supplied: this is the same
      // number a browser's `getBoundingClientRect()` reports for a strip whose
      // painted rows fill it.
      strip.getBoundingClientRect = () => ({ height } as DOMRect)
      harness!.measure.register(strip, `gallery/settled-${index}.jpg`)
      return strip
    })

    const settled = harness.measure.measureNow()
    expect(settled.size).toBe(3)
    expect(settled.get('gallery/settled-0.jpg')).toBe(56)
    // Same tick, nothing awaited in between — exactly the settle and the patch
    // that follows it.
    expect(harness.measure.measureNow()).toBe(settled)
    expect(harness.measure.heights.value).toBe(settled)

    // …and the assertion above is not vacuous: a strip that really changed its
    // height does produce a new map, so this test fails for a reason the moment
    // the settle stops being a pure read of what it already published.
    strips[1]!.getBoundingClientRect = () => ({ height: 28 + ROW } as DOMRect)
    expect(harness.measure.measureNow()).not.toBe(settled)
  })

  it('the swap frame can be painted at ANY vertical scale, so the rect is divided by scaleY', () => {
    // A strip lives inside `.gv-tile`, and the box morph inverts each surviving card
    // back to the box it is leaving, so a rect read on the swap frame is
    // `scaleY ×` the layout height — NON-UNIFORMLY, because the inversion is
    // `fromHeight / toHeight` on the Y axis alone, and one live page change ran from
    // **0.265 to 2.415** across thirty cards.
    //
    // The flight now measures BEFORE the phase flips (`use-grid-transition`'s swap
    // prelude), so on the shipped path the factor is exactly 1 and this division is a
    // no-op. It stays because `measureNow` is a public seam that can be called from
    // any frame, and because the failure it prevents is the owner's second complaint:
    // a wrongly published height is a repack after landing — measured at 25 of 30
    // tiles moving, worst 66.58 px.
    harness = mountMeasure()
    const tile = document.createElement('div')
    tile.className = 'gv-tile'
    const strip = document.createElement('span')
    strip.getBoundingClientRect = () => ({ height: 56.717 } as DOMRect)
    tile.append(strip)
    harness.measure.register(strip, 'gallery/scaled.jpg')

    // happy-dom computes no transform from a stylesheet, so the ONE thing faked here
    // is the card's computed scale. The rect read, the division, the merge and the
    // publish are the real code under test.
    const computed = globalThis.getComputedStyle.bind(globalThis)
    vi.stubGlobal('getComputedStyle', (element: Element) =>
      element === tile
        ? ({ scale: '1 1.28916', transform: 'none' } as CSSStyleDeclaration)
        : computed(element),
    )

    // 56.717 / 1.28916 = 44.0: the layout height the observer reports at rest.
    expect(harness.measure.measureNow().get('gallery/scaled.jpg')).toBe(44.0)
  })

  it('the divisor reads BOTH places a painted scale can live, and is total', () => {
    // The morph rule moves the placement out of `transform` and into the independent
    // `scale` property, so a reader that only looked at `transform` saw "unscaled" on
    // the one frame that mattered. Both are read, and their product is the factor.
    expect(paintScaleY('1 1.28916', 'none')).toBeCloseTo(1.28916, 5)
    expect(paintScaleY('none', 'matrix(0.9, 0, 0, 0.9, 0, 0)')).toBeCloseTo(0.9, 5)
    expect(paintScaleY('1 2', 'matrix(0.5, 0, 0, 0.5, 0, 0)')).toBeCloseTo(1, 5)
    // Uniform longhand form.
    expect(paintScaleY('0.75', 'none')).toBeCloseTo(0.75, 5)
    // Everything unrecognised is 1: absent (happy-dom has no `scale`), empty, `none`,
    // a 3D matrix, a zero or a non-number. Dividing by a bad factor is worse than not
    // dividing — it publishes a height no layout ever had.
    expect(paintScaleY(undefined, undefined)).toBe(1)
    expect(paintScaleY('', '')).toBe(1)
    expect(paintScaleY('none', 'none')).toBe(1)
    expect(paintScaleY('none', 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)')).toBe(1)
    expect(paintScaleY('1 0', 'none')).toBe(1)
    expect(paintScaleY('wat', 'wat')).toBe(1)
  })

  it('explicit entries are measured INSTEAD of the registry, not alongside it', () => {
    // The reason the argument exists. A page change keeps a tile's DOM node
    // (`:key` is the slot, not the path), so `byPath` still holds the PREVIOUS
    // page's paths — measuring it would publish heights that describe nothing on
    // screen while the packer kept the estimate. The wall therefore hands over the
    // `path → strip` pairs it just rendered, and those must be the ONLY readings.
    harness = mountMeasure()
    const previousPage = document.createElement('span')
    previousPage.getBoundingClientRect = () => ({ height: 56 } as DOMRect)
    harness.measure.register(previousPage, 'gallery/previous-page.jpg')

    const currentPage = document.createElement('span')
    currentPage.getBoundingClientRect = () => ({ height: 28 } as DOMRect)

    const published = harness.measure.measureNow([['gallery/current-page.jpg', currentPage]])
    expect(published.get('gallery/current-page.jpg')).toBe(28)
    expect(published.has('gallery/previous-page.jpg')).toBe(false)
    expect(published.size).toBe(1)
  })

  it('the ESTIMATE really was wrong — this is why chips were being clipped', () => {
    // Without this the suite would pass just as happily against a heuristic that
    // happened to agree. Assert the disagreement, using the tag from the report.
    const layout = computeMasonry(CORPUS.map(() => 1), {
      containerWidth: 1440,
      targetWidth: DENSITY_TARGET_WIDTH['s'],
      gap: WALL_GAP,
    })
    const stripWidth = (layout.placements[1]!.width - CAPTION_PADDING_X)
    const painted = paintStripHeight(CHIPS[1]!, stripWidth)
    // The heuristic priced `CHIPS_PER_LINE['s'] = 2` chips a line at the density
    // TARGET of 160px; the real track is wider or narrower than that and the
    // painted row count is what the strip actually occupies.
    expect(painted).toBe(ROW)
    const estimated = galleryCaptionHeight(galleryCaptionLinesFor('s', CORPUS[1]!))
    expect(painted + GALLERY_CAPTION_STRIP_MARGIN).not.toBe(estimated)
  })

  it('after the measured pass, NOTHING overlaps — reserved == painted', () => {
    const density: Density = 'm'
    const containerWidth = 1440
    const layout = computeMasonry(CORPUS.map(() => 1), {
      containerWidth,
      targetWidth: DENSITY_TARGET_WIDTH[density],
      gap: WALL_GAP,
    })
    const heights: CaptionStripHeights = new Map(
      CORPUS.map((item, index) => [
        item.path,
        paintStripHeight(CHIPS[index]!, layout.placements[index]!.width - CAPTION_PADDING_X),
      ]),
    )
    const extra = CORPUS.map((item) => captionHeightForPath(heights, item.path, galleryCaptionLinesFor(density, item)))

    const packed = computeMasonry(CORPUS.map(() => 1), {
      containerWidth,
      targetWidth: DENSITY_TARGET_WIDTH[density],
      gap: WALL_GAP,
      extraHeights: extra,
    })
    for (let column = 0; column < packed.columns; column += 1) {
      const rows = packed.placements.filter((p) => p.column === column).sort((a, b) => a.y - b.y)
      for (let i = 1; i < rows.length; i += 1) {
        const above = rows[i - 1]!
        const here = rows[i]!
        const paintedCaption = GALLERY_CAPTION_STRIP_MARGIN + heights.get(CORPUS[above.index]!.path)!
        // The neighbour clears the CAPTION, not merely the image.
        expect(here.y, `column ${column} row ${i}`).toBeGreaterThanOrEqual(above.y + above.height + paintedCaption)
      }
    }
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 5 · THE SHEET — no declared-but-inert clamp survives
 * ═══════════════════════════════════════════════════════════════════ */

describe('caption measure · the strip has no clamp to be inert', () => {
  it('the sheet declares NO line clamp anywhere', () => {
    // Measured in Chromium: computed `display` of `.gv-chips` was `flow-root`,
    // NOT `-webkit-box`, so `-webkit-line-clamp` clamped nothing while
    // `overflow: hidden` did the cropping. A clamp that cannot take effect is
    // worse than no clamp, because the declaration reads like a guarantee.
    expect(TILE_CSS).not.toMatch(/-webkit-line-clamp/)
    expect(TILE_CSS).not.toMatch(/-webkit-box-orient/)
    expect(TILE_CSS).not.toMatch(/display:\s*-webkit-box/)
    // …and the two per-line-count rules that fed it are gone with it.
    expect(TILE_CSS).not.toMatch(/\[data-chip-lines='\d'\]\s*\.gv-chips/)
  })

  it('the strip is a plain block whose height is its CONTENT', () => {
    const strip = cssBlock(TILE_CSS, '.gv-chips')
    expect(declaration(strip, 'display')).toBe('block')
    // No declared height anywhere: the box is whatever the rows need, which is
    // the only reason a measurement of it can be trusted as the reservation.
    expect(declaration(strip, 'height')).toBeNull()
    expect(declaration(strip, 'max-height')).toBeNull()
    // The row height is still one number, and the suite still pins the sheet's
    // `line-height` against the module's own constant.
    expect(declaration(strip, 'line-height')).toBe(`${ROW}px`)
  })

  it('the tile PAINTS the height it is given, measured or estimated', async () => {
    const { mount } = await import('@vue/test-utils')
    const placement: Placement = { index: 0, x: 0, y: 0, width: 277, height: 199, column: 0 }
    const props = {
      item: CORPUS[0]!,
      placement,
      fit: 'cover' as const,
      priority: false,
      categories: {},
      cardStyle: 'below' as const,
      density: 'm' as const,
    }
    const estimated = mount(GalleryTile, { props })
    const wrapper = mount(GalleryTile, { props: { ...props, stripHeight: 4 * ROW } })

    expect(wrapper.get('.gv-meta').attributes('style')).toContain(
      `height: ${4 * ROW + GALLERY_CAPTION_STRIP_MARGIN}px`,
    )
    // The box grows by the SAME number, so the next tile's row still clears it.
    expect(wrapper.get('.gv-tile').attributes('style')).toContain(
      `height: ${placement.height + 4 * ROW + GALLERY_CAPTION_STRIP_MARGIN}px`,
    )
    // …and it is genuinely different from the estimate, or this proves nothing.
    expect(estimated.get('.gv-meta').attributes('style')).not.toBe(wrapper.get('.gv-meta').attributes('style'))
    // In the two overlay modes the measurement is ignored entirely.
    const overlay = mount(GalleryTile, { props: { ...props, cardStyle: 'card', stripHeight: 4 * ROW } })
    expect(overlay.get('.gv-meta').attributes('style') ?? '').not.toContain('height')
  })

  it('the tile hands its strip element up through a FUNCTION ref', () => {
    // Same idiom as `GalleryGrid.setWall`: `<script setup>` auto-unwraps a ref,
    // so a function is the supported way to write through.
    expect(TILE_TEMPLATE).toMatch(/stripRef\?: \(\(element: Element \| null, path: string\) => void\) \| null/)
    expect(TILE_TEMPLATE).toMatch(/:ref="setStrip"/)
    expect(TILE_TEMPLATE).toMatch(/props\.stripRef\?\.\(target, props\.item\.path\)/)
    // And the box height is the measured one, through the shared resolver.
    expect(TILE_TEMPLATE).toMatch(/galleryCaptionHeightFor\(props\.stripHeight, captionLines\.value\)/)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 6 · THE WIRING — the grid owns the reservation
 * ═══════════════════════════════════════════════════════════════════ */

describe('caption measure · the wall reserves what it measured', () => {
  it('`extraHeights` reads the measurement FIRST and the estimate second', () => {
    expect(GRID).toMatch(/galleryCaptionHeightFor\(|captionHeightForPath\(/)
    expect(GRID).toMatch(/useGalleryCaptionMeasure\(\)/)
    expect(GRID).toMatch(/extraHeights,/)
    // The estimator is still there — it is the FIRST PAINT, not the truth.
    expect(GRID).toMatch(/galleryCaptionLinesFor\(store\.density, item\)/)
  })

  it('a density or page change invalidates every reading', () => {
    expect(GRID).toMatch(/store\.density/)
    expect(GRID).toMatch(/invalidateCaptions\(\)/)
  })

  it('the estimator is NAMED as an estimate, in the module that owns it', () => {
    // `CHIPS_PER_LINE` survives — it is the pre-measure fallback, so there is no
    // empty first paint — but it must never read as truth. The pin is on the
    // WORD, in the comment that carries the decision.
    expect(CARD_STYLE).toMatch(/CHIPS_PER_LINE/)
    const block = /CHIPS_PER_LINE[\s\S]{0,1400}/.exec(CARD_STYLE)?.[0] ?? ''
    expect(block).toMatch(/ESTIMATE/i)
    expect(CARD_STYLE).toMatch(/galleryCaptionHeightFor/)
  })

  it('`galleryCaptionLinesFor` is still exported, still pure, still pre-measure', () => {
    // The contract the existing suites pin. Measurement replaced it as the
    // source of truth; it did not delete it.
    expect(typeof galleryCaptionLinesFor).toBe('function')
    expect(galleryCaptionLinesFor('m', CORPUS[0]!)).toBe(galleryCaptionLinesFor('m', CORPUS[0]!))
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * WHAT STILL NEEDS A BROWSER
 * ═══════════════════════════════════════════════════════════════════
 *
 * Everything above is arithmetic, structure and simulation. NONE of it proves
 * that a chip's bottom edge is inside its strip's painted box, because that is a
 * paint fact and happy-dom has no layout engine. It needs one Chromium session at
 * 1440x900, `below`, a page of real tiles, and:
 *
 *   1. every `.gv-chip` bottom <= `.gv-chips` bottom, at `s`, `m` and `l`;
 *   2. zero clipped tiles (the harness that produced 66/90, 42/90 and 69/90);
 *   3. `getComputedStyle(.gv-chips).height` equal to the reserved caption height
 *      minus `GALLERY_CAPTION_STRIP_MARGIN` — the reserved==painted claim;
 *   4. one repack per frame during a density change, observed in the packer;
 *   5. no ellipsis on any `.gv-chip` at any density.
 *
 * Until that is run, this suite's honest verdict is: the mechanism is correct and
 * the clip cannot come from the mechanism, but the paint is UNVERIFIED.
 */
describe('caption measure · the residue that no suite can close', () => {
  it('this suite claims arithmetic and structure, never paint', () => {
    // A guard against a future edit quietly re-introducing a height that CSS
    // clamps to — on the STRIP or on the CHIP.
    //
    // PREMISE REWRITTEN, 2026-10-14. This row used to read
    // `expect(declaration(chip, 'text-overflow')).toBe('ellipsis')`, with the
    // comment «`text-overflow` on the CHIP is still there — that is the ONE
    // truncation the owner accepted for a tag wider than its own tile». That
    // acceptance is REVOKED: the owner's rule is now that no tag text is
    // truncated, dropped or ellipsized in order to fit, in ANY density, in BOTH
    // sheets. A chip physically wider than its tile now WRAPS onto a second line,
    // and the caption reservation follows it through the same measurement — which
    // is what makes the wrap safe and is the subject of §1 and §4 above.
    //
    // So the pin INVERTS: the assertion is the ellipsis's ABSENCE, on the strip
    // and on the chip alike. Re-introducing it in either place now fails here
    // rather than silently cropping the fourth tag again.
    const strip = cssBlock(TILE_CSS, '.gv-chips')
    expect(declaration(strip, 'text-overflow')).toBeNull()
    expect(declaration(strip, '-webkit-line-clamp')).toBeNull()
    const chip = cssBlock(TILE_CSS, '.gv-chip')
    expect(declaration(chip, 'text-overflow')).toBeNull()
    expect(declaration(chip, '-webkit-line-clamp')).toBeNull()
    // `overflow: hidden` was the crop's other half; with the ellipsis gone it is
    // pure content loss, so it is pinned absent too.
    expect(declaration(chip, 'overflow')).toBeNull()
    // What the wrap REQUIRES, so the fix cannot be undone by deleting a line:
    // the chip still may not widen its tile, and it must be free to break inside.
    expect(declaration(chip, 'max-width')).toBe('100%')
    expect(declaration(chip, 'white-space')).toBe('normal')
    expect(declaration(chip, 'overflow-wrap')).toBe('anywhere')
    // `GalleryTagLabelDecoding.test.ts` owns the same absence in BOTH sheets and
    // the end-to-end consequence at densities `s` and `m`.
  })
})
