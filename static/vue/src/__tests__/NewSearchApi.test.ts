/**
 * Search v2 — the network contract, asserted at the fetch boundary.
 *
 * The page's only seam to the backend is `api.ts`, so these tests pin the two
 * things an implementation can drift on: the PARAMETER NAMES/values on the way out,
 * and the tolerance of the way back in. They stub `globalThis.fetch` — there is no
 * mock module in `src/` for production code to trip over.
 *
 * Three things are pinned here because each one is a real defect if it slips:
 *
 *   · `per_page` goes out explicitly, so the number the paginator draws and the
 *     number the server slices by cannot drift;
 *   · an ABSENT watermark reads as `source: 'period'`, because the page prints a
 *     different sentence for each source and must never claim a library date it
 *     was not given;
 *   · there is no write path left — `advance()` is gone with the "mark as seen"
 *     button, and a client that could still move a watermark would be a second,
 *     contradictory answer to "what is new".
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createNewSearchApi,
  postsUrl,
  tagsSearchUrl,
  topTagsUrl,
} from '../mediavault/views/new/api'
import { PER_PAGE, type PostsQuery } from '../mediavault/views/new/types'

const QUERY: PostsQuery = {
  tag: 'reiko_kaneko',
  sources: ['rule34', 'danbooru'],
  period: 'week',
  ai: 'exclude',
  page: 1,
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
    expect(params.get('page')).toBe('1')
    expect(params.get('per_page')).toBe(String(PER_PAGE))
  })

  it('there is no `mode` parameter: the cut-off is derived, not chosen', () => {
    expect(paramsOf(postsUrl(QUERY)).get('mode')).toBeNull()
  })

  it('carries the page number and the AI switch verbatim', () => {
    const params = paramsOf(postsUrl({ ...QUERY, ai: 'only', period: 'all', page: 4 }))
    expect(params.get('ai')).toBe('only')
    expect(params.get('period')).toBe('all')
    expect(params.get('page')).toBe('4')
  })

  it('never asks for more than 50 cards a page', () => {
    expect(PER_PAGE).toBe(50)
    expect(paramsOf(postsUrl(QUERY)).get('per_page')).toBe('50')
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
    expect(body.truncated).toBe(false)
    // No watermark in the body ⇒ a WINDOW was used. Never a library claim.
    expect(body.watermark.source).toBe('period')
    expect(body.watermark.post_date).toBeNull()
    expect(body.page).toBe(1)
    expect(body.per_page).toBe(PER_PAGE)
  })

  it('passes a library watermark through, including how thin its evidence is', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        okJson({
          posts: [],
          total: 0,
          page: 1,
          per_page: 50,
          pages: 0,
          truncated: false,
          errors: [],
          watermark: {
            source: 'library',
            post_date: 1793055204,
            post_id: '19153933',
            from_source: 'rule34',
            sampled: 10,
            dated: 1,
            downloaded_at: '2026-10-26T12:00:00+00:00',
          },
        }),
      ),
    )

    const body = await createNewSearchApi().posts(QUERY)
    expect(body.watermark).toEqual({
      source: 'library',
      post_date: 1793055204,
      post_id: '19153933',
      from_source: 'rule34',
      sampled: 10,
      dated: 1,
      downloaded_at: '2026-10-26T12:00:00+00:00',
    })
  })

  it('refuses a nonsense watermark rather than printing it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(okJson({ posts: [], watermark: { source: 'library', post_date: 0 } })),
    )

    const body = await createNewSearchApi().posts(QUERY)
    // 0 is the server's "unknown" — reporting it as a date would render 1970.
    expect(body.watermark.post_date).toBeNull()
    expect(body.watermark.post_id).toBeNull()
  })

  it('adopts the page the SERVER answered, not the one that was asked for', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(okJson({ posts: [], total: 120, page: 3, per_page: 50, pages: 3 })),
    )

    const body = await createNewSearchApi().posts({ ...QUERY, page: 99 })
    // A clamped request answers the last page; assuming 99 would render an empty
    // wall under a non-zero counter.
    expect(body.page).toBe(3)
    expect(body.pages).toBe(3)
  })

  it('keeps only well-formed source errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        okJson({
          posts: [],
          truncated: true,
          errors: [{ source: 'danbooru', error: 'rate limited' }, null, { error: 'no source' }],
        }),
      ),
    )

    const body = await createNewSearchApi().posts(QUERY)
    expect(body.errors).toEqual([{ source: 'danbooru', error: 'rate limited' }])
    expect(body.truncated).toBe(true)
  })

  it('has no write path at all', () => {
    expect('advance' in createNewSearchApi()).toBe(false)
  })
})
