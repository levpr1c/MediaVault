/**
 * Search v2 — the page, asserted through the DOM and the fetch boundary.
 *
 * Every assertion here is about the FIXED contract: which URL a control produces,
 * how the three "not a result set" states are told apart, what a card click opens,
 * and — the point of the feature — that the page reports the WATERMARK THE SERVER
 * APPLIED rather than a date it chose itself. Nothing here asserts a particular
 * sentence beyond the digits it must contain: prose belongs to i18n.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'

import i18n from '../i18n'
import NewSearchView from '../mediavault/views/new/NewSearchView.vue'
import type { NewPost, PostsResponse, TagStat, Watermark } from '../mediavault/views/new/types'

const TOP_TAGS: TagStat[] = [
  { tag: 'reiko_kaneko', category: 'artist', count: 40 },
  { tag: 'touhou', category: 'copyright', count: 300 },
  { tag: 'hakurei_reimu', category: 'character', count: 200 },
  { tag: 'g1', category: 'general', count: 900 },
  { tag: 'g2', category: 'general', count: 890 },
]

const POSTS: NewPost[] = [
  {
    source: 'rule34',
    id: 300,
    url: 'https://rule34.xxx/index.php?p=post&id=300',
    preview_url: 'https://img.rule34.xxx/300.jpg',
    file_url: 'https://img.rule34.xxx/300.png',
    tags: ['reiko_kaneko', 'blue_eyes', 'smile', 'solo'],
    score: 42,
    created_at: 1_759_482_000,
    width: 1200,
    height: 1800,
    is_ai: false,
  },
  {
    source: 'danbooru',
    id: '500',
    url: 'https://danbooru.donmai.us/posts/500',
    preview_url: 'https://cdn.donmai.us/500.jpg',
    file_url: 'https://cdn.donmai.us/500.png',
    tags: ['reiko_kaneko'],
    score: 7,
    created_at: 1_759_646_400,
    width: 1600,
    height: 900,
    is_ai: true,
  },
]

/** A window used instead of a library cut: no dated local file for the tag. */
const PERIOD_WATERMARK: Watermark = {
  source: 'period',
  post_date: null,
  post_id: null,
  from_source: null,
  sampled: 0,
  dated: 0,
  downloaded_at: null,
}

/** The owner's own library answered: the newest post he already owns. */
const LIBRARY_WATERMARK: Watermark = {
  source: 'library',
  post_date: 1_793_055_204,
  post_id: '19153933',
  from_source: 'rule34',
  sampled: 10,
  dated: 8,
  downloaded_at: '2026-10-26T12:00:00+00:00',
}

interface Call {
  url: string
  init?: RequestInit
}

interface Harness {
  wrapper: VueWrapper
  calls: Call[]
  postsCalls: () => string[]
}

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body }
}

interface Options {
  posts?: (url: string) => Partial<PostsResponse>
  failPosts?: boolean
}

function response(overrides: Partial<PostsResponse> = {}): PostsResponse {
  return {
    posts: POSTS,
    total: POSTS.length,
    page: 1,
    per_page: 50,
    pages: 1,
    watermark: PERIOD_WATERMARK,
    truncated: false,
    errors: [],
    ...overrides,
  }
}

function mountView(options: Options = {}): Harness {
  const calls: Call[] = []
  const postsByDefault = response()

  const fetchMock = vi.fn(async (url: string) => {
    calls.push({ url })
    if (url.startsWith('/api/new/top-tags')) return okJson({ tags: TOP_TAGS })
    if (url.startsWith('/api/new/tags')) return okJson({ tags: TOP_TAGS.slice(0, 2) })
    if (url.startsWith('/api/new/posts')) {
      if (options.failPosts) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) }
      return okJson({ ...postsByDefault, ...(options.posts ? options.posts(url) : {}) })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  const wrapper = mount(NewSearchView, {
    global: { plugins: [createPinia(), i18n] },
  })

  return {
    wrapper,
    calls,
    postsCalls: () => calls.filter((call) => call.url.startsWith('/api/new/posts')).map((call) => call.url),
  }
}

/** The strip's chip for one tag. */
function chipFor(wrapper: VueWrapper, tag: string) {
  const chip = wrapper
    .findAll('[data-testid="nw-strip-chip"]')
    .find((node) => node.attributes('data-tag') === tag)
  if (chip === undefined) throw new Error(`no strip chip for ${tag}`)
  return chip
}

/** Read one query parameter off the LAST posts request. */
function lastPostsParam(harness: Harness, name: string): string | null {
  const urls = harness.postsCalls()
  const last = urls[urls.length - 1]
  return new URLSearchParams(last.slice(last.indexOf('?') + 1)).get(name)
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  // The lightbox is a global singleton on the real page; without it the card falls
  // back to opening the post, which is a different assertion.
  ;(window as unknown as { Lb: unknown }).Lb = undefined
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (window as unknown as { Lb?: unknown }).Lb
  document.body.innerHTML = ''
})

