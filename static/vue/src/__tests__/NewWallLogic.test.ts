/**
 * The wall's rules, asserted without a DOM.
 *
 * Every assertion is a rule the owner fixed or a defect this rebuild had to avoid:
 *
 *   · the selection is a URL value: order kept, duplicates collapsed, capped at 8;
 *   · a chip click ADDS (it is the only tag gesture on the wall), the `×` removes;
 *   · a post's tags arrive as a SPACE-joined string and must survive normalisation
 *     (the previous revision's array-only reader emptied every chip);
 *   · the caption prints artist → copyright → character, then at most two of the
 *     rest, then a count;
 *   · a follow-up page appends, dedupes by `source:id` and never re-sorts;
 *   · a tag whose boundary is `'none'` is reported as silent, never as empty;
 *   · the last source pill cannot be switched off.
 */
import { beforeEach, describe, expect, it } from 'vitest'

import {
  addTag,
  categoryOf,
  DEFAULT_SOURCE_IDS,
  FAVOURITE_STRIP_LIMIT,
  MAX_WALL_TAGS,
  mergeWallPages,
  normaliseSelection,
  normaliseSources,
  normaliseTags,
  orderTileChips,
  postKey,
  readStoredSources,
  removeTag,
  selectionFromQuery,
  selectionFull,
  selectionToQuery,
  silentTags,
  TILE_MAX_CHIPS,
  toSourceErrors,
  toggleSource,
  writeStoredSources,
  SOURCE_STORAGE_KEY,
} from '../mediavault/views/new/wall-logic'
import type { WallPage, WallPost } from '../mediavault/views/new/types'

const LIBRARY = 1_793_055_204

function post(id: string, overrides: Partial<WallPost> = {}): WallPost {
  return {
    id,
    source: 'rule34',
    post_date: LIBRARY,
    thumb: `https://cdn.example.test/${id}.jpg`,
    file_url: `https://cdn.example.test/${id}.full.jpg`,
    page_url: `https://site.example.test/${id}`,
    tags: ['solo'],
    already_local: false,
    date_known: true,
    matched_tags: [],
    ...overrides,
  }
}

function page(posts: WallPost[], next: string | null = null, tags = []): WallPage {
  return {
    tags,
    posts,
    next_cursor: next,
    per_source: { rule34: { ok: true, got: posts.length } },
  }
}

describe('a post\'s tags, from either wire form', () => {
  it('reads the wall\'s space-joined string', () => {
    // The wall joins a post's tags with a space (`artist_feed_posts._post`), while
    // every other endpoint here speaks CSV. Reading only arrays empty the chips.
    expect(normaliseTags('shaihu solo 1girl')).toEqual(['shaihu', 'solo', '1girl'])
  })

  it('reads CSV and arrays, dropping blanks and duplicates', () => {
    expect(normaliseTags('a, b ,,a')).toEqual(['a', 'b'])
    expect(normaliseTags(['a', 'b', 'a', 3, null])).toEqual(['a', 'b'])
    expect(normaliseTags(undefined)).toEqual([])
  })
})

describe('the caption strip', () => {
  const familyOf = (tag: string): string => {
    if (tag === 'shaihu' || tag === 'other_artist') return 'artist'
    if (tag === 'frieren') return 'copyright'
    if (tag === 'fern') return 'character'
    return 'general'
  }
  const colourOf = (family: string): string => `#${family.length}`

  it('prints artist, then copyright, then character, then the rest', () => {
    const { chips } = orderTileChips(
      ['solo', 'fern', 'shaihu', '1girl', 'frieren'],
      familyOf,
      colourOf,
    )
    expect(chips.map((chip) => chip.tag)).toEqual(['shaihu', 'frieren', 'fern', 'solo', '1girl'])
    expect(chips.map((chip) => chip.family)).toEqual(['artist', 'copyright', 'character', 'general', 'general'])
  })

  it('orders by priority and then CUTS at five chips', () => {
    const { chips, more } = orderTileChips(
      ['a', 'b', 'c', 'shaihu', 'other_artist', 'fern', 'frieren', 'd'],
      familyOf,
      colourOf,
    )
    // artist, artist, copyright, character, then the first `general` — five, not
    // eight: a live post carries one artist and eleven other tags, and the band the
    // packer reserves is what a per-family budget would grow to four rows.
    expect(chips.map((chip) => chip.tag)).toEqual(['shaihu', 'other_artist', 'frieren', 'fern', 'a'])
    expect(more).toBe(3)
    expect(chips).toHaveLength(TILE_MAX_CHIPS)
  })

  it('an unknown family is `general` and gets that colour', () => {
    const { chips } = orderTileChips(['mystery'], () => 'general', colourOf)
    expect(chips[0].family).toBe('general')
    expect(chips[0].colour).toBe(colourOf('general'))
  })

  it('dedupes and survives a blind post', () => {
    expect(orderTileChips(['a', 'a'], familyOf, colourOf).chips).toHaveLength(1)
    expect(orderTileChips([], familyOf, colourOf)).toEqual({ chips: [], more: 0 })
  })
})

