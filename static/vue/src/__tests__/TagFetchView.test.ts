/**
 * TagFetchView — the portal: five intents, the collapse into a tab strip, and
 * the one place the numbers come from.
 *
 * What is worth pinning here:
 *   · the board offers FIVE entries, not the old two tool cards, and every one
 *     of them opens a mode without leaving the page;
 *   · the library readout renders the SERVER's `counts` — this suite answers with
 *     unusual numbers (7 / 3 / 4) precisely so a client-side recount cannot pass;
 *   · «← Все способы» and Esc both put the board back, and the URL keeps the lens
 *     as `?mode=`, which is the only route state this screen adds.
 *
 * happy-dom has no layout, so nothing here proves geometry or paint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'

import i18n from '../i18n'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'
import TagFetchView from '../content-mgmt/views/TagFetchView.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'
import { resetUntaggedForTests } from '../content-mgmt/composables/useUntagged'
import { resetTagfetchJobsForTests } from '../content-mgmt/composables/useTagfetchJobs'
import { resetIncludeComicsForTests } from '../content-mgmt/components/tagfetch/includeComics'
import { resetSfwForTests } from '../shared/sfw'

type Call = { url: string; init?: RequestInit }

let wrapper: VueWrapper | null = null
let router: Router | null = null
let calls: Call[] = []

const COUNTS = { all: 7, never_fetched: 3, no_match: 4 }

function jsonResponse(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function untaggedPayload(): Record<string, unknown> {
  return {
    items: [],
    page: 1,
    per_page: 24,
    pages: 1,
    total: COUNTS.all,
    state: 'all',
    folder: '',
    counts: COUNTS,
    folders: [
      { folder: 'Downloads', count: 5, never_fetched: 3, no_match: 2 },
      { folder: 'Gallery', count: 2, never_fetched: 0, no_match: 2 },
    ],
  }
}

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).startsWith('/api/settings')) return jsonResponse({ media_dir: '/media' })
      if (String(url).startsWith('/api/tagfetch/untagged')) return jsonResponse(untaggedPayload())
      if (String(url).startsWith('/api/tagfetch/retry/status')) return jsonResponse({ active: null, jobs: [] })
      if (String(url).startsWith('/api/gallery')) return jsonResponse({ items: [], total: 2832 })
      return jsonResponse({})
    }),
  )
}

async function mountPortal(query = ''): Promise<VueWrapper> {
  router = createContentMgmtRouter(createMemoryHistory())
  await router.push(`/tagfetch${query}`)
  await router.isReady()
  const w = mount(TagFetchView, { global: { plugins: [i18n, router] } })
  wrapper = w
  await flushPromises()
  await flushPromises()
  return w
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  calls = []
  resetSfwForTests()
  resetIncludeComicsForTests()
  resetUntaggedForTests()
  resetTagfetchJobsForTests()
  stubFetch()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  router = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TagFetchView — the board', () => {
  it('offers five intents, numbered 01–05', async () => {
    const w = await mountPortal()

    const cards = w.findAll('.tl-card')
    expect(cards).toHaveLength(5)
    const text = w.text()
    for (const num of ['01', '02', '03', '04', '05']) expect(text).toContain(num)
    for (const key of ['search', 'iqdb', 'auto', 'bulk', 'queue'] as const) {
      expect(text).toContain(en.cm.tagfetch.portal.intents[key].title)
    }
  })

  it('prints the server counts, never a client recount', async () => {
    const w = await mountPortal()

    const strip = w.find('.tfl-lib')
    expect(strip.exists()).toBe(true)
    expect(strip.text()).toContain(String(COUNTS.never_fetched))
    expect(strip.text()).toContain(String(COUNTS.no_match))
    // The library total comes from /api/gallery's own `total`.
    expect(strip.text()).toContain('2832')
  })

  it('shows five states in the legend and marks the two the queue can produce', async () => {
    const w = await mountPortal()

    const items = w.findAll('.tfl-legend-item')
    expect(items).toHaveLength(5)
    expect(w.findAll('.tfl-legend-item--planned')).toHaveLength(3)
  })
})

describe('TagFetchView — copy', () => {
  it('renders the Russian board from the ru dictionary', async () => {
    i18n.global.locale.value = 'ru'
    const w = await mountPortal()

    expect(w.text()).toContain(ru.cm.tagfetch.portal.intents.search.title)
    expect(w.text()).toContain(ru.cm.tagfetch.portal.states.proposed)
    i18n.global.locale.value = 'en'
  })

  it('ignores a mode it does not know and shows the board', async () => {
    const w = await mountPortal('?mode=nonsense')

    expect(w.findAll('.tl-card')).toHaveLength(5)
  })
})

describe('TagFetchView — a mode is a lens', () => {
  it('collapses the board into the tab strip and syncs ?mode=', async () => {
    const w = await mountPortal()

    await w.find('.tl-card--01').trigger('click')
    await flushPromises()

    expect(w.findAll('.tl-card')).toHaveLength(0)
    expect(w.find('.tmb').exists()).toBe(true)
    expect(w.findAll('.tmb-tab')).toHaveLength(4)
    expect(w.find('.tsm').exists()).toBe(true)
    expect(router!.currentRoute.value.query.mode).toBe('search')
  })

  it('opens the deep link from the query', async () => {
    const w = await mountPortal('?mode=bulk')

    expect(w.find('.tmb').exists()).toBe(true)
    expect(w.find('.tbk').exists()).toBe(true)
    expect(w.findAll('.tl-card')).toHaveLength(0)
  })

  it('«All ways» returns to the board and drops the query', async () => {
    const w = await mountPortal('?mode=iqdb')

    await w.find('.tmb-back').trigger('click')
    await flushPromises()

    expect(w.findAll('.tl-card')).toHaveLength(5)
    expect(router!.currentRoute.value.query.mode).toBeUndefined()
  })

  it('Esc returns to the board', async () => {
    const w = await mountPortal('?mode=auto')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()

    expect(w.findAll('.tl-card')).toHaveLength(5)
  })
})

describe('TagFetchView — the dock is always mounted', () => {
  it('renders a dock on the landing too, with nothing running', async () => {
    const w = await mountPortal()

    expect(w.find('.tfd').exists()).toBe(true)
    expect(w.find('.tfd-empty').text()).toContain(en.cm.tagfetch.portal.dock.empty)
    // The queue listing is read once, through the shared singleton.
    expect(calls.filter((c) => c.url.startsWith('/api/tagfetch/untagged'))).toHaveLength(1)
  })
})
