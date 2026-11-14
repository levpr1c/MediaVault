/**
 * Spec for the grid layout composable.
 *
 * PORTED 2026-10-11 from `gallery-mockup/src/core/layout/use-grid-layout.spec.ts`.
 * `core/layout/use-grid-layout.ts` is a BYTE-IDENTICAL port (diff 0); the demo seed is
 * CUT here, so the one corpus fixture is rebuilt from the live DB's measured shape.
 *
 * ── WHAT THIS FILE DELIBERATELY DOES NOT DO ──────────────────────────────────
 * It never asserts on `getBoundingClientRect`. `happy-dom` provides a DOM but
 * no layout engine, so every rect it returns is `0` and a geometric assertion
 * written against it would pass no matter what the code computed — the worst
 * kind of green. Overlap, containment and the long-filename case are GEOMETRIC
 * acceptance criteria and live in the throwaway browser harness instead.
 *
 * What it DOES do is pin the arithmetic that decides the geometry (branch,
 * cell sizes, column count, fit) and the two lifecycle contracts a unit test is
 * actually able to see: the trailing debounce ("constant, then changes exactly
 * once") and teardown (no recompute after unmount).
 *
 * Geometry below is exact in IEEE-754, so every expected number is an exact
 * literal rather than a `toBeCloseTo`: `containerWidth = 904`,
 * `targetWidth = 220`, `gap = 8` ⇒ 4 masonry columns of exactly 220px, because
 * 4·220 + 3·8 = 904. The same container in FIXED mode is legacy's hard 4-track
 * grid at `gap = 12` ⇒ tracks of exactly 217px.
 */