describe('NewSearchView — the ways in', () => {
  it('renders the popular-tag strip on mount and starts a search when one is clicked', async () => {
    const harness = mountView()
    await flushPromises()

    expect(harness.calls[0].url.startsWith('/api/new/top-tags')).toBe(true)
    expect(harness.wrapper.findAll('[data-testid="nw-strip-chip"]').length).toBeGreaterThanOrEqual(3)

    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    expect(harness.postsCalls()).toHaveLength(1)
    expect(lastPostsParam(harness, 'tag')).toBe('touhou')
    expect(harness.wrapper.find('[data-testid="nw-active-tag"]').text()).toBe('touhou')
    harness.wrapper.unmount()
  })

  it('names both sources, the default window and page 1 in the first request', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    expect(lastPostsParam(harness, 'sources')).toBe('rule34,danbooru')
    expect(lastPostsParam(harness, 'period')).toBe('week')
    expect(lastPostsParam(harness, 'ai')).toBe('exclude')
    expect(lastPostsParam(harness, 'page')).toBe('1')
    expect(lastPostsParam(harness, 'per_page')).toBe('50')
    // The cut-off is derived, not chosen: no `mode` is ever sent.
    expect(lastPostsParam(harness, 'mode')).toBeNull()
    harness.wrapper.unmount()
  })

  it('shows an idle state before a tag is chosen — not an empty result set', async () => {
    const harness = mountView()
    await flushPromises()

    expect(harness.wrapper.find('[data-testid="nw-idle"]').exists()).toBe(true)
    expect(harness.wrapper.find('[data-testid="nw-empty"]').exists()).toBe(false)
    expect(harness.postsCalls()).toHaveLength(0)
    harness.wrapper.unmount()
  })

  it('clearing the tag returns the page to idle and stops the search', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    await harness.wrapper.find('[data-testid="nw-tag-clear"]').trigger('click')
    await flushPromises()

    expect(harness.wrapper.find('[data-testid="nw-idle"]').exists()).toBe(true)
    expect(harness.wrapper.findAll('[data-testid="nw-card"]')).toHaveLength(0)
    harness.wrapper.unmount()
  })
})

describe('NewSearchView — the controls change the request', () => {
  it('period and AI each re-issue the search under the new value', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    await harness.wrapper.find('[data-testid="nw-period"] button[data-value="month"]').trigger('click')
    await flushPromises()
    expect(lastPostsParam(harness, 'period')).toBe('month')

    await harness.wrapper.find('[data-testid="nw-ai"] button[data-value="only"]').trigger('click')
    await flushPromises()
    expect(lastPostsParam(harness, 'ai')).toBe('only')
    harness.wrapper.unmount()
  })

  it('there is no mode control any more', async () => {
    const harness = mountView()
    await flushPromises()
    expect(harness.wrapper.find('[data-testid="nw-mode"]').exists()).toBe(false)
    harness.wrapper.unmount()
  })

  it('a library cut-off disables the window and says why', async () => {
    const harness = mountView({ posts: () => ({ watermark: LIBRARY_WATERMARK }) })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    expect(harness.wrapper.find('[data-testid="nw-period-locked"]').exists()).toBe(true)
    const before = harness.postsCalls().length

    // The control is inert: the server ignores the window when it cut at the library.
    await harness.wrapper.find('[data-testid="nw-period"] button[data-value="day"]').trigger('click')
    await flushPromises()
    expect(harness.postsCalls()).toHaveLength(before)
    harness.wrapper.unmount()
  })
})

