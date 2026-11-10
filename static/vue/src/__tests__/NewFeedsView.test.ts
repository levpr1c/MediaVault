/**
 * «Что нового» — the page, asserted through the DOM and the fetch boundary.
 *
 * Every assertion is about the RULES the owner fixed, not about prose:
 *
 *   · one card per artist, in the server's order, pinned rows first;
 *   · the boundary line prints the date the SERVER used, or says «by source» when it
 *     used none — never a date the page chose;
 *   · the first five cards load, the sixth waits for its observer;
 *   · a missing feed endpoint is one plain sentence inside the card, not a spinner;
 *   · one pill row for every feed, persisted, and pressing it re-asks every feed;
 *   · «уже у тебя» marks a downloaded post instead of hiding it;
 *   · «Все» opens the same posts in a sheet and pages by the feed's own cursor.
 *
 * The network is stubbed at `globalThis.fetch` — the same boundary the screenshots
 * intercept — so nothing here imports a mock module.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import i18n from '../i18n'
import NewSearchView from '../mediavault/views/new/NewSearchView.vue'
import { DEFAULT_SOURCE_IDS } from '../mediavault/views/new/feed-logic'
import { clearFeedCache } from '../mediavault/views/new/use-feeds'
import { formatDate } from '../mediavault/views/new/format'
import type { Feed, FeedPost, SourceStatus } from '../mediavault/views/new/types'

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const LIBRARY_DATE = 1_793_055_204

function feed(tag: string, overrides: Partial<Feed> = {}): Feed {
  return {
    tag,
    label: tag.replace(/_/g, ' '),
    pinned: false,
    position: 0,
    local_count: 12,
    dated_count: 12,
    boundary: { post_date: LIBRARY_DATE, source: 'library' },
    ...overrides,
  }
}

/** Two hand-added rows and five computed ones — enough to cross the eager threshold. */
const FEEDS: Feed[] = [
  feed('shaihu', { pinned: true, position: 0, local_count: 42 }),
  feed('fern_(sousou_no_frieren)', { pinned: true, position: 1, local_count: 7 }),
  feed('reiko_kaneko', { position: 2 }),
  feed('asuka_langley', { position: 3 }),
  feed('rei_ayanami', { position: 4 }),
  feed('miku_hatsune', { position: 5 }),
  feed('saber', { position: 6, dated_count: 0, boundary: { post_date: null, source: 'none' } }),
]

function posts(source: string, count: number): FeedPost[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${source}-${100 + index}`,
    source,
    post_date: LIBRARY_DATE + 3600 - index * 600,
    thumb: `https://img.example.test/${source}/${100 + index}.jpg`,
    file_url: `https://img.example.test/${source}/${100 + index}.png`,
    page_url: `https://site.example.test/${source}/${100 + index}`,
    tags: ['reiko_kaneko', 'solo'],
    already_local: index === 0,
    date_known: true,
  }))
}

/** Mutable server state — one place the tests steer, one place the mock reads. */
interface Server {
  feedsStatus: number
  feedsBody: unknown
  feedStatus: number
  feedBody: (tag: string, params: URLSearchParams) => unknown
  mutateStatus: number
  tagsBody: unknown
}

let server: Server
let fetched: string[]
let feedCalls: { tag: string; sources: string; cursor: string | null }[]
let mutations: { tag: string; action: string }[]
let mock: ReturnType<typeof vi.fn>

function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function installFetch(): void {
  fetched = []
  feedCalls = []
  mutations = []
  mock = vi.fn((rawUrl: string, init?: RequestInit) => {
    const url = String(rawUrl)
    fetched.push(url)

    if (url.startsWith('/api/new/feeds')) {
      if (init?.method === 'POST') {
        mutations.push(JSON.parse(String(init.body)) as { tag: string; action: string })
        return Promise.resolve(response({ ok: server.mutateStatus < 400 }, server.mutateStatus))
      }
      return Promise.resolve(response(server.feedsBody, server.feedsStatus))
    }

    if (url.startsWith('/api/new/feed/')) {
      const tail = url.slice('/api/new/feed/'.length)
      const tag = decodeURIComponent(tail.slice(0, tail.indexOf('?')))
      const params = new URLSearchParams(tail.slice(tail.indexOf('?') + 1))
      feedCalls.push({ tag, sources: params.get('sources') ?? '', cursor: params.get('cursor') })
      return Promise.resolve(response(server.feedBody(tag, params), server.feedStatus))
    }

    if (url.startsWith('/api/new/tags')) return Promise.resolve(response(server.tagsBody))
    return Promise.resolve(response({}, 404))
  })
  vi.stubGlobal('fetch', mock)
}

