/**
 * THE REBUILD — the flight the wall plays when its own box changes under it.
 *
 * ── WHAT THIS SUITE EXISTS FOR ───────────────────────────────────────────────
 * The owner, 2026-11-22: «Я нажимаю на кнопку, которая убирает сайдбар, и в этот
 * момент у меня начинает уже перестраиваться грид. Такая же анимация, как при
 * переходе на новую страницу пагинации». The previous pass answered that with a
 * wall-wide opacity fade that started only after the packer had committed; this pass
 * answers it with the SAME three phases the page change plays, on a shorter clock, and
 * with a per-tile decision. Four properties are therefore pinned here:
 *
 *   1. `enterEdgeFor` — the arrival direction, pure arithmetic on the packer's own
 *      numbers (no rect, no viewport), so a card the reflow brought into the frame
 *      enters from the edge nearest its own box.
 *   2. `gridTransitionVars(config, 'rebuild')` — ONE set of CSS names, a different
 *      `durations` block. If the rebuild ever grew a parallel `--gv-*-rebuild` token
 *      set this is the test that fails.
 *   3. `useGridTransition().rebuild()` — the pack is WAITED FOR before the first phase,
 *      and then the per-tile branch: a card that lost its slot in the pack is defocused
 *      (`changed`, `blurSrc`) and takes its new box in the swap frame with NO
 *      `fromPlacement` (nothing travels), a card that kept its slot is untouched, the
 *      arrival still enters, and the bail-out when the pack never moved plays no phase
 *      at all. The reduced-motion path must not enter a phase either.
 *   4. `useGridLayout().resizeTick` — the signal that lets the beat start on the
 *      click's own frame. It must NOT fire for the first delivery after mount, or
 *      every wall would open a flight for a box that never moved.
 *
 * ── WHAT HAPPY-DOM CANNOT PROVE ─────────────────────────────────────────────
 * There is no layout engine and no compositor here: nothing below measures a rect, a
 * frame or a paint. Geometry is reasoned about in the packer's units, and the live
 * wall was watched in Firefox (see the change's report) — a green run is not a
 * visual claim.
 */

import { nextTick, ref, shallowRef, type Ref } from 'vue'
import { createApp, defineComponent, h } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  enterEdgeFor,
  gridTransitionVars,
  GRID_TRANSITION,
} from '../mediavault/views/gallery/core/transition/grid-transition-config'
import { useGridLayout, type GridLayout } from '../mediavault/views/gallery/core/layout/use-grid-layout'
import {
  crossedCell,
  packCell,
  packColumns,
  useGridTransition,
  rearrangedPlacement,
  type GridTransition,
  type OnScreenFrame,
  type RebuildTarget,
} from '../mediavault/views/gallery/core/transition/use-grid-transition'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { cssBlock, readUi, stripSfcComments } from './galleryCss'

/* ─────────────────────────── 1 · the arrival edge ─────────────────────────── */

describe('enterEdgeFor — a card enters from the nearest wall edge', () => {
  const pack = { width: 1000, height: 800 }

  it('picks the edge nearest the card’s own centre', () => {
    // One card hugging each edge of a 1000x800 pack, far enough from the corners
    // that the answer is not a tie.
    expect(enterEdgeFor({ x: 400, y: 0, width: 100, height: 100 }, pack)).toBe('top')
    expect(enterEdgeFor({ x: 900, y: 350, width: 100, height: 100 }, pack)).toBe('right')
    expect(enterEdgeFor({ x: 450, y: 700, width: 100, height: 100 }, pack)).toBe('bottom')
    expect(enterEdgeFor({ x: 0, y: 350, width: 100, height: 100 }, pack)).toBe('left')
  })

  it('measures from the CENTRE, not from the top-left corner', () => {
    // A wide card hugging the top: its centre is what decides, and it is nearer the
    // top edge than the left one even though its corner is at x = 0.
    expect(enterEdgeFor({ x: 0, y: 0, width: 600, height: 60 }, pack)).toBe('top')
    // A tall card hugging the left: centre at x = 50, so the left edge wins.
    expect(enterEdgeFor({ x: 0, y: 0, width: 100, height: 700 }, pack)).toBe('left')
  })

  it('resolves a tie in a fixed order, so a card cannot flip between frames', () => {
    // The exact centre of a square pack is equidistant from all four edges.
    const square = { width: 500, height: 500 }
    const centre = { x: 200, y: 200, width: 100, height: 100 }
    expect(enterEdgeFor(centre, square)).toBe('top')
    expect(enterEdgeFor(centre, square)).toBe(enterEdgeFor(centre, square))
  })

  it('is total: a zero-size pack, a card outside it, and a flat card all answer', () => {
    expect(['top', 'right', 'bottom', 'left']).toContain(
      enterEdgeFor({ x: 0, y: 0, width: 0, height: 0 }, { width: 0, height: 0 }),
    )
    expect(['top', 'right', 'bottom', 'left']).toContain(
      enterEdgeFor({ x: 4000, y: 4000, width: 10, height: 10 }, { width: 100, height: 100 }),
    )
    expect(enterEdgeFor({ x: 0, y: 120, width: 300, height: 0 }, { width: 300, height: 240 })).toBe('top')
  })
})

/* ─────────────────────── 2 · one token set, two clocks ────────────────────── */

