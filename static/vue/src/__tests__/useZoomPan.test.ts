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
})