function mountPage(): VueWrapper {
  return mount(NewSearchView, { global: { plugins: [i18n] } })
}

function body(): HTMLElement {
  return document.body
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  clearFeedCache()
  localStorage.clear()
  server = {
    feedsStatus: 200,
    feedsBody: { feeds: FEEDS, default_count: 5 },
    feedStatus: 200,
    feedBody: (tag: string, params: URLSearchParams) => ({
      tag,
      boundary: { post_date: LIBRARY_DATE, source: 'library' },
      posts: params.get('cursor') === null ? [...posts('rule34', 6), ...posts('danbooru', 4)] : posts('yandere', 2),
      next_cursor: params.get('cursor') === null ? 'cursor-2' : null,
      per_source: { rule34: { ok: true }, danbooru: { ok: true } } as Record<string, SourceStatus>,
    }),
    mutateStatus: 200,
    tagsBody: { tags: [{ tag: 'reiko_kaneko', category: 'artist', count: 12 }] },
  }
  installFetch()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  localStorage.clear()
})

/* ── the list ─────────────────────────────────────────────────────────────── */

describe('the feed list', () => {
  it('renders one card per feed, pinned first, then by position', async () => {
    // The server answers out of order on purpose: the page must not depend on it.
    server.feedsBody = { feeds: [feed('miku_hatsune', { position: 5 }), feed('shaihu', { pinned: true, position: 0 })] }
    const wrapper = mountPage()
    await flushPromises()

    const cards = wrapper.findAll('[data-testid="nwf-card"]')
    expect(cards.map((card) => card.attributes('data-tag'))).toEqual(['shaihu', 'miku_hatsune'])
    wrapper.unmount()
  })

  it('names the artist and how many of his works are on disk', async () => {
    const wrapper = mountPage()
    await flushPromises()

    const first = wrapper.findAll('[data-testid="nwf-card"]')[0]
    expect(first.get('[data-testid="nwf-artist"]').text()).toBe('shaihu')
    expect(first.get('[data-testid="nwf-local"]').text()).toContain('42')
    wrapper.unmount()
  })

  it('prints the cut-off the SERVER used, as a date from your own library', async () => {
    const wrapper = mountPage()
    await flushPromises()

    const boundary = wrapper.findAll('[data-testid="nwf-boundary"]')[0]
    expect(boundary.attributes('data-source')).toBe('library')
    expect(boundary.text()).toContain(formatDate(LIBRARY_DATE))
    wrapper.unmount()
  })

  it('says «cut-off by source» when no local file carries a date', async () => {
    const wrapper = mountPage()
    await flushPromises()
    // `saber` is the seventh artist, so it lives behind the list's head.
    await wrapper.get('[data-testid="nwf-show-all"]').trigger('click')
    await flushPromises()

    const cards = wrapper.findAll('[data-testid="nwf-card"]')
    const saber = cards.find((card) => card.attributes('data-tag') === 'saber')
    expect(saber).toBeTruthy()
    const boundary = saber!.get('[data-testid="nwf-boundary"]')
    expect(boundary.attributes('data-source')).toBe('none')
    expect(boundary.text()).toContain('cut-off by source')
    // No invented date anywhere in that sentence.
    expect(boundary.text()).not.toContain('1970')
    wrapper.unmount()
  })

  it('states thin evidence instead of hiding it', async () => {
    server.feedsBody = { feeds: [feed('thin', { local_count: 12, dated_count: 3 })] }
    const wrapper = mountPage()
    await flushPromises()

    const evidence = wrapper.get('[data-testid="nwf-boundary-evidence"]')
    expect(evidence.text()).toContain('3')
    expect(evidence.text()).toContain('12')
    wrapper.unmount()
  })
})

