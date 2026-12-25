import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, type Router } from 'vue-router'
import i18n from '../i18n'
import ComicsCatalogView from '../mediavault/views/ComicsCatalogView.vue'
import { createMediaVaultRouter } from '../mediavault/router'
import { resetGalleryCardStyle } from '../mediavault/views/gallery/ui/use-gallery-card-style'
import {
  CATALOG_COLUMN_QUERIES,
  CATALOG_ROWS_PER_PAGE,
  catalogPageSize,
  columnsForMedia,
} from '../mediavault/views/comicsCatalogFilter'
import type { Comic } from '../mediavault/stores/useMediaVaultStore'

/* ═══════════════════════════════════════════════════════════════
 * THE CATALOGUE'S WALL LANGUAGE (2026-11-25)
 *
 * The owner asked for the gallery's design on the comics page. What is asserted
 * here is the part that is behaviour rather than paint:
 *   · one pagination strip, 60 covers a page (was 24), with the page arithmetic exact;
 *   · the caption follows the SAME `cardStyle` modes the wall follows, read
 *     through the wall's own reader (so the settings switch keeps one owner);
 *   · the empty state is the wall's empty state, not a second one;
 *   · the route carries `data-gv-theme="obsidian"` while mounted.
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
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('ComicsCatalogView — pagers above and below the grid', () => {
  it('a full page is rows × columns (40 at 1024px), and the strip names the page', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(90)))
    expect(wrapper.findAll('.cc-card')).toHaveLength(40)
    // One strip above the grid and one below it; both are the same component.
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(2)
    expect(wrapper.find('[data-placement="above"]').exists()).toBe(true)
    expect(wrapper.find('[data-placement="below"]').exists()).toBe(true)
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]')?.text()).toBe('1')
    expect(wrapper.find('.cc-card-title').text()).toBe('Comic 1')
    wrapper.unmount()
  })

  it('the next step shows the remainder and moves the mark', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(70)))
    await wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-next"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.cc-card')).toHaveLength(30)
    expect(wrapper.find('.cc-card-title').text()).toBe('Comic 41')
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]')?.text()).toBe('2')
    wrapper.unmount()
  })

  it('a single page renders no strip at all', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(5)))
    expect(wrapper.findAll('.cc-card')).toHaveLength(5)
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(0)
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

describe('ComicsCatalogView — the Obsidian route scope', () => {
  it('stamps data-gv-theme="obsidian" on <html> while mounted and removes it on unmount', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(2)))
    expect(document.documentElement.dataset.gvTheme).toBe('obsidian')
    wrapper.unmount()
    expect(document.documentElement.dataset.gvTheme).toBeUndefined()
  })
})

describe('ComicsCatalogView — full rows, short last page, fixed columns', () => {
  it('page size follows the active column query: rows × columns, never a ragged intermediate page', () => {
    const active = columnsForMedia((q) => window.matchMedia(q).matches)
    expect(catalogPageSize(active)).toBe(active * CATALOG_ROWS_PER_PAGE)
    expect(window.matchMedia('(min-width: 1024px)').matches).toBe(true)
    expect(window.matchMedia('(min-width: 1100px)').matches).toBe(false)
    expect(active).toBe(4)
    expect(CATALOG_COLUMN_QUERIES.map((entry) => entry.cols)).toEqual([10, 8, 8, 7, 6, 5, 4, 3])
  })

  it('every page but the last is packed with full rows; the last row is short, unstretched', async () => {
    const { wrapper } = await mountCatalog(fetchMock(makeComics(90)))
    const cols = Number((wrapper.find('.cc-grid').element as HTMLElement).style.getPropertyValue('--cc-cols'))
    const perPage = catalogPageSize(cols)
    expect(cols).toBe(4)
    expect(perPage).toBe(40)
    expect(wrapper.findAll('.cc-card')).toHaveLength(perPage)

    const next = '[data-testid="catalog-pager-below"] [data-testid="catalog-page-next"]'
    await wrapper.find(next).trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.cc-card')).toHaveLength(perPage)
    expect((wrapper.find('.cc-grid').element as HTMLElement).style.getPropertyValue('--cc-cols')).toBe('4')

    await wrapper.find(next).trigger('click')
    await flushPromises()
    // 90 - 2 × 40 = 10 remaining: a short last page that keeps the same columns.
    expect(wrapper.findAll('.cc-card')).toHaveLength(90 - 2 * perPage)
    expect((wrapper.find('.cc-grid').element as HTMLElement).style.getPropertyValue('--cc-cols')).toBe('4')
    expect(wrapper.find('.cc-card-title').text()).toBe('Comic 81')
    wrapper.unmount()
  })
})
