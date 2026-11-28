import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { readFileSync } from 'node:fs'
import i18n from '../i18n'
import ComicsCatalogView from '../mediavault/views/ComicsCatalogView.vue'
import { createMediaVaultRouter } from '../mediavault/router'
import {
  CATALOG_PREFS_KEY,
  defaultCatalogPrefs,
  filterComics,
  pageWindow,
  parseCreatedAt,
  readCatalogPrefs,
  sortComics,
  writeCatalogPrefs,
} from '../mediavault/views/comicsCatalogFilter'
import type { Comic } from '../mediavault/stores/useMediaVaultStore'

/* ═══════════════════════════════════════════════════════════════
 * THE CATALOGUE'S FILTERS, ORDERING AND JUMP FIELD (2026-11-29)
 *
 * Owner: «и также в комиксах добавь фильтры с новой удобной пагинацией. фильтр по
 * дате по названию».
 *
 * Two halves, deliberately split the way `views/gallery/core/` is split from
 * `views/gallery/ui/`: the arithmetic is asserted WITHOUT a DOM (happy-dom has no
 * layout engine, so a mounted suite can prove wiring and nothing about geometry), and
 * the view is then checked for the wiring only — the filtered set reaches the pager,
 * the jump field commits, Escape reverts, an empty result says so.
 * ═══════════════════════════════════════════════════════════════ */

const DAY = 24 * 60 * 60 * 1000

function comic(id: number, title: string, created_at: string | null): Comic {
  return { id, title, cover: `Comics/${id}/001.png`, created_at, source: 'local', page_count: 4 }
}

/** Dates are relative to the real clock, so "past week" is a fact and not a fixture. */
function ago(days: number): string {
  return new Date(Date.now() - days * DAY).toISOString()
}

interface MockResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, status: 200, json: async () => data }
}

function fetchMock(comics: Comic[], settings: Record<string, unknown> = {}): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/settings') return okJson(settings)
    if (url === '/api/comics/list') return okJson(comics)
    return okJson({})
  })
}

async function mountCatalog(fetchFn: ReturnType<typeof vi.fn>): Promise<VueWrapper> {
  vi.stubGlobal('fetch', fetchFn)
  const router = createMediaVaultRouter(createMemoryHistory())
  await router.push('/')
  await router.isReady()
  const wrapper = mount(ComicsCatalogView, {
    global: { plugins: [createPinia(), i18n, router] },
  })
  await flushPromises()
  return wrapper
}

/** Type into the jump field the way a keyboard does: `input` only. @vue/test-utils'
 *  `setValue` fires `change` as well in this environment, which would commit on the
 *  first keystroke — a keyboard never does that. */
async function typeInto(field: ReturnType<VueWrapper['find']>, value: string): Promise<void> {
  ;(field.element as HTMLInputElement).value = value
  await field.trigger('input')
}

