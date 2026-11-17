/**
 * THE INLINE TIERS — the pure half of the settings strip's width decision
 * (owner, 2026-11-18: «у меня монитор 21:9, на нём панелька может быть более
 * открытой, чем сейчас… можно открыть и сорт, и page»).
 *
 * `core/toolbar-tiers.ts` is the whole decision expressed as numbers: the strip's
 * available width in, the tier out, with the hysteresis inside. This suite pins
 * it WITHOUT a layout engine — happy-dom has none, so a mounted component can
 * only ever prove the contract, never the geometry. The component-side tests
 * live in `GalleryUiToolbarInline.test.ts`; the numbers they must agree on are
 * fixed here.
 *
 * The arithmetic the scenarios below are built on (and the component test
 * re-uses, so the two suites cannot silently disagree):
 *
 *   flat:    sort 300 · per-page 260 · folder 420 · site 500
 *   trigger: sort 110 · per-page 120 · folder 150 · site 150
 *   base:    425   (the flat groups, the dividers, the gaps — never changes shape)
 *
 *   span(0) = 955, span(1) = 1145, span(2) = 1285, span(3) = 1565, span(4) = 1905
 */

import { describe, expect, it } from 'vitest'

import {
  INLINE_PRIORITY,
  MAX_TIER,
  TIER_SLACK_PX,
  canRenderInline,
  clampTier,
  inlineKeysFor,
  resolveInlineTier,
  tierSpanPx,
  type InlineGroupKey,
  type InlineTierMeasurements,
} from '../mediavault/views/gallery/core/toolbar-tiers'

const FLAT: Record<InlineGroupKey, number> = { sort: 300, 'per-page': 260, folder: 420, site: 500 }
const TRIGGER: Record<InlineGroupKey, number> = { sort: 110, 'per-page': 120, folder: 150, site: 150 }
const BASE = 425

function measurements(availablePx: number, currentTier: number, slackPx?: number): InlineTierMeasurements {
  return { availablePx, flatPx: FLAT, triggerPx: TRIGGER, basePx: BASE, currentTier, slackPx }
}

describe('the priority is the owner\'s, and the tiers fall out of it', () => {
  it('sort first, per-page second, then the content filters', () => {
    // «можно открыть и сорт, и page» — his two, in the order the sentence names
    // them. Folder outranks site because site's set is the server's GROUP BY and
    // can grow without bound, while folder's four pills are fixed.
    expect(INLINE_PRIORITY).toEqual(['sort', 'per-page', 'folder', 'site'])
    expect(MAX_TIER).toBe(4)
  })

  it('inlineKeysFor returns nested prefixes, never an arbitrary subset', () => {
    expect(inlineKeysFor(0)).toEqual([])
    expect(inlineKeysFor(1)).toEqual(['sort'])
    expect(inlineKeysFor(2)).toEqual(['sort', 'per-page'])
    expect(inlineKeysFor(3)).toEqual(['sort', 'per-page', 'folder'])
    expect(inlineKeysFor(4)).toEqual(['sort', 'per-page', 'folder', 'site'])
    // Out-of-range inputs clamp instead of lying about the set.
    expect(inlineKeysFor(9)).toEqual(['sort', 'per-page', 'folder', 'site'])
    expect(inlineKeysFor(-1)).toEqual([])
    expect(inlineKeysFor(Number.NaN)).toEqual([])
  })

  it('tierSpanPx is the hand-computed ladder, and it is monotone', () => {
    const m = measurements(10_000, 0)
    expect(tierSpanPx(m, 0)).toBe(955)
    expect(tierSpanPx(m, 1)).toBe(1145)
    expect(tierSpanPx(m, 2)).toBe(1285)
    expect(tierSpanPx(m, 3)).toBe(1555)
    expect(tierSpanPx(m, 4)).toBe(1905)
    for (let tier = 0; tier < MAX_TIER; tier++) {
      expect(tierSpanPx(m, tier + 1)).toBeGreaterThan(tierSpanPx(m, tier))
    }
  })
})

describe('canRenderInline — the predicate', () => {
  it('true when the parts fit with the full slack to spare', () => {
    expect(canRenderInline(1000, [900])).toBe(true)
    expect(canRenderInline(1000, [900], 24)).toBe(true)
    expect(canRenderInline(1000, [500, 400])).toBe(true)
  })

  it('false at the boundary minus one pixel — exactly-enough is NOT room', () => {
    expect(canRenderInline(1000, [976])).toBe(true) // 24 to spare, the last true pixel
    expect(canRenderInline(1000, [977])).toBe(false) // 23 — below the deadband
    expect(canRenderInline(1000, [1000])).toBe(false)
    expect(canRenderInline(1000, [1001])).toBe(false)
    // A zero/NaN width is not a measurement; refuse to decide on it.
    expect(canRenderInline(1000, [Number.NaN])).toBe(false)
    expect(canRenderInline(0, [])).toBe(false)
    expect(canRenderInline(-50, [])).toBe(false)
  })

  it('the default slack is the hysteresis constant', () => {
    expect(TIER_SLACK_PX).toBe(24)
    expect(canRenderInline(1024, [1000])).toBe(true)
    expect(canRenderInline(1023, [1000])).toBe(false)
  })
})

