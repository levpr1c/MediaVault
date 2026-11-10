/**
 * Artist feeds — the pure modules, tested without a DOM.
 *
 * Four of them, each the kind of logic that looks obvious and is not:
 *
 *   · `feed-logic.ts` — a cache keyed on the wrong thing refetches forever or serves
 *                       the wrong answer; a merge that trusts the server's cursor and
 *                       not its identity duplicates cards; and "the last pill cannot
 *                       be switched off" is a rule, not an accident;
 *   · `format.ts`     — the server sends epoch SECONDS, and `new Date(seconds)` is 1970;
 *   · `tags.ts`       — an unknown category must not leave its dot invisible;
 *   · `feed-sources.ts` — the page must NOT name sites; it translates the canonical row.
 */
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SOURCE_IDS,
  FEED_CACHE_TTL_MS,
  FEED_PAGE_LIMIT,
  EAGER_FEED_CARDS,
  STRIP_LIMIT,
  cacheKey,
  isFresh,
  mergePages,
  normaliseSources,
  orderFeeds,
  postKey,
  readStoredSources,
  stripPosts,
  toSourceErrors,
  toggleSource,
  writeStoredSources,
} from '../mediavault/views/new/feed-logic'
import { FEED_SOURCES, FEED_SOURCE_IDS, feedSourceLabel } from '../mediavault/views/new/feed-sources'
import { formatCount, formatDate, formatDateTime, formatScore, toEpoch } from '../mediavault/views/new/format'
import { CATEGORY_ORDER, categoryColor, categoryOf } from '../mediavault/views/new/tags'
import type { Feed, FeedPage, FeedPost } from '../mediavault/views/new/types'

function feed(tag: string, position: number, pinned = false): Feed {
  return {
    tag,
    label: tag,
    pinned,
    position,
    local_count: 3,
    dated_count: 2,
    boundary: { post_date: null, source: 'none' },
  }
}

function post(id: number | string, source = 'rule34'): FeedPost {
  return {
    id,
    source,
    post_date: 1_760_000_000,
    thumb: `https://example.test/${String(id)}.jpg`,
    file_url: '',
    page_url: `https://example.test/${String(id)}`,
    tags: [],
    already_local: false,
    date_known: true,
  }
}

function page(posts: FeedPost[], cursor: string | null, tag = 'a'): FeedPage {
  return { tag, boundary: { post_date: null, source: 'none' }, posts, next_cursor: cursor, per_source: {} }
}

/** A `Storage` good enough for the two functions under test. */
function fakeStorage(seed: Record<string, string> = {}): Storage {
  const data = new Map<string, string>(Object.entries(seed))
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, value),
  } as Storage
}

describe('cache identity', () => {
  it('keys on the tag AND the source set, so a different row is a different answer', () => {
    expect(cacheKey('reiko', ['rule34'])).not.toBe(cacheKey('reiko', ['rule34', 'danbooru']))
    expect(cacheKey('reiko', ['rule34'])).not.toBe(cacheKey('touhou', ['rule34']))
  })

  it('normalises the tag and sorts the sources, so order cannot miss the cache', () => {
    expect(cacheKey('  Reiko ', ['danbooru', 'rule34'])).toBe(cacheKey('reiko', ['rule34', 'danbooru']))
  })

  it('expires after the TTL and refuses a stamp from the future', () => {
    const now = 1_000_000
    expect(isFresh(now - 1000, now)).toBe(true)
    expect(isFresh(now - FEED_CACHE_TTL_MS, now)).toBe(false)
    expect(isFresh(now + 5000, now)).toBe(false)
    expect(isFresh(Number.NaN, now)).toBe(false)
  })
})

describe('orderFeeds', () => {
  it('pinned rows first, then computed ones, each in position order', () => {
    const ordered = orderFeeds([feed('c', 2), feed('b', 1, true), feed('a', 5, true), feed('d', 0)])
    expect(ordered.map((row) => row.tag)).toEqual(['b', 'a', 'd', 'c'])
  })

  it('does not mutate the payload it was given', () => {
    const input = [feed('b', 1), feed('a', 0)]
    orderFeeds(input)
    expect(input.map((row) => row.tag)).toEqual(['b', 'a'])
  })
})

