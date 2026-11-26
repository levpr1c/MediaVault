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
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryGrid from '../mediavault/views/gallery/ui/GalleryGrid.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import {
  enterEdgeFor,
  gridTransitionVars,
  GRID_TRANSITION,
} from '../mediavault/views/gallery/core/transition/grid-transition-config'
import { useGridLayout, type GridLayout } from '../mediavault/views/gallery/core/layout/use-grid-layout'
import {
  useGridTransition,
  packColumns,
  packPermutes,
  rearrangedPlacement,
  type GridTransition,
  type OnScreenFrame,
  type RebuildTarget,
} from '../mediavault/views/gallery/core/transition/use-grid-transition'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { cssBlock, declaration, readUi, stripSfcComments } from './galleryCss'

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
  })

  it('owns the arrival distance and the pack wait as numbers, in the config', () => {
    expect(GRID_TRANSITION.rebuild.enter).toBeGreaterThan(0)
    expect(GRID_TRANSITION.rebuild.packWait).toBeGreaterThan(0)
    // Both are whole pixels/milliseconds, not fractions a style string would round.
    expect(Number.isInteger(GRID_TRANSITION.rebuild.enter)).toBe(true)
    expect(Number.isInteger(GRID_TRANSITION.rebuild.packWait)).toBe(true)
  })
  it('has NO clock of its own for the position, because the position IS the leg', () => {
    // ── ONE LEG, ONE CLOCK (2026-11-23) ────────────────────────────────────────
    // The previous revision owned `rebuild.shift` — a second clock for a position glide
    // that ran during `leave` while the size ran during `morph`. Two motions on two clocks
    // for one change of shape is exactly what read as a shift followed by a growth, so the
    // clock, the field and the `--gv-shift` token are gone: position and size both ride
    // `--gv-morph`, which is the point of the revision.
    expect(GRID_TRANSITION.rebuild).not.toHaveProperty('shift')
    expect(rebuild).not.toHaveProperty('--gv-shift')
    // The travel still has its own duration — the same one the size morphs on.
    expect(rebuild['--gv-morph']).toBe(`${GRID_TRANSITION.rebuild.durations.morph}ms`)
  })
})

/* ──────────────── 2b · which cards a rebuild is allowed to touch ──────────── */

describe('rearrangedPlacement — the CELL, and nothing else', () => {
  const at = (column: number, y: number, width = 100): Placement => ({
    index: 0,
    column,
    y,
    x: column * 238,
    width,
    height: 150,
  })

  it('answers NO for a card that kept its column, however much it moved', () => {
    // ── THE 2026-11-23 CONTRACT ────────────────────────────────────────────────
    // A card's height follows its width, so a toggled wall moves every `y` below the top
    // row. That is the REFLOW, and it must not be mistaken for a rearrangement: the old
    // predicate (`column || y`) answered `true` for 25 of 30 cards on a toggle, i.e. for
    // the one gesture that no longer reassigns a single cell.
    expect(rearrangedPlacement(at(0, 0), at(0, 0))).toBe(false)
    // Same column, pushed 412 px down and 24 px wider: still its own cell, grown.
    expect(rearrangedPlacement(at(0, 0), at(0, 412, 275))).toBe(false)
    expect(rearrangedPlacement(at(3, 178), at(3, 640, 275))).toBe(false)
  })

  it('answers YES the moment the card changes COLUMN — the permutation itself', () => {
    expect(rearrangedPlacement(at(0, 412), at(4, 232))).toBe(true)
    expect(rearrangedPlacement(at(4, 0), at(0, 0))).toBe(true)
    // One track over is a permutation too: a density pick re-deals `index % columns`.
    expect(rearrangedPlacement(at(1, 0), at(2, 0))).toBe(true)
  })

  it('does not look at x, y, width or height — the pack owns those', () => {
    // Same column, every pixel different: still the card that stayed put. That is the
    // deliberate consequence, and the reason a toggle is watched instead of blurred.
    const resized: Placement = { index: 0, column: 0, y: 0, x: 0, width: 275, height: 300 }
    expect(rearrangedPlacement(at(0, 0), resized)).toBe(false)
  })
})