/* ── lazy loading ─────────────────────────────────────────────────────────── */

describe('lazy loading', () => {
  it('draws the head of the list, and fills those cards at once', async () => {
    const wrapper = mountPage()
    await flushPromises()

    // The server said `default_count: 5`, which is also the eager count: the head of
    // the list is fully drawn without a single scroll.
    expect(feedCalls.map((call) => call.tag)).toEqual([
      'shaihu',
      'fern_(sousou_no_frieren)',
      'reiko_kaneko',
      'asuka_langley',
      'rei_ayanami',
    ])
    expect(wrapper.findAll('[data-testid="nwf-card"]')).toHaveLength(5)
    wrapper.unmount()
  })

  it('mounts the rest only on «показать все», and leaves them to their observer', async () => {
    const wrapper = mountPage()
    await flushPromises()
    const before = feedCalls.length

    await wrapper.get('[data-testid="nwf-show-all"]').trigger('click')
    await flushPromises()

    const cards = wrapper.findAll('[data-testid="nwf-card"]')
    expect(cards).toHaveLength(7)
    // The last two have not been asked for — they are placeholders until scrolled to.
    expect(cards[5].find('[data-testid="nwf-feed-skeleton"]').exists()).toBe(true)
    expect(cards[5].find('[data-testid="nwf-strip"]').exists()).toBe(false)
    expect(feedCalls.length).toBe(before)
    wrapper.unmount()
  })

  it('goes back to the head of the list', async () => {
    const wrapper = mountPage()
    await flushPromises()
    await wrapper.get('[data-testid="nwf-show-all"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="nwf-collapse"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="nwf-card"]')).toHaveLength(5)
    wrapper.unmount()
  })

  it('asks with the joined source set and the page limit', async () => {
    const wrapper = mountPage()
    await flushPromises()

    expect(feedCalls[0].sources).toBe(DEFAULT_SOURCE_IDS.join(','))
    expect(fetched.filter((url) => url.startsWith('/api/new/feed/'))[0]).toContain('/api/new/feed/shaihu?')
    expect(fetched[0]).toBe('/api/new/feeds')
    wrapper.unmount()
  })
})

/* ── the strip ────────────────────────────────────────────────────────────── */