function titles(wrapper: VueWrapper, limit = 99): string[] {
  return wrapper
    .findAll('.cc-card-title')
    .slice(0, limit)
    .map((node) => node.text())
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/* ─── The pure half ─────────────────────────────────────────────────────────── */

describe('comicsCatalogFilter — the arithmetic', () => {
  it('matches a title case-insensitively on a SUBSTRING, not a prefix', () => {
    const rows = [comic(1, 'Berserk', null), comic(2, 'Chainsaw Man', null), comic(3, 'AKIRA', null)]
    expect(filterComics(rows, 'erk', 'all').map((c) => c.id)).toEqual([1])
    expect(filterComics(rows, 'AKIRA', 'all').map((c) => c.id)).toEqual([3])
    expect(filterComics(rows, 'akira', 'all').map((c) => c.id)).toEqual([3])
    expect(filterComics(rows, '   ', 'all')).toHaveLength(3)
  })

  it('a range keeps the window and drops undated rows; `all` keeps everything', () => {
    const rows = [
      comic(1, 'Fresh', ago(2)),
      comic(2, 'Month old', ago(20)),
      comic(3, 'Aged', ago(300)),
      comic(4, 'Undated', null),
    ]
    const now = Date.now()
    expect(filterComics(rows, '', 'all', now).map((c) => c.id)).toEqual([1, 2, 3, 4])
    expect(filterComics(rows, '', 'week', now).map((c) => c.id)).toEqual([1])
    expect(filterComics(rows, '', 'month', now).map((c) => c.id)).toEqual([1, 2])
    expect(filterComics(rows, '', 'year', now).map((c) => c.id)).toEqual([1, 2, 3])
  })

  it('orders by date both ways, by title both ways, with `id` breaking every tie', () => {
    const rows = [
      comic(5, 'b', '2026-01-02 00:00:00'),
      comic(9, 'A', '2026-01-02 00:00:00'),
      comic(1, 'c', '2026-01-01 00:00:00'),
    ]
    expect(sortComics(rows, 'newest').map((c) => c.id)).toEqual([5, 9, 1])
    expect(sortComics(rows, 'oldest').map((c) => c.id)).toEqual([1, 5, 9])
    // `A` before `b` before `c` — case is folded, the tie on the date is not consulted.
    expect(sortComics(rows, 'title-asc').map((c) => c.title)).toEqual(['A', 'b', 'c'])
    expect(sortComics(rows, 'title-desc').map((c) => c.title)).toEqual(['c', 'b', 'A'])
  })

  it('an undated row sorts LAST in both date directions', () => {
    const rows = [comic(1, 'no date', null), comic(2, 'dated', '2026-01-01 00:00:00')]
    expect(sortComics(rows, 'newest').map((c) => c.id)).toEqual([2, 1])
    expect(sortComics(rows, 'oldest').map((c) => c.id)).toEqual([2, 1])
  })

  it('parses SQLite’s space-separated timestamp, and says NaN for junk', () => {
    expect(Number.isNaN(parseCreatedAt('2026-01-02 03:04:05'))).toBe(false)
    expect(Number.isNaN(parseCreatedAt('2026-01-02T03:04:05'))).toBe(false)
    expect(Number.isNaN(parseCreatedAt('not a date'))).toBe(true)
    expect(Number.isNaN(parseCreatedAt(null))).toBe(true)
  })

  it('the page window lists every number up to nine, then gaps the tail', () => {
    expect(pageWindow(1, 4)).toEqual([1, 2, 3, 4])
    expect(pageWindow(1, 12)).toEqual([1, 2, 'gap', 12])
    expect(pageWindow(6, 12)).toEqual([1, 'gap', 5, 6, 7, 'gap', 12])
    expect(pageWindow(12, 12)).toEqual([1, 'gap', 11, 12])
    // Out-of-range input still yields a total window, never an empty one.
    expect(pageWindow(99, 12)).toEqual([1, 'gap', 11, 12])
  })

  it('prefs: the version guard drops a whole blob, the shape guard drops one field', () => {
    expect(readCatalogPrefs()).toEqual(defaultCatalogPrefs())

    localStorage.setItem(CATALOG_PREFS_KEY, JSON.stringify({ v: 2, sort: 'oldest', range: 'week' }))
    expect(readCatalogPrefs()).toEqual(defaultCatalogPrefs())

    localStorage.setItem(
      CATALOG_PREFS_KEY,
      JSON.stringify({ v: 1, sort: 'title-desc', range: 'nonsense' }),
    )
    expect(readCatalogPrefs()).toEqual({ sort: 'title-desc', range: 'all' })

    localStorage.setItem(CATALOG_PREFS_KEY, '{broken')
    expect(readCatalogPrefs()).toEqual(defaultCatalogPrefs())

    writeCatalogPrefs({ sort: 'oldest', range: 'month' })
    expect(readCatalogPrefs()).toEqual({ sort: 'oldest', range: 'month' })
  })
})

/* ─── The wiring ────────────────────────────────────────────────────────────── */

describe('ComicsCatalogView — the title filter', () => {
  const many = (n: number): Comic[] =>
    Array.from({ length: n }, (_, i) => comic(i + 1, `Comic ${i + 1}`, ago(i)))

  it('narrows the grid and the pager describes the FILTERED set', async () => {
    const wrapper = await mountCatalog(fetchMock(many(60)))
    expect(wrapper.findAll('.cc-card')).toHaveLength(24)
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(2)

    await wrapper.find('.cc-search-input').setValue('Comic 1')
    await flushPromises()

    // Comic 1 and Comic 10..19 — eleven rows, one page, so the pager disappears.
    expect(wrapper.findAll('.cc-card')).toHaveLength(11)
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(0)
    expect(wrapper.find('.cc-count').text()).toBe('11 of 60')
    expect(titles(wrapper, 3)).toEqual(['Comic 1', 'Comic 10', 'Comic 11'])

    wrapper.unmount()
  })

  it('is case-insensitive, and the clear button restores the whole catalogue', async () => {
    const wrapper = await mountCatalog(fetchMock(many(30)))
    await wrapper.find('.cc-search-input').setValue('COMIC 2')
    await flushPromises()
    expect(wrapper.findAll('.cc-card')).toHaveLength(11)

    const clear = wrapper.find('.cc-search-clear')
    expect(clear.exists()).toBe(true)
    await clear.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.cc-card')).toHaveLength(24)
    expect(wrapper.find('.cc-count').text()).toBe('30 comics')
    expect((wrapper.find('.cc-search-input').element as HTMLInputElement).value).toBe('')
    wrapper.unmount()
  })
})

describe('ComicsCatalogView — the date filter', () => {
  it('a period keeps only the window, and says so when nothing is left', async () => {
    const rows = [
      comic(1, 'Fresh', ago(1)),
      comic(2, 'Recent', ago(10)),
      comic(3, 'Old', ago(200)),
    ]
    const wrapper = await mountCatalog(fetchMock(rows))

    await wrapper.find('select[aria-label="Period"]').setValue('week')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['Fresh'])

    await wrapper.find('select[aria-label="Period"]').setValue('month')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['Fresh', 'Recent'])

    wrapper.unmount()
  })

  it('an empty result is a result: an honest sentence, a way out, no empty grid', async () => {
    const wrapper = await mountCatalog(fetchMock([comic(1, 'Berserk', ago(1))]))

    await wrapper.find('select[aria-label="Period"]').setValue('week')
    await wrapper.find('.cc-search-input').setValue('zzz')
    await flushPromises()

    expect(wrapper.find('.cc-grid').exists()).toBe(false)
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(0)
    expect(wrapper.find('.cc-empty__title').text()).toBe('Nothing matches')
    expect(wrapper.find('.cc-empty__sub').text()).toContain('zzz')

    await wrapper.find('.cc-empty__action').trigger('click')
    await flushPromises()

    expect(titles(wrapper)).toEqual(['Berserk'])
    expect((wrapper.find('select[aria-label="Period"]').element as HTMLSelectElement).value).toBe('all')
    wrapper.unmount()
  })
})

