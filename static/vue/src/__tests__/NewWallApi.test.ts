/**
 * The wall's endpoint layer: URLs, normalisation and the 404 state.
 *
 * The network is stubbed at `globalThis.fetch` — the same boundary the screenshots
 * intercept — so nothing here imports a mock module. Three things are under test
 * and each one has already caused a defect somewhere in this project:
 *
 *   · the URL: `tags` in the reader's order, `sources` joined, `limit` explicit,
 *     and `cursor` ABSENT (not empty) on a first page;
 *   · the body: a post's space-joined `tags`, a missing `date_known`, a
 *     `next_cursor` that is only ever a string or `null`;
 *   · a 404: `EndpointMissing`, which the page renders as «not connected yet»
 *     rather than as an error.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createNewWallApi,
  EndpointMissing,
  wallUrl,
  downloadUrl,
  taskStatusUrl,
  categoriesUrl,
  feedsUrl,
} from '../mediavault/views/new/api'
import { WALL_PAGE_LIMIT } from '../mediavault/views/new/wall-logic'

let calls: { url: string; init?: RequestInit }[] = []
let respond: (url: string) => { body: unknown; status?: number }

function installFetch(): void {
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      const { body, status = 200 } = respond(String(url))
      return Promise.resolve({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      })
    }),
  )
}

beforeEach(() => {
  respond = () => ({ body: {} })
  installFetch()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the request URL', () => {
  it('carries the tags in the reader\'s order, the sources, and an explicit limit', () => {
    const url = wallUrl({ tags: ['shaihu', 'fern'], sources: ['rule34', 'danbooru'] })
    const params = new URLSearchParams(url.slice(url.indexOf('?') + 1))
    expect(url.startsWith('/api/new/wall?')).toBe(true)
    // Never sorted: the server reports `tags` back in this order and the selection
    // row prints it.
    expect(params.get('tags')).toBe('shaihu,fern')
    expect(params.get('sources')).toBe('rule34,danbooru')
    expect(params.get('limit')).toBe(String(WALL_PAGE_LIMIT))
  })

  it('omits `cursor` on a first page — an empty parameter is not an absent one', () => {
    expect(wallUrl({ tags: ['a'], sources: ['rule34'] })).not.toContain('cursor')
    expect(wallUrl({ tags: ['a'], sources: ['rule34'], cursor: '' })).not.toContain('cursor')
    expect(wallUrl({ tags: ['a'], sources: ['rule34'], cursor: 'c2' })).toContain('cursor=c2')
  })

  it('names the four endpoints, and the existing progress channel', () => {
    expect(feedsUrl()).toBe('/api/new/feeds')
    expect(categoriesUrl()).toBe('/api/categories')
    expect(downloadUrl()).toBe('/api/new/download')
    expect(taskStatusUrl('abc 1')).toBe('/api/content-mgmt/search/task/abc%201')
  })
})

describe('a wall page, normalised', () => {
  it('keeps the order, the ids as strings and a space-joined tag list as an array', async () => {
    respond = () => ({
      body: {
        tags: [{ tag: 'shaihu', kind: 'artist', boundary: { post_date: 100, source: 'library' } }],
        posts: [
          {
            id: 7,
            source: 'rule34',
            post_date: 120,
            thumb: 'https://cdn/x.jpg',
            file_url: 'https://cdn/x.png',
            page_url: 'https://site/7',
            tags: 'shaihu solo 1girl',
            already_local: true,
            date_known: true,
            matched_tags: ['shaihu'],
          },
          { id: '8', source: 'danbooru', post_date: null, tags: ['fern'], date_known: false },
        ],
        next_cursor: 'cursor-2',
        per_source: {
          rule34: { ok: true, got: 1 },
          danbooru: { ok: false, reason: 'rate limited', failed_tags: 2 },
          junk: 'not an object',
        },
      },
    })

    const body = await createNewWallApi().wall({ tags: ['shaihu'], sources: ['rule34'] })

    expect(body.posts).toHaveLength(2)
    expect(body.posts[0].id).toBe('7')
    expect(body.posts[0].tags).toEqual(['shaihu', 'solo', '1girl'])
    expect(body.posts[0].already_local).toBe(true)
    expect(body.posts[0].matched_tags).toEqual(['shaihu'])
    expect(body.posts[1].date_known).toBe(false)
    expect(body.posts[1].tags).toEqual(['fern'])
    expect(body.tags[0]).toEqual({ tag: 'shaihu', kind: 'artist', boundary: { post_date: 100, source: 'library' } })
    expect(body.next_cursor).toBe('cursor-2')
    expect(body.per_source).toEqual({
      rule34: { ok: true, got: 1 },
      danbooru: { ok: false, reason: 'rate limited', failed_tags: 2 },
    })
  })

  it('drops a row with no identity instead of rendering a blank tile', async () => {
    respond = () => ({ body: { posts: [{ source: 'rule34' }, { id: 1 }, null, { id: 2, source: 'rule34' }] } })
    const body = await createNewWallApi().wall({ tags: ['a'], sources: ['rule34'] })
    expect(body.posts).toHaveLength(1)
    expect(body.posts[0].id).toBe('2')
  })

  it('treats a missing body as an empty page, not as a crash', async () => {
    respond = () => ({ body: null })
    const body = await createNewWallApi().wall({ tags: ['a'], sources: ['rule34'] })
    expect(body).toEqual({ tags: [], posts: [], next_cursor: null, per_source: {} })
  })

  it('a boundary without the library claim is `none` — never a date the server did not use', async () => {
    respond = () => ({
      body: {
        tags: [
          { tag: 'a', kind: 'artist', boundary: { post_date: 100, source: 'library' } },
          { tag: 'b', kind: 'artist', boundary: { post_date: 100, source: 'somewhere' } },
          { tag: 'c', kind: 'artist', boundary: { post_date: 100 } },
          { tag: 'd', kind: 'artist' },
        ],
      },
    })
    const body = await createNewWallApi().wall({ tags: ['a'], sources: ['rule34'] })
    expect(body.tags.map((tag) => tag.boundary.source)).toEqual(['library', 'none', 'none', 'none'])
  })
})

describe('a 404 is a state, not an error', () => {
  it('becomes EndpointMissing for the wall', async () => {
    respond = () => ({ body: {}, status: 404 })
    await expect(createNewWallApi().wall({ tags: ['a'], sources: ['rule34'] })).rejects.toBeInstanceOf(
      EndpointMissing,
    )
  })

  it('and for the download endpoint — which is the one that is genuinely absent today', async () => {
    respond = () => ({ body: {}, status: 404 })
    await expect(
      createNewWallApi().download({ source: 'rule34', file_url: 'https://x/y.png', tags: ['a'] }),
    ).rejects.toBeInstanceOf(EndpointMissing)
  })

  it('but a 500 stays an ApiError, so the page can say something broke', async () => {
    respond = () => ({ body: { error: 'boom' }, status: 500 })
    const failure = await createNewWallApi()
      .wall({ tags: ['a'], sources: ['rule34'] })
      .catch((error: unknown) => error)
    expect(failure).not.toBeInstanceOf(EndpointMissing)
    expect((failure as Error).message).toBe('boom')
  })
})

describe('the categories payload', () => {
  it('groups members, keeps the server colours and builds one tag index', async () => {
    respond = () => ({
      body: {
        categories: [{ name: 'artist', color: '#ff4444' }],
        cat_colors: { copyright: '#4488ff' },
        members: {
          artist: ['shaihu', 'fern'],
          copyright: ['frieren'],
          character: [],
          general: ['solo'],
        },
      },
    })
    const body = await createNewWallApi().categories()
    expect(body.groups.map((group) => group.name)).toEqual(['artist', 'copyright', 'general'])
    expect(body.groups[0]).toEqual({ name: 'artist', colour: '#ff4444', members: ['shaihu', 'fern'] })
    expect(body.groups[1].colour).toBe('#4488ff')
    // An empty group is a heading with nothing under it — dropped.
    expect(body.groups.find((group) => group.name === 'character')).toBeUndefined()
    expect(body.byTag).toEqual({ shaihu: 'artist', fern: 'artist', frieren: 'copyright', solo: 'general' })
  })

  it('falls back to the shared family colour when the server sends none', async () => {
    respond = () => ({ body: { members: { character: ['fern'] } } })
    const body = await createNewWallApi().categories()
    expect(body.groups[0].colour).toBe('#44cc44')
  })
})

describe('the saved list and its mutation', () => {
  it('a row without a kind reads as an artist, and a row without a label as its tag', async () => {
    respond = () => ({ body: { feeds: [{ tag: 'shaihu' }, { tag: 'fern', kind: 'character' }] } })
    const body = await createNewWallApi().feeds()
    expect(body.feeds[0]).toMatchObject({ tag: 'shaihu', label: 'shaihu', kind: 'artist' })
    expect(body.feeds[1].kind).toBe('character')
  })

  it('the mutation posts the tag, its kind and the action', async () => {
    respond = () => ({ body: { ok: true } })
    await createNewWallApi().mutateFeed('fern', 'character', 'add')
    const sent = JSON.parse(String(calls[0].init?.body))
    expect(calls[0].url).toBe('/api/new/feeds')
    expect(calls[0].init?.method).toBe('POST')
    expect(sent).toEqual({ tag: 'fern', kind: 'character', action: 'add' })
  })
})

describe('the download request and its progress', () => {
  it('sends the post identity and the raw file URL, and returns the task id', async () => {
    respond = () => ({ body: { task_id: 'task-1' } })
    const body = await createNewWallApi().download({
      source: 'rule34',
      file_url: 'https://cdn/x.png',
      page_url: 'https://site/7',
      post_id: '7',
      post_date: 120,
      tags: ['shaihu', 'solo'],
    })
    expect(body.task_id).toBe('task-1')
    const sent = JSON.parse(String(calls[0].init?.body))
    expect(calls[0].url).toBe('/api/new/download')
    // An ARRAY, not the wall's space-joined form: the endpoint normalises either,
    // and an array cannot lose a tag whose name contains a space.
    expect(sent).toMatchObject({
      source: 'rule34',
      file_url: 'https://cdn/x.png',
      page_url: 'https://site/7',
      post_id: '7',
      post_date: 120,
      tags: ['shaihu', 'solo'],
    })
  })

  it('a body without a task id is a failure, not a silent success', async () => {
    respond = () => ({ body: { ok: true } })
    await expect(
      createNewWallApi().download({ source: 'rule34', file_url: 'https://x/y.png', tags: [] }),
    ).rejects.toThrow('task_id_missing')
  })

  it('reads the existing task channel', async () => {
    respond = () => ({ body: { status: 'completed', message: '', progress: 1, total: 1, result: { count: 1 } } })
    const status = await createNewWallApi().taskStatus('task-1')
    expect(calls[0].url).toBe('/api/content-mgmt/search/task/task-1')
    expect(status.status).toBe('completed')
    expect(status.result).toEqual({ count: 1 })
  })
})