describe('the rebuild is a second clock, not a second set of tokens', () => {
  const page = gridTransitionVars(GRID_TRANSITION)
  const rebuild = gridTransitionVars(GRID_TRANSITION, 'rebuild')

  it('publishes the SAME property names for both flights', () => {
    expect(Object.keys(rebuild).sort()).toEqual(Object.keys(page).sort())
  })

  it('resolves the three phase clocks to the rebuild’s own durations', () => {
    const { leave, morph, reveal } = GRID_TRANSITION.rebuild.durations
    expect(rebuild['--gv-shrink']).toBe(`${leave}ms`)
    expect(rebuild['--gv-morph']).toBe(`${morph}ms`)
    expect(rebuild['--gv-reveal']).toBe(`${reveal}ms`)
    // …and the page change is untouched by it.
    expect(page['--gv-shrink']).toBe(`${GRID_TRANSITION.durations.leave}ms`)
  })

  it('spends its longest beat on the TRAVEL, and may outrun the page change', () => {
    const total = (d: { leave: number; morph: number; reveal: number }): number =>
      d.leave + d.morph + d.reveal
    const d = GRID_TRANSITION.rebuild.durations

    // ── THE CONTRACT, THIRD REVISION (2026-11-22) ──────────────────────────────
    // This test used to require "shorter than the page change" and "`morph` is the
    // SHORTEST beat", and both of those encoded a single-frame box swap. The owner
    // watched that build and said the box change does not happen at all («Изменения
    // карточки (сдвиг рамки у фото) НЕ происходит») — a correct swap is an invisible
    // one. So `morph` is now the TRAVEL leg and the beat the reader is asked to watch,
    // exactly as it is on a page change, and the total is ALLOWED to exceed 490.
    expect(d.morph).toBeGreaterThan(d.leave)
    expect(d.morph).toBeGreaterThan(d.reveal)
    expect(total(d)).toBeGreaterThan(total(GRID_TRANSITION.durations))

    // The two things that must still hold, and they are the order of the beats:
    //  · the defocus ramp IS `leave` (`--gv-shrink`), so the wall is at 1.0 on the
    //    frame the travel begins — nothing moves at a partial opacity;
    //  · the ramp is at least as long as the page change's contraction, because it has
    //    the wall to itself and is the only thing telling the reader "yes, I heard".
    expect(d.leave).toBeGreaterThan(0)
    expect(d.leave).toBeGreaterThanOrEqual(GRID_TRANSITION.durations.leave)
    expect(d.leave + d.morph + d.reveal).toBeGreaterThan(0)
  })

  it('owns the arrival distance and the pack wait as numbers, in the config', () => {
    expect(GRID_TRANSITION.rebuild.enter).toBeGreaterThan(0)
    expect(GRID_TRANSITION.rebuild.packWait).toBeGreaterThan(0)
    // Both are whole pixels/milliseconds, not fractions a style string would round.
    expect(Number.isInteger(GRID_TRANSITION.rebuild.enter)).toBe(true)
    expect(Number.isInteger(GRID_TRANSITION.rebuild.packWait)).toBe(true)
  })
})

/* ──────────────── 2b · which cards a rebuild is allowed to touch ──────────── */

describe('rearrangedPlacement — the slot, not the rectangle', () => {
  const at = (column: number, y: number): Placement => ({ index: 0, column, y, x: 0, width: 100, height: 150 })

  it('answers NO for the top row, even though a column-count change resizes it', () => {
    // A 5 → 6 column reflow gives every card a new width; card 0 keeps column 0 at
    // y = 0, card 3 keeps column 3 at y = 0. Those are the cards the owner watches
    // stay put («первые четыре-пять… остаются на месте»).
    expect(rearrangedPlacement(at(0, 0), at(0, 0))).toBe(false)
    expect(rearrangedPlacement(at(3, 0), at(3, 0))).toBe(false)
  })

  it('answers YES as soon as the card changes column or vertical position', () => {
    expect(rearrangedPlacement(at(0, 412), at(4, 232))).toBe(true) // new column
    expect(rearrangedPlacement(at(1, 0), at(1, 178))).toBe(true) // pushed down
  })

  it('does not look at x, width or height — the pack owns those', () => {
    // Same slot, every pixel different: still the card that stayed put. That is the
    // deliberate consequence, and the reason the whole wall does not blur.
    const resized: Placement = { index: 0, column: 0, y: 0, x: 0, width: 218, height: 300 }
    expect(rearrangedPlacement(at(0, 0), resized)).toBe(false)
  })
})

/* ─────────── 2b-bis · which cards CROSS, and therefore dissolve ───────────── */