describe('the pill row', () => {
  it('adds an unknown id at the end', () => {
    expect(toggleSource(['rule34'], 'danbooru')).toEqual(['rule34', 'danbooru'])
  })

  it('removes a pressed id', () => {
    expect(toggleSource(['rule34', 'danbooru'], 'rule34')).toEqual(['danbooru'])
  })

  it('refuses to switch off the LAST source — an empty set is not "all sources"', () => {
    expect(toggleSource(['rule34'], 'rule34')).toEqual(['rule34'])
  })

  it('drops unknown ids from a persisted selection instead of asking for them', () => {
    expect(normaliseSources(['rule34', 'myspace', 'danbooru'], FEED_SOURCE_IDS)).toEqual(['rule34', 'danbooru'])
  })

  it('falls back to the defaults for an empty, unreadable or non-array value', () => {
    expect(normaliseSources([], FEED_SOURCE_IDS)).toEqual([...DEFAULT_SOURCE_IDS])
    expect(normaliseSources(null, FEED_SOURCE_IDS)).toEqual([...DEFAULT_SOURCE_IDS])
    expect(normaliseSources(['myspace'], FEED_SOURCE_IDS)).toEqual([...DEFAULT_SOURCE_IDS])
  })

  it('round-trips through storage, and a corrupt value still lands on the defaults', () => {
    const storage = fakeStorage()
    writeStoredSources(['danbooru'], storage)
    expect(readStoredSources(FEED_SOURCE_IDS, storage)).toEqual(['danbooru'])

    const broken = fakeStorage({ mediavault_feed_sources: '{not json' })
    expect(readStoredSources(FEED_SOURCE_IDS, broken)).toEqual([...DEFAULT_SOURCE_IDS])
  })

  it('a missing storage is not a failure — the session keeps working', () => {
    expect(readStoredSources(FEED_SOURCE_IDS, null)).toEqual([...DEFAULT_SOURCE_IDS])
    expect(() => writeStoredSources(['rule34'], null)).not.toThrow()
  })
})

describe('per_source → notice lines', () => {
  it('keeps only the failures, in the server’s order, with its own wording', () => {
    const errors = toSourceErrors({
      rule34: { ok: true },
      danbooru: { ok: false, reason: 'rate limited' },
      yandere: { ok: false },
    })
    expect(errors).toEqual([
      { source: 'danbooru', error: 'rate limited' },
      { source: 'yandere', error: 'failed' },
    ])
  })

  it('an absent map is no news at all', () => {
    expect(toSourceErrors(undefined)).toEqual([])
  })
})

describe('cursor merging', () => {
  it('appends the new page and takes its cursor', () => {
    const merged = mergePages(page([post(1)], 'c1'), page([post(2)], 'c2'))
    expect(merged.posts.map((entry) => entry.id)).toEqual([1, 2])
    expect(merged.next_cursor).toBe('c2')
  })

  it('drops a post the feed handed back twice — a duplicate key is a patch bug', () => {
    const merged = mergePages(page([post(1)], 'c1'), page([post(1), post(3, 'danbooru')], null))
    expect(merged.posts.map(postKey)).toEqual(['rule34:1', 'danbooru:3'])
  })

  it('a later page may carry reasons for sources that were fine before', () => {
    const first = { ...page([post(1)], 'c1'), per_source: { rule34: { ok: true } } }
    const second = { ...page([post(2)], null), per_source: { danbooru: { ok: false, reason: 'nope' } } }
    expect(mergePages(first, second).per_source).toEqual({
      rule34: { ok: true },
      danbooru: { ok: false, reason: 'nope' },
    })
  })

  it('the first page is used as-is', () => {
    const first = page([post(1)], null)
    expect(mergePages(null, first)).toBe(first)
  })
})

