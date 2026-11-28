/**
 * The "«выбрал hentaichan» → ничего не происходит" contract.
 *
 * The endpoint already answers one bucket per selected site, and a site that
 * refuses to answer gets `{'results': [], 'total': 0, 'error': 'unreachable'}`
 * in ITS bucket. The SPA used to read only the top-level `error` (a whole-request
 * failure), so a dead source collapsed into an empty wall with no sentence
 * anywhere — the owner's report was literally that the search does nothing.
 *
 * Three behaviours are pinned here:
 *   1. a per-source `error` renders a line NAMING that source, also when other
 *      sources returned results (the case that used to be silent because the
 *      plain empty state never fires);
 *   2. when every selected source failed, the empty state stops claiming
 *      "No results found" — that sentence describes a query nobody answered;
 *   3. a new search clears the previous run's failure lines.
 *
 * Plus one piece of waiting chrome: the response arrives only after the last
 * source settles, so the sites being waited on are named while `loading` is up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ContentSearch from '../mediavault/components/ContentSearch.vue'
import i18n from '../i18n'

type Json = Record<string, unknown>

/** MasonryWall stub: renders its slot inline, no layout engine needed. */
const masonryStub = {
  name: 'MasonryWall',
  props: ['items'],
  template: `
    <div class="masonry-stub">
      <div v-for="(item, i) in items" :key="i">
        <slot :item="item" :column="0" :column-count="1" :row="i" :index="i" />
      </div>
    </div>
  `,
}

const t = (key: string, named?: Record<string, unknown>): string =>
  named === undefined ? i18n.global.t(key) : i18n.global.t(key, named)

function card(id: number): Json {
  return { id, preview_url: `https://example.com/${id}.jpg`, file_count: 1 }
}

/** hentaichan refuses to answer, exactly as the live server reported it. */
const HENTAICHAN_DOWN: Json = {
  results: {
    hentaichan: { results: [], total: 0, error: 'unreachable' },
  },
  total: 0,
  cat_colors: {},
}

/** Rule34 answered; hentaichan did not. The silent case. */
const R34_OK_HENTAICHAN_DOWN: Json = {
  results: {
    rule34: { results: [card(1001)], total: 1 },
    hentaichan: { results: [], total: 0, error: 'unreachable' },
  },
  total: 1,
  cat_colors: {},
}

/** Same selection, everyone answered — used for the "clears" case. */
const BOTH_OK: Json = {
  results: {
    rule34: { results: [card(1001)], total: 1 },
    hentaichan: { results: [card(2002)], total: 1 },
  },
  total: 2,
  cat_colors: {},
}

/**
 * Stub the network at the boundary. `answers` is consumed one search call at a
 * time; the last entry repeats, so a test only has to describe what changed.
 */