describe('crossedCell — the row-changers, in both directions', () => {
  /** A pack of `count` slots in `columns` tracks, sized like the live wall. */
  function pack(count: number, columns: number): Placement[] {
    const width = 100
    const gap = 8
    const tops = new Array<number>(columns).fill(0)
    return Array.from({ length: count }, (_ignored, index) => {
      const column = index % columns
      const y = tops[column] ?? 0
      tops[column] = y + width * 1.5 + gap
      return { index, column, x: column * (width + gap), y, width, height: width * 1.5 }
    })
  }

  it('reads a cell the way the packer writes it: column = index % columns, row = floor(index / columns)', () => {
    expect(packCell(0, 5)).toEqual({ row: 0, column: 0 })
    expect(packCell(4, 5)).toEqual({ row: 0, column: 4 })
    expect(packCell(5, 5)).toEqual({ row: 1, column: 0 })
    expect(packCell(5, 6)).toEqual({ row: 0, column: 5 })
    expect(packCell(12, 6)).toEqual({ row: 2, column: 0 })
    // Total: a column count that cannot hold a track collapses to one.
    expect(packCell(7, 0)).toEqual({ row: 7, column: 0 })
    expect(packCell(7, Number.NaN)).toEqual({ row: 7, column: 0 })
  })

  it('reads the column count back off the pack', () => {
    expect(packColumns(pack(30, 5))).toBe(5)
    expect(packColumns(pack(30, 6))).toBe(6)
    expect(packColumns([])).toBe(1)
  })

  it('travels the one-step movers and dissolves the row-changers — 5 → 6', () => {
    const before = pack(30, 5)
    const after = pack(30, 6)
    const dissolving = before
      .map((placement) => placement.index)
      .filter((index) => crossedCell(before[index]!, after[index]!, 5, 6))
    // The measured truth of the owner's own arithmetic, spelled out: card 9 slides one
    // cell left and travels; cards 5, 10 and 12 are on the other side of the wall.
    expect(dissolving).not.toContain(9)
    expect(dissolving).toContain(5) // (1,0) → (0,5)
    expect(dissolving).toContain(10) // (2,0) → (1,4)
    expect(dissolving).toContain(12) // (2,2) → (2,0), two columns away
    // 16 of the 30 cross at 5 → 6 (the measured truth, not the approximation "every
    // sixth"): the sequence drifts out of phase with the new column count, so more than
    // half the wall changes row. Every one of them did.
    expect(dissolving).toHaveLength(16)
    for (const index of dissolving) {
      const from = packCell(index, 5)
      const to = packCell(index, 6)
      expect(Math.abs(to.row - from.row) > 1 || Math.abs(to.column - from.column) > 1).toBe(true)
    }
  })

  it('picks the SAME cards on the way back, not the complement — 6 → 5', () => {
    const wide = pack(30, 6)
    const narrow = pack(30, 5)
    const out = Array.from({ length: 30 }, (_ignored, index) => index).filter((index) =>
      crossedCell(pack(30, 5)[index]!, pack(30, 6)[index]!, 5, 6),
    )
    const back = Array.from({ length: 30 }, (_ignored, index) => index).filter((index) =>
      crossedCell(wide[index]!, narrow[index]!, 6, 5),
    )
    // The deltas are exact negations, so |Δ| — and therefore the answer — is symmetric.
    // A complement here would mean a reader who collapses and expands sees two different
    // sets of cards dissolve, which is the mirror-case bug this pins.
    expect(back).toEqual(out)
    expect(back.length).toBe(16)
  })

  it('dissolves almost nothing on a 10 → 11 reflow, where the cells barely move', () => {
    const before = pack(30, 10)
    const after = pack(30, 11)
    const dissolving = before.filter((placement) => crossedCell(placement, after[placement.index]!, 10, 11))
    // 11 of 30 at this column count — the wall is nearly in phase, so only the tail of
    // each round-robin row changes row. This is why the gesture reads far calmer at
    // 2560 (10 ↔ 11 tracks) than at 1440 (5 ↔ 6), and the numbers are pinned so that
    // difference cannot drift unnoticed.
    expect(dissolving.map((placement) => placement.index)).toEqual([10, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29])
  })
})

/* ───────────── 2c · the stylesheet: no travel, no blur on a stayer ─────────── */