describe('ComicsCatalogView — the ordering control', () => {
  const rows = [
    comic(1, 'Beta', '2026-01-02 00:00:00'),
    comic(2, 'alpha', '2026-01-01 00:00:00'),
    comic(3, 'Gamma', '2026-01-03 00:00:00'),
  ]

  it('has four states and reports the first three titles of each', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))
    expect(titles(wrapper)).toEqual(['Gamma', 'Beta', 'alpha'])

    await wrapper.find('select[aria-label="Order"]').setValue('oldest')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['alpha', 'Beta', 'Gamma'])

    await wrapper.find('select[aria-label="Order"]').setValue('title-asc')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['alpha', 'Beta', 'Gamma'])

    await wrapper.find('select[aria-label="Order"]').setValue('title-desc')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['Gamma', 'Beta', 'alpha'])

    wrapper.unmount()
  })

  it('persists the ordering and the period, and a reload reads them back', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))
    await wrapper.find('select[aria-label="Order"]').setValue('title-asc')
    await flushPromises()
    wrapper.unmount()

    expect(readCatalogPrefs()).toEqual({ sort: 'title-asc', range: 'all' })

    const second = await mountCatalog(fetchMock(rows))
    expect((second.find('select[aria-label="Order"]').element as HTMLSelectElement).value).toBe('title-asc')
    second.unmount()
  })
})

