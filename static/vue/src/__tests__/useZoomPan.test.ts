import { describe, it, expect } from 'vitest'
import { ref, type Ref } from 'vue'
import { useZoomPan, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from '../composables/useZoomPan'

/* ───── Harness: a container with a fake layout size (happy-dom has no layout) ───── */

function makeHarness(width = 1000, height = 600): {
  el: HTMLElement
  containerRef: Ref<HTMLElement | null>
  zp: ReturnType<typeof useZoomPan>
} {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientWidth', { value: width, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: height, configurable: true })
  const containerRef: Ref<HTMLElement | null> = ref(el)
  return { el, containerRef, zp: useZoomPan(containerRef) }
}

/* Harness for the natural-size content case: a container + a content element
   with its OWN layout size (manga spread). Sizes are faked — happy-dom has no
   layout, so clientWidth/clientHeight are always 0 unless defined. */
function makeContentHarness(contentW = 800, contentH = 400, width = 1000, height = 600): {
  containerEl: HTMLElement
  contentEl: HTMLElement
  zp: ReturnType<typeof useZoomPan>
} {
  const containerEl = document.createElement('div')
  Object.defineProperty(containerEl, 'clientWidth', { value: width, configurable: true })
  Object.defineProperty(containerEl, 'clientHeight', { value: height, configurable: true })
  const contentEl = document.createElement('div')
  Object.defineProperty(contentEl, 'clientWidth', { value: contentW, configurable: true })
  Object.defineProperty(contentEl, 'clientHeight', { value: contentH, configurable: true })
  const containerRef: Ref<HTMLElement | null> = ref(containerEl)
  const contentRef: Ref<HTMLElement | null> = ref(contentEl)
  return { containerEl, contentEl, zp: useZoomPan(containerRef, contentRef) }
}

function wheel(deltaY: number, clientX = 500, clientY = 300): WheelEvent {
  const e = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true })
  // happy-dom's WheelEvent constructor drops clientX/clientY from its init —
  // inject them manually (real browsers pass them through).
  Object.defineProperty(e, 'clientX', { value: clientX })
  Object.defineProperty(e, 'clientY', { value: clientY })
  return e
}

function pointerDown(x: number, y: number, pointerId = 1): PointerEvent {
  return new PointerEvent('pointerdown', { clientX: x, clientY: y, button: 0, pointerId, bubbles: true })
}

function pointerMove(x: number, y: number, pointerId = 1): PointerEvent {
  return new PointerEvent('pointermove', { clientX: x, clientY: y, pointerId, bubbles: true })
}

function pointerUp(x: number, y: number, pointerId = 1): PointerEvent {
  return new PointerEvent('pointerup', { clientX: x, clientY: y, pointerId, bubbles: true })
}

/* ═══════════════════════════════════════════════ */