describe('the selection as a URL value', () => {
  it('keeps the reader\'s order and collapses duplicates', () => {
    expect(normaliseSelection(['b', 'a', 'b', ' '])).toEqual(['b', 'a'])
  })

  it('stops at the server\'s cap', () => {
    const nine = Array.from({ length: 9 }, (_, index) => `t${index}`)
    expect(normaliseSelection(nine)).toHaveLength(MAX_WALL_TAGS)
    expect(selectionFull(nine)).toBe(true)
    expect(selectionFull(['a'])).toBe(false)
  })

  it('reads a query value, split or already split by vue-router', () => {
    expect(selectionFromQuery('a,b')).toEqual(['a', 'b'])
    expect(selectionFromQuery(['a,b', 'c'])).toEqual(['a', 'b', 'c'])
    expect(selectionFromQuery(undefined)).toEqual([])
    expect(selectionFromQuery(null)).toEqual([])
  })

  it('writes back the same form an empty selection has no parameter at all', () => {
    expect(selectionToQuery(['a', 'b'])).toBe('a,b')
    expect(selectionToQuery([])).toBe('')
  })

  it('a chip click ADDS — it is the only tag gesture on the wall', () => {
    expect(addTag(['a'], 'b')).toEqual(['a', 'b'])
    // Pressing a selected tag is a no-op, never a removal: the `×` removes.
    expect(addTag(['a', 'b'], 'a')).toEqual(['a', 'b'])
  })

  it('refuses the ninth tag rather than sending a 400', () => {
    const eight = Array.from({ length: 8 }, (_, index) => `t${index}`)
    expect(addTag(eight, 'extra')).toEqual(eight)
  })

  it('removes exactly one tag and keeps the rest of the order', () => {
    expect(removeTag(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
    expect(removeTag(['a'], 'zzz')).toEqual(['a'])
  })
})

describe('a follow-up page', () => {
  it('appends, keeps the first copy of a duplicate, and never re-sorts', () => {
    const first = page([post('3'), post('2')], 'cursor-2')
    const second = page([post('2'), post('1')], null)
    const merged = mergeWallPages(first, second)
    expect(merged.posts.map((entry) => entry.id)).toEqual(['3', '2', '1'])
    // The cursor is always the NEW page's: the old one was spent by this request.
    expect(merged.next_cursor).toBeNull()
  })

  it('merges per-source reasons and keeps the selection when a page omits it', () => {
    const first: WallPage = {
      tags: [{ tag: 'shaihu', kind: 'artist', boundary: { post_date: LIBRARY, source: 'library' } }],
      posts: [],
      next_cursor: 'c2',
      per_source: { rule34: { ok: true } },
    }
    const second = page([post('1')], null)
    second.per_source = { danbooru: { ok: false, reason: 'rate limited' } }
    const merged = mergeWallPages(first, second)
    expect(merged.tags).toHaveLength(1)
    expect(merged.per_source).toEqual({
      rule34: { ok: true },
      danbooru: { ok: false, reason: 'rate limited' },
    })
  })

  it('identity is `source:id`, not the id alone', () => {
    expect(postKey(post('1', { source: 'rule34' }))).toBe('rule34:1')
    const first = page([post('1', { source: 'rule34' })])
    const merged = mergeWallPages(first, page([post('1', { source: 'danbooru' })]))
    expect(merged.posts).toHaveLength(2)
  })
})

describe('which tags are allowed to speak', () => {
  const tags = [
    { tag: 'shaihu', kind: 'artist', boundary: { post_date: LIBRARY, source: 'library' as const } },
    { tag: 'fern', kind: 'character', boundary: { post_date: null, source: 'none' as const } },
  ]

  it('a silent tag is reported, not dropped', () => {
    expect(silentTags(tags).map((entry) => entry.tag)).toEqual(['fern'])
  })
})

describe('the source row', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('cannot switch off its last pill', () => {
    expect(toggleSource(['rule34'], 'rule34')).toEqual(['rule34'])
    expect(toggleSource(['rule34', 'danbooru'], 'rule34')).toEqual(['danbooru'])
    expect(toggleSource(['rule34'], 'danbooru')).toEqual(['rule34', 'danbooru'])
  })

  it('drops ids this build does not know and falls back to the defaults', () => {
    expect(normaliseSources(['rule34', 'nope'], ['rule34', 'danbooru'])).toEqual(['rule34'])
    expect(normaliseSources([], ['rule34'])).toEqual([...DEFAULT_SOURCE_IDS])
    expect(normaliseSources('junk', ['rule34'])).toEqual([...DEFAULT_SOURCE_IDS])
  })

  it('persists under the key the old page used, so the choice survives', () => {
    writeStoredSources(['danbooru'], localStorage)
    expect(localStorage.getItem(SOURCE_STORAGE_KEY)).toBe('["danbooru"]')
    expect(readStoredSources(['rule34', 'danbooru'], localStorage)).toEqual(['danbooru'])
  })

  it('a corrupt value is the defaults, not an empty row', () => {
    localStorage.setItem(SOURCE_STORAGE_KEY, '{not json')
    expect(readStoredSources(['rule34', 'danbooru'], localStorage)).toEqual([...DEFAULT_SOURCE_IDS])
  })
})

describe('per-source outcomes', () => {
  it('only failures become lines, in the server\'s order, with its own wording', () => {
    const lines = toSourceErrors({
      rule34: { ok: true, got: 12 },
      danbooru: { ok: false, reason: 'rate limited' },
      yandere: { ok: false },
    })
    expect(lines).toEqual([
      { source: 'danbooru', error: 'rate limited' },
      { source: 'yandere', error: 'failed' },
    ])
  })

  it('an absent map is no news', () => {
    expect(toSourceErrors(undefined)).toEqual([])
  })
})

describe('one number for the favourites strip', () => {
  it('is bounded, and that is deliberate', () => {
    expect(FAVOURITE_STRIP_LIMIT).toBeGreaterThan(0)
    expect(FAVOURITE_STRIP_LIMIT).toBeLessThanOrEqual(12)
  })
})

describe('categoryOf', () => {
  it('is `general` for an unknown or empty family', () => {
    expect(categoryOf('Artist')).toBe('artist')
    expect(categoryOf('')).toBe('general')
    expect(categoryOf(null)).toBe('general')
  })
})
