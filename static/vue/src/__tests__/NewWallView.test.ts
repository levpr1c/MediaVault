/**
 * «Что нового», asserted through the DOM and the fetch boundary.
 *
 * Every assertion is a rule the owner fixed, or a defect this rebuild exists to
 * avoid — never prose:
 *
 *   · the selection is the URL: it is read from `?tags=`, and every press writes it
 *     back, in the reader's order;
 *   · the wall is ONE request for ALL selected tags, with `sources` applied to
 *     every one of them (`tags × sources` is the server's business, not the page's);
 *   · a tile shows source, date-or-unknown, «уже у тебя», and its tags under the
 *     picture with artist first;
 *   · a chip click ADDS a tag; the `×` on the selection row removes one;
 *   · the picker's vocabulary is `/api/categories`, three groups, searchable;
 *   · the «Показать все ленты» affordance is GONE, and favourites are one small
 *     strip that fires no per-row request;
 *   · the download button says «not connected» while the endpoint is absent;
 *   · a missing endpoint is a sentence, never a spinner.
 *
 * The network is stubbed at `globalThis.fetch` — the same boundary the screenshots
 * intercept — so nothing here imports a mock module.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'

import i18n from '../i18n'
import WallView from '../mediavault/views/new/WallView.vue'
import { formatDate } from '../mediavault/views/new/format'
import { DEFAULT_SOURCE_IDS, WALL_PAGE_LIMIT } from '../mediavault/views/new/wall-logic'
import type { SavedFeed, WallPage, WallPost, WallTag } from '../mediavault/views/new/types'

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const LIBRARY = 1_793_055_204

const TAG_SHAIHU: WallTag = { tag: 'shaihu', kind: 'artist', boundary: { post_date: LIBRARY, source: 'library' } }
const TAG_FERN: WallTag = { tag: 'fern', kind: 'character', boundary: { post_date: null, source: 'none' } }

function post(id: string, overrides: Partial<WallPost> = {}): WallPost {
  return {
    id,
    source: 'rule34',
    post_date: LIBRARY + 3600,
    thumb: `https://img.example.test/${id}.jpg`,
    file_url: `https://img.example.test/${id}.png`,
    page_url: `https://site.example.test/${id}`,
    tags: ['shaihu', 'solo', '1girl', 'fern', 'frieren'],
    already_local: false,
    date_known: true,
    matched_tags: ['shaihu'],
    ...overrides,
  }
}

function page(posts: WallPost[], next: string | null = null, tags: WallTag[] = [TAG_SHAIHU, TAG_FERN]): WallPage {
  return { tags, posts, next_cursor: next, per_source: { rule34: { ok: true, got: posts.length } } }
}

const FAVOURITES: SavedFeed[] = [
  {
    tag: 'shaihu',
    label: 'shaihu',
    kind: 'artist',
    pinned: true,
    position: 0,
    local_count: 42,
    dated_count: 42,
    boundary: { post_date: LIBRARY, source: 'library' },
  },
  {
    tag: 'reiko_kaneko',
    label: 'reiko kaneko',
    kind: 'artist',
    pinned: false,
    position: 1,
    local_count: 7,
    dated_count: 3,
    boundary: { post_date: LIBRARY, source: 'library' },
  },
]

interface Server {
  wallStatus: number
  wallBody: (params: URLSearchParams) => unknown
  categoriesStatus: number
  categoriesBody: unknown
  feedsBody: unknown
  mutateStatus: number
}

let server: Server
let wallCalls: URLSearchParams[]
let mutations: { tag: string; kind: string; action: string }[]
let fetched: string[]

function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function installFetch(): void {
  wallCalls = []
  mutations = []
  fetched = []
  vi.stubGlobal(
    'fetch',
    vi.fn((rawUrl: string, init?: RequestInit) => {
      const url = String(rawUrl)
      fetched.push(url)
      // A failing endpoint answers `{error}` like the real one (`__init__.py:382`).
      if (server.wallStatus >= 400 && url.startsWith('/api/new/wall')) {
        wallCalls.push(new URLSearchParams(url.slice(url.indexOf('?') + 1)))
        return Promise.resolve(response({ error: 'boom' }, server.wallStatus))
      }
      if (url.startsWith('/api/new/wall')) {
        const params = new URLSearchParams(url.slice(url.indexOf('?') + 1))
        wallCalls.push(params)
        return Promise.resolve(response(server.wallBody(params), server.wallStatus))
      }
      if (url.startsWith('/api/categories')) {
        return Promise.resolve(response(server.categoriesBody, server.categoriesStatus))
      }
      if (url.startsWith('/api/new/feeds')) {
        if (init?.method === 'POST') {
          mutations.push(JSON.parse(String(init.body)) as { tag: string; kind: string; action: string })
          return Promise.resolve(response({ ok: true }, server.mutateStatus))
        }
        return Promise.resolve(response(server.feedsBody))
      }
      if (url.startsWith('/api/new/download')) return Promise.resolve(response({}, 404))
      return Promise.resolve(response({}, 404))
    }),
  )
}

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/new', component: { template: '<div />' } }],
  })
}

async function mountAt(url: string): Promise<{ wrapper: VueWrapper; router: Router }> {
  const router = makeRouter()
  await router.push(url)
  await router.isReady()
  const wrapper = mount(WallView, { global: { plugins: [i18n, router] } })
  await flushPromises()
  return { wrapper, router }
}

function body(): HTMLElement {
  return document.body
}

let wrappers: VueWrapper[] = []

/**
 * The wall reads the shell payload synchronously (`utils/shellAuth`), exactly as
 * the served template renders it before the bundle runs. A bare mount has no such
 * element, which is the fail-closed `unknown` state — so every page mount gets the
 * real thing, and the permission test flips it to a role that may not download.
 */