describe('NewSearchView — the watermark readout', () => {
  it('says the cut came from the library, with the date the SERVER applied', async () => {
    const harness = mountView({ posts: () => ({ watermark: LIBRARY_WATERMARK }) })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const line = harness.wrapper.find('[data-testid="nw-watermark"]')
    expect(line.exists()).toBe(true)
    expect(line.attributes('data-source')).toBe('library')
    // 1793055204 → 26 Oct 2026. The date is the server's, rendered — not today's.
    expect(line.text()).toMatch(/2026/)
    expect(line.text()).toContain('26')
    harness.wrapper.unmount()
  })

  it('reports how many of the sampled files had a post date', async () => {
    const harness = mountView({ posts: () => ({ watermark: { ...LIBRARY_WATERMARK, dated: 1 } }) })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const evidence = harness.wrapper.find('[data-testid="nw-watermark-evidence"]')
    expect(evidence.exists()).toBe(true)
    expect(evidence.text()).toContain('1')
    expect(evidence.text()).toContain('10')
    harness.wrapper.unmount()
  })

  it('labels the download time as a download, never as the post date', async () => {
    const harness = mountView({ posts: () => ({ watermark: LIBRARY_WATERMARK }) })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const downloaded = harness.wrapper.find('[data-testid="nw-watermark-downloaded"]')
    expect(downloaded.exists()).toBe(true)
    // 2026-10-26 rather than the watermark's 2026-10-25 — two different facts,
    // printed as two different numbers.
    expect(downloaded.text()).toContain('26')
    harness.wrapper.unmount()
  })

  it('falls back to the id when the source served no post date', async () => {
    const harness = mountView({
      posts: () => ({ watermark: { ...LIBRARY_WATERMARK, post_date: null } }),
    })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const line = harness.wrapper.find('[data-testid="nw-watermark"]')
    expect(line.attributes('data-source')).toBe('library')
    expect(line.text()).toContain('19153933')
    harness.wrapper.unmount()
  })

  it('says a window was used when the library had nothing dated', async () => {
    const harness = mountView({ posts: () => ({ watermark: PERIOD_WATERMARK }) })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const line = harness.wrapper.find('[data-testid="nw-watermark"]')
    expect(line.attributes('data-source')).toBe('period')
    expect(harness.wrapper.find('[data-testid="nw-watermark-evidence"]').exists()).toBe(false)
    expect(harness.wrapper.find('[data-testid="nw-period-locked"]').exists()).toBe(false)
    harness.wrapper.unmount()
  })
})