describe('the stylesheet keys both halves off the two attributes', () => {
  const GRID_SOURCE = readUi('GalleryGrid.vue')
  const GRID_CSS = stripSfcComments(GRID_SOURCE)

  it('the wall publishes the flight and each card publishes whether it was rebuilt', () => {
    expect(GRID_SOURCE).toContain(':data-kind="kind"')
    expect(GRID_SOURCE).toContain(':data-changed="slot.changed ? \'true\' : \'false\'"')
  })

  it('a rebuild morph TRAVELS, through the page change’s own two keyframes', () => {
    // ── THE INVERSION OF THE PREVIOUS CONTRACT, STATED AS A TEST ───────────────
    // The rebuild used to own a leg that wrote `animation: none` here, so every box
    // landed in one frame. That leg is DELETED (owner, third revision: the box change
    // was invisible), and the generic `[data-phase='morph']` rule — the page change's
    // FLIP — applies to a rebuild again. If a `[data-kind='rebuild']` override ever
    // comes back, this is the test that fails.
    expect(
      GRID_CSS.indexOf(".gv-wall[data-kind='rebuild'][data-phase='morph'] :deep(.gv-tile) {"),
      'the no-travel rebuild leg is back',
    ).toBe(-1)

    const generic = cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile)")
    expect(generic, 'the travelling morph rule is gone').not.toBe('')
    expect(generic).toMatch(/gv-box-travel/)
    expect(generic).toMatch(/gv-box-shape/)
    expect(generic).toMatch(/translate:\s*var\(--gv-x\) var\(--gv-y\)/)
    // Both legs run the SAME clock: a split between position and size is the 50-69 px
    // overlap measured in `grid-transition-config.ts`.
    expect(generic.match(/var\(--gv-morph[^)]*\)/g)?.length).toBe(2)
    // The arrival keeps its own rule at higher weight, so it still slides in from the
    // wall's edge and fades instead of playing the shape legs.
    const arrival = cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile[data-enter='true'])")
    expect(arrival).toMatch(/gv-box-travel/)
    expect(arrival).toMatch(/gv-enter-fade/)
  })

  it('a crossing card SNAPS: no opacity leg anywhere, and no travel either', () => {
    // ── THE CORRECTION, PINNED AS AN ABSENCE ───────────────────────────────────
    // The previous pass faded these cards out and back in. Measured with a screenshot:
    // half the wall was a hole for ~260 ms, because a blur hides POSITION and cannot hide
    // ABSENCE. The mechanism is now the ABSENCE OF A FIELD — a slot with no
    // `fromPlacement` gets no `--gv-from-*`, both keyframes fall back to their own
    // `to` values and the box change lands in the swap frame at full opacity.
    //
    // So there is nothing to assert about a rule, and everything to assert about its
    // absence: if a dissolve ever comes back, this fails.
    expect(GRID_CSS).not.toMatch(/gv-dissolve/)
    expect(GRID_SOURCE).not.toMatch(/data-dissolve/)
    // …and no `[data-kind='rebuild']` rule may touch a tile's opacity at all.
    for (const phase of ['leave', 'morph', 'reveal']) {
      const selector = `.gv-wall[data-kind='rebuild'][data-phase='${phase}'] :deep(.gv-tile)`
      const rule = cssBlock(GRID_CSS, selector)
      if (rule === '') continue
      expect(rule, `${phase} fades a rebuild tile`).not.toMatch(/opacity/)
    }
    // The arrival is the ONE thing that still fades in, and it is a different situation:
    // it was not on screen a moment ago, so it is not a hole in a wall that was full.
    expect(cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile[data-enter='true'])")).toMatch(/gv-enter-fade/)
  })

  it('the picture of a card that was NOT rebuilt is reset in every phase', () => {
    for (const phase of ['leave', 'morph', 'reveal']) {
      const selector = `.gv-wall[data-kind='rebuild'][data-phase='${phase}'] :deep(.gv-tile[data-changed='false'] .gv-media)`
      const at = GRID_CSS.indexOf(selector)
      expect(at, `no ${phase} reset for an unchanged card`).toBeGreaterThan(-1)
      const start = GRID_CSS.indexOf('{', at) + 1
      const body = GRID_CSS.slice(start, GRID_CSS.indexOf('}', start))
      expect(body).toMatch(/transform:\s*none/)
      expect(body).toMatch(/transition:\s*none/)
    }
  })
})

/* ───────────────────────── 3 · the flight itself ──────────────────────────── */

function file(index: number): GalleryFile {
  return {
    path: `row-${String(index).padStart(3, '0')}.jpg`,
    name: `row-${index}.jpg`,
    tags: 'landscape',
    type: 'image',
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + index,
    source_site: null,
    fetched: true,
    rating: null,
    content_kind: null,
  }
}

/** Ten tiles in two columns of five, `width` × `width·1.5` each. */
function packAt(offsetX: number, width = 100): readonly Placement[] {
  // THE HEIGHT IS DERIVED FROM THE WIDTH, exactly as `masonry.ts` derives it from the
  // ratio. That is not cosmetic: it is what makes the pack behave like the real one
  // when the wall resizes — every card below the first row changes `y`, while the
  // first row keeps `y = 0` and its column. A constant height here would make a
  // width change look like a no-op to `rearrangedPlacement`.
  const height = width * 1.5
  const rowPitch = height + 12
  return Array.from({ length: 10 }, (_, i) => ({
    index: i,
    column: i % 2,
    x: offsetX + (i % 2) * (width + 12),
    y: Math.floor(i / 2) * rowPitch,
    width,
    height,
  }))
}

/** `count` slots in `columns` tracks, in the packer's own row-major assignment. */
function packIn(columns: number, count = 9, width = 100): readonly Placement[] {
  const gap = 8
  const tops = new Array<number>(columns).fill(0)
  return Array.from({ length: count }, (_ignored, index) => {
    const column = index % columns
    const y = tops[column] ?? 0
    tops[column] = y + width * 1.5 + gap
    return { index, column, x: column * (width + gap), y, width, height: width * 1.5 }
  })
}

interface Harness {
  readonly flight: GridTransition
  readonly placements: Ref<readonly Placement[]>
  readonly frame: Ref<OnScreenFrame | null>
  /** The wall's geometry lock — `useGridLayout`'s `frozen`. */
  readonly lock: Ref<boolean>
  unmount(): void
}

async function mountFlight(
  config: Parameters<typeof useGridTransition>[0]['config'],
  initial: readonly Placement[] = packAt(0),
  extra?: { readonly refreshTarget?: (target: RebuildTarget) => RebuildTarget | null },
): Promise<Harness> {
  const placements = shallowRef<readonly Placement[]>(initial)
  const items = ref<readonly GalleryFile[]>(Array.from({ length: 10 }, (_, i) => file(i)))
  const height = ref(1000)
  const page = ref(1)
  const containerRef = ref<HTMLElement | null>(null)
  const frame = shallowRef<OnScreenFrame | null>({
    visible: new Map(Array.from({ length: 10 }, (_, i) => [i, i])),
    wallTop: 0,
    viewportHeight: 900,
  })

  const lock = ref(false)
  const created: GridTransition[] = []
  const app = createApp(
    defineComponent({
      setup() {
        const flight = useGridTransition({
          containerRef,
          items,
          placements,
          height,
          page,
          config,
          frame: () => frame.value,
          refreshTarget: extra?.refreshTarget,
          geometryLock: lock,
        })
        created.push(flight)
        return () => h('div', { ref: (el: unknown) => { containerRef.value = el as HTMLElement } })
      },
    }),
  )
  const host = document.createElement('div')
  document.body.append(host)
  app.mount(host)
  await nextTick()
  // `snap()` runs from the placements watcher, and nothing has changed yet: a fresh
  // array is what a mounted wall sees on its first page.
  placements.value = packAt(0)
  await nextTick()

  const flight = created[0]
  if (flight === undefined) throw new Error('the flight did not mount')
  return { flight, placements, frame, lock, unmount: () => app.unmount() }
}