function setShell(role: string, permissions = ''): void {
  let shell = document.getElementById('app')
  if (shell === null) {
    shell = document.createElement('div')
    shell.id = 'app'
    document.body.appendChild(shell)
  }
  shell.dataset.role = role
  shell.dataset.permissions = permissions
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  document.body.innerHTML = ''
  setShell('admin')
  server = {
    wallStatus: 200,
    wallBody: (params) =>
      params.get('cursor') === null
        ? page([post('100'), post('101', { source: 'danbooru' })], 'cursor-2')
        : page([post('102', { source: 'yandere' })], null),
    categoriesStatus: 200,
    categoriesBody: {
      categories: [
        { name: 'artist', color: '#ff4444' },
        { name: 'copyright', color: '#4488ff' },
        { name: 'character', color: '#44cc44' },
      ],
      members: {
        artist: ['shaihu', 'reiko_kaneko'],
        copyright: ['frieren'],
        character: ['fern'],
      },
    },
    feedsBody: { feeds: FAVOURITES, default_count: 5 },
    mutateStatus: 200,
  }
  installFetch()
})

afterEach(() => {
  for (const wrapper of wrappers) wrapper.unmount()
  wrappers = []
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  localStorage.clear()
  delete (window as unknown as { Lb?: unknown }).Lb
})

async function mountPage(url = '/new'): Promise<{ wrapper: VueWrapper; router: Router }> {
  const pair = await mountAt(url)
  wrappers.push(pair.wrapper)
  return pair
}

/* ── the empty page ───────────────────────────────────────────────────────── */

describe('nothing selected', () => {
  it('explains itself and asks the wall nothing', async () => {
    const { wrapper } = await mountPage()

    expect(wrapper.find('[data-testid="nww-empty"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="nww-empty"]').text()).toContain('Pick tags')
    // There is no such thing as «every tag», so an empty selection is not a request.
    expect(wallCalls).toHaveLength(0)
    expect(wrapper.find('[data-testid="nww-wall"]').exists()).toBe(false)
  })

  it('still offers the vocabulary and the saved list', async () => {
    const { wrapper } = await mountPage()
    expect(wrapper.findAll('[data-testid="nww-fav"]').length).toBe(2)
    expect(fetched.some((url) => url.startsWith('/api/categories'))).toBe(true)
  })
})