describe('the preview strip', () => {
  it('draws at most eight thumbs, in the order the server merged them', async () => {
    const wrapper = mountPage()
    await flushPromises()

    const strip = wrapper.findAll('[data-testid="nwf-strip"]')[0]
    const thumbs = strip.findAll('[data-testid="nwf-thumb"]')
    expect(thumbs).toHaveLength(8)
    // Merged by post date, NOT grouped by source: the four danbooru posts follow the
    // six rule34 ones because that is the order the payload carried.
    expect(thumbs[0].attributes('data-source')).toBe('rule34')
    expect(thumbs[7].attributes('data-source')).toBe('danbooru')
    wrapper.unmount()
  })

  it('marks the downloaded post and keeps it in the strip', async () => {
    const wrapper = mountPage()
    await flushPromises()

    const marked = wrapper.findAll('[data-testid="nwf-thumb-local"]')
    expect(marked.length).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('says «nothing new» when the feed is genuinely empty', async () => {
    server.feedBody = (tag: string) => ({
      tag,
      boundary: { post_date: LIBRARY_DATE, source: 'library' },
      posts: [],
      next_cursor: null,
      per_source: {},
    })
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.get('[data-testid="nwf-feed-empty"]').text()).not.toBe('')
    expect(wrapper.find('[data-testid="nwf-strip"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('names a source that failed instead of pretending it had nothing new', async () => {
    server.feedBody = (tag: string) => ({
      tag,
      boundary: { post_date: LIBRARY_DATE, source: 'library' },
      posts: posts('rule34', 2),
      next_cursor: null,
      per_source: { rule34: { ok: true }, danbooru: { ok: false, reason: 'rate limited' } },
    })
    const wrapper = mountPage()
    await flushPromises()

    const notices = wrapper.findAll('[data-testid="nw-source-errors"]')
    expect(notices.length).toBeGreaterThan(0)
    expect(notices[0].text()).toContain('danbooru')
    expect(notices[0].text()).toContain('rate limited')
    wrapper.unmount()
  })
})

/* ── degradation ──────────────────────────────────────────────────────────── */

describe('an endpoint that is not there yet', () => {
  it('says the list is not served, and renders no invented card', async () => {
    server.feedsStatus = 404
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.find('[data-testid="nwf-feeds-unavailable"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="nwf-card"]')).toHaveLength(0)
    expect(wrapper.text()).toContain('not connected yet')
    wrapper.unmount()
  })

  it('offers a retry that actually asks again', async () => {
    server.feedsStatus = 404
    const wrapper = mountPage()
    await flushPromises()

    server.feedsStatus = 200
    await wrapper.get('[data-testid="nwf-feeds-unavailable"] button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="nwf-card"]').length).toBe(5)
    wrapper.unmount()
  })

  it('a missing FEED endpoint is one plain line inside the card, not a spinner', async () => {
    server.feedStatus = 404
    const wrapper = mountPage()
    await flushPromises()

    const card = wrapper.findAll('[data-testid="nwf-card"]')[0]
    const line = card.get('[data-testid="nwf-feed-unavailable"]')
    expect(line.text()).not.toBe('')
    // The card still shows everything that came from the library: the boundary is
    // a fact about the disk, not about the network.
    expect(card.get('[data-testid="nwf-boundary"]').attributes('data-source')).toBe('library')
    // And it stopped pretending to load: no placeholder boxes left spinning forever.
    expect(card.find('[data-testid="nwf-feed-skeleton"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('a broken feed repeats the server’s message and retries on demand', async () => {
    server.feedStatus = 500
    const wrapper = mountPage()
    await flushPromises()

    const card = wrapper.findAll('[data-testid="nwf-card"]')[0]
    expect(card.find('[data-testid="nwf-feed-error"]').exists()).toBe(true)

    const before = feedCalls.length
    server.feedStatus = 200
    await card.get('[data-testid="nwf-refresh"]').trigger('click')
    await flushPromises()
    expect(feedCalls.length).toBeGreaterThan(before)
    expect(wrapper.findAll('[data-testid="nwf-strip"]').length).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('no feeds at all explains how one appears', async () => {
    server.feedsBody = { feeds: [] }
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.find('[data-testid="nwf-feeds-empty"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="nwf-feeds-empty"]').text()).toContain('artist')
    wrapper.unmount()
  })
})

/* ── the pill row ─────────────────────────────────────────────────────────── */

describe('the source row', () => {
  it('starts on the two sites the owner’s example names', async () => {
    const wrapper = mountPage()
    await flushPromises()

    const pressed = wrapper.findAll('[data-testid="nwf-source-pill"]').filter((pill) => pill.attributes('aria-pressed') === 'true')
    expect(pressed.map((pill) => pill.attributes('data-source'))).toEqual([...DEFAULT_SOURCE_IDS])
    wrapper.unmount()
  })

  it('re-asks EVERY feed when a pill is pressed, and persists the choice', async () => {
    const wrapper = mountPage()
    await flushPromises()
    const before = feedCalls.length

    const yandere = wrapper
      .findAll('[data-testid="nwf-source-pill"]')
      .find((pill) => pill.attributes('data-source') === 'yandere')
    await yandere!.trigger('click')
    await flushPromises()

    expect(feedCalls.length).toBeGreaterThan(before)
    expect(feedCalls[feedCalls.length - 1].sources).toBe('rule34,danbooru,yandere')
    expect(JSON.parse(localStorage.getItem('mediavault_feed_sources') ?? '[]')).toEqual([
      'rule34',
      'danbooru',
      'yandere',
    ])
    wrapper.unmount()
  })

  it('refuses to switch off the last one — an empty row is not “all sites”', async () => {
    const wrapper = mountPage()
    await flushPromises()

    const rule34 = wrapper
      .findAll('[data-testid="nwf-source-pill"]')
      .find((pill) => pill.attributes('data-source') === 'rule34')!
    await wrapper
      .findAll('[data-testid="nwf-source-pill"]')
      .find((pill) => pill.attributes('data-source') === 'danbooru')!
      .trigger('click')
    await flushPromises()
    await rule34.trigger('click')
    await flushPromises()

    const pressed = wrapper.findAll('[data-testid="nwf-source-pill"]').filter((pill) => pill.attributes('aria-pressed') === 'true')
    expect(pressed).toHaveLength(1)
    wrapper.unmount()
  })
})

/* ── writes ───────────────────────────────────────────────────────────────── */

describe('adding and removing an artist', () => {
  it('POSTs the chosen tag and reloads the list', async () => {
    const wrapper = mountPage()
    await flushPromises()
    const listCalls = fetched.filter((url) => url === '/api/new/feeds').length

    await wrapper.get('[data-testid="nwf-add-artist"]').trigger('click')
    await flushPromises()
    const input = body().querySelector('[data-testid="nw-tag-input"]') as HTMLInputElement
    expect(input).toBeTruthy()
    input.value = 'reiko'
    input.dispatchEvent(new Event('input'))
    await wait(320)
    await flushPromises()

    const option = body().querySelector('[data-testid="nw-tag-option"]') as HTMLElement
    expect(option).toBeTruthy()
    option.click()
    await flushPromises()

    const add = body().querySelector('[data-testid="nwf-picker-add"]') as HTMLButtonElement
    add.click()
    await flushPromises()

    expect(mutations).toEqual([{ tag: 'reiko_kaneko', action: 'add' }])
    expect(fetched.filter((url) => url === '/api/new/feeds').length).toBeGreaterThan(listCalls)
    // The dialog closes on success; the list is what reports the change.
    expect(body().querySelector('[data-testid="nwf-picker-add"]')).toBeNull()
    wrapper.unmount()
  })

  it('keeps the dialog open and says so when the write fails', async () => {
    server.mutateStatus = 400
    const wrapper = mountPage()
    await flushPromises()

    await wrapper.get('[data-testid="nwf-add-artist"]').trigger('click')
    await flushPromises()
    const input = body().querySelector('[data-testid="nw-tag-input"]') as HTMLInputElement
    input.value = 'reiko'
    input.dispatchEvent(new Event('input'))
    await wait(320)
    await flushPromises()
    ;(body().querySelector('[data-testid="nw-tag-option"]') as HTMLElement).click()
    await flushPromises()
    ;(body().querySelector('[data-testid="nwf-picker-add"]') as HTMLButtonElement).click()
    await flushPromises()

    expect(body().querySelector('[data-testid="nwf-picker-error"]')).toBeTruthy()
    wrapper.unmount()
  })

  it('offers removal only on a hand-added feed', async () => {
    const wrapper = mountPage()
    await flushPromises()

    const cards = wrapper.findAll('[data-testid="nwf-card"]')
    const pinned = cards.find((card) => card.attributes('data-pinned') === 'true')
    const computed = cards.find((card) => card.attributes('data-tag') === 'reiko_kaneko')
    expect(pinned!.find('[data-testid="nwf-remove"]').exists()).toBe(true)
    expect(computed!.find('[data-testid="nwf-remove"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('removes a pinned feed through the same endpoint', async () => {
    const wrapper = mountPage()
    await flushPromises()

    const card = wrapper.findAll('[data-testid="nwf-card"]')[0]
    await card.get('[data-testid="nwf-remove"]').trigger('click')
    await flushPromises()
    expect(mutations).toEqual([{ tag: 'shaihu', action: 'remove' }])
    wrapper.unmount()
  })
})

/* ── the full feed ────────────────────────────────────────────────────────── */

describe('«Все»', () => {
  it('opens a sheet over the page with the same posts, without asking again', async () => {
    const wrapper = mountPage()
    await flushPromises()
    const before = feedCalls.length

    await wrapper.findAll('[data-testid="nwf-card"]')[0].get('[data-testid="nwf-open-all"]').trigger('click')
    await flushPromises()

    expect(body().querySelector('[data-testid="nwf-sheet-grid"]')).toBeTruthy()
    expect(body().querySelectorAll('[data-testid="nw-card"]')).toHaveLength(10)
    expect(feedCalls.length).toBe(before)
    wrapper.unmount()
  })

  it('pages by the feed’s own cursor and stops at the end', async () => {
    const wrapper = mountPage()
    await flushPromises()
    await wrapper.findAll('[data-testid="nwf-card"]')[0].get('[data-testid="nwf-open-all"]').trigger('click')
    await flushPromises()

    const more = body().querySelector('[data-testid="nwf-sheet-more"]') as HTMLButtonElement
    expect(more).toBeTruthy()
    more.click()
    await flushPromises()

    expect(feedCalls[feedCalls.length - 1].cursor).toBe('cursor-2')
    expect(body().querySelectorAll('[data-testid="nw-card"]')).toHaveLength(12)
    expect(body().querySelector('[data-testid="nwf-sheet-end"]')).toBeTruthy()
    expect(body().querySelector('[data-testid="nwf-sheet-more"]')).toBeNull()
    wrapper.unmount()
  })

  it('closes back to the page', async () => {
    const wrapper = mountPage()
    await flushPromises()
    await wrapper.findAll('[data-testid="nwf-card"]')[0].get('[data-testid="nwf-open-all"]').trigger('click')
    await flushPromises()

    ;(body().querySelector('[data-testid="nwf-sheet-close"]') as HTMLElement).click()
    await flushPromises()
    expect(body().querySelector('[data-testid="nwf-sheet-grid"]')).toBeNull()
    wrapper.unmount()
  })
})

/* ── the cache ────────────────────────────────────────────────────────────── */

describe('the cache', () => {
  it('returning to the page inside the TTL repaints instead of refetching', async () => {
    const first = mountPage()
    await flushPromises()
    first.unmount()
    const seen = feedCalls.length
    expect(seen).toBeGreaterThan(0)

    const second = mountPage()
    await flushPromises()
    expect(feedCalls.length).toBe(seen)
    expect(second.findAll('[data-testid="nwf-strip"]').length).toBeGreaterThan(0)
    second.unmount()
  })

  it('a card’s refresh ignores the cache', async () => {
    const wrapper = mountPage()
    await flushPromises()
    const before = feedCalls.length

    await wrapper.findAll('[data-testid="nwf-card"]')[0].get('[data-testid="nwf-refresh"]').trigger('click')
    await flushPromises()
    expect(feedCalls.length).toBe(before + 1)
    wrapper.unmount()
  })
})

/* ── clicks ───────────────────────────────────────────────────────────────── */

describe('opening a post', () => {
  it('opens the shared lightbox when this build has one', async () => {
    const open = vi.fn()
    ;(window as unknown as { Lb: unknown }).Lb = { open, close: vi.fn() }
    const wrapper = mountPage()
    await flushPromises()

    await wrapper.findAll('[data-testid="nwf-thumb"]')[1].trigger('click')
    expect(open).toHaveBeenCalledTimes(1)
    const [index, files] = open.mock.calls[0] as [number, unknown[]]
    expect(index).toBe(1)
    expect(files).toHaveLength(10)
    wrapper.unmount()
    delete (window as unknown as { Lb?: unknown }).Lb
  })

  it('falls back to the post’s own page when there is no lightbox', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = mountPage()
    await flushPromises()

    await wrapper.findAll('[data-testid="nwf-thumb"]')[0].trigger('click')
    expect(open).toHaveBeenCalledWith('https://site.example.test/rule34/100', '_blank', 'noopener')
    wrapper.unmount()
  })
})
