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
  useGridTransition,
  columnPitch,
  rearrangedPlacement,
  withinOneCell,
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

  it('hands the SIZE leg a different curve on a rebuild, under the same name', () => {
    // ── THE ONE NUMBER THE REBUILD OVERRIDES (2026-11-23) ──────────────────────
    // The page change's shape curve is an overshoot (the tail he asked for) and it puts
    // the whole size change into the first fifth of the phase. A rebuild's size leg has
    // no position travelling beside it, so that reads as a one-frame snap: measured on
    // the live wall, the change was spent in ~50 ms of the 260 ms leg. So a rebuild
    // publishes its own curve under the SAME token — one name per leg, no second set
    // for the stylesheet to forget.
    expect(page['--gv-ease-shape']).toBe(GRID_TRANSITION.easing.shape)
    expect(rebuild['--gv-ease-shape']).toBe(GRID_TRANSITION.easing.rebuildShape)
    expect(GRID_TRANSITION.easing.rebuildShape).not.toBe(GRID_TRANSITION.easing.shape)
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

  it('owns the position leg’s clock, and it must finish BEFORE the swap frame', () => {
    // ── THE HAND-OVER INVARIANT (2026-11-23) ──────────────────────────────────
    // The glide's endpoint is the same top-left the swap writes into the layout box,
    // so anything the glide has not covered by then is a backwards jump. A CSS
    // animation starts on the first paint after the rule applies and that paint can
    // slip ~a frame, which is why the leg is deliberately SHORTER than `leave`
    // (measured: 160 ms under a 180 ms `leave` left 37.5 px uncovered on one of three
    // toggles at 2560x1080; 140 leaves the margin).
    expect(GRID_TRANSITION.rebuild.shift).toBeGreaterThan(0)
    expect(Number.isInteger(GRID_TRANSITION.rebuild.shift)).toBe(true)
    expect(GRID_TRANSITION.rebuild.shift).toBeLessThanOrEqual(GRID_TRANSITION.rebuild.durations.leave)
    // Published on its own name, and the stylesheet reads exactly one of it.
    expect(rebuild['--gv-shift']).toBe(`${GRID_TRANSITION.rebuild.shift}ms`)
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

/* ──────────── 2b′ · the two legs: which cards glide, which snap ───────────── */

describe('withinOneCell — the line between the block and the pack write', () => {
  it('reads the pitch off the pack itself', () => {
    // 5 tracks of 230 with an 8 px gutter: `x` is `column · 238`, so the pitch is 238.
    expect(columnPitch(packIn(5, 10, 230))).toBe(238)
    expect(columnPitch(packIn(1, 4, 230))).toBe(0) // one track: no step to measure
    expect(columnPitch([])).toBe(0)
  })

  it('answers YES for the top row of a column-count change, whose x barely moves', () => {
    const before = packIn(5, 30, 230)
    const after = packIn(6, 30, 236.67)
    const step = Math.max(columnPitch(before), columnPitch(after))
    // Card 0 keeps column 0 and y = 0; only the 6.7 px the track widened.
    expect(withinOneCell(before[0]!, after[0]!, step)).toBe(true)
    // Card 4 keeps column 4 at y = 0: 4 · 238 → 4 · 244.67.
    expect(withinOneCell(before[4]!, after[4]!, step)).toBe(true)
  })

  it('answers YES for a card that falls back exactly one column and one row', () => {
    const before = packIn(5, 30, 230)
    const after = packIn(6, 30, 236.67)
    const step = Math.max(columnPitch(before), columnPitch(after))
    // Card 6: row two, column one → row two, column zero. |Δx| = one pitch,
    // |Δy| = 9 px (one row, because the track widened under it).
    expect(withinOneCell(before[6]!, after[6]!, step)).toBe(true)
    expect(withinOneCell(before[9]!, after[9]!, step)).toBe(true)
  })

  it('answers NO for a card that crosses the wall', () => {
    const before = packIn(5, 30, 230)
    const after = packIn(6, 30, 236.67)
    const step = Math.max(columnPitch(before), columnPitch(after))
    // Card 5: left of row two → right of row one, five tracks across.
    expect(withinOneCell(before[5]!, after[5]!, step)).toBe(false)
    // Card 12: three tracks sideways and one row down.
    expect(withinOneCell(before[12]!, after[12]!, step)).toBe(false)
  })

  it('is total: a one-track pack, a zero pitch and a card below itself all answer', () => {
    const a: Placement = { index: 0, column: 0, y: 0, x: 0, width: 100, height: 150 }
    expect(withinOneCell(a, a, 0)).toBe(true)
    expect(withinOneCell(a, { ...a, y: 10_000 }, 0)).toBe(false)
    expect(withinOneCell(a, { ...a, x: 10_000 }, 238)).toBe(false)
  })
})

/* ───────────── 2c · the stylesheet: no travel, no blur on a stayer ─────────── */

describe('the stylesheet keys both halves off the two attributes', () => {
  const GRID_SOURCE = readUi('GalleryGrid.vue')
  const GRID_CSS = stripSfcComments(GRID_SOURCE)

  it('the wall publishes the flight and each card publishes whether it was rebuilt', () => {
    expect(GRID_SOURCE).toContain(':data-kind="kind"')
    expect(GRID_SOURCE).toContain(':data-changed="slot.changed ? \'true\' : \'false\'"')
    // THE POSITION LEG'S PER-CARD FLAG (2026-11-23). Its absence is the branch a far
    // card takes: no glide, position written in the swap frame.
    expect(GRID_SOURCE).toContain(':data-shift="slot.shiftTo !== null ? \'true\' : \'false\'"')
  })

  it('the size leg is the page change’s own keyframes, on every card that has a box', () => {
    const generic = cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile)")
    expect(generic, 'the size-leg morph rule is gone').not.toBe('')
    expect(generic).toMatch(/gv-box-shape/)
    expect(generic).toMatch(/translate:\s*var\(--gv-x\) var\(--gv-y\)/)
    // Both legs share ONE clock: a split between position and size is the 50-69 px
    // overlap measured in `grid-transition-config.ts`.
    expect(generic.match(/var\(--gv-morph[^)]*\)/g)?.length).toBe(2)
    // The arrival keeps its own rule at higher weight, so it still slides in from the
    // wall's edge and fades instead of playing the shape legs.
    const arrival = cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile[data-enter='true'])")
    expect(arrival).toMatch(/gv-box-travel/)
    expect(arrival).toMatch(/gv-enter-fade/)
    // The size leg is written from `--gv-from-shape` on BOTH flights, and the source says
    // so: the property is published whenever the box changed, with no `kind` gate on it.
    expect(GRID_SOURCE).toMatch(/'--gv-from-shape'\] =/)
    expect(GRID_SOURCE.match(/--gv-from-shape'\] =/)?.length).toBe(1)
  })

  it('the position leg runs in LEAVE, on the panel’s clock, and only for a shift card', () => {
    // ── THE INVERSION OF THE PREVIOUS CONTRACT, STATED AS A TEST ───────────────
    // Round three flew every card's POSITION in `morph` (`--gv-from-pos`, the page
    // change's keyframes), and the owner read it as chess pieces twice. Variant B moves
    // only the cards within one cell, in `leave`, with the panel.
    //
    // A rebuild still owns no `morph` leg of its own — the generic one above is what
    // applies — and `--gv-from-pos` is gated on the page change in `tileStyle`.
    expect(
      GRID_CSS.indexOf(".gv-wall[data-kind='rebuild'][data-phase='morph'] :deep(.gv-tile) {"),
      'the no-travel rebuild leg is back',
    ).toBe(-1)
    expect(GRID_SOURCE).toContain("if (kind.value === 'page' && (from.x !== to.x || from.y !== to.y))")

    const shift = cssBlock(
      GRID_CSS,
      ".gv-wall[data-kind='rebuild'][data-phase='leave'] :deep(.gv-tile[data-shift='true'])",
    )
    expect(shift, 'the one-cell glide rule is gone').not.toBe('')
    expect(shift).toMatch(/animation:\s*gv-rebuild-shift/)
    expect(shift).toMatch(/var\(--gv-shift/)
    // The glide hands the position over to `translate`, so the placement in `transform`
    // has to go in the same frame or the card is seen at the layout origin.
    expect(shift).toMatch(/transform:\s*none/)
    // …and it must not touch a layout property: this leg is compositor work.
    for (const property of ['width', 'height', 'left', 'top']) {
      expect(shift, `${property} is animated in the position leg`).not.toMatch(
        new RegExp(`(^|;)\\s*${property}\\s*:`),
      )
    }
    // The keyframes start at the box the card is wearing, never at zero.
    // `cssBlock` stops at the first `}`, which for a keyframes at-rule is the first
    // nested block — so both legs are read off the sheet itself.
    expect(GRID_CSS).toMatch(/@keyframes gv-rebuild-shift \{\s*from\s*\{\s*translate:\s*var\(--gv-x\) var\(--gv-y\);\s*\}/)
    expect(GRID_CSS).toMatch(/@keyframes gv-rebuild-shift \{[\s\S]*?to\s*\{\s*translate:\s*var\(--gv-to-pos\);/)
  })

  it('a crossing card SNAPS: no opacity leg anywhere, and no travel either', () => {
    // ── THE CORRECTION, PINNED AS AN ABSENCE ───────────────────────────────────
    // The previous pass faded these cards out and back in. Measured with a screenshot:
    // half the wall was a hole for ~260 ms, because a blur hides POSITION and cannot hide
    // ABSENCE. A far card now keeps its old box through `leave`, takes the new one in the
    // swap frame at full opacity, and morphs its SIZE from there.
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
  const items = ref<readonly GalleryFile[]>(
    Array.from({ length: Math.max(initial.length, 10) }, (_, i) => file(i)),
  )
  const height = ref(1000)
  const page = ref(1)
  const containerRef = ref<HTMLElement | null>(null)
  // The pre-flight snapshot must describe the pack that was handed in, or every slot
  // beyond it is "not on screen" and turns into an ARRIVAL the test never intended.
  const frame = shallowRef<OnScreenFrame | null>({
    visible: new Map(Array.from({ length: Math.max(initial.length, 10) }, (_, i) => [i, i])),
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
  // array is what a mounted wall sees on its first page. Same boxes as the pack handed
  // in — a harness that reseeded its own pack here would describe a wall that never
  // existed and the per-tile decisions would be made against the wrong boxes.
  placements.value = [...initial]
  await nextTick()

  const flight = created[0]
  if (flight === undefined) throw new Error('the flight did not mount')
  return { flight, placements, frame, lock, unmount: () => app.unmount() }
}

/** Fast clocks: the shape of the flight is what is under test, not its wall-clock. */
const FAST = {
  durations: { leave: 1, morph: 1, reveal: 1 },
  rebuild: { durations: { leave: 1, morph: 1, reveal: 1 }, shift: 1, packWait: 30, enter: 48 },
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
    // ── TWO LEGS, AND THE FIELDS CARRY BOTH ───────────────────────────────────
    // At this instant the phase has just flipped to `morph` and the defocus ramp
    // (`leave`) is over. Every card with an old box carries it, and that is the SIZE
    // leg's input (`--gv-from-shape`): the card is watched changing shape for the whole
    // phase. The POSITION is not flown here on a rebuild — a near card has already
    // glided during `leave` (`shiftTo`), a far one took its box in the swap frame.
    expect(slots.every((slot) => slot.fromPlacement !== null)).toBe(true)
    // The changed card is the one that lost its slot in the pack, and it morphs size…
    expect(slots[2]?.changed).toBe(true)
    expect(slots[2]?.blurSrc).not.toBeNull()
    expect(slots[2]?.fromPlacement?.y).not.toBe(slots[2]?.placement.y)
    // …and it landed within one cell (y moved by 30 px), so it also glided there during
    // `leave` instead of jumping in the swap frame.
    expect(slots[2]?.shiftTo).toEqual({ x: slots[2]!.placement.x, y: slots[2]!.placement.y })
    // …and so does the card that did NOT change cell: its box moves with the column
    // width, and a wall whose top row snapped while everything else glided would tear.
    // It stays SHARP — that is the part of the old rule that was right.
    expect(slots[0]?.changed).toBe(false)
    expect(slots[0]?.blurSrc).toBeNull()
    expect(slots[0]?.fromPlacement).not.toBeNull()
    // Slot 0 keeps its exact top-left (0, 0) here, so there is no glide to run at all.
    expect(slots[0]?.shiftTo).toBeNull()
    // No ghost anywhere: the arriving picture is the outgoing one.
    expect(slots.every((slot) => slot.ghostSrc === null)).toBe(true)
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('TWO LEGS: a card within one cell GLIDES, a crossing card has its box written', async () => {
    // ── THE CONTRACT, NINTH ROUND (2026-11-23), AND WHY IT INVERTS THE EIGHTH ────
    // Round eight asserted that EVERY card with an old box travels its POSITION in
    // `morph`, because the owner had rejected the instant permutation. He then watched
    // the demo of variant B and said «в демо нету трансформации, там тупо квадратики»,
    // and asked for the wall to move as ONE BLOCK with the panel instead: a card that
    // lands within one cell glides there during `leave`, on the panel's clock, and a card
    // that crosses the wall does not travel at all — its position is written in the swap
    // frame, under full defocus, while its SIZE morphs.
    //
    // A realistic sidebar collapse at 1440x900: 30 tiles, 5 tracks of 230 px become 6 of
    // 236.67 (the wall gains the panel's 260 px), gutter 8.
    mounted = await mountFlight(FAST, packIn(5, 30, 230))
    const { flight } = mounted
    void flight.rebuild({ width: 1476, delta: 276, placements: packIn(6, 30, 236.67), height: 1000 })
    await waitFor(() => flight.phase.value === 'morph')

    const slots = flight.slots.value
    const near = slots.filter((slot) => slot.shiftTo !== null).map((slot) => slot.key)
    const far = slots.filter((slot) => slot.shiftTo === null).map((slot) => slot.key)

    // ── THE POSITION LEG: THE FIRST TWO ROWS ──────────────────────────────────
    // The row-major top row keeps its column (Δx is the 6.7 px the track widened) and
    // the second row's first four cards each fall back one column (Δx ≈ one pitch, Δy ≈
    // one row). All eight are the rigid block, so all eight glide with the panel.
    for (const key of [1, 2, 3, 4, 6, 7, 8, 9]) {
      expect(near, `slot ${key} is not gliding (near: ${near.join(',')})`).toContain(key)
    }
    // …and every card that IS gliding really is within one cell of its old slot: the
    // predicate is what decided, and this is the same arithmetic said the other way.
    const pitch = Math.max(columnPitch(slots.map((slot) => slot.placement)), 1)
    for (const slot of slots) {
      if (slot.shiftTo === null) continue
      const from = slot.fromPlacement!
      expect(Math.abs(slot.placement.x - from.x)).toBeLessThanOrEqual(pitch + 0.5)
      expect(Math.abs(slot.placement.y - from.y)).toBeLessThanOrEqual(
        Math.max(from.height, slot.placement.height) + 8 + 0.5,
      )
    }
    // ── THE CROSSERS DO NOT FLY ────────────────────────────────────────────────
    // Card 5 goes from the left of row two to the RIGHT of row one (five tracks), card 12
    // from the third column of row three to the first of row four (two tracks, and — in
    // px — more than one pitch): they are exactly what "crossing the wall diagonally"
    // means, so their position is the swap frame's.
    expect(far).toContain(5)
    expect(far).toContain(12)
    expect(slots.find((slot) => slot.key === 5)?.shiftTo).toBeNull()

    // ── THE SIZE LEG: EVERY CARD WHOSE BOX CHANGED, WITHOUT EXCEPTION ─────────
    // `fromPlacement` is what the size inversion is computed from, and the column got
    // wider for every one of the thirty — so every slot carries it, glider or not.
    for (const slot of slots) {
      expect(slot.fromPlacement, `slot ${slot.key} has no size leg`).not.toBeNull()
      expect(slot.fromPlacement!.width).not.toBe(slot.placement.width)
    }
    // …and none of them is a ghost, an arrival or a leftover flag from a deleted
    // mechanism: the slot model has exactly two legs to move a card with.
    for (const slot of slots) {
      expect(slot.ghostSrc).toBeNull()
      expect(slot.enteredFrom).toBeNull()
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
    // NO GLIDE EITHER: `shiftTo` is the position leg's endpoint, and this path never
    // enters a phase, so nothing is stamped and the wall changes in one frame.
    expect(flight.slots.value.every((slot) => slot.shiftTo === null)).toBe(true)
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