/* ── the selection lives in the URL ───────────────────────────────────────── */

describe('the selection is the address', () => {
  it('reads ?tags= and asks for them in the reader\'s order, with the source row', async () => {
    const { wrapper } = await mountPage('/new?tags=shaihu,fern')

    expect(wrapper.findAll('[data-testid="nww-selection"] .nww-selected').map((chip) => chip.attributes('data-tag'))).toEqual([
      'shaihu',
      'fern',
    ])
    expect(wallCalls[0].get('tags')).toBe('shaihu,fern')
    expect(wallCalls[0].get('sources')).toBe(DEFAULT_SOURCE_IDS.join(','))
    expect(wallCalls[0].get('limit')).toBe(String(WALL_PAGE_LIMIT))
    expect(wallCalls[0].get('cursor')).toBeNull()
  })

  it('a chip on a tile ADDS its tag to the URL and re-asks once', async () => {
    const { wrapper, router } = await mountPage('/new?tags=shaihu')
    const before = wallCalls.length

    const chip = wrapper.findAll('[data-testid="nww-tile"] [data-tag="frieren"]')[0]
    expect(chip, 'the caption must render the post\'s copyright tag').toBeTruthy()
    await chip.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.tags).toBe('shaihu,frieren')
    expect(wallCalls.length).toBe(before + 1)
    expect(wallCalls[wallCalls.length - 1].get('tags')).toBe('shaihu,frieren')
  })

  it('pressing a chip whose tag is already selected does not remove it', async () => {
    const { wrapper, router } = await mountPage('/new?tags=shaihu')
    await wrapper.findAll('[data-testid="nww-tile"] [data-tag="shaihu"]')[0].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.tags).toBe('shaihu')
  })

  it('the × on the selection row removes one tag and keeps the order', async () => {
    const { wrapper, router } = await mountPage('/new?tags=shaihu,frieren')
    await wrapper.get('[data-testid="nww-selection-remove"][data-tag="shaihu"]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.tags).toBe('frieren')
    expect(wallCalls[wallCalls.length - 1].get('tags')).toBe('frieren')
  })

  it('a favourite is one press into the selection, and fires no per-row request', async () => {
    const { wrapper, router } = await mountPage()
    const before = fetched.length

    await wrapper.get('[data-testid="nww-fav"][data-tag="reiko_kaneko"]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.tags).toBe('reiko_kaneko')
    expect(wallCalls[0].get('tags')).toBe('reiko_kaneko')
    // One wall request plus the feeds/categories already loaded — never one per
    // favourite, which is what the old list did.
    expect(fetched.length).toBe(before + 1)
  })
})

/* ── the picker ───────────────────────────────────────────────────────────── */