function stubFetch(answers: Json[]): ReturnType<typeof vi.fn> {
  let call = 0
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/settings')) {
      return Promise.resolve({ ok: true, json: async () => ({}) })
    }
    if (u.includes('/api/tags/autocomplete')) {
      return Promise.resolve({ ok: true, json: async () => [] })
    }
    if (u.includes('/api/content-mgmt/search')) {
      const payload = answers[Math.min(call++, answers.length - 1)]
      return Promise.resolve({ ok: true, json: async () => payload })
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function mountCs(): VueWrapper {
  return mount(ContentSearch, {
    attachTo: document.body,
    global: { stubs: { MasonryWall: masonryStub } },
  })
}

function pill(wrapper: VueWrapper, label: string): ReturnType<VueWrapper['find']> {
  const found = wrapper.findAll('.cs-source-pill').find(w => w.text().includes(label))
  if (!found) throw new Error(`source pill not found: ${label}`)
  return found
}

/**
 * Leave ONLY HentaiChan selected. Library, Rule34 and Danbooru start checked, so
 * they are clicked off first — with no query typed yet, `toggleSource` does not
 * search. The library pill is off here on purpose: it is a source that always
 * ANSWERS (with the owner's own files), so leaving it on would make "every
 * selected source failed" untrue — and that sentence is what this file pins.
 */
async function selectOnlyHentaichan(wrapper: VueWrapper): Promise<void> {
  await pill(wrapper, 'Library').trigger('click')
  await pill(wrapper, 'Rule34').trigger('click')
  await pill(wrapper, 'Danbooru').trigger('click')
  await pill(wrapper, 'HentaiChan').trigger('click')
  await nextTick()
}

async function searchFor(wrapper: VueWrapper, text: string): Promise<void> {
  await wrapper.find('.cs-input').setValue(text)
  await wrapper.find('.cs-search-btn').trigger('click')
  await flushPromises()
}

beforeEach(() => {
  ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn(), close: vi.fn() }
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  ;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverMock
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('ContentSearch.vue per-source failures', () => {
  it('names the failed source and the reason when it is the only one selected', async () => {
    stubFetch([HENTAICHAN_DOWN])
    const wrapper = mountCs()
    await flushPromises()
    await selectOnlyHentaichan(wrapper)
    await searchFor(wrapper, 'girl')

    const banner = wrapper.find('.cs-source-errors')
    expect(banner.exists()).toBe(true)
    expect(banner.find('.cs-source-error-site').text()).toBe('HentaiChan')
    expect(banner.find('.cs-source-error-reason').text()).toBe(t('mv.search.reason.unreachable'))
    // The reason is a sentence, never the raw machine token.
    expect(banner.text()).not.toContain('unreachable')
  })

  it('shows the failure line even when another source filled the wall', async () => {
    stubFetch([R34_OK_HENTAICHAN_DOWN])
    const wrapper = mountCs()
    await flushPromises()
    // Rule34 stays selected; add HentaiChan.
    await pill(wrapper, 'HentaiChan').trigger('click')
    await searchFor(wrapper, 'girl')

    // Rule34 answered, so there is a card and NO empty state…
    expect(wrapper.findAll('.cs-card').length).toBeGreaterThan(0)
    expect(wrapper.find('.cs-empty').exists()).toBe(false)
    // …and the hentaichan line is still there, which is the whole point.
    const banner = wrapper.find('.cs-source-errors')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('HentaiChan')
    expect(banner.find('.cs-source-error').attributes('data-source')).toBe('hentaichan')
  })

  it('all selected sources failed → the empty state stops saying "No results found"', async () => {
    stubFetch([HENTAICHAN_DOWN])
    const wrapper = mountCs()
    await flushPromises()
    await selectOnlyHentaichan(wrapper)
    await searchFor(wrapper, 'girl')

    const empty = wrapper.find('.cs-empty')
    expect(empty.exists()).toBe(true)
    expect(empty.text()).toBe(t('mv.search.allFailed'))
    expect(empty.text()).not.toContain('No results found')
  })

  it('a plain miss keeps the ordinary "no results" sentence', async () => {
    stubFetch([{ results: { hentaichan: { results: [], total: 0 } }, total: 0, cat_colors: {} }])
    const wrapper = mountCs()
    await flushPromises()
    await selectOnlyHentaichan(wrapper)
    await searchFor(wrapper, 'girl')

    expect(wrapper.find('.cs-source-errors').exists()).toBe(false)
    // The sentence names the query: "No results found" alone made a reader
    // re-read the field to check what was actually asked.
    expect(wrapper.find('.cs-empty').text()).toContain(t('mv.search.empty', { query: 'girl' }))
  })

  it('the next search clears the failure lines', async () => {
    stubFetch([R34_OK_HENTAICHAN_DOWN, BOTH_OK])
    const wrapper = mountCs()
    await flushPromises()
    await pill(wrapper, 'HentaiChan').trigger('click')
    await searchFor(wrapper, 'girl')
    expect(wrapper.find('.cs-source-errors').exists()).toBe(true)

    await searchFor(wrapper, 'girl again')
    expect(wrapper.find('.cs-source-errors').exists()).toBe(false)
  })

  it('names the sites it is waiting on while the answer is in flight', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fn = vi.fn((url: string | URL | Request) => {
      const u = String(url)
      if (u.includes('/api/settings')) return Promise.resolve({ ok: true, json: async () => ({}) })
      if (u.includes('/api/tags/autocomplete')) return Promise.resolve({ ok: true, json: async () => [] })
      return gate.then(() => ({ ok: true, json: async () => HENTAICHAN_DOWN }))
    })
    vi.stubGlobal('fetch', fn)

    const wrapper = mountCs()
    await flushPromises()
    await selectOnlyHentaichan(wrapper)
    await wrapper.find('.cs-input').setValue('girl')
    await wrapper.find('.cs-search-btn').trigger('click')
    await nextTick()

    const status = wrapper.find('.cs-search-status')
    expect(status.exists()).toBe(true)
    expect(status.text()).toContain('HentaiChan')

    release?.()
    await flushPromises()
    // Settled: the wait line is gone and the verdict replaced it.
    expect(wrapper.find('.cs-search-status').exists()).toBe(false)
    expect(wrapper.find('.cs-source-errors').exists()).toBe(true)
  })
})
