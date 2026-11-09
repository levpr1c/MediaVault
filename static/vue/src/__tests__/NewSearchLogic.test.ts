/**
 * Search v2 — the pure modules, tested without a DOM.
 *
 * Three of them, each the kind of logic that looks obvious and is not:
 *
 *   · `tags.ts`  — a "popular tags" strip can be fifteen copies of one category;
 *   · `wall.ts`  — a masonry wall that deals by column destroys the reading order,
 *                  and this file pins the property that makes it row-major;
 *   · `format.ts` — the server sends epoch SECONDS, and `new Date(seconds)` is 1970.
 *
 * `advance.ts` used to be here. It is gone with the "mark as seen" button: the
 * watermark is derived on the server from `files.post_date`, so there is nothing
 * left for the client to compute or write.
 */
import { describe, expect, it } from 'vitest'

import { formatDate, formatDateTime, formatScore, toEpoch } from '../mediavault/views/new/format'
import { bucketByCategory, diversifyByCategory } from '../mediavault/views/new/tags'
import type { NewPost, TagStat } from '../mediavault/views/new/types'
import { CARD_FOOT_HEIGHT, WALL_GAP, packWall, postRatio } from '../mediavault/views/new/wall'

function post(overrides: Partial<NewPost> & Pick<NewPost, 'source' | 'id'>): NewPost {
  return {
    url: `https://example.test/${overrides.source}/${overrides.id}`,
    preview_url: '',
    file_url: '',
    tags: [],
    score: 0,
    created_at: 1_760_000_000,
    width: 1000,
    height: 1000,
    is_ai: false,
    ...overrides,
  }
}

function tag(name: string, category: string, count = 10): TagStat {
  return { tag: name, category, count }
}

describe('diversifyByCategory', () => {
  /** Fifteen general tags — what a raw count-descending endpoint returns on this corpus. */
  const generalHeavy: TagStat[] = Array.from({ length: 15 }, (_, i) => tag(`g${i}`, 'general', 900 - i))

  it('breaks a single-category monopoly: the SET spans four categories, and no bucket owns half', () => {
    const mixed = [
      ...generalHeavy,
      tag('reiko_kaneko', 'artist', 40),
      tag('kantoku', 'artist', 30),
      tag('wlop', 'artist', 20),
      tag('touhou', 'copyright', 300),
      tag('genshin_impact', 'copyright', 250),
      tag('fate', 'copyright', 120),
      tag('hakurei_reimu', 'character', 200),
      tag('frieren', 'character', 150),
      tag('asuna_(sao)', 'character', 90),
    ]
    const picked = diversifyByCategory(mixed, 10)

    expect(picked).toHaveLength(10)
    expect(new Set(picked.map((row) => row.category)).size).toBe(4)
    expect(picked.filter((row) => row.category === 'general').length).toBeLessThanOrEqual(4)
  })

  it('orders the strip by count descending — "popular" is the order, diversity is the set', () => {
    const mixed = [
      ...generalHeavy,
      tag('reiko_kaneko', 'artist', 40),
      tag('touhou', 'copyright', 300),
      tag('hakurei_reimu', 'character', 200),
    ]
    const counts = diversifyByCategory(mixed, 10).map((row) => row.count)
    expect(counts).toEqual([...counts].sort((a, b) => b - a))
  })

  it('caps a category at four while other categories still have candidates', () => {
    const payload = [...generalHeavy, tag('reiko_kaneko', 'artist', 40), tag('kantoku', 'artist', 30)]
    const picked = diversifyByCategory(payload, 6, 4)
    expect(picked.filter((row) => row.category === 'general')).toHaveLength(4)
    expect(picked.filter((row) => row.category === 'artist')).toHaveLength(2)
  })

  it('fills the remaining slots from the overflow rather than coming up short', () => {
    const picked = diversifyByCategory(generalHeavy, 8, 4)
    expect(picked).toHaveLength(8)
    expect(new Set(picked.map((row) => row.tag)).size).toBe(8)
  })

  it('returns at most `limit`, never invents a tag, and keeps an even count tie stable', () => {
    const picked = diversifyByCategory([tag('a', 'general'), tag('b', 'artist')], 15)
    // Equal counts keep the pick order (artist rank first), not the input order —
    // and the same payload gives the same answer every run.
    expect(picked.map((row) => row.tag)).toEqual(['b', 'a'])
    expect(diversifyByCategory([tag('a', 'general'), tag('b', 'artist')], 15)).toEqual(picked)
  })

  it('treats a missing or unknown category as general and keeps it visible', () => {
    const buckets = bucketByCategory([tag('x', ''), tag('y', 'weird')])
    expect(buckets.map((bucket) => bucket.category).sort()).toEqual(['general', 'weird'])
    expect(diversifyByCategory([tag('x', ''), tag('y', 'weird')], 5)).toHaveLength(2)
  })

  it('is deterministic: the same payload renders in the same order', () => {
    const payload = [...generalHeavy, tag('a', 'artist', 1), tag('c', 'character', 2)]
    expect(diversifyByCategory(payload, 10)).toEqual(diversifyByCategory(payload, 10))
  })

  it('drops rows with no tag name, and honours limit 0', () => {
    expect(diversifyByCategory([tag('', 'general'), tag('ok', 'general')], 5).map((r) => r.tag)).toEqual(['ok'])
    expect(diversifyByCategory([tag('ok', 'general')], 0)).toEqual([])
  })
})

