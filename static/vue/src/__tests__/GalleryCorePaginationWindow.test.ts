/**
 * PORTED 2026-10-11 from `gallery-mockup/src/core/pagination/window.spec.ts`.
 * Import paths only: `core/pagination/window.ts` is a BYTE-IDENTICAL port (diff 0).
 *
 * Assertions are made on the flat token list (`'1'`, `'gap'`, …) because the
 * VISUAL ORDER of anchors and ellipses is the contract — a set comparison or a
 * count-only comparison would pass a window whose ellipsis sits in the wrong
 * place.
 */

import { describe, expect, it } from 'vitest'

import { type PaginationEntry, canNext, canPrev, isVisible, paginationWindow } from '../mediavault/views/gallery/core/pagination/window'

/** Flattens entries to comparable tokens so order and kind are both asserted. */
function tokens(entries: PaginationEntry[]): string[] {
  return entries.map((entry) => (entry.kind === 'gap' ? 'gap' : String(entry.page)))
}

describe('paginationWindow', () => {
  it('renders 1, gap, 5..9, gap, 42 for the middle of a 42-page set', () => {
    expect(tokens(paginationWindow(7, 42))).toEqual([
      '1',
      'gap',
      '5',
      '6',
      '7',
      '8',
      '9',
      'gap',
      '42',
    ])
  })

  it('marks each ellipsis as a gap entry with a null page', () => {
    const entries = paginationWindow(7, 42)
    const gaps = entries.filter((entry) => entry.kind === 'gap')
    expect(gaps).toHaveLength(2)
    for (const gap of gaps) expect(gap.page).toBeNull()
  })

  it('starts at page 1 with NO leading gap when the window is pinned to the head', () => {
    const entries = paginationWindow(1, 42)
    expect(entries[0]).toEqual({ kind: 'page', page: 1 })
    expect(entries[1]).toEqual({ kind: 'page', page: 2 })
    expect(tokens(entries)).toEqual(['1', '2', '3', '4', '5', 'gap', '42'])
  })

  it('ends at page 42 with NO trailing gap when the window is pinned to the tail', () => {
    const entries = paginationWindow(42, 42)
    const entriesArray = [...entries]
    const last = entriesArray[entriesArray.length - 1]
    const penultimate = entriesArray[entriesArray.length - 2]
    expect(last).toEqual({ kind: 'page', page: 42 })
    expect(penultimate).toEqual({ kind: 'page', page: 41 })
    expect(tokens(entries)).toEqual(['1', 'gap', '38', '39', '40', '41', '42'])
  })

  it('emits every page and no gaps when the total fits the window', () => {
    expect(tokens(paginationWindow(3, 3))).toEqual(['1', '2', '3'])
    expect(tokens(paginationWindow(1, 7))).toEqual(['1', '2', '3', '4', '5', 'gap', '7'])
  })

  it('degrades to a single page button and hides the row for a one-page set', () => {
    expect(tokens(paginationWindow(1, 1))).toEqual(['1'])
    expect(isVisible(1)).toBe(false)
    expect(isVisible(2)).toBe(true)
  })

  it('clamps an over-range page to the last page instead of throwing', () => {
    expect(tokens(paginationWindow(999, 42))).toEqual(tokens(paginationWindow(42, 42)))
  })

  it('clamps an under-range page to the first page instead of throwing', () => {
    expect(tokens(paginationWindow(-5, 42))).toEqual(tokens(paginationWindow(1, 42)))
  })

  it('survives a zeroed page and page-count without throwing', () => {
    expect(() => paginationWindow(0, 0)).not.toThrow()
    expect(tokens(paginationWindow(0, 0))).toEqual(['1'])
    expect(tokens(paginationWindow(0, 0))).toEqual(tokens(paginationWindow(1, 1)))
  })

  it('never emits a gap when every page fits the window', () => {
    // The invariant is about a window that covers its whole range, and it needs a
    // total that actually FITS: at the owner's 5-wide window, 8 pages no longer do,
    // so this case was moved to 5 rather than left asserting a setup that stopped
    // existing. A `gapAfter` computed as `end < total` instead of the reference's
    // `end < total - 1` would put a lone '…' here, immediately before a page
    // already rendered.
    expect(tokens(paginationWindow(3, 5))).toEqual(['1', '2', '3', '4', '5'])
    expect(tokens(paginationWindow(2, 5))).not.toContain('gap')
  })

  it('elides on both sides once the window floats past the head-pin boundary', () => {
    // 42 pages, page 7: the window floats to 5..9 and both anchors are elided.
    // Same total, one page earlier — proof the boundary is on `current`, not on
    // `total`.
    expect(tokens(paginationWindow(7, 42))).toEqual([
      '1',
      'gap',
      '5',
      '6',
      '7',
      '8',
      '9',
      'gap',
      '42',
    ])
    expect(tokens(paginationWindow(4, 42))).toEqual(['1', '2', '3', '4', '5', '6', 'gap', '42'])
  })
})

describe('page controls', () => {
  it('disables Prev on the first page and enables it from the second', () => {
    expect(canPrev(1)).toBe(false)
    expect(canPrev(0)).toBe(false)
    expect(canPrev(2)).toBe(true)
  })

  it('disables Next on the last page and enables it before it', () => {
    expect(canNext(42, 42)).toBe(false)
    expect(canNext(43, 42)).toBe(false)
    expect(canNext(41, 42)).toBe(true)
  })
})