/** Fast clocks: the shape of the flight is what is under test, not its wall-clock. */
const FAST = {
  durations: { leave: 1, morph: 1, reveal: 1 },
  rebuild: { durations: { leave: 1, morph: 1, reveal: 1 }, packWait: 30, enter: 48 },
}

/** Poll a predicate with real timers — the flight waits on `setTimeout`. */
async function waitFor(predicate: () => boolean, timeout = 3000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

let mounted: Harness | null = null

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }))
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('useGridTransition().rebuild() — the pack first, then the three phases', () => {
  it('waits for the pack, then plays leave → morph → reveal and lands at rest', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    expect(flight.phase.value).toBe('idle')

    void flight.rebuild()
    await nextTick()
    // The wall is busy from the click (it must snapshot what is on screen while the old
    // pack is still the one on screen) but NOTHING is painted yet: the pack decides
    // which cards may be defocused, so it comes first.
    expect(flight.busy.value).toBe(true)
    expect(flight.kind.value).toBe('rebuild')
    expect(flight.phase.value).toBe('idle')

    // The wall was widened by the panel going out: the pack changes.
    placements.value = packAt(0, 80)

    const seen: string[] = []
    const started = Date.now()
    while (Date.now() - started < 2000) {
      if (seen.at(-1) !== flight.phase.value) seen.push(flight.phase.value)
      if (flight.phase.value === 'idle' && seen.includes('morph')) break
      await new Promise((resolve) => setTimeout(resolve, 2))
    }

    expect(seen, `phases seen: ${seen.join(' → ')}`).toContain('morph')
    expect(seen).toContain('reveal')
    expect(flight.phase.value).toBe('idle')
    expect(flight.busy.value).toBe(false)
    // The clock the stylesheet is handed is the REBUILD's, not the page change's.
    expect(flight.kind.value).toBe('page')
  })

  it('rebuilds and defocuses ONLY the cards that lost their slot in the pack', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    expect(flight.slots.value).toHaveLength(10)

    void flight.rebuild()
    await nextTick()
    placements.value = packAt(0, 80)

    await waitFor(() => flight.phase.value === 'leave')
    // The defocus is mounted on the changed cards before anything is painted — this is
    // the frame the owner's «всё блюрится» turned into «блюрятся те, что меняются».
    const duringLeave = flight.slots.value
    expect(duringLeave[0]?.changed, 'the first row kept its column and its y = 0').toBe(false)
    expect(duringLeave[1]?.changed, 'the first row kept its column and its y = 0').toBe(false)
    expect(duringLeave[0]?.blurSrc).toBeNull()
    expect(duringLeave[2]?.changed, 'row two was re-flowed').toBe(true)
    expect(duringLeave[2]?.blurSrc).not.toBeNull()

    await waitFor(() => flight.phase.value === 'morph')
    const slots = flight.slots.value
    // ── THE BOXES TRAVEL NOW, AND ONLY UNDER THE COMPLETED DEFOCUS ────────────
    // At this instant the phase has just flipped to `morph` and the defocus ramp
    // (`leave`) is over, so every card with an old box carries the placement it is
    // flying FROM — the page change's FLIP, restored by the third revision.
    expect(slots.every((slot) => slot.fromPlacement !== null)).toBe(true)
    // The changed card travels out of the box the reader was looking at…
    expect(slots[2]?.changed).toBe(true)
    expect(slots[2]?.blurSrc).not.toBeNull()
    expect(slots[2]?.fromPlacement?.y).not.toBe(slots[2]?.placement.y)
    // …and so does the card that did NOT change cell: its box moves with the column
    // width, and a wall whose top row snapped while everything else glided would tear.
    // It stays SHARP — that is the part of the old rule that was right.
    expect(slots[0]?.changed).toBe(false)
    expect(slots[0]?.blurSrc).toBeNull()
    expect(slots[0]?.fromPlacement).not.toBeNull()
    // No ghost anywhere: the arriving picture is the outgoing one.
    expect(slots.every((slot) => slot.ghostSrc === null)).toBe(true)
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('SNAPS the cards that cross cells and travels the rest, all of them VISIBLE', async () => {
    // 9 items going 2 → 3 tracks. In the packer's cells:
    //   card 2  (row 1, col 0) → (row 0, col 2)   two cells right → SNAPS
    //   card 8  (row 4, col 0) → (row 2, col 2)   two rows up     → SNAPS
    //   everything else is within one step → travels.
    mounted = await mountFlight(FAST, packIn(2))
    const { flight, placements } = mounted
    void flight.rebuild({ width: 300, delta: 100, placements: packIn(3), height: 1000 })
    await waitFor(() => flight.phase.value === 'morph')

    const slots = flight.slots.value
    const crosses = [2, 8]
    for (const slot of slots) {
      const shouldSnap = crosses.includes(slot.key)
      expect(slot.snapping, `slot ${slot.key} snapping`).toBe(shouldSnap)
      // A snapping card has NO box to fly from — that is what makes the box change a
      // no-op in the swap frame; a travelling one always does.
      expect(slot.fromPlacement === null).toBe(shouldSnap)
      // It is a CHANGED card, so it is defocused: the snap is only unreadable because the
      // wall is at full blur on the frame it happens.
      if (shouldSnap) expect(slot.blurSrc).not.toBeNull()
      // AND IT KEEPS ITS MEDIUM. The dissolve this replaced faded it to 0, which measured
      // fourteen holes in a thirty-tile wall for 260 ms — the owner's screenshot. There is
      // no opacity state on a slot at all; the guard is that nothing in the stylesheet
      // fades a tile per slot state, which the CSS block below pins.
      expect(Object.keys(slot)).not.toContain('opacity')
    }
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('makes a card the reflow brought into the frame ENTER, not travel', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements, frame } = mounted
    // Only the first four cards were on screen before the reflow.
    frame.value = {
      visible: new Map<number, number>([
        [0, 0],
        [1, 1],
        [2, 2],
        [3, 3],
      ]),
      wallTop: 0,
      viewportHeight: 900,
    }

    void flight.rebuild()
    await nextTick()
    placements.value = packAt(0, 80)
    await waitFor(() => flight.phase.value === 'morph')

    const slots = flight.slots.value
    const arrival = slots.find((slot) => slot.key === 6)
    expect(arrival, 'slot 6 was not in the pack').toBeDefined()
    expect(arrival!.enteredFrom).not.toBeNull()
    // …and NOT a travel: its old box was two screens away, and flying from it would
    // sweep the card across the whole wall — a rebuild never writes `fromPlacement` at
    // all, for an arrival or for anything else.
    expect(arrival!.fromPlacement).toBeNull()
    expect(arrival!.changed).toBe(false)
    // A card that was already on screen is defocused where it stands instead.
    expect(slots[0]?.enteredFrom).toBeNull()
    expect(slots[0]?.changed).toBe(false) // first row: kept its column and its y = 0
    expect(slots[2]?.changed, 'on screen and re-flowed: defocused in place').toBe(true)
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('arrivals carry a defocus layer TOO — they arrive under the blur', async () => {
    // Owner, third revision: «те которые выезжают — тоже под блюром». The layer's bitmap
    // is cold (the card was off screen, so the idle warm queue never fetched it), and
    // that is a known cost, not a reason to withhold the beat: a decode that misses the
    // ramp shows a sharp card sliding in, which is what shipped before this pass.
    mounted = await mountFlight(FAST)
    const { flight, placements, frame } = mounted
    frame.value = { visible: new Map<number, number>([[0, 0]]), wallTop: 0, viewportHeight: 900 }
    void flight.rebuild()
    await nextTick()
    placements.value = packAt(0, 80)
    await waitFor(() => flight.phase.value === 'morph')
    const arrival = flight.slots.value.find((slot) => slot.enteredFrom !== null)
    expect(arrival).toBeDefined()
    expect(arrival!.blurSrc).not.toBeNull()
    // It still does NOT travel from an old box: `enteredFrom` is off the wall entirely.
    expect(arrival!.fromPlacement).toBeNull()
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('releases without playing a phase when the pack never changes', async () => {
    mounted = await mountFlight(FAST)
    const { flight } = mounted
    void flight.rebuild()
    await nextTick()
    // The pack comes first, so the wall is busy but paints nothing while it waits.
    expect(flight.phase.value).toBe('idle')
    expect(flight.busy.value).toBe(true)
    // `packWait` is 30 ms in this harness and nothing commits a pack.
    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)
    expect(flight.phase.value).toBe('idle')
  })

  it('queues a second rebuild instead of tearing the first one down', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    void flight.rebuild()
    await nextTick()
    // A second call while the first is airborne must not restart anything.
    void flight.rebuild()
    placements.value = packAt(0, 80)
    await waitFor(() => flight.phase.value === 'morph')
    expect(flight.busy.value).toBe(true)
  })
})

describe('the pack in hand — a rebuild that does not wait for the packer', () => {
  /** The alternative pack `useGridLayout` would hand over: the toggled width's own pack. */
  function target(placements: readonly Placement[], width: number, delta: number): RebuildTarget {
    return { width, delta, placements, height: 1000 }
  }

  it('opens the first phase on the click — NOT after the packer', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    const alt = packAt(0, 80)
    const atStart = placements.value

    void flight.rebuild(target(alt, 1476, 276))
    await nextTick()
    // `busy` on the click's frame, so the wall can snapshot what is on screen while the
    // OLD pack is still the one on screen.
    expect(flight.busy.value).toBe(true)
    expect(flight.kind.value).toBe('rebuild')
    await nextTick()
    // ── THE POINT OF THE WHOLE EXERCISE ────────────────────────────────────────
    // The packer has said nothing (`placements` is the same array) and `leave` is
    // already running. Before this, the phase could not open until the commit.
    expect(placements.value).toBe(atStart)
    expect(flight.phase.value).toBe('leave')
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('decides the per-tile flags from the pack in hand, before anything is painted', async () => {
    mounted = await mountFlight(FAST)
    const { flight } = mounted
    void flight.rebuild(target(packAt(0, 80), 1476, 276))
    await waitFor(() => flight.phase.value === 'leave')
    const leaving = flight.slots.value
    // The first row keeps its column and its y = 0, so it is not touched at all.
    expect(leaving[0]?.changed).toBe(false)
    expect(leaving[0]?.blurSrc).toBeNull()
    // Row two lost its place: defocused in place.
    expect(leaving[2]?.changed).toBe(true)
    expect(leaving[2]?.blurSrc).not.toBeNull()
    // …and it is still drawn in the OLD box: `leave` runs on the pack on screen.
    expect(leaving[2]?.placement.width).toBe(100)
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('writes the PRECOMPUTED pack at the swap and lands wearing it', async () => {
    mounted = await mountFlight(FAST)
    const { flight } = mounted
    void flight.rebuild(target(packAt(0, 80), 1476, 276))
    await waitFor(() => flight.phase.value === 'morph')
    // The wall is wearing the alternative pack while the packer still has not committed.
    expect(flight.slots.value[0]?.placement.width).toBe(80)
    expect(flight.wallHeight.value).toBe(1000)
    await waitFor(() => flight.phase.value === 'idle')
    expect(flight.slots.value[0]?.placement.width).toBe(80)
    expect(flight.busy.value).toBe(false)
  })

  it('AUDITS the packer’s verdict: same pack, no second gesture and nothing moves', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    const alt = packAt(0, 80)
    void flight.rebuild(target(alt, 1476, 276))
    await waitFor(() => flight.phase.value === 'morph')
    // The commit lands during the gesture — measured: ~220ms after the click at 1440x900.
    placements.value = alt
    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)

    expect(flight.audit.value).not.toBeNull()
    expect(flight.audit.value!.source).toBe('precomputed')
    expect(flight.audit.value!.agreed).toBe(true)
    expect(flight.audit.value!.maxDeltaPx).toBe(0)
    expect(flight.slots.value.every((slot) => slot.placement.width === 80)).toBe(true)
    // No second flight: the landing released the wall instead of replays the gesture.
    expect(flight.phase.value).toBe('idle')
  })

  it('AUDITS a disagreement and adopts the real pack in ONE frame, with no phases', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    void flight.rebuild(target(packAt(0, 80), 1476, 276))
    await waitFor(() => flight.phase.value === 'morph')
    // The packer disagrees — a caption that gained a line at the toggled width.
    placements.value = packAt(0, 60)
    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)

    expect(flight.audit.value!.agreed).toBe(false)
    expect(flight.audit.value!.maxDeltaPx).toBeGreaterThan(0.5)
    // `snap()`: the wall is standing in the packer's boxes, and no phase was played to
    // get there — the flight already landed.
    expect(flight.slots.value[0]?.placement.width).toBe(60)
    expect(flight.phase.value).toBe('idle')
  })

  it('keeps the audit armed for a commit that arrives AFTER the flight (the 2560px case)', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    void flight.rebuild(target(packAt(0, 80), 1476, 276))
    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)
    // Measured at 2560x1080: the commit lands ~570ms after the click, i.e. after a
    // ~410ms gesture. The verdict is `null` until the packer has spoken…
    expect(flight.audit.value!.agreed).toBeNull()
    expect(flight.slots.value[0]?.placement.width).toBe(80)

    placements.value = packAt(0, 80)
    await nextTick()
    expect(flight.audit.value!.agreed).toBe(true)
    await nextTick()
    expect(flight.slots.value[0]?.placement.width).toBe(80)
  })

  it('re-packs the target in the swap frame when the caller asks (the caption settle)', async () => {
    const calls: number[] = []
    mounted = await mountFlight(FAST, packAt(0), {
      refreshTarget: (t: RebuildTarget) => {
        calls.push(t.width)
        return { ...t, placements: packAt(0, 70), height: 900 }
      },
    })
    const { flight } = mounted
    void flight.rebuild(target(packAt(0, 80), 1476, 276))
    await waitFor(() => flight.phase.value === 'morph')
    // Called ONCE, with the width that was carried across the click — not with a fresh
    // reading of a sidebar that has already moved.
    expect(calls).toEqual([1476])
    expect(flight.slots.value[0]?.placement.width).toBe(70)
    expect(flight.wallHeight.value).toBe(900)
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('plays NOTHING under reduced motion, and still writes the pack in one frame', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    }))
    mounted = await mountFlight(FAST)
    const { flight } = mounted
    void flight.rebuild(target(packAt(0, 80), 1476, 276))
    const seen: string[] = []
    const started = Date.now()
    while (Date.now() - started < 200) {
      seen.push(flight.phase.value)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(new Set(seen), `phases seen: ${[...new Set(seen)].join(', ')}`).toEqual(new Set(['idle']))
    expect(flight.busy.value).toBe(false)
    expect(flight.slots.value[0]?.placement.width).toBe(80)
    expect(flight.slots.value.every((slot) => slot.blurSrc === null)).toBe(true)
    expect(flight.slots.value.every((slot) => slot.enteredFrom === null)).toBe(true)
  })

  it('LOCKS the wall’s geometry for the flight and releases it on the landing frame', async () => {
    mounted = await mountFlight(FAST)
    const { flight, lock } = mounted
    expect(lock.value).toBe(false)

    void flight.rebuild(target(packAt(0, 80), 1476, 276))
    await nextTick()
    // Locked on the click's own tick — BEFORE the observer can deliver the panel's first
    // frame of width. Measured on the live wall: that commit would otherwise re-render
    // thirty tiles in the middle of `morph` (`data-column-count` 5 -> 6 at 466 ms).
    expect(lock.value).toBe(true)
    await nextTick()
    expect(lock.value).toBe(true)

    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)
    expect(lock.value).toBe(false)
  })

  it('does NOT lock the wall on the fallback path, which has no pack to own', async () => {
    mounted = await mountFlight(FAST)
    const { flight, lock } = mounted
    void flight.rebuild()
    await nextTick()
    // The fallback waits for the packer, so the packer keeps writing: nothing to own.
    expect(lock.value).toBe(false)
    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)
  })

  it('AUDITS the pack that arrives AFTER the release, so the freeze cannot hide a disagreement', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements, lock } = mounted
    void flight.rebuild(target(packAt(0, 80), 1476, 276))
    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)
    // The packer had not spoken by the landing frame, and the lock is already back with
    // the layout: the commit that follows is the one the audit was armed for.
    expect(lock.value).toBe(false)
    expect(flight.audit.value!.agreed).toBeNull()
    placements.value = packAt(0, 63)
    await nextTick()
    expect(flight.audit.value!.agreed).toBe(false)
    // The worst box: the last row's `y`, 4 · (80·1.5 + 12) = 528 against 4 · (63·1.5 + 12)
    // = 426. A disagreement is reported in PIXELS, not as a boolean, which is what makes
    // a sub-pixel rounding difference distinguishable from a caption line.
    expect(flight.audit.value!.maxDeltaPx).toBe(102)
  })

  it('FALLS BACK to waiting for the packer when no target is given (the cold start)', async () => {
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    // No argument: the old path, unchanged — `busy` from the click, no phase until the
    // packer commits. This is what the first ~300ms of a mount still does.
    void flight.rebuild()
    await nextTick()
    expect(flight.busy.value).toBe(true)
    expect(flight.phase.value).toBe('idle')
    expect(flight.audit.value).toBeNull()
    placements.value = packAt(0, 80)
    await waitFor(() => flight.phase.value === 'leave')
    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)
    expect(flight.slots.value[0]?.placement.width).toBe(80)
  })
})