describe('the strip', () => {
  it('keeps the order and takes at most STRIP_LIMIT', () => {
    const posts = Array.from({ length: STRIP_LIMIT + 4 }, (_, index) => post(index))
    expect(stripPosts(posts)).toHaveLength(STRIP_LIMIT)
    expect(stripPosts(posts)[0].id).toBe(0)
  })

  it('a zero limit is empty, not “everything”', () => {
    expect(stripPosts([post(1)], 0)).toEqual([])
  })
})

describe('the constants the page promises', () => {
  it('five eager cards, so the first screen is filled without an observer', () => {
    expect(EAGER_FEED_CARDS).toBe(5)
  })

  it('the page limit covers a strip and warns nobody', () => {
    expect(FEED_PAGE_LIMIT).toBeGreaterThanOrEqual(STRIP_LIMIT)
  })
})

describe('format', () => {
  it('reads epoch SECONDS and never rescales what it is given', () => {
    expect(toEpoch(1_760_000_000)).toBe(1_760_000_000)
    // The contract is seconds, so a millisecond value is NOT silently divided: the
    // helper's job is to say "unusable" or "a date", not to guess a unit.
    expect(toEpoch(1_760_000_000_000)).toBe(1_760_000_000_000)
    expect(toEpoch(0)).toBeNull()
    expect(toEpoch(-5)).toBeNull()
    expect(toEpoch(null)).toBeNull()
    expect(toEpoch('')).toBeNull()
  })

  it('renders an ISO string (the boundary arrives as seconds, mtime as ISO)', () => {
    expect(formatDate('2026-10-04T12:00:00Z')).not.toBe('')
  })

  it('an unparseable date renders NOTHING rather than “Invalid Date”', () => {
    expect(formatDate('not a date')).toBe('')
    expect(formatDateTime(undefined)).toBe('')
  })

  it('a missing score is blank, never a zero', () => {
    expect(formatScore(undefined)).toBe('')
    expect(formatScore(Number.NaN)).toBe('')
    expect(formatScore(12.6)).toBe('13')
  })

  it('counts are words, and a non-number is 0', () => {
    expect(formatCount(1234)).toBe((1234).toLocaleString())
    expect(formatCount(undefined)).toBe('0')
  })
})

describe('tag categories', () => {
  it('an absent category reads as general', () => {
    expect(categoryOf('')).toBe('general')
    expect(categoryOf(null)).toBe('general')
    expect(categoryOf(' Artist ')).toBe('artist')
  })

  it('every known category is in the priority order', () => {
    for (const category of ['artist', 'copyright', 'character', 'general', 'meta']) {
      expect(CATEGORY_ORDER).toContain(category)
    }
  })

  it('an unknown category still gets a visible dot (the accent)', () => {
    expect(categoryColor('artist')).toBe('var(--cat-artist, var(--accent))')
    expect(categoryColor('nonsense')).toContain('var(--accent)')
  })
})

describe('the canonical source row', () => {
  it('is translated from the search page, not typed out again', () => {
    expect(FEED_SOURCES.length).toBeGreaterThanOrEqual(2)
    expect(FEED_SOURCE_IDS).toContain('rule34')
    expect(FEED_SOURCE_IDS).toContain('danbooru')
    expect(FEED_SOURCE_IDS).toContain('yandere')
    // The short search-page tokens never leak into a request.
    expect(FEED_SOURCE_IDS).not.toContain('r34')
    expect(FEED_SOURCE_IDS).not.toContain('dan')
  })

  it('every default is a real option', () => {
    for (const id of DEFAULT_SOURCE_IDS) expect(FEED_SOURCE_IDS).toContain(id)
  })

  it('a known id gets the site name, an unknown one its own id', () => {
    expect(feedSourceLabel('rule34')).toBe('Rule34')
    expect(feedSourceLabel('myspace')).toBe('myspace')
  })

  it('every option carries an icon and a label', () => {
    for (const option of FEED_SOURCES) {
      expect(option.id).not.toBe('')
      expect(option.label).not.toBe('')
      expect(option.icon).toBeTruthy()
    }
  })
})
