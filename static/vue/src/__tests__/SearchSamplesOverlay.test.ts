/**
 * HentaiChan pill + the sample browser that replaced the admin modal's manual-URL
 * flow.
 *
 * ── WHY THESE TWO THINGS SHARE ONE SUITE ────────────────────────────────────
 * Both are about what the SEARCH surface can now reach: a ninth source pill that
 * already worked on the server (`content_search_search.py` maps both
 * `hentaichan` and the legacy `hentailive` onto a real client), and a panel that
 * shows the two preview piles the library already keeps. Neither touches the
 * admin bundle.
 *
 * ── WHAT IS PROVEN HERE, AND WHAT IS NOT ────────────────────────────────────
 * happy-dom has no layout engine, so "one row that scrolls sideways" is asserted
 * as the DECLARATION (`overflow-x: auto`, `flex-wrap` absent) and as the row's
 * single `role="list"` — never as geometry. The pixels were checked in Firefox at
 * 1440x900 against the live server; see the report.
 *
 * The hentaichan SEARCH cannot be proven end-to-end: the site is unreachable from
 * this machine (verified twice). What is proven is the REQUEST SHAPE the pill
 * produces and the LABEL the card renders from the answer, which is exactly the
 * frontend gap this change closes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { reactive } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import i18n from '../i18n'
import ContentSearch from '../mediavault/components/ContentSearch.vue'
import SearchSamplesOverlay from '../mediavault/views/search/SearchSamplesOverlay.vue'
import { resetSfwForTests, isSfwMasked, setSfwEnabled } from '../shared/sfw'
import { cssBlock, declaration } from './galleryCss'

/* ── fetch harness ─────────────────────────────────────────────────────────── */

interface MockResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

function json(data: unknown, status = 200): MockResponse {
  return { ok: status < 400, status, json: async () => data }
}

interface Call {
  url: string
  init?: RequestInit
}