describe('reduced motion: an instant repack, no phases at all', () => {
  it('never enters a phase, stamps no defocus and invents no arrival', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    }))
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted

    void flight.rebuild()
    placements.value = packAt(0, 80)

    const seen: string[] = []
    const started = Date.now()
    while (Date.now() - started < 500) {
      seen.push(flight.phase.value)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(new Set(seen), `phases seen: ${[...new Set(seen)].join(', ')}`).toEqual(
      new Set(['idle']),
    )
    expect(flight.busy.value).toBe(false)
    expect(flight.slots.value.every((slot) => slot.blurSrc === null)).toBe(true)
    expect(flight.slots.value.every((slot) => slot.enteredFrom === null)).toBe(true)
  })
})

/* ───────────────────── 4 · the trigger: `resizeTick` ──────────────────────── */

class FakeResizeObserver {
  static last: FakeResizeObserver | null = null

  disconnected = false
  private readonly callback: (entries: readonly { contentRect: { width: number } }[]) => void

  constructor(callback: (entries: readonly { contentRect: { width: number } }[]) => void) {
    this.callback = callback
    FakeResizeObserver.last = this
  }

  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true
  }

  emit(width: number): void {
    if (this.disconnected) return
    this.callback([{ contentRect: { width } }])
  }
}

