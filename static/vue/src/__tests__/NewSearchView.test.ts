/**
 * Search v2 — the page, asserted through the DOM and the fetch boundary.
 *
 * The backend is being written in parallel, so every assertion here is about the
 * FIXED contract: which URL a control produces, what a `mark as seen` click posts,
 * and how the three "not a result set" states are told apart. Nothing here
 * asserts that a particular sentence is in the payload — prose belongs to i18n.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'

import i18n from '../i18n'
import NewSearchView from '../mediavault/views/new/NewSearchView.vue'
import type { NewPost, PostsResponse, TagStat } from '../mediavault/views/new/types'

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
    created_at: '2026-10-03T09:00:00Z',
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
    created_at: '2026-10-05T12:00:00Z',
    is_ai: true,
  },
]

interface Call {
  url: string
  init?: RequestInit
}

interface Harness {
  wrapper: VueWrapper
  calls: Call[]
  postsCalls: () => string[]
  advanceBodies: () => unknown[]
}

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body }
}

interface Options {
  posts?: (url: string) => PostsResponse
  failPosts?: boolean
  failAdvanceSources?: string[]
}

function mountView(options: Options = {}): Harness {
  const calls: Call[] = []
  const postsByDefault: PostsResponse = { posts: POSTS, since: null, truncated: false, errors: [] }

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url.startsWith('/api/new/top-tags')) return okJson({ tags: TOP_TAGS })
    if (url.startsWith('/api/new/tags')) return okJson({ tags: TOP_TAGS.slice(0, 2) })
    if (url.startsWith('/api/new/posts')) {
      if (options.failPosts) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) }
      return okJson(options.posts ? options.posts(url) : postsByDefault)
    }
    if (url.startsWith('/api/new/advance')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { source: string }
      if (options.failAdvanceSources?.includes(body.source)) {
        return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
      }
      return okJson({ ok: true })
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
    advanceBodies: () =>
      calls
        .filter((call) => call.url.startsWith('/api/new/advance'))
        .map((call) => JSON.parse(String(call.init?.body ?? '{}'))),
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
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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

  it('names both sources and every default control value in the first request', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    expect(lastPostsParam(harness, 'sources')).toBe('rule34,danbooru')
    expect(lastPostsParam(harness, 'period')).toBe('week')
    expect(lastPostsParam(harness, 'ai')).toBe('exclude')
    expect(lastPostsParam(harness, 'mode')).toBe('period')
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
  it('period, AI and mode each re-issue the search under the new value', async () => {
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

    await harness.wrapper.find('[data-testid="nw-mode"] button[data-value="since"]').trigger('click')
    await flushPromises()
    expect(lastPostsParam(harness, 'mode')).toBe('since')
    // The window is meaningless in `since` mode, so the control says so instead
    // of pretending to still apply.
    expect(harness.wrapper.find('[data-testid="nw-period-locked"]').exists()).toBe(true)
    harness.wrapper.unmount()
  })

  it('a locked period control emits nothing at all', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()
    const before = harness.postsCalls().length

    await harness.wrapper.find('[data-testid="nw-mode"] button[data-value="since"]').trigger('click')
    await flushPromises()
    const afterMode = harness.postsCalls().length

    await harness.wrapper.find('[data-testid="nw-period"] button[data-value="day"]').trigger('click')
    await flushPromises()

    expect(afterMode).toBe(before + 1)
    expect(harness.postsCalls()).toHaveLength(afterMode)
    harness.wrapper.unmount()
  })

  it('shows the watermark the server applied, in `since` mode only', async () => {
    const harness = mountView({
      posts: () => ({ posts: POSTS, since: '2026-10-01T10:00:00Z', truncated: false, errors: [] }),
    })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()
    expect(harness.wrapper.find('[data-testid="nw-watermark"]').exists()).toBe(false)

    await harness.wrapper.find('[data-testid="nw-mode"] button[data-value="since"]').trigger('click')
    await flushPromises()
    expect(harness.wrapper.find('[data-testid="nw-watermark"]').text()).not.toBe('')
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

  it('links the whole card to the source post, in a new tab', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    const link = harness.wrapper.findAll('[data-testid="nw-card"]')[0]
    expect(link.attributes('href')).toBe(POSTS[0].url)
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toContain('noopener')
    harness.wrapper.unmount()
  })

  it('renders each source error as a named notice, never as a silent empty list', async () => {
    const harness = mountView({
      posts: () => ({
        posts: POSTS,
        since: null,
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
    const empty = mountView({
      posts: () => ({ posts: [], since: null, truncated: false, errors: [] }),
    })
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

describe('NewSearchView — mark as seen', () => {
  it('is disabled until there is something to mark', async () => {
    const harness = mountView()
    await flushPromises()
    expect(harness.wrapper.find('[data-testid="nw-mark-seen"]').attributes('disabled')).toBeDefined()

    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()
    expect(harness.wrapper.find('[data-testid="nw-mark-seen"]').attributes('disabled')).toBeUndefined()
    harness.wrapper.unmount()
  })

  it('posts ONE body per source, with the newest shown id of that source', async () => {
    const harness = mountView()
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    await harness.wrapper.find('[data-testid="nw-mark-seen"]').trigger('click')
    await flushPromises()

    expect(harness.advanceBodies()).toEqual([
      { tag: 'touhou', source: 'rule34', last_id: 300 },
      { tag: 'touhou', source: 'danbooru', last_id: 500 },
    ])
    expect(harness.wrapper.find('[data-testid="nw-seen-done"]').exists()).toBe(true)
    // Once the watermark has moved, the button cannot re-post the same rows.
    expect(harness.wrapper.find('[data-testid="nw-mark-seen"]').attributes('disabled')).toBeDefined()
    harness.wrapper.unmount()
  })

  it('reports a partial failure as a failure, not as success', async () => {
    const harness = mountView({ failAdvanceSources: ['danbooru'] })
    await flushPromises()
    await chipFor(harness.wrapper, 'touhou').trigger('click')
    await flushPromises()

    await harness.wrapper.find('[data-testid="nw-mark-seen"]').trigger('click')
    await flushPromises()

    expect(harness.wrapper.find('[data-testid="nw-seen-failed"]').exists()).toBe(true)
    expect(harness.wrapper.find('[data-testid="nw-seen-done"]').exists()).toBe(false)
    harness.wrapper.unmount()
  })
})
