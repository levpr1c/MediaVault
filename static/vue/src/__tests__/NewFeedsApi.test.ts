/**
 * Artist feeds — the network contract, asserted at the fetch boundary.
 *
 * The page's only seam to the backend is `api.ts`, so these tests pin the three
 * things an implementation can drift on: the PARAMETER NAMES/values on the way out,
 * the tolerance of the way back in, and — the one this lane had to invent — that a
 * 404 is its own error class. A missing endpoint is a state the page says out loud,
 * and it can only say it if something distinguishes "not built yet" from "broken".
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../shared/api'
import {
  createNewFeedsApi,
  FeedEndpointMissing,
  feedUrl,
  feedsUrl,
  tagsSearchUrl,
} from '../mediavault/views/new/api'
import { FEED_PAGE_LIMIT } from '../mediavault/views/new/feed-logic'

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body }
}

function status(code: number, body: unknown = { error: 'nope' }) {
  return { ok: false, status: code, json: async () => body }
}

function paramsOf(url: string): URLSearchParams {
  return new URLSearchParams(url.slice(url.indexOf('?') + 1))
}

function stubFetch(response: unknown): ReturnType<typeof vi.fn> {
  const mock = vi.fn().mockResolvedValue(response)
  vi.stubGlobal('fetch', mock)
  return mock
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('request URLs', () => {
  it('feedsUrl is the one list endpoint', () => {
    expect(feedsUrl()).toBe('/api/new/feeds')
  })

  it('feedUrl spells sources, limit and cursor out under the contract names', () => {
    const url = feedUrl({ tag: 'reiko_kaneko', sources: ['rule34', 'danbooru'], cursor: 'abc' })
    expect(url.startsWith('/api/new/feed/reiko_kaneko?')).toBe(true)
    const params = paramsOf(url)
    expect(params.get('sources')).toBe('rule34,danbooru')
    expect(params.get('limit')).toBe(String(FEED_PAGE_LIMIT))
    expect(params.get('cursor')).toBe('abc')
  })

  it('omits the cursor on the first page — an empty parameter is a different request', () => {
    const params = paramsOf(feedUrl({ tag: 'a', sources: ['rule34'], cursor: null }))
    expect(params.has('cursor')).toBe(false)
    expect(paramsOf(feedUrl({ tag: 'a', sources: ['rule34'], cursor: '' })).has('cursor')).toBe(false)
  })

  it('omits `sources` when the set is empty rather than sending a blank', () => {
    const params = paramsOf(feedUrl({ tag: 'a', sources: [] }))
    expect(params.has('sources')).toBe(false)
  })

  it('encodes a tag that carries parentheses and spaces', () => {
    const url = feedUrl({ tag: 'fern_(sousou no frieren)', sources: ['danbooru'] })
    expect(url).toContain('/api/new/feed/fern_(sousou%20no%20frieren)?')
  })

  it('tagsSearchUrl carries the needle and the limit', () => {
    const params = paramsOf(tagsSearchUrl('rei', 20))
    expect(params.get('q')).toBe('rei')
    expect(params.get('limit')).toBe('20')
  })
})

describe('tolerance on the way back in', () => {
  it('drops a feed row with no tag and defaults the counts', async () => {
    stubFetch(
      okJson({
        feeds: [
          { tag: 'kept', label: '', pinned: 'yes', local_count: 'many', boundary: { source: 'library', post_date: null } },
          { label: 'no-tag' },
          null,
        ],
      }),
    )
    const body = await createNewFeedsApi().feeds()
    expect(body.feeds).toHaveLength(1)
    const feed = body.feeds[0]
    expect(feed.tag).toBe('kept')
    // An absent label falls back to the tag: printing nothing is worse than the tag.
    expect(feed.label).toBe('kept')
    expect(feed.pinned).toBe(false)
    expect(feed.local_count).toBe(0)
    // `library` with no date is NOT a library cut — the page would print "1 Jan 1970".
    expect(feed.boundary).toEqual({ post_date: null, source: 'none' })
  })

  it('keeps a real library boundary and refuses a zero date', async () => {
    stubFetch(
      okJson({
        feeds: [
          { tag: 'a', boundary: { source: 'library', post_date: 1_793_055_204 } },
          { tag: 'b', boundary: { source: 'library', post_date: 0 } },
        ],
      }),
    )
    const body = await createNewFeedsApi().feeds()
    expect(body.feeds[0].boundary).toEqual({ post_date: 1_793_055_204, source: 'library' })
    expect(body.feeds[1].boundary.source).toBe('none')
  })

  it('an absent feeds key is an empty list, not a crash', async () => {
    stubFetch(okJson({}))
    expect((await createNewFeedsApi().feeds()).feeds).toEqual([])
  })

  it('drops a post with no id or no source, and keeps a numeric id', async () => {
    stubFetch(
      okJson({
        tag: 'reiko_kaneko',
        posts: [
          { id: 7, source: 'rule34', thumb: 't', tags: ['a', 2, 'b'] },
          { source: 'rule34' },
          { id: 9 },
        ],
      }),
    )
    const page = await createNewFeedsApi().feed({ tag: 'reiko_kaneko', sources: ['rule34'] })
    expect(page.posts).toHaveLength(1)
    expect(page.posts[0].id).toBe(7)
    expect(page.posts[0].tags).toEqual(['a', 'b'])
    expect(page.tag).toBe('reiko_kaneko')
  })

  it('refuses a date the server did not confirm', async () => {
    stubFetch(
      okJson({
        posts: [
          { id: 1, source: 'rule34', post_date: 1_700_000_000, date_known: false },
          { id: 2, source: 'rule34', post_date: null, date_known: true },
        ],
      }),
    )
    const page = await createNewFeedsApi().feed({ tag: 'x', sources: ['rule34'] })
    expect(page.posts[0].date_known).toBe(false)
    expect(page.posts[0].post_date).toBe(1_700_000_000)
    expect(page.posts[1].date_known).toBe(false)
  })

  it('normalises per_source: only objects survive, `ok` is strictly true', async () => {
    stubFetch(
      okJson({
        per_source: { rule34: { ok: true }, danbooru: { ok: 'true', reason: 'rate limited' }, bad: 5 },
      }),
    )
    const page = await createNewFeedsApi().feed({ tag: 'x', sources: ['rule34'] })
    expect(page.per_source).toEqual({
      rule34: { ok: true, reason: undefined },
      danbooru: { ok: false, reason: 'rate limited' },
    })
  })

  it('an empty next_cursor reads as “exhausted”, never as “ask again”', async () => {
    stubFetch(okJson({ posts: [], next_cursor: '' }))
    expect((await createNewFeedsApi().feed({ tag: 'x', sources: [] })).next_cursor).toBeNull()
  })
})

describe('the endpoints may not exist yet', () => {
  it('POST-free 404 on /api/new/feeds is FeedEndpointMissing', async () => {
    stubFetch(status(404))
    await expect(createNewFeedsApi().feeds()).rejects.toBeInstanceOf(FeedEndpointMissing)
  })

  it('404 on one feed is FeedEndpointMissing too', async () => {
    stubFetch(status(404))
    await expect(createNewFeedsApi().feed({ tag: 'x', sources: ['rule34'] })).rejects.toBeInstanceOf(
      FeedEndpointMissing,
    )
  })

  it('a 500 stays an ApiError — a broken server is not a missing feature', async () => {
    stubFetch(status(500))
    const failure = await createNewFeedsApi()
      .feed({ tag: 'x', sources: ['rule34'] })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure).not.toBeInstanceOf(FeedEndpointMissing)
  })
})

describe('writes', () => {
  it('POSTs {tag, action} as JSON to the list endpoint', async () => {
    const fetchMock = stubFetch(okJson({ ok: true }))
    await createNewFeedsApi().mutate('reiko_kaneko', 'add')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/new/feeds')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ tag: 'reiko_kaneko', action: 'add' })
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })

  it('a rejected write throws, so the caller can say it did not happen', async () => {
    stubFetch(status(400, { error: 'bad_tag' }))
    await expect(createNewFeedsApi().mutate('x', 'remove')).rejects.toBeInstanceOf(ApiError)
  })
})

describe('the typeahead', () => {
  it('returns the rows the envelope carries', async () => {
    stubFetch(okJson({ tags: [{ tag: 'reiko_kaneko', category: 'artist', count: 4 }] }))
    const rows = await createNewFeedsApi().searchTags('rei')
    expect(rows).toHaveLength(1)
    expect(rows[0].tag).toBe('reiko_kaneko')
  })

  it('an absent tags key is an empty list', async () => {
    stubFetch(okJson({}))
    expect(await createNewFeedsApi().searchTags('rei')).toEqual([])
  })
})