import { createApp, defineComponent, h, nextTick, ref, shallowRef, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'


import { getThumbRatio } from '../mediavault/views/gallery/core/preview/thumb-ratio'
import type { Density, Fit, GridMode } from '../mediavault/views/gallery/core/types'
import { DENSITY_TARGET_WIDTH } from '../mediavault/views/gallery/core/layout/density'
import {
  FIXED_COLUMNS,
  FIXED_GAP,
  FIXED_TILE_MAX_WIDTH,
  computeGridGeometry,
  resolveTargetWidth,
  useGridLayout,
  type GridGeometry,
  type GridGeometryInput,
  type GridLayout,
} from '../mediavault/views/gallery/core/layout/use-grid-layout'
import { WALL_GAP } from '../mediavault/views/gallery/core/layout/masonry'

const FOUR_COLUMNS = { containerWidth: 904, targetWidth: 220 } as const

function geometry(overrides: Partial<GridGeometryInput> = {}): GridGeometry {
  return computeGridGeometry({ ratios: [0.5, 1, 0.5, 1], gridMode: 'masonry', fit: 'cover', ...FOUR_COLUMNS, ...overrides })
}

/* ── the pure half ─────────────────────────────────────────────────────────── */

describe('computeGridGeometry — branch selection', () => {
  it('sizes masonry tile height as colWidth / ratio, so a 9:21 box is 2.33x its width', () => {
    const layout = geometry({ ratios: [9 / 21] })
    expect(layout.columns).toBe(4)
    expect(layout.colWidth).toBe(220)
    // 220 / (9/21) = 513.33…, computed in the same order the packer uses.
    expect(layout.placements[0]?.height).toBe(220 / (9 / 21))
    expect(layout.placements[0]?.height).toBeGreaterThan(layout.placements[0]?.width ?? 0)
  })

  it('sizes fixed tiles at exactly the track width, and ignores the ratio entirely', () => {
    const layout = geometry({ ratios: [0.5, 1, 0.5, 1], gridMode: 'fixed' })
    for (const placement of layout.placements) {
      expect(placement.width).toBe(217)
      expect(placement.height).toBe(217)
    }
  })

  it('still squares every cell when the ratios are absurd — 0.05 and 40 must not leak into geometry', () => {
    const absurd = [0.05, 40, 1e-9, 1e9, Number.NaN, -3, 0]
    const layout = geometry({ ratios: absurd, gridMode: 'fixed' })
    expect(layout.placements).toHaveLength(absurd.length)
    expect([...new Set(layout.placements.map((p) => `${p.width}x${p.height}`))]).toEqual(['217x217'])
  })

  it('lays fixed cells out row-major: item 4 is column 0 of the second row', () => {
    const layout = geometry({ ratios: [1, 1, 1, 1, 1, 1, 1, 1], gridMode: 'fixed' })
    const fifth = layout.placements[4]
    expect(fifth?.column).toBe(0)
    expect(fifth?.x).toBe(0)
    expect(fifth?.y).toBe(217 + FIXED_GAP)
    expect(layout.placements[5]?.x).toBe(217 + FIXED_GAP)
  })

  it('reports the fixed wall height as (rows - 1) gutters plus the last row', () => {
    const layout = geometry({ ratios: [1, 1, 1, 1, 1, 1, 1, 1], gridMode: 'fixed' })
    // 8 tiles / 4 tracks = 2 rows ⇒ 1·229 + 217.
    expect(layout.containerHeight).toBe((217 + FIXED_GAP) + 217)
  })

  it('reports a zero height for an empty wall in either mode', () => {
    expect(geometry({ ratios: [], gridMode: 'masonry' }).containerHeight).toBe(0)
    expect(geometry({ ratios: [], gridMode: 'fixed' }).containerHeight).toBe(0)
  })
})

describe('computeGridGeometry — legacy\'s fixed grid', () => {
  it('is a hard 4 tracks at gap 12, whatever the density target or the container', () => {
    // `:root --grid-cols: 4` (`mediavault.css:7`) is never overridden, so the
    // track count is a constant and NOT a function of the density or the width.
    for (const targetWidth of [160, 220, 300]) {
      for (const containerWidth of [1600, 1200, 904, 400]) {
        const layout = geometry({ ratios: [1, 1, 1, 1, 1], gridMode: 'fixed', containerWidth, targetWidth })
        expect(layout.columns).toBe(FIXED_COLUMNS)
        expect(layout.columns).toBe(4)
      }
    }
  })

  it('uses its own 12px gutter, NOT the wall\'s 8', () => {
    const layout = geometry({ ratios: [1, 1, 1, 1], gridMode: 'fixed' })
    expect(FIXED_GAP).toBe(12)
    expect(WALL_GAP).toBe(8)
    // (904 - 3·12) / 4 = 217 exactly, which is only reachable with the 12.
    expect(layout.colWidth).toBe(217)
    expect((904 - 3 * WALL_GAP) / 4).not.toBe(217)
  })

  it('caps a tile at 280px and centres it inside its own track', () => {
    // `justify-items: center` over `max-width: 280px`: at 1600px the tracks are
    // (1600 - 36) / 4 = 391 wide, so every tile is 280 and centred with a
    // (391 - 280) / 2 = 55.5px inset on BOTH sides of its track.
    const layout = geometry({ ratios: [1, 1, 1, 1], gridMode: 'fixed', containerWidth: 1600 })
    expect(layout.colWidth).toBe(391)
    layout.placements.forEach((placement, index) => {
      expect(placement.width).toBe(FIXED_TILE_MAX_WIDTH)
      expect(placement.height).toBe(280)
      expect(placement.x).toBe(index * (391 + FIXED_GAP) + 55.5)
    })
    // The last tile's right edge lands 55.5px short of the container edge.
    const last = layout.placements[3]
    expect((last?.x ?? 0) + (last?.width ?? 0)).toBe(1600 - 55.5)
  })

  it('stacks rows at the TILE pitch, which is not the track pitch once capped', () => {
    // `grid-auto-rows: auto` over centred items: a row is as tall as its tile,
    // so the y pitch is 280 + 12 even though the x pitch is 391 + 12.
    const layout = geometry({ ratios: [1, 1, 1, 1, 1], gridMode: 'fixed', containerWidth: 1600 })
    expect(layout.placements[4]?.y).toBe(280 + FIXED_GAP)
    expect(layout.placements[4]?.x).toBe(55.5)
    expect(layout.containerHeight).toBe((280 + FIXED_GAP) + 280)
  })

  it('centres nothing when the track is narrower than the cap', () => {
    const layout = geometry({ ratios: [1, 1], gridMode: 'fixed' })
    expect(layout.placements[0]?.x).toBe(0)
    expect(layout.placements[1]?.x).toBe(229)
  })
})

describe('computeGridGeometry — objectFit', () => {
  it('pins masonry to cover even when the store asks for contain', () => {
    // The 9:21 top-crop is done by SIZING THE BOX, so cover is not a default
    // here — it is the only value that reveals the top of an over-tall source.
    expect(geometry({ gridMode: 'masonry', fit: 'contain' }).objectFit).toBe('cover')
  })

  it('follows the store in fixed mode, which is the only way contain is reachable', () => {
    expect(geometry({ gridMode: 'fixed', fit: 'contain' }).objectFit).toBe('contain')
    expect(geometry({ gridMode: 'fixed', fit: 'cover' }).objectFit).toBe('cover')
  })
})

describe('computeGridGeometry — the zero-width guard', () => {
  const cases: ReadonlyArray<readonly [string, number]> = [
    ['hidden', 0],
    ['negative', -1],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ]

  for (const [name, containerWidth] of cases) {
    it(`degrades a ${name} container to one finite column`, () => {
      const layout = geometry({ containerWidth })
      expect(layout.columns).toBe(1)
      expect(layout.colWidth).toBe(0)
      // One placement PER ITEM even when nothing can be measured: todo 9
      // renders `ratios.length` tiles and indexes `placements`, so an empty
      // array here would be an undefined-property read at render time.
      expect(layout.placements).toHaveLength(4)
      for (const placement of layout.placements) {
        expect(placement.width).toBe(0)
        expect(placement.height).toBe(0)
        expect(Number.isFinite(placement.x)).toBe(true)
        expect(Number.isFinite(placement.y)).toBe(true)
      }
      // Finite and non-negative is the contract — `NaN` becomes a dropped CSS
      // declaration. Do NOT pin it to 0: four zero-height tiles still stack
      // with a gutter between them, so 4 tiles is 3·8 = 24.
      expect(layout.containerHeight).toBe(3 * WALL_GAP)
    })
  }

  it('stays finite over a corpus shaped like the LIVE one, degenerate ratios included', () => {
    // The demo seed is CUT from this build (`core/data/` ships `media.ts` only),
    // so the corpus is reconstructed from the live DB's MEASURED shape rather than
    // from a mock: 80% portrait 0.6–0.95, a long tail past 1.6, squares, and the
    // 0/0 rows that are NORMAL here (all 85 videos plus one image, per
    // `media_helpers.py:230-236` returning `(0,0)` when PIL fails). `getThumbRatio`
    // is fed real PIXEL SIZES, never a hand-written ratio, so the 9:21 floor is
    // exercised instead of bypassed.
    const pixels: ReadonlyArray<readonly [number, number]> = [
      [1080, 1440], [1080, 1800], [1080, 2520], [1600, 900], [1000, 1000],
      [1080, 12000], [100, 4000], [1920, 1080], [1080, 1920], [0, 0],
      [1, 10000], [2560, 1080], [800, 800], [1080, 1500], [500, 2000],
    ]
    const ratios = pixels.map(([width, height]) => getThumbRatio(width, height))
    for (const gridMode of ['masonry', 'fixed'] as const) {
      const layout = computeGridGeometry({ ratios, containerWidth: 904, targetWidth: 220, gridMode, fit: 'cover' })
      expect(layout.placements).toHaveLength(ratios.length)
      expect(layout.containerHeight).toBeGreaterThan(0)
      expect(Number.isFinite(layout.containerHeight)).toBe(true)
    }
  })
})

describe('resolveTargetWidth — density targets', () => {
  it('maps the three densities onto legacy\'s 160 / 220 / 300', () => {
    expect(DENSITY_TARGET_WIDTH).toEqual({ s: 160, m: 220, l: 300 })
    expect(resolveTargetWidth('s')).toBe(160)
    expect(resolveTargetWidth('m')).toBe(220)
    expect(resolveTargetWidth('l')).toBe(300)
  })

  it('defaults to the ONE table, not a copy of it', () => {
    // `resolveTargetWidth`'s default parameter IS this object, so there is no
    // second literal for the two to drift apart. `gallery.spec.ts` pins the
    // store's re-export to this same object by identity.
    expect(resolveTargetWidth('m')).toBe(DENSITY_TARGET_WIDTH.m)
    expect(resolveTargetWidth('s')).toBe(DENSITY_TARGET_WIDTH.s)
  })

  it('replaces the default map wholesale rather than merging into it', () => {
    expect(resolveTargetWidth('l', { s: 111, m: 222, l: 333 })).toBe(333)
    expect(resolveTargetWidth('m')).toBe(220)
  })
})

/* ── the composable ────────────────────────────────────────────────────────── */

interface ResizeEntryLike {
  readonly contentRect: DOMRectReadOnly
}

function rectOf(width: number): DOMRectReadOnly {
  return { x: 0, y: 0, width, height: 0, top: 0, left: 0, right: width, bottom: 0, toJSON: () => ({}) }
}

/**
 * A `ResizeObserver` that fires only when the spec says so. It fakes the
 * PLATFORM, not the code under test — the composable's own logic runs
 * untouched; only the browser's choice of when to call back is simulated.
 */
class FakeResizeObserver {
  static last: FakeResizeObserver | null = null

  disconnected = false
  observeCount = 0
  private readonly callback: (entries: readonly ResizeEntryLike[]) => void

  constructor(callback: (entries: readonly ResizeEntryLike[]) => void) {
    this.callback = callback
    FakeResizeObserver.last = this
  }

  observe(): void {
    this.observeCount += 1
  }

  unobserve(): void {}

  disconnect(): void {
    this.disconnected = true
  }

  emit(width: number): void {
    // A real ResizeObserver never delivers after `disconnect()`. Honouring that
    // here is what makes the teardown test meaningful: emitting through a
    // disconnected observer would prove nothing about the composable.
    if (this.disconnected) return
    this.callback([{ contentRect: rectOf(width) }])
  }
}

/** Each recompute issues exactly one `requestAnimationFrame`, so this IS the recompute count. */
let recomputes = 0

/** The most recent frame callback, so a spec can run the release by hand. */
let pendingFrame: FrameRequestCallback | null = null

interface GridInputs {
  readonly ratios: Ref<readonly number[]>
  readonly gridMode: Ref<GridMode>
  readonly density: Ref<Density>
  readonly fit: Ref<Fit>
}

interface Harness extends GridInputs {
  readonly layout: GridLayout
  readonly observer: FakeResizeObserver
  readonly container: HTMLElement
  unmount(): void
  emit(width: number): void
}

const SEVEN_RATIOS: readonly number[] = [0.5, 1, 0.5, 1, 1, 0.5, 1, 0.5]

async function mountGridLayout(overrides: Partial<GridInputs> = {}, ratios: readonly number[] = SEVEN_RATIOS): Promise<Harness> {
  const inputs = {
    ratios: shallowRef<readonly number[]>(ratios),
    gridMode: ref<GridMode>('masonry'),
    density: ref<Density>('m'),
    fit: ref<Fit>('cover'),
    ...overrides,
  }

  const created: GridLayout[] = []
  const app = createApp(
    defineComponent({
      setup() {
        const layout = useGridLayout(inputs)
        created.push(layout)
        return () => h('div', { ref: layout.containerRef })
      },
    }),
  )
  const host = document.createElement('div')
  document.body.append(host)
  app.mount(host)
  await nextTick()

  const layout = created[0]
  const container = layout === undefined ? null : layout.containerRef.value
  const observer = FakeResizeObserver.last
  if (layout === undefined || container === null || observer === null) throw new Error('harness did not mount')

  recomputes = 0
  return { ...inputs, layout, observer, container, unmount: () => app.unmount(), emit: (w) => observer.emit(w) }
}

/** Counts `setAttribute` calls on one element — happy-dom queues MutationObserver
 * records on a timer, which `vi.useFakeTimers()` makes unreachable. */
function countAttributeWrites(element: HTMLElement, name: string): string[] {
  const writes: string[] = []
  const original = element.setAttribute.bind(element)
  element.setAttribute = (attribute: string, value: string): void => {
    if (attribute === name) writes.push(value)
    original(attribute, value)
  }
  return writes
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    recomputes += 1
    pendingFrame = callback
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  FakeResizeObserver.last = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('useGridLayout — measuring', () => {
  it('derives columns from the observed container, not the viewport', async () => {
    const harness = await mountGridLayout()
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    // round((1200 + 8) / (220 + 8)) = round(5.298…) = 5, and 5 tracks of 233.6px
    // exactly fill 1200: 5·233.6 + 4·8 = 1168 + 32.
    expect(harness.layout.columns.value).toBe(5)
    expect(harness.layout.colWidth.value).toBe(1168 / 5)
    harness.unmount()
  })

  it('observes the element the container ref resolves to', async () => {
    const harness = await mountGridLayout()
    expect(harness.observer.observeCount).toBe(1)
    harness.unmount()
  })
})

describe('useGridLayout — density changes the column count', () => {
  it('recomputes immediately, without waiting out the resize debounce', async () => {
    const harness = await mountGridLayout()
    harness.emit(1200)
    vi.advanceTimersByTime(200)

    harness.density.value = 's'
    await nextTick()
    // s ⇒ round(1208 / 168) = 7 columns of (1200 - 6·8) / 7 = 1152/7. No timer advanced.
    expect(harness.layout.columns.value).toBe(7)
    expect(harness.layout.colWidth.value).toBe(1152 / 7)

    harness.density.value = 'l'
    await nextTick()
    // l ⇒ round(1208 / 308) = round(3.922…) = 4 columns of 294px.
    expect(harness.layout.columns.value).toBe(4)
    expect(harness.layout.colWidth.value).toBe(294)
    harness.unmount()
  })

  it('leaves fixed mode\'s 4 tracks alone whatever the density is', async () => {
    const harness = await mountGridLayout({ gridMode: ref<GridMode>('fixed') })
    harness.emit(1600)
    vi.advanceTimersByTime(200)
    expect(harness.layout.columns.value).toBe(4)
    expect(harness.layout.colWidth.value).toBe(391)

    for (const density of ['s', 'l', 'm'] as const) {
      harness.density.value = density
      await nextTick()
      expect(harness.layout.columns.value).toBe(4)
      expect(harness.layout.colWidth.value).toBe(391)
    }
    harness.unmount()
  })
})

describe('useGridLayout — the trailing debounce (the resize-stream contract)', () => {
  it('holds the layout constant across a stream of resizes, then changes exactly once', async () => {
    const harness = await mountGridLayout()
    expect(harness.container.getAttribute('data-column-count')).toBe('1')

    // A 350ms collapse: five observations at 70ms intervals, 1440 → 1000. This is
    // literally the sidebar column's width animation above the drawer breakpoint,
    // which is the stream this debounce exists for.
    for (const width of [1400, 1300, 1200, 1100, 1000]) {
      harness.emit(width)
      vi.advanceTimersByTime(70)
      // Sampled DURING the transition: the attribute must not have moved.
      expect(harness.container.getAttribute('data-column-count')).toBe('1')
      expect(recomputes).toBe(0)
    }

    // The loop's last advance already spent 70ms, so 199ms since the final
    // observation lands 1ms short of the window — the exact boundary.
    vi.advanceTimersByTime(129)
    expect(recomputes).toBe(0)

    vi.advanceTimersByTime(1)
    expect(recomputes).toBe(1)
    // round(1008 / 228) = round(4.421…) = 4.
    expect(harness.container.getAttribute('data-column-count')).toBe('4')
    expect(harness.layout.columns.value).toBe(4)
    harness.unmount()
  })

  it('rewrites data-column-count only when the value actually changes', async () => {
    const harness = await mountGridLayout()
    const writes = countAttributeWrites(harness.container, 'data-column-count')

    // Control first, so an empty record list can never pass vacuously: 1200 and
    // 1100 are both 5 columns at target 220, and the first write MUST be seen.
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    expect(writes).toEqual(['5'])

    // Same count, different width — the layout changed, the attribute did not.
    harness.emit(1100)
    vi.advanceTimersByTime(200)
    expect(recomputes).toBe(2)
    expect(writes).toEqual(['5'])
    expect(harness.layout.colWidth.value).toBe((1100 - 32) / 5)
    harness.unmount()
  })

  it('refuses a commit whose width the container has already left', async () => {
    const harness = await mountGridLayout()
    // The container is driven directly rather than through the observer: happy-dom
    // has no layout, so the only way to give `fire()` a live width different from
    // the last observed one is to say what the width is. This asserts the GUARD's
    // behaviour, not happy-dom's geometry.
    let live = 0
    harness.container.getBoundingClientRect = () => ({ width: live }) as DOMRect

    // Firefox left a 375ms hole in a 350ms collapse and the timer fired into it,
    // committing 1239.8 and then repacking again 230ms later. Reproduced here as
    // "the observation said one width and the container is already at another".
    harness.emit(1239.8)
    live = 1248
    vi.advanceTimersByTime(200)

    // The stale width is refused outright: nothing is recomputed from it.
    expect(recomputes).toBe(0)
    expect(harness.layout.columns.value).toBe(1)

    // And the window restarts on the width that IS there, so the next commit is
    // the settled one — one repack for one collapse, not two.
    vi.advanceTimersByTime(200)
    expect(recomputes).toBe(1)
    expect(harness.layout.columns.value).toBe(6)
    expect(harness.container.getAttribute('data-column-count')).toBe('6')
    harness.unmount()
  })

  it('treats an unmeasurable container as no evidence, and commits as it always did', async () => {
    const harness = await mountGridLayout()
    // `live` stays 0: a `display: none` container, a detached one, and happy-dom
    // all measure 0, and none of them is evidence that the last observation is
    // stale. The original debounce behaviour must survive that unchanged.
    harness.emit(1000)
    vi.advanceTimersByTime(200)

    expect(recomputes).toBe(1)
    expect(harness.layout.columns.value).toBe(4)
    harness.unmount()
  })

  it('will not commit while a `width` transition is still running', async () => {
    const harness = await mountGridLayout()
    // The other half of the same defect, and the half a re-measure cannot see: the
    // layout is frozen too, so the live width agrees with the stale observation and
    // only the transition's own play state says the curve is unfinished.
    const real = document.getAnimations
    let running = true
    document.getAnimations = (() =>
      running
        ? [{ playState: 'running', transitionProperty: 'width' }]
        : []) as unknown as typeof document.getAnimations
    try {
      harness.emit(1239.8)
      vi.advanceTimersByTime(200)
      // Still mid-curve: refused, and the window restarted rather than committed.
      expect(recomputes).toBe(0)

      running = false
      vi.advanceTimersByTime(200)
      // Curve over: one commit, on the width that was actually observed. It is
      // round((1239.8 + 8) / 228) = round(5.472…) = 5 — and the observer still owes
      // the final 1248, which lands as its own ordinary recompute.
      expect(recomputes).toBe(1)
      expect(harness.layout.columns.value).toBe(5)
    } finally {
      document.getAnimations = real
    }
    harness.unmount()
  })

  it('ignores animations that are not width transitions', async () => {
    const harness = await mountGridLayout()
    // The portal's mesh field drifts forever (`meshA` 34s `alternate`) and so did
    // this gallery's own ground until 2026-11-14, when it became a static vignette.
    // If any of those could defer a repack, the wall would never repack at all —
    // which is why only a `width` transition counts.
    document.getAnimations = (() => [
      { playState: 'running' },
      { playState: 'running', transitionProperty: 'opacity' },
      { playState: 'running', transitionProperty: 'transform' },
      { playState: 'finished', transitionProperty: 'width' },
    ]) as unknown as typeof document.getAnimations
    harness.emit(1000)
    vi.advanceTimersByTime(200)

    expect(recomputes).toBe(1)
    expect(harness.layout.columns.value).toBe(4)
    harness.unmount()
  })
})

describe('useGridLayout — the container contract', () => {
  it('stamps data-column-count and data-grid-mode on every actual change', async () => {
    const harness = await mountGridLayout()
    harness.emit(904)
    vi.advanceTimersByTime(200)
    expect(harness.container.getAttribute('data-column-count')).toBe('4')
    expect(harness.container.getAttribute('data-grid-mode')).toBe('masonry')

    harness.gridMode.value = 'fixed'
    await nextTick()
    expect(harness.container.getAttribute('data-grid-mode')).toBe('fixed')
    harness.unmount()
  })

  it('holds will-change for one recompute frame and releases it on the next', async () => {
    const harness = await mountGridLayout()
    harness.emit(904)
    vi.advanceTimersByTime(200)
    expect(recomputes).toBe(1)
    expect(harness.container.style.willChange).toBe('transform')

    // Run the frame the composable scheduled. A permanent hint would keep a
    // compositor layer alive for the life of the page.
    pendingFrame?.(0)
    expect(harness.container.style.willChange).toBe('')
    harness.unmount()
  })
})

describe('useGridLayout — fixed mode ignores ratios', () => {
  it('squares every cell for ratios of 0.05 and 40', async () => {
    const harness = await mountGridLayout({ gridMode: ref<GridMode>('fixed') }, [0.05, 40, 0.05, 40, 0.05, 40])
    harness.emit(1076)
    vi.advanceTimersByTime(200)

    expect(harness.layout.objectFit.value).toBe('cover')
    expect(harness.layout.columns.value).toBe(4)
    // (1076 - 3·12) / 4 = 260 exactly, and 260 is under the 280 cap, so the
    // tile is the full track and `justify-items: center` has nothing to do.
    expect(harness.layout.colWidth.value).toBe(260)
    expect([...new Set(harness.layout.placements.value.map((p) => p.height))]).toEqual([260])
    harness.unmount()
  })

  it('reports contain for a contain fit in fixed mode, and masonry ignores it', async () => {
    const harness = await mountGridLayout({ gridMode: ref<GridMode>('fixed'), fit: ref<Fit>('contain') })
    harness.emit(1076)
    vi.advanceTimersByTime(200)
    expect(harness.layout.objectFit.value).toBe('contain')

    harness.gridMode.value = 'masonry'
    await nextTick()
    expect(harness.layout.objectFit.value).toBe('cover')
    harness.unmount()
  })
})

describe('useGridLayout — teardown', () => {
  it('drops a debounce that was still pending when the wall unmounted', async () => {
    const errors: unknown[][] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => errors.push(args))

    const harness = await mountGridLayout()
    expect(harness.layout.columns.value).toBe(1)

    // No `advanceTimersByTime`: the 200ms debounce is armed and pending.
    harness.emit(1200)
    harness.unmount()
    expect(harness.layout.containerRef.value).toBeNull()
    expect(harness.observer.disconnected).toBe(true)

    vi.advanceTimersByTime(2000)
    expect(recomputes).toBe(0)
    expect(harness.layout.columns.value).toBe(1)
    expect(errors).toEqual([])
  })

  it('stops receiving observations once the observer is disconnected', async () => {
    const harness = await mountGridLayout()
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    expect(harness.layout.columns.value).toBe(5)
    recomputes = 0

    harness.unmount()
    harness.emit(900)
    vi.advanceTimersByTime(2000)
    expect(recomputes).toBe(0)
    expect(harness.layout.columns.value).toBe(5)
  })
})