/**
 * PORTED 2026-10-11 from `gallery-mockup/src/core/preview/thumb-ratio.spec.ts`.
 * Import paths only: `core/preview/thumb-ratio.ts` is a BYTE-IDENTICAL port (diff 0).
 *
 * The tolerance used throughout is the module's own `EPSILON`, asserted as an
 * inequality (`<=`) rather than through `toBeCloseTo`, because
 * `toBeCloseTo(x, 6)` actually means `< 0.5e-6` — tighter than the contract this
 * module promises, and it would silently pass a clamp that undershot the floor.
 */

import { describe, expect, it } from 'vitest'

import { DEFAULT_RATIO, EPSILON, RATIO_FLOOR, getThumbRatio } from '../mediavault/views/gallery/core/preview/thumb-ratio'

/**
 * Asserts the value sits ON the 9:21 floor: within `EPSILON` of the nominal
 * ratio, and not below the clamped floor. The second half is what makes this a
 * floor assertion — a pass-through of the raw 9:24 ratio (0.375) fails both.
 */
function expectFlooredTo(value: number): void {
  expect(Math.abs(value - RATIO_FLOOR)).toBeLessThanOrEqual(EPSILON)
  expect(value).toBeGreaterThanOrEqual(RATIO_FLOOR - EPSILON)
}

describe('getThumbRatio', () => {
  it('returns 9/21 for an exactly 9:21 source', () => {
    const raw = 9 / 21
    expect(raw).toBe(RATIO_FLOOR)
    expectFlooredTo(getThumbRatio(9, 21))
  })

  it('floors 9:24 UP to 9/21 because its w/h (0.375) is BELOW the floor', () => {
    // The direction proof: the raw ratio is smaller than the floor, so a correct
    // implementation can only raise it. `Math.min` would return 0.375 here.
    expect(9 / 24).toBeLessThan(RATIO_FLOOR)
    expectFlooredTo(getThumbRatio(9, 24))
  })

  it('floors 9:120 UP to 9/21', () => {
    expect(9 / 120).toBeLessThan(RATIO_FLOOR)
    expectFlooredTo(getThumbRatio(9, 120))
  })

  it('floors an extreme 1000x10000 up to 9/21', () => {
    expect(1000 / 10000).toBeLessThan(RATIO_FLOOR)
    expectFlooredTo(getThumbRatio(1000, 10000))
  })

  it('keeps 9:21 at 1080x2520 on the floor instead of falling through to 1', () => {
    // Proves the epsilon buys scale-stability: a large-pixel 9:21 source must
    // land on the ratio, NOT on DEFAULT_RATIO, and NOT below the floor.
    const ratio = getThumbRatio(1080, 2520)
    expect(ratio).not.toBe(DEFAULT_RATIO)
    expectFlooredTo(ratio)
  })

  it('passes 9:16 through untouched, exactly', () => {
    // The counterweight to the five tests above: a floor that is a cap would
    // collapse this landscape-ish 0.5625 down to 0.428571.
    expect(9 / 16).toBeGreaterThan(RATIO_FLOOR)
    expect(getThumbRatio(9, 16)).toBe(9 / 16)
  })

  it('passes 1920x1080 through untouched, exactly 16/9', () => {
    expect(getThumbRatio(1920, 1080)).toBe(16 / 9)
  })

  it('leaves a square at exactly 1', () => {
    expect(getThumbRatio(100, 100)).toBe(1)
  })

  it('falls back to 1 for zero, negative and non-finite dimensions', () => {
    expect(getThumbRatio(0, 0)).toBe(DEFAULT_RATIO)
    expect(getThumbRatio(0, 500)).toBe(DEFAULT_RATIO)
    expect(getThumbRatio(500, 0)).toBe(DEFAULT_RATIO)
    expect(getThumbRatio(-9, 21)).toBe(DEFAULT_RATIO)
    expect(getThumbRatio(9, -21)).toBe(DEFAULT_RATIO)
    expect(getThumbRatio(Number.NaN, 10)).toBe(DEFAULT_RATIO)
    expect(getThumbRatio(10, Number.NaN)).toBe(DEFAULT_RATIO)
    expect(getThumbRatio(Number.POSITIVE_INFINITY, 10)).toBe(DEFAULT_RATIO)
    expect(getThumbRatio(10, Number.NEGATIVE_INFINITY)).toBe(DEFAULT_RATIO)
  })

  it('is a pure function: identical inputs give an identical, unchanged input value', () => {
    const first = getThumbRatio(9, 24)
    const second = getThumbRatio(9, 24)
    expect(first).toBe(second)
  })
})