describe('useZoomPan', () => {
  it('zoomIn/zoomOut step by 0.25 and clamp scale to [1, 5]', () => {
    const { zp } = makeHarness()

    zp.zoomIn()
    expect(zp.scale.value).toBe(1 + ZOOM_STEP)

    zp.zoomIn()
    expect(zp.scale.value).toBe(1 + ZOOM_STEP * 2)

    // Zoom in far beyond MAX → clamped at MAX
    for (let i = 0; i < 20; i++) zp.zoomIn()
    expect(zp.scale.value).toBe(ZOOM_MAX)

    zp.zoomOut()
    expect(zp.scale.value).toBe(ZOOM_MAX - ZOOM_STEP)

    // Zoom out far beyond MIN → clamped at MIN (never negative)
    for (let i = 0; i < 30; i++) zp.zoomOut()
    expect(zp.scale.value).toBe(ZOOM_MIN)
  })

  it('reset() restores scale=1, x=0, y=0', () => {
    const { zp } = makeHarness()
    zp.zoomIn()
    zp.zoomIn()
    zp.onWheel(wheel(-100, 700, 300))
    zp.onPointerDown(pointerDown(400, 300))
    zp.onPointerMove(pointerMove(600, 300))
    expect(zp.scale.value).toBeGreaterThan(1)

    zp.reset()
    expect(zp.scale.value).toBe(1)
    expect(zp.x.value).toBe(0)
    expect(zp.y.value).toBe(0)
    expect(zp.isZoomed.value).toBe(false)
  })

  it('wheel up zooms to cursor and keeps the content point under the cursor fixed', () => {
    const { zp } = makeHarness(1000, 600)
    // Container is treated as at (0,0); cursor at clientX=700 → offset from center = 200
    const cursorX = 700
    const cursorY = 300

    zp.onWheel(wheel(-100, cursorX, cursorY))

    const centerX = 500
    const centerY = 300
    expect(zp.scale.value).toBeCloseTo(1.1, 5)
    // Content point that was under the cursor stays under it after the zoom:
    const before = (cursorX - centerX - 0) / 1
    const after = (cursorX - centerX - zp.x.value) / zp.scale.value
    expect(after).toBeCloseTo(before, 5)
    // Cursor was off-center (right side) → content shifts left (negative x)
    expect(zp.x.value).toBeLessThan(0)
    expect(zp.y.value).toBeCloseTo(0, 5)
  })

  it('pan is clamped so |x| <= (scale-1)*baseW/2 and |y| <= (scale-1)*baseH/2', () => {
    const { zp } = makeHarness(1000, 600)
    zp.zoomIn() // scale 1.25
    zp.zoomIn() // scale 1.5
    const maxX = ((zp.scale.value - 1) * 1000) / 2 // 250
    const maxY = ((zp.scale.value - 1) * 600) / 2 // 150

    zp.onPointerDown(pointerDown(100, 100))
    zp.onPointerMove(pointerMove(100 + 10000, 100 + 5000))
    expect(zp.x.value).toBe(maxX)
    expect(zp.y.value).toBe(maxY)

    zp.onPointerMove(pointerMove(100 - 10000, 100 - 5000))
    expect(zp.x.value).toBe(-maxX)
    expect(zp.y.value).toBe(-maxY)
  })

  it('drag without a preceding pointerdown is ignored', () => {
    const { zp } = makeHarness()
    zp.onPointerMove(pointerMove(999, 999))
    expect(zp.x.value).toBe(0)
    expect(zp.y.value).toBe(0)
  })

  it('wheel down at scale=1 clamps to 1 (never below MIN)', () => {
    const { zp } = makeHarness()
    zp.onWheel(wheel(100)) // deltaY > 0 → zoom out
    expect(zp.scale.value).toBe(1)
    expect(zp.isZoomed.value).toBe(false)
  })

  it('zoom steps re-clamp pan to the new (smaller) bounds', () => {
    const { zp } = makeHarness(1000, 600)
    zp.zoomIn() // 1.25
    zp.zoomIn() // 1.5
    const maxXAt15 = ((1.5 - 1) * 1000) / 2 // 250
    zp.onPointerDown(pointerDown(0, 0))
    zp.onPointerMove(pointerMove(1000, 600))
    expect(zp.x.value).toBe(maxXAt15)

    zp.zoomOut() // scale 1.25 → maxX = 125
    const maxXAt125 = ((1.25 - 1) * 1000) / 2
    expect(zp.x.value).toBe(maxXAt125)
  })

  it('isZoomed is true only above 1.001', () => {
    const { zp } = makeHarness()
    expect(zp.isZoomed.value).toBe(false)
    zp.onWheel(wheel(-100)) // 1.1
    expect(zp.isZoomed.value).toBe(true)
  })

  /* ─── contentRef: natural-size content (manga spread) pan bounds ─── */

  it('contentRef: scale=2 clamps pan to (scale*content - container)/2 per axis', () => {
    // Container 1000×600, content 800×400 → maxPan X = (2*800-1000)/2 = 300,
    // maxPan Y = (2*400-600)/2 = 100.
    const { zp } = makeContentHarness(800, 400, 1000, 600)
    for (let i = 0; i < 4; i++) zp.zoomIn() // 1.25 → 1.5 → 1.75 → 2

    // Drag far down-right → clamped to +300/+100
    zp.onPointerDown(pointerDown(0, 0))
    zp.onPointerMove(pointerMove(10000, 10000))
    expect(zp.x.value).toBe(300)
    expect(zp.y.value).toBe(100)

    // Drag far up-left → clamped to -300/-100
    zp.onPointerMove(pointerMove(-10000, -10000))
    expect(zp.x.value).toBe(-300)
    expect(zp.y.value).toBe(-100)
  })

  it('contentRef: intermediate drags stay inside [-maxPan, maxPan] (never leave bounds)', () => {
    const { zp } = makeContentHarness(800, 400, 1000, 600)
    for (let i = 0; i < 4; i++) zp.zoomIn() // scale 2 → maxX = 300, maxY = 100

    // Any pan offset must keep the scaled content fully inside the container:
    // x ∈ [-300, 300], y ∈ [-100, 100].
    const attempts: Array<[number, number]> = [
      [150, 0],
      [-250, 40],
      [999, -999],
      [0, 0],
      [120, -80],
    ]
    for (const [dx, dy] of attempts) {
      zp.onPointerDown(pointerDown(0, 0))
      zp.onPointerMove(pointerMove(dx, dy))
      expect(zp.x.value).toBeGreaterThanOrEqual(-300)
      expect(zp.x.value).toBeLessThanOrEqual(300)
      expect(zp.y.value).toBeGreaterThanOrEqual(-100)
      expect(zp.y.value).toBeLessThanOrEqual(100)
    }
  })

  it('contentRef: no pan at scale=1 when content fits inside the container', () => {
    // (1*800 - 1000)/2 = -100 → clamped to 0 by max(0, …): a natural-size
    // spread that fits must stay centered, not "run into emptiness".
    const { zp } = makeContentHarness(800, 400, 1000, 600)
    zp.onPointerDown(pointerDown(0, 0))
    zp.onPointerMove(pointerMove(300, 300))
    expect(zp.x.value).toBe(0)
    expect(zp.y.value).toBe(0)
    expect(zp.isZoomed.value).toBe(false)
  })

  it('contentRef: zero-size content (no layout) clamps to 0, never NaN', () => {
    // happy-dom has no layout → both client sizes are 0 unless faked.
    const { zp } = makeContentHarness(0, 0, 0, 0)
    for (let i = 0; i < 4; i++) zp.zoomIn() // scale 2
    expect(zp.scale.value).toBe(2)
    zp.onWheel(wheel(-100, 300, 200))
    expect(Number.isNaN(zp.x.value)).toBe(false)
    expect(Number.isNaN(zp.y.value)).toBe(false)
    expect(zp.x.value).toBe(0)
    expect(zp.y.value).toBe(0)
  })

  it('contentRef: zoom out re-clamps pan to the smaller bounds', () => {
    const { zp } = makeContentHarness(800, 400, 1000, 600)
    for (let i = 0; i < 4; i++) zp.zoomIn() // scale 2 → maxX = 300
    zp.onPointerDown(pointerDown(0, 0))
    zp.onPointerMove(pointerMove(10000, 0))
    expect(zp.x.value).toBe(300)

    zp.zoomOut() // scale 1.75 → maxX = (1.75*800-1000)/2 = 200
    expect(zp.x.value).toBe(200)
  })
})