describe('wall geometry', () => {
  it('derives a ratio from the payload and treats 0×0 as the neutral square', () => {
    expect(postRatio({ width: 1000, height: 2000 })).toBeCloseTo(0.5)
    expect(postRatio({ width: 1000, height: 500 })).toBeCloseTo(2)
    // A source that omits dimensions must not produce an aspect of 0 (invalid CSS)
    // nor an infinite height.
    expect(postRatio({ width: 0, height: 0 })).toBe(1)
    expect(postRatio({ width: NaN, height: 100 })).toBe(1)
  })

  it('caps a very tall preview at the 9:21 floor instead of letting it run away', () => {
    // 1:20 is far below 9:21, so the box is floored at 9/21 rather than 0.05.
    // The floor is applied one EPSILON low on purpose (see thumb-ratio.ts): float
    // noise from a large source must not decide whether the item is floored.
    expect(postRatio({ width: 100, height: 2000 })).toBeCloseTo(9 / 21, 4)
    expect(postRatio({ width: 100, height: 2000 })).toBeLessThan(0.55)
  })

  it('orders placements row-major: index N sits left of index N+1 until the row wraps', () => {
    const posts = Array.from({ length: 6 }, (_, i) => post({ source: 'rule34', id: i }))
    const layout = packWall(posts, 600)

    expect(layout.columns).toBeGreaterThan(1)
    expect(layout.placements).toHaveLength(6)
    // Placements come back IN INPUT ORDER — that is what makes DOM order the
    // reading order. A column-dealing packer would have returned them shuffled.
    expect(layout.placements.map((p) => p.index)).toEqual([0, 1, 2, 3, 4, 5])
    // The first row increases in x and shares a y, whatever the heights are.
    const firstRow = layout.placements.slice(0, layout.columns)
    expect(firstRow.every((p) => p.y === 0)).toBe(true)
    expect(firstRow.map((p) => p.x)).toEqual([...firstRow.map((p) => p.x)].sort((a, b) => a - b))
    expect(new Set(firstRow.map((p) => p.column)).size).toBe(layout.columns)
  })

  it('reserves the tag band below every plate, so the next tile cannot collide with it', () => {
    const posts = [post({ source: 'rule34', id: 1 }), post({ source: 'rule34', id: 2 })]
    // One column, so tile 2 lands under tile 1 in the SAME column and the only
    // thing separating them is the reserve.
    const withFoot = packWall(posts, 200)
    const second = withFoot.placements[1]
    const first = withFoot.placements[0]
    expect(second.y).toBeCloseTo(first.height + CARD_FOOT_HEIGHT + WALL_GAP, 6)
  })

  it('never over- or under-fills the container and collapses to one column at width 0', () => {
    const posts = [post({ source: 'rule34', id: 1 }), post({ source: 'rule34', id: 2 })]
    const layout = packWall(posts, 600)
    const used = layout.colWidth * layout.columns + WALL_GAP * (layout.columns - 1)
    expect(used).toBeCloseTo(600, 6)

    const collapsed = packWall(posts, 0)
    expect(collapsed.columns).toBe(1)
    expect(collapsed.placements.every((p) => p.x === 0)).toBe(true)
  })

  it('packs an empty page into zero height rather than an infinite one', () => {
    const layout = packWall([], 600)
    expect(layout.containerHeight).toBe(0)
    expect(layout.placements).toEqual([])
  })
})

describe('format', () => {
  it('reads epoch SECONDS, not milliseconds', () => {
    // 1_760_000_000 s is 2025-10-09; the same number read as ms would be 1970.
    expect(formatDate(1_760_000_000)).toMatch(/2025/)
    // `formatDateTime` carries no year (it is a compact stamp), so the day is what
    // proves the scale: seconds → 9 Oct, milliseconds → 21 Jan 1970.
    expect(formatDateTime(1_760_000_000)).toMatch(/окт|Oct/)
  })

  it('renders NOTHING for an absent or unreadable date instead of 1970', () => {
    expect(formatDate(0)).toBe('')
    expect(formatDate(null)).toBe('')
    expect(formatDate(undefined)).toBe('')
    expect(formatDateTime(0)).toBe('')
  })

  it('still accepts an ISO string, because one field is still ISO', () => {
    expect(formatDate('2026-11-09T21:13:00Z')).toMatch(/2026/)
    expect(toEpoch('2026-11-09T21:13:00Z')).toBeGreaterThan(1_700_000_000)
  })

  it('never renders a score that is not a real number', () => {
    expect(formatScore(0)).toBe('0')
    expect(formatScore(NaN)).toBe('')
    expect(formatScore(undefined)).toBe('')
  })
})