describe('the picker', () => {
  it('groups local tags into artist, copyright and character from /api/categories', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="nww-pick-open"]').trigger('click')
    await flushPromises()

    const groups = Array.from(body().querySelectorAll('[data-testid="nww-pick-option"]')).map((option) => ({
      tag: option.getAttribute('data-tag'),
      family: option.getAttribute('data-family'),
    }))
    expect(groups).toContainEqual({ tag: 'shaihu', family: 'artist' })
    expect(groups).toContainEqual({ tag: 'frieren', family: 'copyright' })
    expect(groups).toContainEqual({ tag: 'fern', family: 'character' })
    // No `general` group: the wall only offers what can contribute.
    expect(groups.some((group) => group.family === 'general')).toBe(false)
  })

  it('presses a tag into the selection and draws it as a removable chip', async () => {
    const { wrapper, router } = await mountPage()
    await wrapper.get('[data-testid="nww-pick-open"]').trigger('click')
    await flushPromises()

    ;(body().querySelector('[data-testid="nww-pick-option"][data-tag="frieren"]') as HTMLElement).click()
    await flushPromises()
    expect(router.currentRoute.value.query.tags).toBe('frieren')
    expect(body().querySelector('[data-testid="nww-pick-chosen"] [data-tag="frieren"]')).toBeTruthy()

    ;(body().querySelector('[data-testid="nww-pick-remove"][data-tag="frieren"]') as HTMLElement).click()
    await flushPromises()
    expect(router.currentRoute.value.query.tags).toBeUndefined()
  })

  it('is searchable, and a miss says so', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="nww-pick-open"]').trigger('click')
    await flushPromises()

    const search = body().querySelector('[data-testid="nww-pick-search"]') as HTMLInputElement
    search.value = 'frier'
    search.dispatchEvent(new Event('input'))
    await flushPromises()

    const tags = Array.from(body().querySelectorAll('[data-testid="nww-pick-option"]')).map((option) =>
      option.getAttribute('data-tag'),
    )
    expect(tags).toEqual(['frieren'])

    search.value = 'nothing-matches-this'
    search.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(body().querySelector('[data-testid="nww-pick-empty"]')).toBeTruthy()
  })

  it('refuses the ninth tag with a sentence instead of a 400', async () => {
    const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join(',')
    const { wrapper, router } = await mountPage(`/new?tags=${eight}`)
    await wrapper.get('[data-testid="nww-pick-open"]').trigger('click')
    await flushPromises()

    expect(body().querySelector('[data-testid="nww-pick-cap"]')).toBeTruthy()
    ;(body().querySelector('[data-testid="nww-pick-option"][data-tag="frieren"]') as HTMLElement).click()
    await flushPromises()
    expect(router.currentRoute.value.query.tags).toBe(eight)
  })

  it('the star is a PIN: only a hand-added row shows pressed, and the press writes the list', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="nww-pick-open"]').trigger('click')
    await flushPromises()

    // `shaihu` is a pinned row in the fixture, `fern` is only a computed artist —
    // and `remove` on a computed row is a 404 `not_pinned`, so a pressed star there
    // would be a control that cannot be turned off.
    const pinned = body().querySelector('[data-testid="nww-pick-star"][data-tag="shaihu"]')
    const computed = body().querySelector('[data-testid="nww-pick-star"][data-tag="fern"]')
    expect(pinned?.getAttribute('aria-pressed')).toBe('true')
    expect(computed?.getAttribute('aria-pressed')).toBe('false')

    ;(body().querySelector('[data-testid="nww-pick-star"][data-tag="fern"]') as HTMLElement).click()
    await flushPromises()

    expect(mutations).toEqual([{ tag: 'fern', kind: 'character', action: 'add' }])
    expect(fetched.filter((url) => url === '/api/new/feeds').length).toBeGreaterThan(1)
  })
})

/* ── the wall ─────────────────────────────────────────────────────────────── */

