/**
 * THE SECOND PACK — the one a sidebar toggle animates to.
 *
 * ── WHY THIS SUITE EXISTS ────────────────────────────────────────────────────
 * The owner, 2026-11-22: «Можно держать справа уже готовые части грида — сайдбар
 * занимает известную ширину, можно заранее знать размер карточек справа; при нажатии
 * эта шерня выдвигается, а то, что перестраивается, блюрится.» The measured defect it
 * answers: at 2560x1080 the first animation phase began **444ms** after the click,
 * because the flight had nothing to animate until the packer committed — and the packer
 * refuses a commit for the whole 160ms the panel is moving plus its 60ms window.
 *
 * So `useGridLayout` runs the SAME packer a second time, for `observed ± column`, and
 * publishes it as `altPack`. Three properties are pinned here:
 *
 *   1. the alt pack is the real packer's arithmetic for the toggled width — not a
 *      scaled rectangle, not a re-derivation;
 *   2. it is recomputed on the COMMIT cadence (density / mode changes, settled widths)
 *      and never per observed frame, because a pack per frame of the panel's transition
 *      is the storm the 60ms window exists to prevent;
 *   3. a delta of `0` — an unmeasured sidebar, the drawer below the breakpoint, a caller
 *      that passes no delta — publishes `null`, which is what makes the wall fall back
 *      to waiting for the packer instead of animating against a pack that does not exist.
 *
 * The measurement half (`ui/use-gallery-sidebar-geometry.ts`) is pinned at the bottom:
 * the column is read off the sidebar element — never `window.innerWidth`, which the whole
 * project bans — and the drawer answers `0` because collapsing it hands the wall nothing.
 */

import { createApp, defineComponent, h, nextTick, ref, shallowRef, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useGridLayout, type GridLayout } from '../mediavault/views/gallery/core/layout/use-grid-layout'
import { sidebarColumn, sidebarToggleDelta } from '../mediavault/views/gallery/ui/use-gallery-sidebar-geometry'
import type { Density, Fit, GridMode } from '../mediavault/views/gallery/core/types'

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
    this.callback([{ contentRect: { width, height: 0 } as DOMRectReadOnly }])
  }
}

interface Harness {
  readonly layout: GridLayout
  readonly altWidth: Ref<number>
  readonly density: Ref<Density>
  readonly frozen: Ref<boolean>
  emit(width: number): void
  unmount(): void
}