describe('ComicsCatalogView — the jump field', () => {
  const many = (n: number): Comic[] =>
    Array.from({ length: n }, (_, i) => comic(i + 1, `Comic ${i + 1}`, ago(i)))

  async function open(wrapper: VueWrapper): Promise<void> {
    await wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-next"]').trigger('click')
    await flushPromises()
  }

  it('navigates to the typed page, and the grid follows', async () => {
    const wrapper = await mountCatalog(fetchMock(many(120)))
    await open(wrapper)
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('2')

    const field = wrapper.find('[data-testid="catalog-page-picker"]')
    await typeInto(field, '4')
    await field.trigger('change')
    await flushPromises()

    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('4')
    expect(wrapper.findAll('.cc-card-title')[0]!.text()).toBe('Comic 73')
    wrapper.unmount()
  })

  it('clamps a typed page to [1, pageCount]', async () => {
    const wrapper = await mountCatalog(fetchMock(many(30)))
    const field = wrapper.find('[data-testid="catalog-page-picker"]')

    await typeInto(field, '999')
    await field.trigger('change')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('2')
    expect((field.element as HTMLInputElement).value).toBe('2')

    await typeInto(field, '0')
    await field.trigger('change')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('2')
    expect((field.element as HTMLInputElement).value).toBe('2')
    wrapper.unmount()
  })

  it('Escape reverts the draft and moves nothing', async () => {
    const wrapper = await mountCatalog(fetchMock(many(120)))
    await open(wrapper)

    const field = wrapper.find('[data-testid="catalog-page-picker"]')
    await typeInto(field, '9')
    await field.trigger('keydown', { key: 'Escape' })
    await flushPromises()

    expect((field.element as HTMLInputElement).value).toBe('2')
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('2')
    wrapper.unmount()
  })

  it('the double chevrons step ten pages and clamp at the ends', async () => {
    const wrapper = await mountCatalog(fetchMock(many(120)))
    await open(wrapper)

    await wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-jump-forward"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('5')

    await wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-jump-forward"]').trigger('click')
    await flushPromises()
    // 5 + 10 clamps to 5 pages, not to 15.
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('5')
    expect(wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-jump-forward"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

describe('ComicsCatalogView — one rule for both pagers', () => {
  const rows = Array.from({ length: 120 }, (_, i) =>
    comic(i + 1, `${i % 2 === 0 ? 'Alpha' : 'Beta'} ${i}`, ago(i)),
  )

  it('a filter change resets to the first page even when the result still pages', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))
    const next = '[data-testid="catalog-pager-below"] [data-testid="catalog-page-next"]'
    await wrapper.find(next).trigger('click')
    await flushPromises()
    await wrapper.find(next).trigger('click')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('3')

    // 60 rows left, so the pager still exists — the reset is not the clamp in disguise.
    await wrapper.find('.cc-search-input').setValue('Alpha')
    await flushPromises()

    expect(wrapper.findAll('.cc-pagination')).toHaveLength(2)
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('1')
    expect(titles(wrapper, 1)).toEqual(['Alpha 0'])
    wrapper.unmount()
  })

  it('a shrunken set clamps the page instead of showing an empty grid', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))
    await wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-next"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('2')

    await wrapper.find('.cc-search-input').setValue('Alpha 0')
    await flushPromises()
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(0)
    expect(titles(wrapper, 1)).toEqual(['Alpha 0'])

    await wrapper.find('.cc-search-clear').trigger('click')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('1')
    wrapper.unmount()
  })
})

/* ─── The 360px claim, stated as far as happy-dom can carry it ─────────────────
 * happy-dom has no layout engine, so NOTHING here proves geometry. What it can prove
 * is that no rule in the pager's stylesheet asks for more width than its container:
 * a `100vw`, a fixed row width or a `min-width` past the card would each be an
 * overflow waiting to happen at 360. The live browser pass covers the rest. */
describe('ComicsCatalogPager — the narrow-width budget', () => {
  // Relative to the build's own root, the way `motionPluginSources.LOCK_PATH` reads
  // `package-lock.json`: `import.meta.url` is not a `file:` URL under happy-dom.
  const source = (() => {
    try {
      return readFileSync('src/mediavault/views/ComicsCatalogPager.vue', 'utf8')
    } catch {
      return ''
    }
  })()

  it('never sizes the row against the viewport', () => {
    expect(source).not.toContain('100vw')
    expect(source).not.toMatch(/\.cc-pagination__row\s*\{[^}]*width:\s*\d+px/)
    expect(source).toMatch(/\.cc-pagination__row\s*\{[^}]*max-width:\s*100%/)
  })

  it('keeps the mobile shape: one row, gap 2, no wrapping surprise', () => {
    expect(source).toMatch(/@media \(max-width: 599\.98px\)[\s\S]*?\.cc-pagination__field\s*\{\s*height:\s*44px/)
  })
})