describe('a tile', () => {
  it('shows its source, its date and its tags under the picture — artist first', async () => {
    const { wrapper } = await mountPage('/new?tags=shaihu')
    const tile = wrapper.findAll('[data-testid="nww-tile"]')[0]

    expect(tile.get('[data-testid="nww-source"]').text()).toBe('rule34')
    expect(tile.get('[data-testid="nww-date"]').attributes('data-known')).toBe('true')
    expect(tile.get('[data-testid="nww-date"]').text()).toBe(formatDate(LIBRARY + 3600))

    const chips = tile.findAll('.nww-chip[data-tag]')
    expect(chips.map((chip) => chip.attributes('data-tag'))).toEqual([
      'shaihu', // artist
      'frieren', // copyright
      'fern', // character
      'solo', // the rest, capped at two
      '1girl',
    ])
  })

  it('says «date unknown» rather than printing 1970', async () => {
    server.wallBody = () => page([post('100', { post_date: null, date_known: false })])
    const { wrapper } = await mountPage('/new?tags=shaihu')

    const date = wrapper.get('[data-testid="nww-date"]')
    expect(date.attributes('data-known')).toBe('false')
    expect(date.text()).toContain('date unknown')
    expect(wrapper.text()).not.toContain('1970')
  })

  it('marks a post it already has, and offers no download for it', async () => {
    server.wallBody = () => page([post('100', { already_local: true })])
    const { wrapper } = await mountPage('/new?tags=shaihu')

    expect(wrapper.find('[data-testid="nww-owned"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="nww-download"]').exists()).toBe(false)
  })

  it('an unowned post says «download is not connected yet» while the endpoint is absent', async () => {
    const { wrapper } = await mountPage('/new?tags=shaihu')
    const button = wrapper.get('[data-testid="nww-download"]')

    expect(button.attributes('data-state')).toBe('idle')
    await button.trigger('click')
    await flushPromises()

    const missing = wrapper.get('[data-testid="nww-download"]')
    expect(missing.attributes('data-state')).toBe('missing')
    expect(missing.text()).toContain('not connected')
    expect(missing.attributes('disabled')).toBeDefined()
  })

  it('offers no download action to an account without the server-download permission', async () => {
    // `user` is not in the default `download_server_roles` — the backend would 403,
    // so the action is not offered at all (badge or disabled button would lie).
    setShell('user')
    const { wrapper } = await mountPage('/new?tags=shaihu')

    expect(wrapper.findAll('[data-testid="nww-tile"]').length).toBeGreaterThan(0)
    expect(wrapper.find('[data-testid="nww-download"]').exists()).toBe(false)
  })

  it('offers no download action when the role may download but the permission is revoked', async () => {
    // Same policy, the other half: a listed role with an explicit `download: false`.
    setShell('admin', JSON.stringify({ download: false }))
    const { wrapper } = await mountPage('/new?tags=shaihu')

    expect(wrapper.find('[data-testid="nww-download"]').exists()).toBe(false)
  })

  it('passes no onDownload to the viewer for an account that may not download', async () => {
    setShell('user')
    const open = vi.fn()
    ;(window as unknown as { Lb: unknown }).Lb = { open, close: vi.fn() }

    const { wrapper } = await mountPage('/new?tags=shaihu')
    await wrapper.findAll('[data-testid="nww-open"]')[0].trigger('click')

    expect(open).toHaveBeenCalledTimes(1)
    const options = open.mock.calls[0][2] as Record<string, unknown>
    expect(options.onDownload).toBeUndefined()
  })
})

describe('the continuation', () => {
  it('pages by the cursor the page carried, and stops at the end', async () => {
    const { wrapper } = await mountPage('/new?tags=shaihu')
    expect(wrapper.find('[data-testid="nww-more"]').exists()).toBe(true)

    await wrapper.get('[data-testid="nww-more"]').trigger('click')
    await flushPromises()

    expect(wallCalls[wallCalls.length - 1].get('cursor')).toBe('cursor-2')
    // Two posts, then the second page appends one and reports no cursor.
    expect(wrapper.findAll('[data-testid="nww-tile"]').length).toBe(3)
    expect(wrapper.find('[data-testid="nww-more"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="nww-end"]').exists()).toBe(true)
  })
})

/* ── states ───────────────────────────────────────────────────────────────── */