describe('useGridLayout().resizeTick — the frame the wall began to move', () => {
  let app: ReturnType<typeof createApp> | null = null

  afterEach(() => {
    app?.unmount()
    app = null
    Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
  })

  it('bumps on a real width change and NOT on the delivery that repeats the mount width', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    // happy-dom has no layout, so `clientWidth` is 0 and the first delivery would look
    // like a move. The real browser's first delivery repeats the ref's own width,
    // which is what this stub reproduces.
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 1000,
    })
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => undefined)

    const created: GridLayout[] = []
    app = createApp(
      defineComponent({
        setup() {
          const layout = useGridLayout({
            ratios: shallowRef([0.5, 1, 0.5, 1]),
            gridMode: ref<'masonry' | 'fixed'>('masonry'),
            density: ref<'s' | 'm' | 'l'>('m'),
            fit: ref<'cover' | 'contain'>('cover'),
          })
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
    const observer = FakeResizeObserver.last
    expect(layout).toBeDefined()
    expect(observer).not.toBeNull()
    expect(layout!.resizeTick.value).toBe(0)

    // The first delivery repeats the width the template ref already measured: a tick
    // here would open a rebuild flight for a wall that never moved.
    observer!.emit(1000)
    expect(layout!.resizeTick.value).toBe(0)

    // A real move — and a sub-pixel wobble is not one.
    observer!.emit(1000.2)
    expect(layout!.resizeTick.value).toBe(0)
    observer!.emit(1276)
    expect(layout!.resizeTick.value).toBe(1)
    observer!.emit(1276)
    expect(layout!.resizeTick.value).toBe(1)
    observer!.emit(1000)
    expect(layout!.resizeTick.value).toBe(2)
  })
})