function stubApi(handlers: Record<string, (call: Call) => MockResponse | Promise<MockResponse>>): Call[] {
  const calls: Call[] = []
  const fetchMock = vi.fn((url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    const call = { url: u, init }
    calls.push(call)
    for (const [prefix, handler] of Object.entries(handlers)) {
      if (u.startsWith(prefix)) return Promise.resolve(handler(call))
    }
    return Promise.resolve(json({}, 404))
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

/** The two endpoints, answered the way the live routes answer them. */
const SAMPLES_URL = '/api/samples?per_page=200'
const UNTAGGED_URL = '/api/tagfetch/untagged?state=no_match&per_page=200'

const SAMPLE_ITEMS = [
  {
    id: 's1',
    path: 'Downloads/Rule34/sample_' + 'a'.repeat(32) + '.jpg',
    name: 'sample_' + 'a'.repeat(32) + '.jpg',
    hash: 'a'.repeat(32),
    state: 'ready' as const,
    size: 4096,
    width: 40,
    height: 40,
    mtime: 1,
    tags: 'photo',
  },
  {
    id: 's2',
    path: 'Downloads/Rule34/sample_' + 'c'.repeat(32) + '.jpg',
    name: 'sample_' + 'c'.repeat(32) + '.jpg',
    hash: 'c'.repeat(32),
    state: 'unindexed' as const,
    size: 2048,
    width: 40,
    height: 40,
    mtime: 1,
    tags: '',
  },
]

const SAMPLES_PAYLOAD = {
  ok: true,
  samples: SAMPLE_ITEMS,
  total: SAMPLE_ITEMS.length,
  unindexed: 1,
  unresolvable: 0,
  missing: 0,
}

/** The endpoint's own cap: 27 on disk, 2 in this page. */
const SAMPLES_CAPPED_PAYLOAD = {
  ok: true,
  samples: SAMPLE_ITEMS,
  total: 27,
  unindexed: 12,
  unresolvable: 3,
  missing: 0,
}

const NO_MATCH_ITEMS = [
  {
    path: 'Downloads/gelbooru/scan-me.jpg',
    name: 'scan-me.jpg',
    type: 'image',
    width: 800,
    height: 1200,
    mtime: 1,
    tags: 'photo',
    state: 'no_match',
    folder: 'Downloads',
  },
  {
    path: 'Downloads/gelbooru/scan-me-too.png',
    name: 'scan-me-too.png',
    type: 'image',
    width: 900,
    height: 900,
    mtime: 1,
    tags: 'photo',
    state: 'no_match',
    folder: 'Downloads',
  },
]

const UNTAGGED_PAYLOAD = {
  items: NO_MATCH_ITEMS,
  page: 1,
  per_page: 200,
  pages: 1,
  total: 2,
  state: 'no_match',
  folder: '',
  counts: { all: 300, never_fetched: 298, no_match: 2 },
  folders: [{ folder: 'Downloads', count: 2, never_fetched: 0, no_match: 2 }],
}

/* ── mounting ─────────────────────────────────────────────────────────────── */

/** Teleport is stubbed so the panel is inside the wrapper — VTU cannot `find`
 *  into `document.body` otherwise, and the panel's whole contract is its DOM. */
function mountOverlay(): VueWrapper {
  return mount(SearchSamplesOverlay, { global: { stubs: { teleport: true } } })
}

function shell(role: string | null, permissions: string | null = null): void {
  const existing = document.getElementById('app')
  if (existing) existing.remove()
  if (role === null) return
  const el = document.createElement('div')
  el.id = 'app'
  if (role) el.dataset.role = role
  if (permissions) el.dataset.permissions = permissions
  document.body.appendChild(el)
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  resetSfwForTests()
  // The component lives inside a shell, and its admin gate now fails CLOSED
  // (`shared/perms.ts`: no `data-role` → nothing). Production always has these
  // attributes — they are rendered before the bundle — so the default mount has
  // them too, and only the tests that are ABOUT the gate take them away.
  shell('admin', JSON.stringify({ view: true, admin: true }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  resetSfwForTests()
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. hentaichan: the pill, the request shape and the label it produces
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('hentaichan — the source pill round-trips through the request', () => {
  const SEARCH_PAYLOAD = {
    results: {
      hentaichan: {
        results: [
          {
            id: 7712,
            title: 'Some Manga',
            url: 'https://hentaichan.live/manga/7712',
            thumbnail: 'https://hentaichan.live/i/thumb/7712.jpg',
            chapters_count: 4,
            tags: ['a'],
          },
        ],
        total: 1,
      },
    },
    cat_colors: {},
  }

  function mountSearch(): VueWrapper {
    return mount(ContentSearch, {
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
  }

  it('the pill exists and sits next to NHentai', async () => {
    stubApi({ '/api/settings': () => json({}), '/api/tags/autocomplete': () => json([]) })
    const wrapper = mountSearch()
    await flushPromises()

    const labels = wrapper.findAll('.cs-source-pill').map((p) => p.text())
    expect(labels).toContain('HentaiChan')
    expect(labels.indexOf('HentaiChan')).toBe(labels.indexOf('NHentai') + 1)

    wrapper.unmount()
  })

  it('sends sites=hentaichan (never the legacy hentailive token) and labels the card HentaiChan', async () => {
    const lbState = reactive({ data: [] as unknown[], currentIndex: 0, isOpen: false })
    ;(window as unknown as { __lbState?: unknown }).__lbState = lbState
    ;(window as unknown as { Lb?: unknown }).Lb = {
      open: vi.fn((_index: number, data: unknown[]) => {
        lbState.data = data
        lbState.isOpen = true
      }),
      close: vi.fn(),
    }

    const calls = stubApi({
      '/api/settings': () => json({}),
      '/api/tags/autocomplete': () => json([]),
      '/api/content-mgmt/search': () => json(SEARCH_PAYLOAD),
    })
    const wrapper = mountSearch()
    await flushPromises()

    // Typing alone does not search; the pill toggle re-runs the search with the
    // new source set, which is the gesture a reader actually makes.
    await wrapper.find('.cs-input').setValue('wings')
    const pill = wrapper.findAll('.cs-source-pill').find((p) => p.text() === 'HentaiChan')
    expect(pill).toBeTruthy()
    await pill!.trigger('click')
    await flushPromises()

    const searchCall = calls.find((c) => c.url.includes('/api/content-mgmt/search?'))
    expect(searchCall, 'no search request was made').toBeTruthy()
    const url = decodeURIComponent(searchCall!.url)
    expect(url).toContain('sites=')
    const sites = /sites=([^&]*)/.exec(url)?.[1]?.split(',') ?? []
    expect(sites).toContain('hentaichan')
    expect(sites).not.toContain('hentailive')

    // `_source` came from SITE_MAP, so the card renders a LABEL and never the
    // raw site key. The grid's shorthand is 'HC' (SOURCE_LABELS); the full
    // 'HentaiChan' is what the lightbox header and the download label print.
    const card = wrapper.find('.cs-card-name')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('HC')
    expect(card.text()).not.toContain('hentaichan')

    await wrapper.findAll('.cs-card')[0]!.trigger('click')
    await flushPromises()
    const opened = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open
    const items = opened.mock.calls[0]![1] as Array<{ _source: string; _sourceSite: string }>
    expect(items[0]!._source).toBe('hentaichan')
    expect(items[0]!._sourceSite).toBe('HentaiChan')

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 2–4. The overlay: samples first, no_match second, admin-only for samples
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('SearchSamplesOverlay — two piles, one panel', () => {
  it('opens on the sample previews and names what it is showing', async () => {
    const calls = stubApi({ [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD) })
    const wrapper = mountOverlay()
    await flushPromises()

    expect(wrapper.find('[data-testid="samples-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="samples-seg-samples"]').attributes('aria-pressed')).toBe('true')

    const strip = wrapper.findAll('[data-testid="samples-strip"] > li')
    expect(strip).toHaveLength(2)
    expect(strip[0]!.attributes('data-state')).toBe('ready')
    expect(strip[1]!.attributes('data-state')).toBe('unindexed')
    // real previews: the thumbnail endpoint, keyed by the file, exactly as the
    // admin modal and every grid in this SPA address them
    expect(strip[0]!.find('img').attributes('src')).toBe(
      `/api/thumbnail?path=${encodeURIComponent(SAMPLE_ITEMS[0]!.path)}`,
    )
    expect(strip[0]!.text()).toContain(SAMPLE_ITEMS[0]!.name)
    expect(strip[1]!.text()).toContain('not indexed')

    // the readout carries counts, so the pile on screen is never anonymous
    expect(wrapper.find('[data-testid="samples-meta"]').text()).toContain('2 previews')
    expect(wrapper.find('[data-testid="samples-meta"]').text()).toContain('1 not indexed')

    expect(calls.some((c) => c.url === SAMPLES_URL)).toBe(true)
    // the other pile is fetched only when its segment is picked
    expect(calls.some((c) => c.url === UNTAGGED_URL)).toBe(false)

    wrapper.unmount()
  })

  it('says so when the page is capped instead of pretending the pile is two files', async () => {
    stubApi({ [SAMPLES_URL]: () => json(SAMPLES_CAPPED_PAYLOAD) })
    const wrapper = mountOverlay()
    await flushPromises()

    const meta = wrapper.find('[data-testid="samples-meta"]').text()
    expect(meta).toContain('Showing 2 of 27')
    // the segment badge still reports the real pile, not the page
    expect(wrapper.find('[data-testid="samples-seg-samples"]').text()).toContain('27')

    wrapper.unmount()
  })

  it('the second segment activation shows the files that were scanned and found no tags', async () => {
    const calls = stubApi({
      [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD),
      [UNTAGGED_URL]: () => json(UNTAGGED_PAYLOAD),
    })
    const wrapper = mountOverlay()
    await flushPromises()

    await wrapper.find('[data-testid="samples-seg-no-match"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="samples-seg-no-match"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-testid="samples-seg-samples"]').attributes('aria-pressed')).toBe('false')
    expect(calls.some((c) => c.url === UNTAGGED_URL)).toBe(true)

    const strip = wrapper.findAll('[data-testid="samples-strip"] > li')
    expect(strip).toHaveLength(2)
    expect(strip.map((s) => s.attributes('data-path'))).toEqual(NO_MATCH_ITEMS.map((i) => i.path))
    expect(strip[0]!.text()).toContain('scan-me.jpg')
    expect(strip[0]!.text()).toContain('tags not found')
    // "which pile am I looking at, with counts" — count of the pile, and of the
    // whole untagged set behind it
    expect(wrapper.find('[data-testid="samples-meta"]').text()).toContain('2 files')
    expect(wrapper.find('[data-testid="samples-meta"]').text()).toContain('300')

    // going back does not refetch what is already cached
    const before = calls.length
    await wrapper.find('[data-testid="samples-seg-samples"]').trigger('click')
    await flushPromises()
    expect(calls.length).toBe(before)

    wrapper.unmount()
  })

  it('a non-admin never sees the samples pile and never calls its endpoint', async () => {
    shell('user', JSON.stringify({ view: true, search: true }))
    const calls = stubApi({
      [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD),
      [UNTAGGED_URL]: () => json(UNTAGGED_PAYLOAD),
    })
    const wrapper = mountOverlay()
    await flushPromises()

    // no segment control at all: there is nothing to switch between
    expect(wrapper.find('[data-testid="samples-seg-samples"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="samples-seg-no-match"]').exists()).toBe(false)
    // and the admin-only endpoint was never asked, so no 403 to eat
    expect(calls.some((c) => c.url.startsWith('/api/samples'))).toBe(false)
    // the pile everybody may read is what opened
    expect(calls.some((c) => c.url === UNTAGGED_URL)).toBe(true)
    expect(wrapper.findAll('[data-testid="samples-strip"] > li')).toHaveLength(2)

    wrapper.unmount()
  })

  it('an unknown shell (no #app/data-role) shows NOT the admin pile', async () => {
    shell(null)
    const calls = stubApi({
      [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD),
      [UNTAGGED_URL]: () => json(UNTAGGED_PAYLOAD),
    })
    const wrapper = mountOverlay()
    await flushPromises()

    // fail-closed: "we have not been told who you are" is not permission
    expect(wrapper.find('[data-testid="samples-seg-samples"]').exists()).toBe(false)
    expect(calls.some((c) => c.url.startsWith('/api/samples'))).toBe(false)
    expect(calls.some((c) => c.url === UNTAGGED_URL)).toBe(true)

    wrapper.unmount()
  })

  it('an admin shell keeps the segment control', async () => {
    shell('admin', JSON.stringify({ view: true, admin: true }))
    const calls = stubApi({ [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD) })
    const wrapper = mountOverlay()
    await flushPromises()

    expect(wrapper.find('[data-testid="samples-seg-samples"]').exists()).toBe(true)
    expect(calls.some((c) => c.url === SAMPLES_URL)).toBe(true)

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 5. Empty states — an empty overlay is a defect, not a blank panel
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('SearchSamplesOverlay — the two "nothing" states are written', () => {
  it('says there are no sample previews', async () => {
    stubApi({
      [SAMPLES_URL]: () => json({ ok: true, samples: [], total: 0, unindexed: 0, unresolvable: 0 }),
    })
    const wrapper = mountOverlay()
    await flushPromises()

    const empty = wrapper.find('[data-testid="samples-empty"]')
    expect(empty.exists()).toBe(true)
    expect(empty.text()).toContain('No sample previews')
    expect(empty.text().length).toBeGreaterThan('No sample previews'.length) // a hint too

    wrapper.unmount()
  })

  it('says every file has tags when the no_match pile is empty', async () => {
    stubApi({
      [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD),
      [UNTAGGED_URL]: () =>
        json({
          items: [],
          counts: { all: 0, never_fetched: 0, no_match: 0 },
          total: 0,
          state: 'no_match',
        }),
    })
    const wrapper = mountOverlay()
    await flushPromises()
    await wrapper.find('[data-testid="samples-seg-no-match"]').trigger('click')
    await flushPromises()

    const empty = wrapper.find('[data-testid="samples-empty"]')
    expect(empty.exists()).toBe(true)
    expect(empty.text()).toContain('Every file has tags')

    wrapper.unmount()
  })

  it('a 403 from the samples endpoint is a sentence, not a status code', async () => {
    stubApi({ [SAMPLES_URL]: () => json({ error: 'auth_required' }, 403) })
    const wrapper = mountOverlay()
    await flushPromises()

    const error = wrapper.find('[data-testid="samples-error"]')
    expect(error.exists()).toBe(true)
    expect(error.text()).toContain('Sample previews are for administrators')
    expect(error.text()).not.toContain('403')
    // nothing to retry: the answer will not change until the role does
    expect(error.find('.ss-retry').exists()).toBe(false)

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 6. SFW — the shared mask, not a second one
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('SearchSamplesOverlay — SFW', () => {
  it('masks every preview and lifts one per activation', async () => {
    stubApi({ [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD) })
    setSfwEnabled(true)
    const wrapper = mountOverlay()
    await flushPromises()

    const cards = () => wrapper.findAll('[data-testid="samples-strip"] > li')
    expect(cards()).toHaveLength(2)
    expect(cards()[0]!.attributes('data-sfw-mask')).toBe('true')
    // the plate is the shared component, inside a real button — one activation path
    expect(cards()[0]!.find('[data-testid="samples-reveal"]').exists()).toBe(true)
    expect(cards()[0]!.find('[data-testid="sfw-plate"]').exists()).toBe(true)

    await cards()[0]!.find('[data-testid="samples-reveal"]').trigger('click')
    await flushPromises()

    expect(isSfwMasked(SAMPLE_ITEMS[0]!.path, 'tile')).toBe(false)
    expect(cards()[0]!.attributes('data-sfw-mask')).toBe('false')
    expect(cards()[0]!.find('[data-testid="samples-reveal"]').exists()).toBe(false)
    // the second card is untouched: a reveal is per file, never per pile
    expect(cards()[1]!.attributes('data-sfw-mask')).toBe('true')
    // and the reveal belongs to the FILE, so the same path is uncovered on the
    // viewer surface too (one state, owner 2026-11-29)
    expect(isSfwMasked(SAMPLE_ITEMS[0]!.path, 'lightbox')).toBe(false)

    wrapper.unmount()
  })

  it('leaves the strip alone while the mode is off', async () => {
    stubApi({ [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD) })
    const wrapper = mountOverlay()
    await flushPromises()

    const first = wrapper.findAll('[data-testid="samples-strip"] > li')[0]!
    expect(first.attributes('data-sfw-mask')).toBe('false')
    expect(first.find('[data-testid="samples-reveal"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('declares its own leg of the mask, root-named and gated', () => {
    const source = readFileSync(
      join(process.cwd(), 'src', 'mediavault', 'views', 'search', 'SearchSamplesOverlay.vue'),
      'utf8',
    )

    // The blur is this surface's own rule and names its root, so it cannot
    // re-check (and out-specify) the depths other surfaces tuned for themselves.
    expect(source).toContain("html[data-sfw='true'] .ss-strip .ss-item[data-sfw-mask='true'] .ss-thumb img")
    expect(source).toContain('blur(22px) saturate(0.75)')

    // The row is a row: it scrolls sideways and never wraps into a grid.
    const strip = /\.ss-strip\s*\{([^}]*)\}/.exec(source)?.[1] ?? ''
    expect(strip).toContain('overflow-x: auto')
    expect(strip).not.toContain('flex-wrap')

    // Natural aspect on both piles: no square-only fit/letterbox mode.
    expect(source).not.toContain('ss-thumb--fit')
    expect(source).not.toContain('object-fit: contain')
    const thumb = cssBlock(source, '.ss-thumb')
    expect(declaration(thumb, 'height')).toBe('176px')
    expect(declaration(thumb, 'width')).toContain('var(--ss-thumb-width, auto)')
    const name = cssBlock(source, '.ss-name')
    // names wrap up to 4 lines instead of clipping on one line
    expect(declaration(name, 'white-space')).not.toBe('nowrap')
    expect(name).toContain('overflow-wrap: anywhere')
    expect(name).toContain('-webkit-line-clamp: 6')
    const caption = cssBlock(source, '.ss-caption')
    expect(declaration(caption, 'max-width')).toBe('160px')

    // Every transition this file adds sits inside the one reduced-motion gate.
    const gate = source.slice(source.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(gate).toContain('.ss-thumb img')
    expect(gate).toContain('.ss-seg')
    expect(gate).toContain('animation: none')

    // No width sniffing in JS — the ban is repo-wide.
    expect(source).not.toContain('innerWidth')
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 7. Inline disclosure — Samples is in flow inside Search, not a modal overlay
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('Samples — inline disclosure inside Search', () => {
  const SEARCH_PAYLOAD = {
    results: {
      rule34: {
        results: [{ id: 9001, preview_url: 'https://example.com/p.jpg', file_count: 1, tags: ['a'] }],
        total: 1,
      },
    },
    cat_colors: {},
  }

  async function mountSearchWithSamples(): Promise<VueWrapper> {
    stubApi({
      '/api/settings': () => json({}),
      '/api/tags/autocomplete': () => json([]),
      '/api/content-mgmt/search': () => json(SEARCH_PAYLOAD),
      [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD),
      [UNTAGGED_URL]: () => json(UNTAGGED_PAYLOAD),
    })
    const wrapper = mount(ContentSearch, {
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.find('.cs-input').setValue('cats')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()
    return wrapper
  }

  it('opens inside .cs-container as a region, never a teleported modal or scrim', async () => {
    const wrapper = await mountSearchWithSamples()
    const trigger = wrapper.find('[data-testid="samples-open"]')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(trigger.attributes('aria-controls')).toBe('cs-samples-panel')
    expect(trigger.attributes('aria-haspopup')).toBeUndefined()

    await trigger.trigger('click')
    await flushPromises()

    const panel = wrapper.find('[data-testid="samples-panel"]')
    expect(panel.exists()).toBe(true)
    expect(panel.attributes('role')).toBe('region')
    expect(panel.attributes('aria-modal')).toBeUndefined()
    expect(panel.attributes('id')).toBe('cs-samples-panel')
    expect(trigger.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('.ss-overlay').exists()).toBe(false)
    expect(document.body.querySelector(':scope > [data-testid="samples-panel"]')).toBeNull()

    // In-flow: the panel is a child of the search container and sits ABOVE the
    // results, pushing them down rather than covering them.
    const container = wrapper.find('.cs-container').element
    const results = wrapper.find('.cs-results').element
    expect(container.contains(panel.element)).toBe(true)
    expect(panel.element.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(wrapper.find('.cs-results .cs-card').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="samples-strip"] > li')).toHaveLength(2)

    wrapper.unmount()
  })

  it('closes by Escape and by the panel close button, restoring aria-expanded', async () => {
    const wrapper = await mountSearchWithSamples()
    const trigger = wrapper.find('[data-testid="samples-open"]')

    await trigger.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="samples-panel"]').exists()).toBe(true)

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('[data-testid="samples-panel"]').exists()).toBe(false)
    expect(trigger.attributes('aria-expanded')).toBe('false')

    await trigger.trigger('click')
    await flushPromises()
    await wrapper.find('[data-testid="samples-close"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="samples-panel"]').exists()).toBe(false)
    expect(trigger.attributes('aria-expanded')).toBe('false')

    wrapper.unmount()
  })

  it('Escape in the search field does not collapse the inline panel', async () => {
    const wrapper = await mountSearchWithSamples()
    await wrapper.find('[data-testid="samples-open"]').trigger('click')
    await flushPromises()

    await wrapper.find('.cs-input').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('[data-testid="samples-panel"]').exists()).toBe(true)

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 8. Wheel over the sample strip scrolls it horizontally; second pile label
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('SearchSamplesOverlay — horizontal wheel + Simple pile naming', () => {
  async function mountWithStrip(): Promise<VueWrapper> {
    stubApi({
      [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD),
      [UNTAGGED_URL]: () => json(UNTAGGED_PAYLOAD),
    })
    const wrapper = mountOverlay()
    await flushPromises()
    return wrapper
  }

  function stubStripScroll(strip: HTMLElement, opts: { scrollWidth: number; clientWidth: number }): void {
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: opts.scrollWidth })
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: opts.clientWidth })
    strip.scrollLeft = 0
  }

  it('converts a vertical wheel into scrollLeft and prevents default only when it moves', async () => {
    const wrapper = await mountWithStrip()
    const strip = wrapper.find('[data-testid="samples-strip"]').element as HTMLElement
    stubStripScroll(strip, { scrollWidth: 1000, clientWidth: 300 })

    const down = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })
    strip.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    expect(strip.scrollLeft).toBe(120)

    // horizontal trackpad delta is honoured too
    const sideways = new WheelEvent('wheel', { deltaX: 80, bubbles: true, cancelable: true })
    strip.dispatchEvent(sideways)
    expect(sideways.defaultPrevented).toBe(true)
    expect(strip.scrollLeft).toBe(200)

    // at the right edge a further downward wheel lets the page scroll instead
    strip.scrollLeft = 700
    const atEdge = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })
    strip.dispatchEvent(atEdge)
    expect(atEdge.defaultPrevented).toBe(false)
    expect(strip.scrollLeft).toBe(700)

    // scrolling back left still works
    const back = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    strip.dispatchEvent(back)
    expect(back.defaultPrevented).toBe(true)
    expect(strip.scrollLeft).toBe(600)

    wrapper.unmount()
  })

  it('does not hijack the wheel when the strip has nothing to scroll', async () => {
    const wrapper = await mountWithStrip()
    const strip = wrapper.find('[data-testid="samples-strip"]').element as HTMLElement
    stubStripScroll(strip, { scrollWidth: 300, clientWidth: 300 })

    const ev = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })
    strip.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(strip.scrollLeft).toBe(0)

    wrapper.unmount()
  })

  it('names the no-match pile "Simple" while keeping its test id and behaviour', async () => {
    const wrapper = await mountWithStrip()
    const segment = wrapper.find('[data-testid="samples-seg-no-match"]')
    expect(segment.exists()).toBe(true)
    expect(segment.text()).toContain('Simple')
    expect(segment.text()).not.toContain('No tags found')

    await segment.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="samples-strip"]').attributes('aria-label')).toBe('Simple')
    // The prose hint was removed at the owner's request; the state badge now
    // sits beside the filename inside the caption row.
    expect(wrapper.find('.ss-hint').exists()).toBe(false)
    const card = wrapper.findAll('[data-testid="samples-strip"] > li')[0]!
    expect(card.find('.ss-caption .ss-name').exists()).toBe(true)
    expect(card.find('.ss-caption .ss-state-chip').exists()).toBe(true)

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 9. Natural-aspect thumbnails on both piles
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('SearchSamplesOverlay — natural aspect strip cards', () => {
  it('derives thumbnail width from item width/height and carries img attributes', async () => {
    stubApi({
      [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD),
      [UNTAGGED_URL]: () => json(UNTAGGED_PAYLOAD),
    })
    const wrapper = mountOverlay()
    await flushPromises()

    // samples pile: 40×40 → square 176px, no letterbox class anymore
    const sampleItems = wrapper.findAll('[data-testid="samples-strip"] > li')
    expect(sampleItems).toHaveLength(2)
    expect(sampleItems[0]!.find('.ss-thumb--fit').exists()).toBe(false)
    expect(sampleItems[0]!.find('.ss-thumb').classes()).toContain('ss-thumb--sized')
    expect(sampleItems[0]!.find('img').attributes('width')).toBe('40')
    expect(sampleItems[0]!.find('img').attributes('height')).toBe('40')
    expect(sampleItems[0]!.attributes('style')).toContain('--ss-thumb-width: 176px')

    // Simple pile: 800×1200 → 120px wide (clamped min), 900×900 → 176px
    await wrapper.find('[data-testid="samples-seg-no-match"]').trigger('click')
    await flushPromises()
    const noMatchItems = wrapper.findAll('[data-testid="samples-strip"] > li')
    expect(noMatchItems).toHaveLength(2)
    expect(noMatchItems[0]!.find('img').attributes('width')).toBe('800')
    expect(noMatchItems[0]!.find('img').attributes('height')).toBe('1200')
    expect(noMatchItems[0]!.attributes('style')).toContain('--ss-thumb-width: 120px')
    expect(noMatchItems[1]!.attributes('style')).toContain('--ss-thumb-width: 176px')
    // both piles use the same aspect-preserving thumb class (no fit variant)
    expect(noMatchItems[0]!.find('.ss-thumb').classes()).toContain('ss-thumb--sized')
    expect(wrapper.find('.ss-thumb--fit').exists()).toBe(false)

    wrapper.unmount()
  })
})


describe('SearchSamplesOverlay — click opens the app Lightbox', () => {
  it('opens the clicked preview at its index with the pile as navigation data', async () => {
    stubApi({ [SAMPLES_URL]: () => json(SAMPLES_PAYLOAD) })
    const open = vi.fn()
    ;(window as unknown as { Lb?: unknown }).Lb = { open, close: vi.fn() }
    const wrapper = mountOverlay()
    await flushPromises()

    const thumbs = wrapper.findAll('[data-testid="samples-open-item"]')
    expect(thumbs).toHaveLength(2)
    await thumbs[1]!.trigger('click')

    expect(open).toHaveBeenCalledTimes(1)
    const [index, items, opts] = open.mock.calls[0]! as [number, Array<{ path: string; name: string }>, Record<string, unknown>]
    expect(index).toBe(1)
    expect(items.map((i) => i.path)).toEqual(SAMPLE_ITEMS.map((i) => i.path))
    expect(items[1]!.name).toBe(SAMPLE_ITEMS[1]!.name)
    expect(opts).toMatchObject({ prefix: 'ss', tagPanel: false, arrowNav: true })

    wrapper.unmount()
    delete (window as unknown as { Lb?: unknown }).Lb
  })
})