describe('every way the wall can fail to be a wall', () => {
  it('a missing endpoint is one sentence, not a spinner', async () => {
    server.wallStatus = 404
    const { wrapper } = await mountPage('/new?tags=shaihu')

    expect(wrapper.find('[data-testid="nww-unavailable"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="nww-wall"]').exists()).toBe(false)
  })

  it('a broken request repeats the server\'s message and offers a retry', async () => {
    server.wallStatus = 500
    const { wrapper } = await mountPage('/new?tags=shaihu')
    expect(wrapper.find('[data-testid="nww-error"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="nww-error"]').text()).toContain('boom')

    server.wallStatus = 200
    await wrapper.get('[data-testid="nww-error"] button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="nww-tile"]').length).toBe(2)
  })

  it('nothing new is its own sentence, not an error', async () => {
    server.wallBody = () => page([])
    const { wrapper } = await mountPage('/new?tags=shaihu')
    expect(wrapper.find('[data-testid="nww-nothing"]').exists()).toBe(true)
  })

  it('names a tag that contributes nothing, instead of pretending it was never chosen', async () => {
    const { wrapper } = await mountPage('/new?tags=shaihu,fern')
    const notice = wrapper.get('[data-testid="nww-silent"]')
    expect(notice.text()).toContain('fern')
    expect(notice.text()).not.toContain('shaihu')
  })

  it('names a source that failed, in its own words', async () => {
    server.wallBody = () => ({
      ...page([post('100')]),
      per_source: { rule34: { ok: true, got: 1 }, danbooru: { ok: false, reason: 'rate limited' } },
    })
    const { wrapper } = await mountPage('/new?tags=shaihu')
    const notice = wrapper.get('[data-testid="nw-source-errors"]')
    expect(notice.text()).toContain('danbooru')
    expect(notice.text()).toContain('rate limited')
  })
})

/* ── what is gone ─────────────────────────────────────────────────────────── */

describe('the affordances the owner removed', () => {
  it('has no «show all feeds» expander anywhere', async () => {
    const { wrapper } = await mountPage('/new?tags=shaihu')
    expect(wrapper.find('[data-testid="nwf-show-all"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Show all')
    expect(body().textContent ?? '').not.toContain('feeds (')
  })

  it('draws at most twelve favourites and still offers no expander', async () => {
    server.feedsBody = {
      feeds: Array.from({ length: 40 }, (_, index) => ({
        ...FAVOURITES[0],
        tag: `artist_${index}`,
        label: `artist ${index}`,
      })),
    }
    const { wrapper } = await mountPage()
    expect(wrapper.findAll('[data-testid="nww-fav"]').length).toBe(12)
    expect(wrapper.text()).not.toContain('Show all')
  })
})

/* ── the viewer ───────────────────────────────────────────────────────────── */

describe('opening a post', () => {
  it('walks the loaded posts, and is the only surface that enables download', async () => {
    const open = vi.fn()
    ;(window as unknown as { Lb: unknown }).Lb = { open, close: vi.fn() }

    const { wrapper } = await mountPage('/new?tags=shaihu')
    await wrapper.findAll('[data-testid="nww-open"]')[1].trigger('click')

    expect(open).toHaveBeenCalledTimes(1)
    const [index, files, options] = open.mock.calls[0] as [
      number,
      Record<string, unknown>[],
      Record<string, unknown>,
    ]
    expect(index).toBe(1)
    expect(files).toHaveLength(2)
    // Tags render by category in the panel, from the same index the caption used.
    expect(files[0]._tagsByCategory).toEqual({
      artist: ['shaihu'],
      copyright: ['frieren'],
      character: ['fern'],
      general: ['solo', '1girl'],
    })
    expect(typeof options.onDownload).toBe('function')
  })

  it('falls back to the post\'s own page when this build has no lightbox', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const { wrapper } = await mountPage('/new?tags=shaihu')

    await wrapper.findAll('[data-testid="nww-open"]')[0].trigger('click')
    expect(open).toHaveBeenCalledWith('https://site.example.test/100', '_blank', 'noopener')
  })

  it('refuses to navigate to a javascript: page URL', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    server.wallBody = () => page([post('100', { page_url: 'javascript:alert(1)' })])
    const { wrapper } = await mountPage('/new?tags=shaihu')

    await wrapper.findAll('[data-testid="nww-open"]')[0].trigger('click')
    expect(open).not.toHaveBeenCalled()
  })
})