/* ───────────── 2c · the stylesheet: no travel, no blur on a stayer ─────────── */

describe('contract snapshot: the stylesheet keys both halves off the two attributes', () => {
  const GRID_SOURCE = readUi('GalleryGrid.vue')
  const GRID_CSS = stripSfcComments(GRID_SOURCE)

  it('the size leg is the page change’s own keyframes, on every card that has a box', () => {
    const generic = cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile)")
    expect(generic, 'the size-leg morph rule is gone').not.toBe('')
    expect(generic).toMatch(/gv-box-shape/)
    expect(generic).toMatch(/translate:\s*var\(--gv-x\) var\(--gv-y\)/)
    // Both legs share ONE clock: a split between position and size is the 50-69 px
    // overlap measured in `grid-transition-config.ts`. The count is the assertion:
    // one clock on the travel, one on the shape, both `--gv-morph`.
    expect(generic.match(/var\(--gv-morph[^)]*\)/g)?.length).toBe(2)
    // The arrival keeps its own rule at higher weight, so it still slides in from the
    // wall's edge and fades instead of playing the shape legs.
    const arrival = cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile[data-enter='true'])")
    expect(arrival).toMatch(/gv-box-travel/)
    expect(arrival).toMatch(/gv-enter-fade/)
  })

  it('the position leg is the page change’s own keyframes, on BOTH flights', () => {
    // ── ONE MECHANISM, ONE CLOCK (2026-11-23) ─────────────────────────────────
    // The previous contract put the position in `leave` on a glide of its own and gated
    // `--gv-from-pos` to page changes. That split is what made a toggle read as a shift
    // followed by a growth. There is one leg now, and it is the page change's: no
    // rebuild-scoped `morph` rule may carry a travel of its own.
    //
    // ASSERTED AS "NO TRAVEL", NOT AS "NO RULE", and the difference is measured. A
    // rebuild-scoped morph rule DOES exist (`border-radius: 0`, the rounded clip that
    // costs the scaling card its frame — see `GalleryGrid.vue`), and it is not a
    // position leg. So the question is asked per property, over every rule whose
    // selector names both attributes, which is the fact this pin is actually about.
    const rebuildMorphRules = GRID_CSS.split('}')
      .filter((chunk) => chunk.includes("data-kind='rebuild'") && chunk.includes("data-phase='morph'"))
      .map((chunk) => chunk.slice(chunk.lastIndexOf('{') + 1))
    for (const body of rebuildMorphRules) {
      expect(body, 'a rebuild-only travel leg is back').not.toMatch(/(^|;)\s*(animation|translate|scale)\s*:/)
    }
    // Both halves resolve on the frame the leg starts: `gv-box-travel` from the old
    // top-left, `gv-box-shape` from the old size, on the same `--gv-morph`. That the
    // SCRIPT writes both names for any flight whose box moved is asserted where it
    // is observable — `--gv-from-pos` reaches a tile's inline style in
    // `the wall publishes the flight to the DOM`; the greps that used to check the
    // assignment line could not tell a shipped write from a string in a comment.
    expect(GRID_CSS).toMatch(/@keyframes gv-box-travel \{\s*from\s*\{\s*translate:\s*var\(--gv-from-pos/)
    expect(GRID_CSS).toMatch(/@keyframes gv-box-shape \{\s*from\s*\{\s*scale:\s*var\(--gv-from-shape/)
    const generic = cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile)")
    // …and neither of them touches a layout property: this leg is compositor work.
    for (const property of ['width', 'height', 'left', 'top']) {
      expect(generic, `${property} is animated in the travel leg`).not.toMatch(
        new RegExp(`(^|;)\\s*${property}\\s*:`),
      )
    }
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

/* ── 2d · the DOM the stylesheet keys off, mounted ─────────────────────────── */

describe('the wall publishes the flight to the DOM', () => {
  it('carries kind/phase on the wall and changed/enter on each tile, and no second per-card flag', async () => {
    // The two template greps (§2c) asked whether a string existed in the file. This
    // asks the wall. It is also the only way the ABSENCE of a second flag can be
    // stated as a fact: the attributes are read off the rendered tiles.
    // The store loads the collection itself on first use, so the payload is served
    // at the seam rather than patched into Pinia — a patched array is clobbered by
    // the load the mount kicks off.
    const rows = [0, 1, 2].map((i) => file(i))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          String(url).includes('/api/settings')
            ? { show_gallery_tags: 'card' }
            : {
                files: rows,
                total: rows.length,
                pages: 1,
                page: 1,
                per_page: 200,
                categories: {},
                folder_counts: {},
                site_counts: {},
                media_dir_set: true,
                current_folder: 'all',
                current_site: 'all',
              },
      })),
    )
    const pinia = createPinia()
    setActivePinia(pinia)
    useGalleryStore()
    const wrapper = mount(GalleryGrid, { attachTo: document.body, global: { plugins: [pinia] } })
    try {
      await waitFor(() => document.querySelectorAll('.gv-tile').length === 3)

      const wall = wrapper.get('.gv-wall')
      expect(wall.attributes('data-kind')).toBe('page')
      expect(wall.attributes('data-phase')).toBe('idle')

      const tiles = wrapper.findAll('.gv-tile')
      expect(tiles).toHaveLength(3)
      for (const [index, tile] of tiles.entries()) {
        expect(tile.attributes('data-changed'), `tile ${index} changed flag`).toBe('false')
        expect(tile.attributes('data-enter'), `tile ${index} enter flag`).toBe('false')
        // `--gv-n` is this card's INDEX in the pack — the number the staggered
        // ground return is spaced by. `--gv-i` cannot be it (that is the rank
        // among the tiles ON SCREEN), so the two are asserted apart.
        expect(tile.attributes('style') ?? '').toContain(`--gv-n: ${index}`)
        // ONE flag per card. `data-shift` (a glide of its own) and `data-dissolve`
        // (the hole the owner photographed) are both gone, and this is the DOM
        // saying so rather than a comment.
        expect(tile.attributes('data-shift')).toBeUndefined()
        expect(tile.attributes('data-dissolve')).toBeUndefined()
      }
    } finally {
      wrapper.unmount()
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
  rebuild: { durations: { leave: 1, morph: 1, reveal: 1 }, packWait: 30, enter: 48, groundStep: 48 },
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
  // The mounted wall reads the card style off `/api/settings`; a live server is not
  // a test dependency. The unit harness never fetches, so this is inert for it.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ show_gallery_tags: 'card' }),
    })),
  )
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('useGridTransition().rebuild() — the pack first, then the leg', () => {
  it('waits for the pack, then plays ONE leg and lands at rest', async () => {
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

    // The wall was widened by the panel going out. This harness's pack is the TOGGLE's
    // shape: same two columns, wider tracks — no card changes cell.
    placements.value = packAt(0, 80)

    const seen: string[] = []
    const started = Date.now()
    while (Date.now() - started < 2000) {
      if (seen.at(-1) !== flight.phase.value) seen.push(flight.phase.value)
      if (flight.phase.value === 'idle' && seen.includes('morph')) break
      await new Promise((resolve) => setTimeout(resolve, 2))
    }

    // ── ONE BEAT, BECAUSE THERE IS NOTHING TO DEFOCUS (2026-11-23) ─────────────
    // No card changed cell, so there is no permutation to hide: `leave` and `reveal`
    // exist to ramp the defocus in and out and are not played at all. The gesture is
    // `morph` alone — position and size together, sharp — and the wall lands on the
    // frame the leg ends rather than staying `inert` behind two empty beats.
    expect(seen, `phases seen: ${seen.join(' → ')}`).toContain('morph')
    expect(seen).not.toContain('leave')
    expect(seen).not.toContain('reveal')
    expect(flight.phase.value).toBe('idle')
    expect(flight.busy.value).toBe(false)
    // The clock the stylesheet is handed is the REBUILD's, not the page change's.
    expect(flight.kind.value).toBe('page')
  })

  it('plays the defocus ramp first when a card really did change cell', async () => {
    // ── THE OTHER PATH, AND IT IS A REAL TRIGGER: A DENSITY / MODE PICK ────────
    // `packIn(5 → 3)` re-deals `index % columns`, so cells ARE reassigned. That is the
    // gesture the defocus is for, and it still opens with `leave` (the ramp, nothing
    // moving) and closes with `reveal` (the resolve).
    mounted = await mountFlight(FAST, packIn(5, 10, 120))
    const { flight, placements } = mounted

    void flight.rebuild()
    await nextTick()
    placements.value = packIn(3, 10, 150)

    const seen: string[] = []
    const started = Date.now()
    while (Date.now() - started < 2000) {
      if (seen.at(-1) !== flight.phase.value) seen.push(flight.phase.value)
      if (flight.phase.value === 'idle' && seen.includes('reveal')) break
      await new Promise((resolve) => setTimeout(resolve, 2))
    }

    expect(seen, `phases seen: ${seen.join(' → ')}`).toEqual(['idle', 'leave', 'morph', 'reveal', 'idle'])
    expect(flight.busy.value).toBe(false)
  })

  it('defocuses EVERY card that moves when the pack permutes — a density pick', async () => {
    // ── THE CLASSIFICATION MOVED FROM THE TILE TO THE PACK (2026-11-23) ───────
    // This used to assert that only the cards whose COLUMN changed were defocused, and the
    // measured result was a wall half under the blur and half sharp while everything moved
    // — the sharp crossers being the «шахматы» the owner rejected. A density pick changes
    // the TRACK COUNT, so the flight is a permutation by construction and every card whose
    // box changes is defocused. Only a card in a bit-identical box stays sharp.
    mounted = await mountFlight(FAST, packIn(5, 30, 230))
    const { flight, placements } = mounted
    expect(flight.slots.value).toHaveLength(30)

    void flight.rebuild()
    await nextTick()
    placements.value = packIn(6, 30, 236.67)

    await waitFor(() => flight.phase.value === 'leave')
    const duringLeave = flight.slots.value
    // Every card's width changes with the track count, so every card is under the blur —
    // including the top-left one, whose column happens to be the same as it was.
    expect(duringLeave.every((slot) => slot.changed)).toBe(true)
    expect(duringLeave.every((slot) => slot.blurSrc !== null)).toBe(true)
    expect(duringLeave[0]?.blurSrc).not.toBeNull()

    await waitFor(() => flight.phase.value === 'morph')
    const slots = flight.slots.value
    // ── ONE LEG, AND THE FIELD CARRIES BOTH HALVES ────────────────────────────
    // Every card with an old box carries it. `ui/GalleryGrid.vue` publishes it as BOTH
    // `--gv-from-pos` and `--gv-from-shape` on a rebuild since 2026-11-23, so the position
    // and the size are one animation on one clock — there is no second beat and no card
    // whose position is written "under full defocus".
    expect(slots.every((slot) => slot.fromPlacement !== null)).toBe(true)
    expect(slots[5]?.changed).toBe(true)
    expect(slots[5]?.fromPlacement?.column).not.toBe(slots[5]?.placement.column)
    // No ghost anywhere: the arriving picture is the outgoing one.
    expect(slots.every((slot) => slot.ghostSrc === null)).toBe(true)
    // And the audit says which gesture played: a permutation, five tracks to six.
    await waitFor(() => flight.phase.value === 'idle')
    expect(flight.audit.value?.permutes).toBe(true)
    expect(flight.audit.value?.columnsFrom).toBe(5)
    expect(flight.audit.value?.columnsTo).toBe(6)
  })

  it('leaves a card in a bit-identical box SHARP, even inside a permuting pack', async () => {
    // The one exception is the box itself, not the cell: a defocus on a card that does not
    // move is 640 ms of a picture going soft for no visible reason.
    mounted = await mountFlight(FAST, packIn(3, 9, 100))
    const { flight, placements } = mounted
    const before = placements.value
    void flight.rebuild()
    await nextTick()
    // Column 0 keeps its top card at (0, 0, 100, 150) while the track count changes.
    const next = packIn(5, 9, 100)
    expect(next[0]?.x).toBe(before[0]?.x)
    expect(next[0]?.y).toBe(before[0]?.y)
    placements.value = next
    await waitFor(() => flight.phase.value === 'morph')
    const slots = flight.slots.value
    expect(slots[0]?.changed, 'slot 0 did not move a millimetre').toBe(false)
    expect(slots[0]?.blurSrc).toBeNull()
    expect(slots[4]?.changed, 'slot 4 moved to another track').toBe(true)
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('a TOGGLE reassigns NO cell, so every card keeps its column', async () => {
    // ── THE OWNER'S LAST DEFECT, AS ARITHMETIC (2026-11-23) ───────────────────
    // «Всё ещё есть эффект шахматной перестановки, а не изменения карточек.» The fix is
    // in the pack: the toggled wall is packed at its current track count, so `index %
    // columns` cannot move a card. This is that pack, in the shape `useGridLayout` now
    // publishes: 5 tracks of 230 → 5 tracks of 275.2 (the wall gained the panel's 260 px).
    mounted = await mountFlight(FAST, packIn(5, 30, 230))
    const { flight } = mounted
    const before = packIn(5, 30, 230)
    void flight.rebuild({ width: 1476, delta: 276, placements: packIn(5, 30, 275.2), height: 1000 })
    await waitFor(() => flight.phase.value === 'morph')

    const slots = flight.slots.value
    // ZERO cards changed cell — the permutation the owner reported as 25 of 30.
    expect(slots.filter((slot) => slot.changed)).toHaveLength(0)
    expect(slots.every((slot) => slot.blurSrc === null)).toBe(true)
    // Every card is in the same column it was in, and every card travels: its new box is
    // its own cell grown, so the position AND the size legs both have work to do.
    for (const slot of slots) {
      expect(slot.fromPlacement, `slot ${slot.key} has nothing to travel from`).not.toBeNull()
      expect(slot.placement.column).toBe(before[slot.key]!.column)
      expect(slot.placement.width).toBeGreaterThan(before[slot.key]!.width)
    }
    // The reflow is real — `y` moves for everything below the first row, because a
    // masonry card's height follows its width. That is not a permutation: the vertical
    // ORDER inside each column is preserved, which is what the row-major pack guarantees.
    const moved = slots.filter((slot) => slot.placement.y !== before[slot.key]!.y)
    expect(moved.length).toBeGreaterThan(0)
    for (const column of [0, 1, 2, 3, 4]) {
      const order = (pack: readonly Placement[]): number[] =>
        pack.filter((placement) => placement.column === column).sort((a, b) => a.y - b.y).map((p) => p.index)
      expect(order(slots.map((slot) => slot.placement))).toEqual(order(before))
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
    placements.value = packIn(3, 10, 80)
    await waitFor(() => flight.phase.value === 'morph')

    const slots = flight.slots.value
    const arrival = slots.find((slot) => slot.key === 6)
    expect(arrival, 'slot 6 was not in the pack').toBeDefined()
    expect(arrival!.enteredFrom).not.toBeNull()
    // …and NOT a travel: its old box was two screens away, and flying from it would
    // sweep the card across the whole wall.
    expect(arrival!.fromPlacement).toBeNull()
    expect(arrival!.changed).toBe(false)
    // A card that was already on screen is defocused where it stands instead — the pack
    // went from two tracks to three, so this flight permutes and nothing travels sharp.
    expect(slots[0]?.enteredFrom).toBeNull()
    expect(slots[0]?.changed).toBe(true)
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
    placements.value = packIn(3, 10, 80)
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
    // And the audit says nothing, because there was no gesture to record.
    expect(flight.audit.value).toBeNull()
  })

  it('AUDITS the fallback path too: the pack it flew to, and the tracks it changed', async () => {
    // A precomputed flight is audited against its target; this one has no target, so the
    // record is "did the wall land on the pack it flew to?" — the pair the brief asks a
    // density pick to be proved by.
    mounted = await mountFlight(FAST, packIn(4, 12, 100))
    const { flight, placements } = mounted
    void flight.rebuild()
    await nextTick()
    placements.value = packIn(6, 12, 100)
    await waitFor(() => flight.phase.value === 'idle' && !flight.busy.value)

    expect(flight.audit.value).not.toBeNull()
    expect(flight.audit.value!.source).toBe('pack')
    expect(flight.audit.value!.agreed).toBe(true)
    expect(flight.audit.value!.maxDeltaPx).toBe(0)
    expect(flight.audit.value!.permutes).toBe(true)
    expect(flight.audit.value!.columnsFrom).toBe(4)
    expect(flight.audit.value!.columnsTo).toBe(6)
    // The final pack is the one on screen: every slot wears the six-track pack.
    expect(flight.slots.value.every((slot) => slot.placement.width === 100)).toBe(true)
    expect(flight.slots.value.filter((slot) => slot.placement.column === 5)).toHaveLength(2)
  })

  it('NEVER adopts a permuting pack in one frame — the late commit plays the gesture', async () => {
    // ── THE ONE-FRAME WRITE THE CLASSIFICATION EXISTS TO FORBID ───────────────
    // A density pick pressed while a toggle flight is in the air is refused by `busy`; the
    // packer's answer for it then lands on the landing frame. `snap()` there would write a
    // pack that reassigned cells in a single frame — the «все карточки моментально
    // переставляются» report, arriving through the back door. So a permuting disagreement
    // flies, and only a reflow is snapped.
    //
    // The proof is the audit: only a gesture writes `source: 'pack'`, so its presence means
    // the second flight happened instead of a silent adoption.
    mounted = await mountFlight(FAST)
    const { flight, placements } = mounted
    // The toggle's own pack: two tracks, wider cards. Same cells, so it is a reflow.
    void flight.rebuild({ width: 1476, delta: 276, placements: packAt(0, 140), height: 1000 })
    await waitFor(() => flight.phase.value === 'morph')
    // The packer publishes a DENSITY-shaped pack instead: six tracks, cells reassigned.
    placements.value = packIn(6, 10, 60)

    await waitFor(() => flight.audit.value?.source === 'pack' && !flight.busy.value, 5000)
    expect(flight.audit.value?.permutes).toBe(true)
    expect(flight.audit.value?.columnsTo).toBe(6)
    // The wall ends in the pack the packer published, not in the toggle's boxes.
    expect(flight.slots.value.filter((slot) => slot.placement.column === 5)).toHaveLength(1)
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

describe('the flight is classified ONCE, on the pack — not per tile', () => {
  it('reads the track count straight off a pack', () => {
    expect(packColumns([])).toBe(0)
    expect(packColumns(packIn(4, 12, 100))).toBe(4)
    expect(packColumns(packIn(7, 12, 100))).toBe(7)
    // A pack with fewer cards than tracks only OCCUPIES as many tracks as it has cards —
    // the count is read off `column`, so it under-reports rather than guesses. The wall
    // always packs a whole page into its tracks, so this cannot bite live; it is recorded
    // because the function is total and a reader deserves to know which way it leans.
    expect(packColumns(packIn(6, 4, 100))).toBe(4)
  })

  it('answers YES for a density pick, whatever the cards happened to keep', () => {
    // The defect this replaces: on this pair a third of the wall keeps its column, so the
    // per-tile predicate called those cards a reflow and left them travelling SHARP.
    const s = packIn(7, 30, 100)
    const l = packIn(4, 30, 200)
    expect(packPermutes(l, s)).toBe(true)
    expect(packPermutes(s, l)).toBe(true)
    // …and the per-tile answer is the one that missed it.
    const keptColumn = s.filter((placement, index) => placement.column === l[index]?.column)
    expect(keptColumn.length).toBeGreaterThan(0)
    expect(keptColumn.length).toBeLessThan(s.length)
  })

  it('answers NO for the sidebar toggle, which keeps every card in its cell', () => {
    expect(packPermutes(packAt(0, 230), packAt(0, 275.2))).toBe(false)
    expect(packPermutes(packIn(5, 30, 230), packIn(5, 30, 275.2))).toBe(false)
  })

  it('is total: empty packs, one-track packs and mismatched lengths all answer', () => {
    expect(packPermutes([], [])).toBe(false)
    expect(packPermutes([], packIn(3, 9, 100))).toBe(true)
    expect(packPermutes(packIn(3, 9, 100), packIn(3, 9, 100))).toBe(false)
    expect(packPermutes(packIn(1, 9, 100), packIn(1, 9, 100))).toBe(false)
    expect(packPermutes(packIn(2, 9, 100), packIn(2, 4, 100))).toBe(false)
  })
})

describe('the pack in hand — a rebuild that does not wait for the packer', () => {  /** The alternative pack `useGridLayout` would hand over: the toggled width's own pack. */
  function target(placements: readonly Placement[], width: number, delta: number): RebuildTarget {
    return { width, delta, placements, height: 1000 }
  }

  it('opens the leg on the click — NOT after the packer', async () => {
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
    // The packer has said nothing (`placements` is the same array) and the leg is
    // already running — `morph`, not `leave`, because this pack reassigns no cell.
    // Before the precomputed pack, nothing could open until the commit.
    expect(placements.value).toBe(atStart)
    await waitFor(() => flight.phase.value === 'morph')
    // And the packer STILL has not spoken: the leg is flying to a pack the layout has
    // never published (`fromPlacement` is the old box, `--gv-x`/`--gv-y` the new one).
    expect(placements.value).toBe(atStart)
    await waitFor(() => flight.phase.value === 'idle')
  })

  it('decides the per-tile flags from the pack in hand, before anything is painted', async () => {
    mounted = await mountFlight(FAST)
    const { flight } = mounted
    // A DENSITY-SHAPED target for this half: three tracks against the two packed, so
    // cells are genuinely reassigned and the defocus beat exists to inspect.
    void flight.rebuild(target(packIn(3, 10, 80), 1476, 276))
    await waitFor(() => flight.phase.value === 'leave')
    const leaving = flight.slots.value
    // The pack changes the TRACK COUNT, so this flight permutes and every card whose box
    // changed wears the defocus — including slot 0, which keeps column 0 but loses 20px of
    // width to the narrower tracks. A wall that is part sharp while it moves is the
    // «шахматы» read this classification removed.
    expect(leaving[0]?.changed).toBe(true)
    expect(leaving[0]?.blurSrc).not.toBeNull()
    expect(leaving[2]?.changed).toBe(true)
    expect(leaving[2]?.blurSrc).not.toBeNull()
    // …and it is still drawn in the OLD box: `leave` runs on the pack on screen.
    expect(leaving[2]?.placement.width).toBe(100)
    await waitFor(() => flight.phase.value === 'idle')
    // The audit answers on the PRECOMPUTED path too, with the classification attached.
    expect(flight.audit.value?.permutes).toBe(true)
    expect(flight.audit.value?.columnsFrom).toBe(2)
    expect(flight.audit.value?.columnsTo).toBe(3)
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
    // NO INVERSION EITHER: `fromPlacement` is what the one leg flies from, and this path
    // never enters a phase, so nothing is stamped and the wall changes in one frame.
    expect(flight.slots.value.every((slot) => slot.fromPlacement === null)).toBe(true)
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
    await waitFor(() => flight.phase.value === 'morph')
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

/* ────────────── 5 · the landing frame owns nothing ──────────────────────── */

/**
 * THE TAIL OF THE GESTURE, PINNED.
 *
 * The owner, 2026-11-23: «странная анимация после нажатия кнопки сайдбара всё ещё
 * осталась, она дёрганая». Measured on the live wall with a bare `rAF` heartbeat
 * (no DOM reads) across one toggle: the flight itself was fine and then
 * **183 / 167 / 133 ms** frames landed 100–500 ms AFTER the wall had come to rest —
 * at 2560x1080, 350 / 300. Three things were paying that bill, and all three were in
 * the frame the pack LANDS on:
 *
 *   1. every card's `transform` went `none` → `translate3d(--gv-x, --gv-y)`, and the
 *      tile's `transition: transform 120ms` animated it. All thirty cards read the
 *      wall's own origin one frame after landing and slid diagonally back into their
 *      boxes — the "chessboard" the owner kept seeing, arriving through a door nobody
 *      was watching. The transition is on `scale` now, so that boundary is a snap
 *      between two representations of the SAME rectangle and therefore invisible.
 *   2. thirty `.gv-backdrop` opacity transitions began on the same frame, each one
 *      bringing back a `blur(16px)` filter layer at a card size that had just
 *      changed. They come back one card per painted frame now (`--gv-n` ×
 *      `--gv-ground-step`).
 *   3. the rounded clip on a SCALING card made the box morph main-thread raster work
 *      instead of compositor work: 41 frames of the morph's 420 ms window at
 *      2560x1080 with the radius, 80 without it. A rebuild's `morph` drops the radius.
 *
 * WHAT THIS SUITE CAN AND CANNOT PROVE: it reads the two stylesheets, mounts the
 * wall for the attributes the sheet keys off, and drives the flight itself. It
 * cannot measure a frame — the numbers above were measured in Firefox and are
 * recorded here, not asserted.
 */
describe('contract snapshot: the landing frame owns nothing', () => {
  // Read locally: the flight suite's own `GRID_CSS` is scoped to the block above.
  const TILE_CSS = stripSfcComments(readUi('GalleryTile.vue'))
  const GRID_SOURCE = readUi('GalleryGrid.vue')
  const GRID_CSS = stripSfcComments(GRID_SOURCE)

  it('the card transition is on `scale`: returning to `transform` must not animate', () => {
    const tile = cssBlock(TILE_CSS, '.gv-tile')
    expect(declaration(tile, 'transition')).toBe('scale 120ms ease-out')
    // The growth itself moved to the same property, or the rule above animates nothing.
    const hover = cssBlock(TILE_CSS, '.gv-tile:hover')
    expect(declaration(hover, 'scale')).toBe('1.02')
    // …and the hover must NOT declare a `transform` at all. It used to restate the
    // placement there, which put the placement INSIDE the scale's matrix: individual
    // transform properties compose translate → rotate → scale → transform, so a
    // `scale` multiplied the card's own coordinates and a card low on the wall flew
    // down and right on hover (owner, 2026-11-25: «чем ниже фотография, тем страннее
    // она себя ведёт»). The placement lives in `translate` on the base rule, which
    // composes OUTSIDE `scale`, so the growth is about the card's own centre.
    expect(declaration(hover, 'transform')).toBeNull()
    expect(declaration(cssBlock(TILE_CSS, '.gv-tile'), 'translate')).toBe(
      'var(--gv-x) var(--gv-y)',
    )
  })

  it('the blurred ground comes back through the wall, one card per frame', () => {
    const rule = cssBlock(GRID_CSS, ".gv-wall--flown[data-phase='idle'] :deep(.gv-backdrop)")
    // A DISCRETE property with a delay: the value flips when the delay expires, so each
    // card's re-raster lands in its own frame instead of all thirty in one.
    expect(rule).toMatch(/transition:\s*visibility 0s linear/)
    expect(rule).toContain('calc(var(--gv-n, 0) * var(--gv-ground-step, 48ms))')
    // The number lives in the config, and only there.
    expect(gridTransitionVars(GRID_TRANSITION, 'rebuild')['--gv-ground-step']).toBe(
      `${GRID_TRANSITION.rebuild.groundStep}ms`,
    )
    // The tile carries its own index, which is the only thing that makes the stagger a
    // stagger. `--gv-i` cannot be it: that is a rank among the tiles ON SCREEN, and the
    // grounds belong to the pack. Asserted from a MOUNTED wall — each tile's inline
    // `--gv-n` is its own index — in `the wall publishes the flight to the DOM`.
  })

  it('a rebuild drops the rounded clip while the cards scale — and nothing else', () => {
    const rule = cssBlock(GRID_CSS, ".gv-wall[data-kind='rebuild'][data-phase='morph'] :deep(.gv-tile)")
    expect(declaration(rule, 'border-radius')).toBe('0')
    // The rule is a clip decision, not geometry: a second travel leg here is the
    // defect the rest of this suite exists for.
    expect(rule).not.toMatch(/(^|;)\s*(animation|translate|scale)\s*:/)
    for (const property of ['width', 'height', 'left', 'top']) {
      expect(rule, `${property} is touched by the rounded-clip leg`).not.toMatch(
        new RegExp(`(^|;)\\s*${property}\\s*:`),
      )
    }
    // Scoped to the REBUILD, so the page change keeps the behaviour it was measured with.
    expect(cssBlock(GRID_CSS, ".gv-wall[data-phase='morph'] :deep(.gv-tile)")).not.toContain('border-radius')
  })
})
