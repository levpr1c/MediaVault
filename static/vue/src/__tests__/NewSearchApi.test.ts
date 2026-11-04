/**
 * Search v2 — the network contract, asserted at the fetch boundary.
 *
 * The page's only seam to the backend is `api.ts`, and the backend is being built
 * in parallel against a fixed shape. So these tests pin the two things a parallel
 * implementation can drift on: the PARAMETER NAMES/values on the way out, and the
 * tolerance of the way back in. They stub `globalThis.fetch` — there is no mock
 * module in `src/` for production code to trip over.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createNewSearchApi,
  postsUrl,
  tagsSearchUrl,
  topTagsUrl,
} from '../mediavault/views/new/api'
import type { PostsQuery } from '../mediavault/views/new/types'

const QUERY: PostsQuery = {
  tag: 'reiko_kaneko',
  sources: ['rule34', 'danbooru'],
  period: 'week',
  ai: 'exclude',
  mode: 'period',
}

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body }
}

function paramsOf(url: string): URLSearchParams {
  return new URLSearchParams(url.slice(url.indexOf('?') + 1))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('request URLs', () => {
  it('postsUrl spells every contract parameter out, under the contract names', () => {
    const url = postsUrl(QUERY)
    expect(url.startsWith('/api/new/posts?')).toBe(true)
    const params = paramsOf(url)
    expect(params.get('tag')).toBe('reiko_kaneko')
    expect(params.get('sources')).toBe('rule34,danbooru')
    expect(params.get('period')).toBe('week')
    expect(params.get('ai')).toBe('exclude')
    expect(params.get('mode')).toBe('period')
  })

  it('postsUrl carries the mode and AI switches verbatim', () => {
    const params = paramsOf(postsUrl({ ...QUERY, mode: 'since', ai: 'only', period: 'all' }))
    expect(params.get('mode')).toBe('since')
    expect(params.get('ai')).toBe('only')
    expect(params.get('period')).toBe('all')
  })

  it('tagsSearchUrl encodes the needle and the limit', () => {
    const params = paramsOf(tagsSearchUrl('reiko kaneko', 20))
    expect(params.get('q')).toBe('reiko kaneko')
    expect(params.get('limit')).toBe('20')
    expect(tagsSearchUrl('x').startsWith('/api/new/tags?')).toBe(true)
  })

  it('topTagsUrl asks for the strip limit', () => {
    expect(paramsOf(topTagsUrl(15)).get('limit')).toBe('15')
    expect(topTagsUrl().startsWith('/api/new/top-tags?')).toBe(true)
  })
})

describe('createNewSearchApi', () => {
  it('unwraps the tags envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okJson({ tags: [{ tag: 'reiko_kaneko', category: 'artist', count: 12 }] }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const rows = await createNewSearchApi().topTags(15)
    expect(rows).toEqual([{ tag: 'reiko_kaneko', category: 'artist', count: 12 }])
    expect(fetchMock.mock.calls[0][0]).toBe('/api/new/top-tags?limit=15')
  })

  it('normalises a posts body that lost a key instead of crashing the render', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ posts: [{ source: 'rule34', id: 1 }] })))

    const body = await createNewSearchApi().posts(QUERY)
    expect(body.posts).toHaveLength(1)
    expect(body.errors).toEqual([])
    expect(body.since).toBeNull()
    expect(body.truncated).toBe(false)
  })

  it('keeps only well-formed source errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        okJson({
          posts: [],
          since: '2026-11-01T00:00:00Z',
          truncated: true,
          errors: [{ source: 'danbooru', error: 'rate limited' }, null, { error: 'no source' }],
        }),
      ),
    )

    const body = await createNewSearchApi().posts(QUERY)
    expect(body.errors).toEqual([{ source: 'danbooru', error: 'rate limited' }])
    expect(body.since).toBe('2026-11-01T00:00:00Z')
    expect(body.truncated).toBe(true)
  })

  it('POSTs the advance body as JSON to /api/new/advance', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({}))
    vi.stubGlobal('fetch', fetchMock)

    await createNewSearchApi().advance({ tag: 'reiko_kaneko', source: 'rule34', last_id: 987654 })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/new/advance')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      tag: 'reiko_kaneko',
      source: 'rule34',
      last_id: 987654,
    })
  })

  it('surfaces a failed advance as a rejection, not as a silent success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }))
    await expect(
      createNewSearchApi().advance({ tag: 'a', source: 'rule34', last_id: 1 }),
    ).rejects.toBeTruthy()
  })
})
