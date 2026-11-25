import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, type Router } from 'vue-router'
import i18n from '../i18n'
import ComicsCatalogView from '../mediavault/views/ComicsCatalogView.vue'
import { createMediaVaultRouter } from '../mediavault/router'
import { resetGalleryCardStyle } from '../mediavault/views/gallery/ui/use-gallery-card-style'
import type { Comic } from '../mediavault/stores/useMediaVaultStore'

/* ═══════════════════════════════════════════════════════════════
 * THE CATALOGUE'S WALL LANGUAGE (2026-11-25)
 *
 * The owner asked for the gallery's design on the comics page. What is asserted
 * here is the part that is behaviour rather than paint:
 *   · one pagination strip, 24 covers a page, with the page arithmetic exact;
 *   · the caption follows the SAME `cardStyle` modes the wall follows, read
 *     through the wall's own reader (so the settings switch keeps one owner);
 *   · the empty state is the wall's empty state, not a second one.
 * ═══════════════════════════════════════════════════════════════ */

interface MockResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, status: 200, json: async () => data }
}

function makeComics(n: number): Comic[] {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    title: `Comic ${i + 1}`,
    cover: `Comics/Comic ${i + 1}/001.png`,
    created_at: '2026-01-01',
    source: 'local',
    page_count: 3,
  }))
}

/** A fetch that answers `/api/settings` from the given keys and `/api/comics/list` with the list. */
function fetchMock(comics: Comic[], settings: Record<string, unknown> = {}): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/settings') return okJson(settings)
    if (url === '/api/comics/list') return okJson(comics)
    return okJson({})
  })
}

async function mountCatalog(fetchFn: ReturnType<typeof vi.fn>): Promise<{ wrapper: VueWrapper; router: Router }> {
  vi.stubGlobal('fetch', fetchFn)
  const router = createMediaVaultRouter(createMemoryHistory())
  await router.push('/')
  await router.isReady()
  const wrapper = mount(ComicsCatalogView, {
    global: { plugins: [createPinia(), i18n, router] },
  })
  await flushPromises()
  return { wrapper, router }
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  resetGalleryCardStyle()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('ComicsCatalogView — one pagination strip', () => {
  it('24 covers a page, and the strip names the page it is on', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(30)))
    expect(wrapper.findAll('.cc-card')).toHaveLength(24)
    expect(wrapper.find('.cc-pagination').exists()).toBe(true)
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]')?.text()).toBe('1')
    expect(wrapper.find('.cc-card-title').text()).toBe('Comic 1')
    wrapper.unmount()
  })

  it('the next step shows the remainder and moves the mark', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(30)))
    const steps = wrapper.findAll('.cc-pagination__step')
    expect(steps).toHaveLength(2)
    await steps[1]!.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.cc-card')).toHaveLength(6)
    expect(wrapper.find('.cc-card-title').text()).toBe('Comic 25')
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]')?.text()).toBe('2')
    wrapper.unmount()
  })

  it('a single page renders no strip at all', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(5)))
    expect(wrapper.findAll('.cc-card')).toHaveLength(5)
    expect(wrapper.find('.cc-pagination').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('ComicsCatalogView — the wall\'s cardStyle modes', () => {
  it('falls back to `simple` when the setting is absent', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(2)))
    expect(wrapper.find('.cc-card').attributes('data-card-style')).toBe('simple')
    wrapper.unmount()
  })

  it('`below` puts the caption on its own plate under the cover', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(2), { show_gallery_tags: 'below' }))
    expect(wrapper.find('.cc-card').attributes('data-card-style')).toBe('below')
    wrapper.unmount()
  })

  it('a legacy `true` means `card`', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(2), { show_gallery_tags: true }))
    expect(wrapper.find('.cc-card').attributes('data-card-style')).toBe('card')
    wrapper.unmount()
  })
})

describe('ComicsCatalogView — the wall\'s empty state', () => {
  it('no comics: a heading and a sentence, no grid and no pager', async () => {
    const { wrapper } = await mountCatalog(fetchMock([]))
    expect(wrapper.find('.cc-grid').exists()).toBe(false)
    expect(wrapper.find('.cc-pagination').exists()).toBe(false)
    expect(wrapper.find('.cc-empty__title').text()).toBe('No comics yet')
    expect(wrapper.find('.cc-empty__sub').exists()).toBe(true)
    wrapper.unmount()
  })
})
