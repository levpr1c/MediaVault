/**
 * «Без тегов» — the untagged section's wiring, pinned against the two endpoints.
 *
 * The backend contract these tests assume (routes/tagfetch.py):
 *   GET  /api/tagfetch/untagged   → { items, total, counts{all,never_fetched,no_match},
 *                                     folders[], page, pages, ... }
 *   POST /api/tagfetch/retry      → { ok, task_id, total }
 *   GET  /api/tagfetch/retry/status → { active: job|null, jobs: [] }
 *
 * What is worth pinning here:
 *   · the two headline numbers come from `counts`, never from `items.length` — the
 *     list is paginated, so a page can never be the set;
 *   · every retry body is either `paths` OR `state`+`folder`, never both — the
 *     backend treats `paths` as the authority, and a retry-all that ignored the
 *     folder filter would quietly enqueue the whole corpus. `include_comics` is
 *     `false` on BOTH shapes, because the list can never show a comic page;
 *   · a finished job re-reads the list, which is what makes a matched row leave
 *     the section;
 *   · masked rows carry `data-sfw-mask` + the shared veil, like every other
 *     content-mgmt surface.
 *
 * happy-dom has no layout, so nothing here proves geometry or paint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import i18n from '../i18n'
import en from '../i18n/locales/en.json'
import UntaggedSection from '../content-mgmt/components/tagfetch/UntaggedSection.vue'
import { resetUntaggedForTests } from '../content-mgmt/composables/useUntagged'
import { resetSfwForTests, setSfwEnabled } from '../shared/sfw'

const NEVER_PATH = 'Downloads/never.png'
const MISS_PATH = 'Downloads/miss.png'

function listing(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    items: [
      {
        path: NEVER_PATH,
        name: 'never.png',
        type: 'image',
        width: 100,
        height: 140,
        mtime: 1_700_000_000,
        tags: 'photo',
        state: 'never_fetched',
        found_at: null,
        folder: 'Downloads',
      },
      {
        path: MISS_PATH,
        name: 'miss.png',
        type: 'image',
        width: 0,
        height: 0,
        mtime: 1_700_000_100,
        tags: '',
        state: 'no_match',
        found_at: 1_690_000_000,
        folder: 'Downloads',
      },
    ],
    page: 1,
    per_page: 24,
    pages: 1,
    total: 2,
    state: 'all',
    folder: '',
    counts: { all: 5, never_fetched: 4, no_match: 1 },
    folders: [
      { folder: 'Downloads', count: 4, never_fetched: 3, no_match: 1 },
      { folder: 'Gallery', count: 1, never_fetched: 1, no_match: 0 },
    ],
    ...overrides,
  }
}

type Call = { url: string; init?: RequestInit }

function param(url: string, name: string): string {
  return new URL(url, 'http://localhost').searchParams.get(name) ?? ''
}

function installFetch(routes: {
  list?: () => Record<string, unknown>
  retry?: () => Record<string, unknown>
  status?: () => Record<string, unknown>
} = {}): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    let body: Record<string, unknown> = {}
    if (url.startsWith('/api/tagfetch/untagged')) {
      body = routes.list ? routes.list() : listing()
    } else if (url === '/api/tagfetch/retry') {
      body = routes.retry ? routes.retry() : { ok: true, task_id: 'job-1', total: 2 }
    } else if (url === '/api/tagfetch/retry/status') {
      body = routes.status ? routes.status() : { active: null, jobs: [] }
    } else {
      throw new Error(`unexpected fetch ${url}`)
    }
    return { ok: true, status: 200, json: async () => body } as unknown as Response
  }))
  return calls
}

const DONE_JOB = {
  task_id: 'job-1',
  scope: 'paths',
  status: 'done',
  total: 2,
  done: 2,
  matched: 1,
  still_untagged: 1,
  withheld: 0,
  skipped: 0,
  missing: 0,
  errors: 0,
  current: '',
  error: '',
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  resetSfwForTests()
  // The queue is a module singleton since the portal gave it three readers; a
  // fresh mount must start from a fresh instance, not from the previous test's.
  resetUntaggedForTests()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mountSection(): Promise<VueWrapper> {
  const w = mount(UntaggedSection, { global: { plugins: [i18n] } })
  wrapper = w
  await flushPromises()
  return w
}

describe('UntaggedSection — the two states', () => {
  it('renders both counts from `counts`, not from the page length', async () => {
    installFetch()
    const w = await mountSection()

    expect(w.find('[data-testid="tu-state-never_fetched"]').text()).toContain('4')
    expect(w.find('[data-testid="tu-state-no_match"]').text()).toContain('1')
    // Two items on the page, five in the set.
    expect(w.findAll('.tu-row')).toHaveLength(2)
    expect(w.find('[data-testid="tu-retry-all"]').text()).toContain('Retry all 2')
  })

  it('never asks for comic pages, and offers no switch that could', async () => {
    const calls = installFetch()
    const w = await mountSection()

    // «тут не должны быть страницы комиксов»: the scope is a constant, not a
    // user choice, so the request states it and the screen has no control for it.
    expect(param(calls[0]!.url, 'include_comics')).toBe('false')
    expect(w.find('[data-testid="tu-include-comics"]').exists()).toBe(false)
  })

  it('filters by state on the server when a count tile is clicked', async () => {
    const calls = installFetch()
    const w = await mountSection()
    calls.length = 0

    await w.find('[data-testid="tu-state-no_match"]').trigger('click')
    await flushPromises()

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain('state=no_match')
    expect(calls[0].url).toContain('page=1')
  })

  it('shows the empty state instead of a dead list', async () => {
    installFetch({ list: () => listing({ items: [], total: 0, counts: { all: 0, never_fetched: 0, no_match: 0 } }) })
    const w = await mountSection()

    expect(w.find('[data-testid="tu-empty"]').text()).toBe(en.cm.tagfetch.untagged.empty)
    expect(w.findAll('.tu-row')).toHaveLength(0)
  })
})

describe('UntaggedSection — retry dispatch', () => {
  it('posts an explicit path for a per-row retry', async () => {
    const calls = installFetch()
    const w = await mountSection()
    calls.length = 0

    await w.findAll('.tu-retry-one')[0].trigger('click')
    await flushPromises()

    const post = calls.find((c) => c.url === '/api/tagfetch/retry')
    expect(post).toBeTruthy()
    expect(JSON.parse(String(post?.init?.body))).toEqual({ paths: [NEVER_PATH], include_comics: false })
  })

  it('posts state + folder for «перезапустить все N», never a path list', async () => {
    const calls = installFetch()
    const w = await mountSection()

    await w.find('.tu-folder-select').setValue('Downloads')
    await flushPromises()
    calls.length = 0

    await w.find('[data-testid="tu-retry-all"]').trigger('click')
    await flushPromises()

    const post = calls.find((c) => c.url === '/api/tagfetch/retry')
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      state: 'all',
      folder: 'Downloads',
      include_comics: false,
    })
  })

  it('re-reads the list once the job reports done, so matched rows can leave', async () => {
    const calls = installFetch({ status: () => ({ active: DONE_JOB, jobs: [DONE_JOB] }) })
    const w = await mountSection()
    calls.length = 0

    await w.find('[data-testid="tu-retry-all"]').trigger('click')
    await flushPromises()

    const urls = calls.map((c) => c.url)
    expect(urls.filter((u) => u === '/api/tagfetch/retry')).toHaveLength(1)
    expect(urls.filter((u) => u.startsWith('/api/tagfetch/retry/status'))).toHaveLength(1)
    // The refresh is the point: the job moved rows, the list has to see it.
    expect(urls.filter((u) => u.startsWith('/api/tagfetch/untagged'))).toHaveLength(1)
    expect(w.find('[data-testid="tu-job"]').exists()).toBe(false)
  })

  it('reports a refused dispatch instead of pretending it started', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('/api/tagfetch/untagged')) {
        return { ok: true, status: 200, json: async () => listing() } as unknown as Response
      }
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: 'already running' }),
      } as unknown as Response
    }))
    const w = await mountSection()

    await w.find('[data-testid="tu-retry-all"]').trigger('click')
    await flushPromises()

    expect(w.find('.tu-warning').text()).toContain('already running')
  })
})

describe('UntaggedSection — SFW mask', () => {
  it('masks the thumbnail through the shared veil, not a local recipe', async () => {
    setSfwEnabled(true)
    installFetch()
    const w = await mountSection()

    const rows = w.findAll('.tu-row')
    expect(rows[0].attributes('data-sfw-mask')).toBe('true')
    expect(rows[0].find('.sfw-veil').exists()).toBe(true)
    // The reveal control is still the row's own thumbnail button.
    expect(rows[0].find('button.tu-thumb').exists()).toBe(true)
  })

  it('draws no veil when SFW mode is off', async () => {
    setSfwEnabled(false)
    installFetch()
    const w = await mountSection()

    expect(w.findAll('.sfw-veil')).toHaveLength(0)
    expect(w.find('.tu-row').attributes('data-sfw-mask')).toBe('false')
  })
})