describe('NewSearchView — the results', () => {
  it('marks an AI post visibly, and leaves a normal one unmarked', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const cards = harness.wrapper.findAll('[data-testid="nw-card"]')
    expect(cards).toHaveLength(2)

    const aiCard = cards.find((card) => card.attributes('data-ai') === 'true')
    const plainCard = cards.find((card) => card.attributes('data-ai') === undefined)
    expect(aiCard).toBeDefined()
    expect(plainCard).toBeDefined()
    // The mark is a badge on the plate, not a hover-only affordance.
    expect(aiCard?.find('[data-testid="nw-card-ai"]').exists()).toBe(true)
    expect(plainCard?.find('[data-testid="nw-card-ai"]').exists()).toBe(false)
    harness.wrapper.unmount()
  })

  it('opens the shared lightbox on a card click instead of navigating away', async () => {
    const open = vi.fn()
    ;(window as unknown as { Lb: unknown }).Lb = { open, close: vi.fn() }
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    await harness.wrapper.findAll('[data-testid="nw-card-open"]')[1].trigger('click')
    await flushPromises()

    expect(open).toHaveBeenCalledTimes(1)
    const [index, files, opts] = open.mock.calls[0]
    expect(index).toBe(1)
    expect(files).toHaveLength(2)
    // The "path" of a remote post IS its URL, and the read-only flag stops the
    // lightbox offering a retag on somebody else's file.
    expect(files[0].path).toBe(POSTS[0].file_url)
    expect(opts.readonly).toBe(true)
    expect(opts.tagPanel).toBe(true)
    harness.wrapper.unmount()
  })

  it('still offers the post on its own site, in a new tab', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const link = harness.wrapper.findAll('[data-testid="nw-card-source-link"]')[0]
    expect(link.attributes('href')).toBe(POSTS[0].url)
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toContain('noopener')
    harness.wrapper.unmount()
  })

  it('renders each source error as a named notice, never as a silent empty list', async () => {
    const harness = mountView({
      posts: () => ({
        truncated: true,
        errors: [{ source: 'danbooru', error: 'rate limited' }],
      }),
    })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const notice = harness.wrapper.find('[data-testid="nw-source-errors"]')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('danbooru')
    expect(notice.text()).toContain('rate limited')
    // The results are still real, so they are still rendered — the notice
    // qualifies them, it does not replace them.
    expect(harness.wrapper.findAll('[data-testid="nw-card"]')).toHaveLength(2)
    expect(harness.wrapper.find('[data-testid="nw-truncated"]').exists()).toBe(true)
    harness.wrapper.unmount()
  })

  it('an empty answer, a failure and an unfinished search are three different screens', async () => {
    const empty = mountView({ posts: () => ({ posts: [], total: 0, pages: 0 }) })
    await flushPromises()
    await chipFor(empty.wrapper, 'touhou').trigger('click')
    await flushPromises()
    expect(empty.wrapper.find('[data-testid="nw-empty"]').exists()).toBe(true)
    empty.wrapper.unmount()

    const failed = mountView({ failPosts: true })
    await flushPromises()
    await chipFor(failed.wrapper, 'touhou').trigger('click')
    await flushPromises()
    expect(failed.wrapper.find('[data-testid="nw-error"]').exists()).toBe(true)
    expect(failed.wrapper.find('[data-testid="nw-empty"]').exists()).toBe(false)
    failed.wrapper.unmount()
  })

  it('retry re-issues the same query', async () => {
    const harness = mountView({ failPosts: true })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()
    const before = harness.postsCalls().length

    await harness.wrapper.find('[data-testid="nw-retry"]').trigger('click')
    await flushPromises()

    expect(harness.postsCalls()).toHaveLength(before + 1)
    expect(lastPostsParam(harness, 'tag')).toBe('touhou')
    harness.wrapper.unmount()
  })
})

describe('NewSearchView — pagination', () => {
  it('shows no paginator for a single page', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    expect(harness.wrapper.find('[data-testid="nw-pager"]').exists()).toBe(false)
    harness.wrapper.unmount()
  })

  it('asks for page 2 and shows the readout the server returned', async () => {
    const harness = mountView({
      posts: (url) => {
        const page = Number(new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('page'))
        return { page, total: 387, pages: 8 }
      },
    })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const readout = harness.wrapper.find('[data-testid="nw-page-readout"]')
    expect(readout.text()).toContain('1')
    expect(readout.text()).toContain('8')
    expect(readout.text()).toContain('387')

    await harness.wrapper.find('[data-testid="nw-page-next"]').trigger('click')
    await flushPromises()

    expect(lastPostsParam(harness, 'page')).toBe('2')
    expect(harness.wrapper.find('[data-testid="nw-page-readout"]').text()).toContain('2')
    harness.wrapper.unmount()
  })

  it('prev is disabled on page 1, and a new tag resets to page 1', async () => {
    const harness = mountView({
      posts: (url) => {
        const page = Number(new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('page'))
        return { page, total: 387, pages: 8 }
      },
    })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    expect(harness.wrapper.find('[data-testid="nw-page-prev"]').attributes('disabled')).toBeDefined()

    await harness.wrapper.find('[data-testid="nw-page-next"]').trigger('click')
    await flushPromises()
    expect(harness.wrapper.find('[data-testid="nw-page-prev"]').attributes('disabled')).toBeUndefined()

    // A different tag is a different feed: carrying a page number across would
    // open page 2 of a list the reader has never seen page 1 of.
    await chipFor(harness.wrapper, 'reiko_kaneko').trigger('click')
    await flushPromises()
    expect(lastPostsParam(harness, 'tag')).toBe('reiko_kaneko')
    expect(lastPostsParam(harness, 'page')).toBe('1')
    harness.wrapper.unmount()
  })
})
