/**
 * Search v2 — the two pure modules, tested without a DOM.
 *
 * `advance.ts` decides WHAT "mark as seen" writes, and `tags.ts` decides WHICH
 * tags the strip shows. Both are the kind of logic that looks obvious and is not:
 * the watermark can move backwards, and a "popular tags" strip can be fifteen
 * copies of one category.
 */
import { describe, expect, it } from 'vitest'

import { advanceTargets, newestPerSource } from '../mediavault/views/new/advance'
import { bucketByCategory, diversifyByCategory } from '../mediavault/views/new/tags'
import type { NewPost, TagStat } from '../mediavault/views/new/types'

function post(overrides: Partial<NewPost> & Pick<NewPost, 'source' | 'id'>): NewPost {
  return {
    url: `https://example.test/${overrides.source}/${overrides.id}`,
    preview_url: '',
    file_url: '',
    tags: [],
    score: 0,
    created_at: '2026-11-01T00:00:00Z',
    is_ai: false,
    ...overrides,
  }
}

function tag(name: string, category: string, count = 10): TagStat {
  return { tag: name, category, count }
}

describe('advanceTargets', () => {
  it('emits ONE body per source, carrying the NEWEST shown id', () => {
    const feed = [
      post({ source: 'rule34', id: 100, created_at: '2026-10-01T00:00:00Z' }),
      post({ source: 'danbooru', id: '500', created_at: '2026-10-05T00:00:00Z' }),
      post({ source: 'rule34', id: 300, created_at: '2026-10-03T00:00:00Z' }),
    ]

    // The writer parses `last_id` with `int()`, so a numeric id goes out as a number.
    expect(advanceTargets(feed, 'reiko_kaneko')).toEqual([
      { tag: 'reiko_kaneko', source: 'rule34', last_id: 300 },
      { tag: 'reiko_kaneko', source: 'danbooru', last_id: 500 },
    ])
  })

  it('orders by created_at, NOT by array position', () => {
    const feed = [
      post({ source: 'rule34', id: 999, created_at: '2026-10-09T00:00:00Z' }),
      post({ source: 'rule34', id: 1, created_at: '2026-10-01T00:00:00Z' }),
    ]
    // The first element is the newest here, which is the case array order gets
    // RIGHT; the reversed feed below is the case it gets wrong.
    expect(advanceTargets(feed, 't')[0].last_id).toBe(999)
    expect(advanceTargets([...feed].reverse(), 't')[0].last_id).toBe(999)
  })

  it('tie-breaks an identical timestamp by id, so two runs agree', () => {
    const feed = [
      post({ source: 'danbooru', id: '19', created_at: '2026-10-01T00:00:00Z' }),
      post({ source: 'danbooru', id: '20', created_at: '2026-10-01T00:00:00Z' }),
    ]
    expect(advanceTargets(feed, 't')[0].last_id).toBe(20)
  })

  it('posts an ancient row over an unparseable one', () => {
    const feed = [
      post({ source: 'rule34', id: 7, created_at: 'not a date' }),
      post({ source: 'rule34', id: 5, created_at: '2001-01-01T00:00:00Z' }),
    ]
    expect(advanceTargets(feed, 't')[0].last_id).toBe(5)
  })

  it('makes NO call for an empty feed and NO call without a tag', () => {
    expect(advanceTargets([], 't')).toEqual([])
    expect(advanceTargets([post({ source: 'rule34', id: 1 })], '')).toEqual([])
  })

  it('newestPerSource skips rows with no source', () => {
    const feed = [post({ source: '', id: 1 }), post({ source: 'rule34', id: 2 })]
    expect([...newestPerSource(feed).keys()]).toEqual(['rule34'])
  })
})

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
