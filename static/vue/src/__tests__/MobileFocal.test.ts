/**
 * ─── THE PINCH PIVOT, MEASURED IN NUMBERS ────────────────────────────────────
 * The owner's complaint was that the zoom grew away from the finger being moved
 * («увеличение идёт от того пальца, который я двигаю»). The fix is the midpoint
 * formula in `shared/viewer/mobileFocal.ts`; these cases pin the two properties
 * that make the gesture feel anchored:
 *
 *   1. the content point under the MIDPOINT does not move while the scale
 *      changes (0.00 px of drift, the figure the owner's artifact showed);
 *   2. the same is true when the midpoint itself travels, which is what a real
 *      two-finger pinch does — the anchor follows the fingers, it does not
 *      re-seat itself under every frame's new midpoint.
 */
import { describe, expect, it } from 'vitest'
import { clampPan, contentUnder, focalTranslate, pinchTo, project, type PanBox } from '../shared/viewer/mobileFocal'

const BOX: PanBox = { x: 57, y: 0, w: 276, h: 552 }
const STAGE_W = 390
const STAGE_H = 552

function drift(box: PanBox, startTx: number, startTy: number, startScale: number, m: { x: number; y: number }, nextScale: number): number {
  const anchor = contentUnder(startTx, startTy, startScale, m)
  const t = focalTranslate(startTx, startTy, startScale, m, nextScale)
  const after = project(t.tx, t.ty, nextScale, anchor)
  return Math.hypot(after.x - m.x, after.y - m.y)
}

describe('mobile focal maths', () => {
  it('keeps the content point under a fixed midpoint at 0.00 px of drift', () => {
    const mid = { x: 200, y: 260 }
    for (const next of [1.2, 1.75, 2.5, 3.4, 4.8]) {
      expect(drift(BOX, 0, 0, 1, mid, next)).toBeLessThan(0.005)
      // …and back down again, from a zoomed state.
      expect(drift(BOX, -234, -390, 3, mid, next)).toBeLessThan(0.005)
    }
  })

  it('follows a midpoint that moves between frames', () => {
    // Frame 1: pinch at the centre. Frame 2: the fingers travel right and down.
    const first = focalTranslate(0, 0, 1, { x: 195, y: 276 }, 1.6)
    const movedMid = { x: 240, y: 300 }
    // The frame's own pivot is the point under the midpoint when the frame
    // starts; it must still be under the fingertips when the frame ends.
    const pivot = contentUnder(first.tx, first.ty, 1.6, movedMid)
    const second = focalTranslate(first.tx, first.ty, 1.6, movedMid, 2.1)
    const painted = project(second.tx, second.ty, 2.1, pivot)
    expect(Math.hypot(painted.x - movedMid.x, painted.y - movedMid.y)).toBeLessThan(0.005)
  })

  it('is a no-op for degenerate input', () => {
    expect(focalTranslate(10, 20, 1, { x: 0, y: 0 }, 0)).toEqual({ tx: 10, ty: 20 })
    expect(focalTranslate(10, 20, 0, { x: 0, y: 0 }, 2)).toEqual({ tx: 10, ty: 20 })
    expect(focalTranslate(10, 20, 1, { x: NaN, y: 0 }, 2)).toEqual({ tx: 10, ty: 20 })
  })

  it('the anchored pinch is blind to how the two pointers\' events interleave', () => {
    // A real pinch delivers one pointermove per finger. Anchor the gesture once,
    // then every frame is `t = m − anchor·s` — so the result depends only on the
    // pointers' CURRENT positions, never on the order they moved in.
    const anchor = { x: 195, y: 332 }
    const startDist = 200
    const frames: Array<[{ x: number; y: number }, { x: number; y: number }]> = [
      [{ x: 82.5, y: 380 }, { x: 307.5, y: 380 }],
      [{ x: 45, y: 380 }, { x: 345, y: 380 }],
    ]
    for (const [a, b] of frames) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const s = Math.hypot(b.x - a.x, b.y - a.y) / startDist
      const t = pinchTo(anchor, mid, s)
      // The captured content point is exactly under the midpoint of THIS frame.
      expect(t.tx + anchor.x * s).toBeCloseTo(mid.x, 6)
      expect(t.ty + anchor.y * s).toBeCloseTo(mid.y, 6)
    }
    // …and the half-updated midpoint of a single finger's event would have put
    // the anchor 6.25 px off — which is the accumulation the anchor removes.
    const halfMid = { x: (82.5 + 295) / 2, y: 380 }
    const halfScale = Math.hypot(295 - 82.5, 0) / startDist
    const half = pinchTo(anchor, halfMid, halfScale)
    expect(Math.abs(half.tx + anchor.x * halfScale - 195)).toBeGreaterThan(5)
  })
})

describe('mobile pan clamp', () => {
  it('centres a photo that fits and zeroes the pan', () => {
    expect(clampPan(BOX, 40, -30, 1, STAGE_W, STAGE_H)).toEqual({ tx: 0, ty: 0 })
  })

  it('never lets a scaled photo leave a gap at the edge', () => {
    const s = 2
    const wide = { x: 0, y: 0, w: 300, h: 300 }
    // Dragging right past the limit parks the LEFT edge flush with the stage.
    const farRight = clampPan(wide, 9999, 9999, s, 390, 552)
    expect(wide.x * s + farRight.tx).toBeCloseTo(0, 5)
    // Dragging left past the limit parks the RIGHT edge flush with the stage.
    const farLeft = clampPan(wide, -9999, -9999, s, 390, 552)
    expect(wide.x * s + wide.w * s + farLeft.tx).toBeCloseTo(390, 5)
  })

  it('centres on an axis where the photo is still smaller than the stage', () => {
    // A narrow photo laid out 100px from the left: centring moves it to 145px
    // from the left, i.e. the pan it reports is +45. This is the algebra that
    // keeps a zoomed-in panorama from hugging one edge.
    const narrow = { x: 100, y: 0, w: 100, h: 500 }
    const c = clampPan(narrow, 0, 0, 1, 390, 552)
    expect(c.tx).toBeCloseTo(45, 5)
    // Height 500 < 552, so the vertical axis is centred rather than pinned.
    expect(c.ty).toBeCloseTo(26, 5)
  })
})
