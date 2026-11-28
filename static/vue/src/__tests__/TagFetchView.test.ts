/**
 * TagFetchView — four tools on one page.
 *
 * What is worth pinning here:
 *   · the page opens on «Прогнать по папкам» (the mode that needs nothing chosen
 *     first) and shows the tab strip, not a board of cards with prose on them;
 *   · every tab switches the lens in place and mirrors it in `?mode=`, which is
 *     the only route state this screen adds;
 *   · the numbers above the tabs are the SERVER's — this suite answers with
 *     unusual counts (7 / 3 / 4) precisely so a client-side recount cannot pass;
 *   · the strip prints the count as «without tags · of N in the library» and says
 *     so in one line while a library scan is rebuilding the database — the line
 *     explains the numbers and gates nothing;
 *   · no question-asking hero («Что сделать с файлами?», «Пять способов · одна
 *     библиотека») is back.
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

describe('TagFetchView — the tools', () => {
  it('offers the four modes as a tab strip, no numbered board', async () => {
    const w = await mountPortal()

    const tabs = w.findAll('.tmb-tab')
    expect(tabs).toHaveLength(4)
    for (const key of ['search', 'iqdb', 'auto', 'bulk'] as const) {
      expect(w.text()).toContain(en.cm.tagfetch.portal.tabs[key])
    }
    expect(w.findAll('.tl-card')).toHaveLength(0)
  })

  it('opens on «Прогнать по папкам», because it needs nothing chosen first', async () => {
    const w = await mountPortal()

    expect(w.find('.tbk').exists()).toBe(true)
    // The folder picker and its primary action are both on screen.
    expect(w.find('.afp').exists()).toBe(true)
    expect(w.find('.tbk-primary').exists()).toBe(true)
  })

  it('prints the server counts, never a client recount', async () => {
    const w = await mountPortal()

    const strip = w.find('.tfl')
    expect(strip.exists()).toBe(true)
    expect(strip.text()).toContain(String(COUNTS.all))
    expect(strip.text()).toContain(String(COUNTS.never_fetched))
    expect(strip.text()).toContain(String(COUNTS.no_match))
    // The library total comes from /api/gallery's own `total` — as the
    // DENOMINATOR of «без тегов», so a partial count cannot pass for the whole.
    expect(strip.text()).toContain('of 2832 in the library')
  })

  it('names the comics scope of the number and flips it on click', async () => {
    const w = await mountPortal()

    const scope = w.find('.tfl-scope')
    expect(scope.exists()).toBe(true)
    expect(scope.text()).toBe(en.cm.tagfetch.portal.comicsOut)
    expect(scope.attributes('aria-pressed')).toBe('false')
    // The request states the scope the label names.
    const urls = calls.filter((c) => c.url.startsWith('/api/tagfetch/untagged')).map((c) => c.url)
    expect(urls.at(-1)).toContain('include_comics=false')

    await scope.trigger('click')
    await flushPromises()

    expect(w.find('.tfl-scope').text()).toBe(en.cm.tagfetch.portal.comicsIn)
    expect(w.find('.tfl-scope').attributes('aria-pressed')).toBe('true')
    const after = calls.filter((c) => c.url.startsWith('/api/tagfetch/untagged')).map((c) => c.url)
    expect(after.at(-1)).toContain('include_comics=true')
  })

  it('says a library scan is running, and still leaves «Прогнать» usable', async () => {
    // The 2026-11-28 report: a full library scan was on folder 4 of 1328 while
    // the strip showed a four-folder snapshot as if it were the library.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        calls.push({ url: u, init })
        if (u.startsWith('/api/admin/scan-progress')) {
          return jsonResponse({
            status: 'full_scan',
            type: 'full',
            total_folders: 1328,
            folders_done: 4,
            current_folder: 'Downloads/Rule34',
            error: '',
          })
        }
        if (u.startsWith('/api/settings')) return jsonResponse({ media_dir: '/media' })
        if (u.startsWith('/api/tagfetch/untagged')) return jsonResponse(untaggedPayload())
        if (u.startsWith('/api/tagfetch/retry/status')) return jsonResponse({ active: null, jobs: [] })
        if (u.startsWith('/api/gallery')) return jsonResponse({ items: [], total: 2832 })
        return jsonResponse({})
      }),
    )

    const w = await mountPortal()

    const line = w.find('.tfl-scan')
    expect(line.exists()).toBe(true)
    expect(line.text()).toMatch(/4\s*\/\s*1328/)
    expect(line.text()).toContain('folders')

    // The note explains the numbers; it does not gate the work.
    const run = w.find('.tbk-primary')
    expect(run.exists()).toBe(true)
    expect(run.attributes('disabled')).toBeUndefined()
  })

  it('switches the lens in place and mirrors it in ?mode=', async () => {
    const w = await mountPortal()

    await w.findAll('.tmb-tab')[1]!.trigger('click')
    await flushPromises()

    expect(w.find('.tbk').exists()).toBe(false)
    expect(w.find('.tu').exists()).toBe(true)
    expect(router!.currentRoute.value.query.mode).toBe('auto')
  })

  it('opens the deep link from the query', async () => {
    const w = await mountPortal('?mode=auto')

    expect(w.find('.tu').exists()).toBe(true)
    expect(w.find('.tbk').exists()).toBe(false)
  })

  it('falls back to the folder mode for a mode it does not know', async () => {
    const w = await mountPortal('?mode=nonsense')

    expect(w.find('.tbk').exists()).toBe(true)
  })
})

describe('TagFetchView — copy', () => {
  it('asks no question and sells no feature', async () => {
    i18n.global.locale.value = 'ru'
    const w = await mountPortal()

    const text = w.text()
    expect(text).not.toContain('Что сделать с')
    expect(text).not.toContain('Пять способов')
    expect(text).toContain(ru.cm.tagfetch.portal.tabs.bulk)
    i18n.global.locale.value = 'en'
  })
})

describe('TagFetchView — the dock is always mounted', () => {
  it('renders a dock on the page, with nothing running', async () => {
    const w = await mountPortal()

    expect(w.find('.tfd').exists()).toBe(true)
    expect(w.find('.tfd-empty').text()).toContain(en.cm.tagfetch.portal.dock.empty)
    // The queue listing is read once, through the shared singleton.
    expect(calls.filter((c) => c.url.startsWith('/api/tagfetch/untagged'))).toHaveLength(1)
  })

  it('reopens the dock from the header button', async () => {
    const w = await mountPortal()

    // Collapse it first: the dock starts open, so the button has nothing to do
    // until the reader closes it.
    await w.find('.tfd-toggle').trigger('click')
    await flushPromises()
    expect(w.find('.tfd').classes()).toContain('tfd--shut')

    await w.find('.tfp-queue').trigger('click')
    await flushPromises()
    expect(w.find('.tfd').classes()).not.toContain('tfd--shut')
  })
})