describe('resolveInlineTier — climbing the ladder', () => {
  it('holds tier 0 on the narrow strip the collapsing was measured on', () => {
    // 1088 of clip box at 1440x900: nothing fits, everything stays a disclosure.
    expect(resolveInlineTier(measurements(1088, 0))).toBe(0)
  })

  it('unfolds sort alone once it fits with 24px of headroom', () => {
    // span(1) = 1145 → needs ≥ 1169.
    expect(resolveInlineTier(measurements(1168, 0))).toBe(0)
    expect(resolveInlineTier(measurements(1169, 0))).toBe(1)
  })

  it('then per-page, then folder, then site — one per rung, never a jump', () => {
    // span(2) = 1285 → ≥ 1309; span(3) = 1555 → ≥ 1579; span(4) = 1905 → ≥ 1929.
    expect(resolveInlineTier(measurements(1308, 1))).toBe(1)
    expect(resolveInlineTier(measurements(1309, 1))).toBe(2)
    expect(resolveInlineTier(measurements(1578, 2))).toBe(2)
    expect(resolveInlineTier(measurements(1579, 2))).toBe(3)
    expect(resolveInlineTier(measurements(1928, 3))).toBe(3)
    expect(resolveInlineTier(measurements(1929, 3))).toBe(4)
  })

  it('a huge width opens everything from nothing in one pass', () => {
    expect(resolveInlineTier(measurements(2400, 0))).toBe(4)
  })
})

describe('resolveInlineTier — the hysteresis edge', () => {
  it('stays while it fits, and falls back on the FIRST pixel of overflow', () => {
    // Tier 1's span is 1145. At 1146 the row fits (no slack, but no overflow)…
    expect(resolveInlineTier(measurements(1146, 1))).toBe(1)
    // …at 1145 exactly it still fits (strict `>` for the fallback)…
    expect(resolveInlineTier(measurements(1145, 1))).toBe(1)
    // …and at 1144 it scrolls, which the row may never do.
    expect(resolveInlineTier(measurements(1144, 1))).toBe(0)
  })

  it('re-expansion waits for the 24px headroom, so the edge is a deadband', () => {
    // After the fallback above, the SAME 1145px is not enough to come back:
    // the upgrade needs span(1) ≤ 1145 − 24. The knife-edge became a ~25px band.
    expect(resolveInlineTier(measurements(1145, 0))).toBe(0)
    expect(resolveInlineTier(measurements(1168, 0))).toBe(0)
    expect(resolveInlineTier(measurements(1169, 0))).toBe(1)
  })

  it('a 1px wobble across the boundary cannot toggle the tier', () => {
    // Drop…
    expect(resolveInlineTier(measurements(1144, 1))).toBe(0)
    // …and immediately back: still collapsed, because 1145 needs 1169 now.
    expect(resolveInlineTier(measurements(1145, 0))).toBe(0)
    // And from the upgraded side: 1169 upgraded; 1146 would overflow from tier 1?
    // No — it fits, so it HOLDS. That asymmetry is the whole design.
    expect(resolveInlineTier(measurements(1146, 1))).toBe(1)
  })

  it('an overflowing high tier falls all the way back in one pass', () => {
    expect(resolveInlineTier(measurements(1000, 4))).toBe(0)
    expect(resolveInlineTier(measurements(1200, 4))).toBe(1)
    expect(resolveInlineTier(measurements(1400, 4))).toBe(2)
  })

  it('the current tier never lies about the set it keeps', () => {
    // Out-of-range current tiers clamp before anything else reads them.
    expect(resolveInlineTier(measurements(10_000, 99))).toBe(4)
    expect(resolveInlineTier(measurements(10_000, -3))).toBe(4)
    // An unusable width (no layout yet) holds wherever it was.
    expect(resolveInlineTier(measurements(0, 2))).toBe(2)
    expect(resolveInlineTier(measurements(Number.NaN, 2))).toBe(2)
  })
})

describe('clampTier', () => {
  it('clamps, truncates and refuses non-numbers', () => {
    expect(clampTier(2)).toBe(2)
    expect(clampTier(-1)).toBe(0)
    expect(clampTier(99)).toBe(4)
    expect(clampTier(2.9)).toBe(2)
    expect(clampTier(Number.NaN)).toBe(0)
  })
})