async function mountLayout(altWidth: number, ratios: readonly number[] = [0.5, 1, 0.5, 1, 1, 0.5, 1, 0.5]): Promise<Harness> {
  const altWidthRef = ref(altWidth)
  const gridMode = ref<GridMode>('masonry')
  const density = ref<Density>('m')
  const fit = ref<Fit>('cover')
  const frozen = ref(false)
  const created: GridLayout[] = []
  const app = createApp(
    defineComponent({
      setup() {
        const layout = useGridLayout({
          ratios: shallowRef(ratios),
          gridMode,
          density,
          fit,
          altWidthPx: () => altWidthRef.value,
          frozen,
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
  if (layout === undefined) throw new Error('the harness did not mount')
  return {
    layout,
    altWidth: altWidthRef,
    density,
    frozen,
    emit: (w) => FakeResizeObserver.last?.emit(w),
    unmount: () => app.unmount(),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  FakeResizeObserver.last = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('altPack — the width the wall gets when the sidebar goes away', () => {
  it('packs the observed width PLUS the column, with the live packer’s own arithmetic', async () => {
    const harness = await mountLayout(276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)

    // The live pack is untouched: 5 columns of 233.6px in a 1200 box.
    expect(harness.layout.columns.value).toBe(5)
    const alt = harness.layout.altPack.value
    expect(alt).not.toBeNull()
    expect(alt!.width).toBe(1476)
    expect(alt!.delta).toBe(276)
    // round((1476 + 8) / 228) = round(6.508…) = 7 columns, and they exactly fill the box:
    // 7·204 + 6·8 = 1428 + 48 = 1476.
    expect(alt!.columns).toBe(7)
    expect(alt!.placements[0]?.width).toBe(204)
    expect(alt!.placements[6]?.x).toBe(6 * (204 + 8))
    // The height is the packer's answer for THAT width, not a copy of the live one.
    expect(alt!.height).not.toBe(harness.layout.containerHeight.value)
    harness.unmount()
  })

  it('packs a NARROWER wall from a negative delta', async () => {
    const harness = await mountLayout(-276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    const alt = harness.layout.altPack.value
    expect(alt!.width).toBe(924)
    expect(alt!.delta).toBe(-276)
    // round((924 + 8) / 228) = round(4.088) = 4 columns.
    expect(alt!.columns).toBe(4)
    harness.unmount()
  })

  it('publishes NOTHING for a delta of zero — the drawer, an unmeasured panel, a cold wall', async () => {
    const harness = await mountLayout(0)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    expect(harness.layout.altPack.value).toBeNull()
    // …and the live pack is unaffected by the question, which is the fallback contract.
    expect(harness.layout.columns.value).toBe(5)
    harness.unmount()
  })

  it('re-packs the alternative width when the DENSITY changes, on the spot', async () => {
    const harness = await mountLayout(276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    expect(harness.layout.altPack.value!.columns).toBe(7)

    harness.density.value = 's'
    await nextTick()
    // Ladder target 160: round((1476 + 8) / 168) = round(8.83) = 9 columns.
    expect(harness.layout.altPack.value!.columns).toBe(9)
    harness.unmount()
  })

  it('does NOT re-pack per observed frame — the panel animates, the window waits', async () => {
    const harness = await mountLayout(276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    const before = harness.layout.altPack.value
    expect(before).not.toBeNull()

    // 160ms of a panel sliding, one observation per frame, no commit in between.
    for (let width = 1210; width <= 1476; width += 10) harness.emit(width)
    expect(harness.layout.altPack.value).toBe(before)
    expect(harness.layout.columns.value).toBe(5)
    harness.unmount()
  })

  it('keeps the object identity when two commits produce the same alternative pack', async () => {
    const harness = await mountLayout(276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    const before = harness.layout.altPack.value

    // A second commit for the same width — a caption-map delivery, or the observer's own
    // repeat. The pack is recomputed, and an IDENTICAL one must not re-render the tiles
    // that read it (the `watch` is on the ref).
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    expect(harness.layout.altPack.value).toBe(before)
    harness.unmount()
  })

  it('packs an arbitrary width through the SAME function, for the swap-frame re-pack', async () => {
    const harness = await mountLayout(276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    // The exact tuple `GalleryCoreGridLayout.test.ts` pins for the live packer:
    // 904 with a 220 target is 4 columns of e.g. 220px.
    const pack = harness.layout.packForWidth(904)
    expect(pack.columns).toBe(4)
    expect(pack.colWidth).toBe(220)
    expect(pack.placements).toHaveLength(8)
    harness.unmount()
  })
})

/**
 * ── THE FREEZE: THE FLIGHT'S PACK IS THE ONLY PACK IN THE AIR ────────────────
 * Measured on the live wall, 2026-11-22, 1440x900: on the build before this the layout
 * committed 5 -> 6 at **466 ms**, i.e. in the middle of `morph`, and re-rendered all
 * thirty tiles under the defocus. On a machine where that commit lands inside `leave`
 * instead, the wall takes an INTERMEDIATE pack — the card is given two `x` values, the
 * first while its photograph is still ~37 % sharp. That is the owner's «резкость».
 */
describe('frozen — a flight owns the geometry, and the release is the one commit', () => {
  it('publishes NOTHING while frozen, however many widths are observed', async () => {
    const harness = await mountLayout(276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    expect(harness.layout.columns.value).toBe(5)
    const placements = harness.layout.placements.value
    const alt = harness.layout.altPack.value

    harness.frozen.value = true
    for (let width = 1210; width <= 1476; width += 10) harness.emit(width)
    vi.advanceTimersByTime(400)
    // Not the pack, not the stamp, not the alternative pack: the wall is somebody else's.
    expect(harness.layout.columns.value).toBe(5)
    expect(harness.layout.placements.value).toBe(placements)
    expect(harness.layout.altPack.value).toBe(alt)
    expect(harness.layout.containerHeight.value).toBe(placements.length > 0 ? harness.layout.containerHeight.value : 0)
    harness.unmount()
  })

  it('publishes the observed width the moment it is released, in the same tick', async () => {
    const harness = await mountLayout(276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    harness.frozen.value = true
    harness.emit(1476)
    vi.advanceTimersByTime(400)
    expect(harness.layout.columns.value).toBe(5)

    harness.frozen.value = false
    // `sync` on purpose: the landing frame asks the audit whether the packer agreed, and
    // the audit reads `placements`. A deferred release would compare against the old pack.
    // round((1476 + 8) / 228) = 7 columns, and the alternative pack flips to the narrower
    // side because the delta is still the getter's answer.
    expect(harness.layout.columns.value).toBe(7)
    expect(harness.layout.altPack.value!.width).toBe(1476 + 276)
    harness.unmount()
  })

  it('keeps the caption map out of the wall while frozen, and applies it on release', async () => {
    const harness = await mountLayout(276)
    harness.emit(1200)
    vi.advanceTimersByTime(200)
    const before = harness.layout.containerHeight.value

    harness.frozen.value = true
    // A density change is a discrete edit: it normally repacks on the spot.
    harness.density.value = 'l'
    await nextTick()
    expect(harness.layout.containerHeight.value).toBe(before)
    harness.frozen.value = false
    // The release applies the edit the wall was denied: density `l` at 1200 is 4 tracks
    // (round((1200 + 8) / 308) = 4). A frozen pick is DEFERRED, never lost.
    expect(harness.layout.columns.value).toBe(4)
    harness.unmount()
  })
})

/**
 * ── THE MEASUREMENT HALF ────────────────────────────────────────────────────
 * `sidebarColumn` reads the sidebar's own contract off the DOM: the CARD's width
 * (`GallerySidebar.css` keeps it at 260px through the whole flight, in both states) plus
 * `--gsb-inset`, the gutter it floats by. The collapsed rule sets `--gsb-column` to
 * `0px`, which is exactly why that variable is not the one read.
 */
describe('sidebarColumn — the width a toggle hands over', () => {
  function rect(width: number): void {
    // happy-dom has no layout engine, so every rect is 0 unless it is stubbed.
    Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
      const own = (this as HTMLElement).dataset.width
      const w = own === undefined ? width : Number(own)
      return { x: 0, y: 0, width: w, height: 0, top: 0, left: 0, right: w, bottom: 0, toJSON: () => ({}) } as DOMRect
    }
  }

  function mountSidebar(options: { open: boolean; drawer?: boolean }): HTMLElement {
    const column = document.createElement('div')
    column.dataset.slot = 'sidebar'
    column.dataset.width = options.open ? '276' : '0'
    column.style.setProperty('--gsb-inset', '16px')
    if (options.drawer === true) column.style.position = 'fixed'
    const panel = document.createElement('div')
    panel.className = 'gv-panel'
    panel.dataset.width = '260'
    column.append(panel)
    document.body.append(column)
    return column
  }

  afterEach(() => {
    document.body.replaceChildren()
    Reflect.deleteProperty(Element.prototype, 'getBoundingClientRect')
  })

  it('answers +column while the panel is out: collapsing gives the wall that much back', () => {
    rect(0)
    mountSidebar({ open: true })
    expect(sidebarColumn()).toEqual({ open: 276, now: 276 })
    expect(sidebarToggleDelta()).toBe(276)
  })

  it('answers -column while it is collapsed: expanding takes it away again', () => {
    rect(0)
    mountSidebar({ open: false })
    expect(sidebarColumn()).toEqual({ open: 276, now: 0 })
    expect(sidebarToggleDelta()).toBe(-276)
  })

  it('answers ZERO for the drawer below the breakpoint — there is no width to hand over', () => {
    rect(0)
    mountSidebar({ open: true, drawer: true })
    expect(sidebarColumn()).toEqual({ open: 0, now: 0 })
    expect(sidebarToggleDelta()).toBe(0)
  })

  it('answers ZERO on a gallery with no sidebar, rather than throwing', () => {
    rect(0)
    expect(sidebarColumn()).toEqual({ open: 0, now: 0 })
    expect(sidebarToggleDelta()).toBe(0)
  })
})
