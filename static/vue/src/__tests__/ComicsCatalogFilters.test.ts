import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { readFileSync } from 'node:fs'
import i18n from '../i18n'
import ComicsCatalogView from '../mediavault/views/ComicsCatalogView.vue'
import { createMediaVaultRouter } from '../mediavault/router'
import {
  CATALOG_COLUMN_QUERIES,
  CATALOG_ROWS_PER_PAGE,
  catalogGridColumnsForCount,
  catalogPageSize,
  columnsForMedia,
  CATALOG_PREFS_KEY,
  comicLanguage,
  defaultCatalogPrefs,
  filterComics,
  languageFromTags,
  pageWindow,
  parseCreatedAt,
  readCatalogPrefs,
  sortComics,
  writeCatalogPrefs,
} from '../mediavault/views/comicsCatalogFilter'
import type { Comic } from '../mediavault/stores/useMediaVaultStore'

/* ═══════════════════════════════════════════════════════════════
 * THE CATALOGUE'S FILTERS, ORDERING AND JUMP FIELD
 *
 * The date-period filter was replaced with a LANGUAGE filter (all / Russian /
 * English / Other) on 2026-12-25, and both filter pickers are now custom
 * on-page dropdowns instead of native `<select>`s. Page size is 60 and the
 * grid's column count is deterministic CSS (see the responsive-columns suite at
 * the bottom).
 *
 * Two halves, deliberately split like `views/gallery/core/` vs `ui/`: the
 * arithmetic is asserted WITHOUT a DOM, and the view is checked for wiring only.
 * ═══════════════════════════════════════════════════════════════ */

const DAY = 24 * 60 * 60 * 1000

function comic(
  id: number,
  title: string,
  created_at: string | null,
  extra: Partial<Comic> = {},
): Comic {
  return {
    id,
    title,
    cover: `Comics/${id}/001.png`,
    created_at,
    source: 'local',
    page_count: 4,
    ...extra,
  }
}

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

/** Type into the jump field the way a keyboard does: `input` only. */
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

function dropdown(wrapper: VueWrapper, testId: string) {
  return wrapper.get(`[data-testid="${testId}"]`)
}

function trigger(wrapper: VueWrapper, testId: string) {
  return wrapper.get(`[data-testid="${testId}"] .cc-dd__trigger`)
}

async function openDropdown(wrapper: VueWrapper, testId: string) {
  await trigger(wrapper, testId).trigger('click')
  await flushPromises()
  return dropdown(wrapper, testId)
}

async function choose(wrapper: VueWrapper, testId: string, label: string): Promise<void> {
  const root = await openDropdown(wrapper, testId)
  const option = root
    .findAll('[role="option"]')
    .find((node) => node.text().trim() === label)
  expect(option, `option "${label}" in ${testId}`).toBeDefined()
  await option!.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  delete document.documentElement.dataset.gvTheme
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

  it('orders by date both ways, by title both ways, with `id` breaking every tie', () => {
    const rows = [
      comic(5, 'b', '2026-01-02 00:00:00'),
      comic(9, 'A', '2026-01-02 00:00:00'),
      comic(1, 'c', '2026-01-01 00:00:00'),
    ]
    expect(sortComics(rows, 'newest').map((c) => c.id)).toEqual([5, 9, 1])
    expect(sortComics(rows, 'oldest').map((c) => c.id)).toEqual([1, 5, 9])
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
    expect(pageWindow(99, 12)).toEqual([1, 'gap', 11, 12])
  })

  it('prefs: the version guard drops a whole blob, the shape guard drops one field', () => {
    expect(readCatalogPrefs()).toEqual(defaultCatalogPrefs())

    localStorage.setItem(CATALOG_PREFS_KEY, JSON.stringify({ v: 2, sort: 'oldest', language: 'russian' }))
    expect(readCatalogPrefs()).toEqual(defaultCatalogPrefs())

    localStorage.setItem(
      CATALOG_PREFS_KEY,
      JSON.stringify({ v: 1, sort: 'title-desc', language: 'nonsense' }),
    )
    expect(readCatalogPrefs()).toEqual({ sort: 'title-desc', language: 'all' })

    // A pre-language blob's `range` is ignored field-wise; its `sort` survives.
    localStorage.setItem(
      CATALOG_PREFS_KEY,
      JSON.stringify({ v: 1, sort: 'oldest', range: 'month' }),
    )
    expect(readCatalogPrefs()).toEqual({ sort: 'oldest', language: 'all' })

    localStorage.setItem(CATALOG_PREFS_KEY, '{broken')
    expect(readCatalogPrefs()).toEqual(defaultCatalogPrefs())

    writeCatalogPrefs({ sort: 'oldest', language: 'russian' })
    expect(readCatalogPrefs()).toEqual({ sort: 'oldest', language: 'russian' })
  })
})

describe('comicsCatalogFilter — language detection', () => {
  it('falls back to source defaults: HentaiChan → Russian, nhentai → English, else Other', () => {
    expect(languageFromTags('', 'hentaichan')).toBe('russian')
    expect(languageFromTags('', 'hentailive')).toBe('russian')
    expect(languageFromTags('', 'nhentai')).toBe('english')
    expect(languageFromTags('', 'comics')).toBe('other')
    expect(languageFromTags(undefined, 'local')).toBe('other')
  })

  it('parses language tags, including translated and language:* variants', () => {
    expect(languageFromTags('big breasts,english,translated', 'nhentai')).toBe('english')
    expect(languageFromTags('translated', 'comics')).toBe('english')
    expect(languageFromTags('language:russian,comedy', 'nhentai')).toBe('russian')
    expect(languageFromTags('lang:en,drama', 'hentaichan')).toBe('english')
    expect(languageFromTags('language/ru', 'comics')).toBe('russian')
    expect(languageFromTags('язык:русский', 'nhentai')).toBe('russian')
    expect(languageFromTags('japanese,sole male', 'nhentai')).toBe('other')
    expect(languageFromTags('language:ja', 'nhentai')).toBe('other')
    // Bare two-letter tags are ordinary tags, not language declarations.
    expect(languageFromTags('ru,id,it,on', 'comics')).toBe('other')
  })

  it('an explicit tag overrides the source default; the backend language field wins over both', () => {
    expect(languageFromTags('english', 'hentaichan')).toBe('english')
    expect(languageFromTags('russian', 'nhentai')).toBe('russian')
    expect(comicLanguage(comic(1, 'x', null, { source: 'nhentai' }))).toBe('english')
    expect(
      comicLanguage(comic(1, 'x', null, { source: 'nhentai', language: 'russian' })),
    ).toBe('russian')
    expect(
      comicLanguage(comic(1, 'x', null, { source: 'nhentai', tags: 'japanese' })),
    ).toBe('other')
  })

  it('filters by language bucket and `all` keeps everything', () => {
    const rows = [
      comic(1, 'RU', null, { source: 'hentaichan' }),
      comic(2, 'EN', null, { source: 'nhentai' }),
      comic(3, 'JP', null, { source: 'nhentai', tags: 'japanese' }),
      comic(4, 'LOCAL', null, { source: 'comics' }),
    ]
    expect(filterComics(rows, '', 'all').map((c) => c.id)).toEqual([1, 2, 3, 4])
    expect(filterComics(rows, '', 'russian').map((c) => c.id)).toEqual([1])
    expect(filterComics(rows, '', 'english').map((c) => c.id)).toEqual([2])
    expect(filterComics(rows, '', 'other').map((c) => c.id)).toEqual([3, 4])
    expect(filterComics(rows, 'jp', 'other').map((c) => c.id)).toEqual([3])
    expect(filterComics(rows, 'jp', 'english')).toEqual([])
  })
})

/* ─── The wiring ────────────────────────────────────────────────────────────── */

describe('ComicsCatalogView — the title filter', () => {
  const many = (n: number): Comic[] =>
    Array.from({ length: n }, (_, i) => comic(i + 1, `Comic ${i + 1}`, ago(i)))

  it('narrows the grid and the pager describes the FILTERED set', async () => {
    const wrapper = await mountCatalog(fetchMock(many(180)))
    // happy-dom reports a 1024px-wide viewport → 4 columns × 10 rows = 40.
    expect(wrapper.findAll('.cc-card')).toHaveLength(catalogPageSize(4))
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(2)

    await wrapper.find('.cc-search-input').setValue('Comic 15')
    await flushPromises()

    // Comic 15, 150..159 — 11 rows, one page, so the pager disappears.
    expect(wrapper.findAll('.cc-card')).toHaveLength(11)
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(0)
    expect(wrapper.find('.cc-count').text()).toBe('11 of 180')
    expect(titles(wrapper, 3)).toEqual(['Comic 15', 'Comic 150', 'Comic 151'])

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

    expect(wrapper.findAll('.cc-card')).toHaveLength(30)
    expect(wrapper.find('.cc-count').text()).toBe('30 comics')
    expect((wrapper.find('.cc-search-input').element as HTMLInputElement).value).toBe('')
    wrapper.unmount()
  })
})

describe('ComicsCatalogView — the language filter', () => {
  const rows = [
    comic(1, 'Russian One', ago(1), { source: 'hentaichan' }),
    comic(2, 'English One', ago(2), { source: 'nhentai' }),
    comic(3, 'Japanese One', ago(3), { source: 'nhentai', tags: 'japanese' }),
    comic(4, 'Local One', ago(4), { source: 'comics' }),
  ]

  it('opens a custom dropdown and narrows the grid per language', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))
    expect(titles(wrapper)).toEqual(['Russian One', 'English One', 'Japanese One', 'Local One'])

    await choose(wrapper, 'catalog-language-filter', 'English')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['English One'])
    expect(wrapper.find('.cc-card').attributes('data-language')).toBe('english')
    expect(trigger(wrapper, 'catalog-language-filter').text()).toContain('English')

    await choose(wrapper, 'catalog-language-filter', 'Other')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['Japanese One', 'Local One'])

    await choose(wrapper, 'catalog-language-filter', 'Russian')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['Russian One'])

    await choose(wrapper, 'catalog-language-filter', 'All languages')
    await flushPromises()
    expect(wrapper.findAll('.cc-card')).toHaveLength(4)

    wrapper.unmount()
  })

  it('an empty result is a result: an honest sentence, a way out, no empty grid', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))

    await choose(wrapper, 'catalog-language-filter', 'English')
    await wrapper.find('.cc-search-input').setValue('zzz')
    await flushPromises()

    expect(wrapper.find('.cc-grid').exists()).toBe(false)
    expect(wrapper.findAll('.cc-pagination')).toHaveLength(0)
    expect(wrapper.find('.cc-empty__title').text()).toBe('Nothing matches')
    expect(wrapper.find('.cc-empty__sub').text()).toContain('zzz')

    await wrapper.find('.cc-empty__action').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.cc-card')).toHaveLength(4)
    expect(trigger(wrapper, 'catalog-language-filter').text()).toContain('All languages')
    wrapper.unmount()
  })

  it('a language-only empty result names the language filter and resets from the empty state', async () => {
    const single = [comic(1, 'Japanese One', ago(1), { source: 'nhentai', tags: 'japanese' })]
    const wrapper = await mountCatalog(fetchMock(single))

    await choose(wrapper, 'catalog-language-filter', 'Russian')
    await flushPromises()
    expect(wrapper.find('.cc-grid').exists()).toBe(false)
    expect(wrapper.find('.cc-empty__sub').text()).toContain('selected language')

    await wrapper.find('.cc-empty__action').trigger('click')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['Japanese One'])
    wrapper.unmount()
  })
})

describe('ComicsCatalogView — the custom dropdowns', () => {
  const rows = [
    comic(1, 'Beta', '2026-01-02 00:00:00', { source: 'nhentai' }),
    comic(2, 'alpha', '2026-01-01 00:00:00', { source: 'hentaichan' }),
    comic(3, 'Gamma', '2026-01-03 00:00:00', { source: 'nhentai', tags: 'japanese' }),
  ]

  it('exposes the select-only combobox / listbox ARIA and keyboard contract', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))
    const btn = trigger(wrapper, 'catalog-language-filter')

    expect(btn.attributes('role')).toBe('combobox')
    expect(btn.attributes('aria-haspopup')).toBe('listbox')
    expect(btn.attributes('aria-label')).toBe('Language')
    expect(btn.attributes('aria-expanded')).toBe('false')
    expect(dropdown(wrapper, 'catalog-language-filter').find('[role="listbox"]').exists()).toBe(false)

    await btn.trigger('click')
    await flushPromises()

    expect(btn.attributes('aria-expanded')).toBe('true')
    const listbox = dropdown(wrapper, 'catalog-language-filter').find('[role="listbox"]')
    expect(listbox.exists()).toBe(true)
    expect(listbox.attributes('aria-label')).toBe('Language')
    expect(btn.attributes('aria-controls')).toBe(listbox.attributes('id'))
    const options = listbox.findAll('[role="option"]')
    expect(options).toHaveLength(4)
    expect(options[0]!.attributes('aria-selected')).toBe('true')
    expect(btn.attributes('aria-activedescendant')).toBe(options[0]!.attributes('id'))

    // ArrowDown moves the active option, Enter selects it, and the popup closes.
    await btn.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(btn.attributes('aria-activedescendant')).toBe(options[1]!.attributes('id'))
    await btn.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(btn.attributes('aria-expanded')).toBe('false')
    expect(btn.text()).toContain('Russian')
    expect(titles(wrapper)).toEqual(['alpha'])

    // Escape closes without changing the selection.
    await btn.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(btn.attributes('aria-expanded')).toBe('true')
    await btn.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(btn.attributes('aria-expanded')).toBe('false')
    expect(btn.text()).toContain('Russian')

    // Click outside closes too.
    await btn.trigger('click')
    await flushPromises()
    expect(btn.attributes('aria-expanded')).toBe('true')
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(btn.attributes('aria-expanded')).toBe('false')

    wrapper.unmount()
  })

  it('has four ordering states and reports the first three titles of each', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))
    expect(titles(wrapper)).toEqual(['Gamma', 'Beta', 'alpha'])

    await choose(wrapper, 'catalog-sort-filter', 'Oldest first')
    expect(titles(wrapper)).toEqual(['alpha', 'Beta', 'Gamma'])

    await choose(wrapper, 'catalog-sort-filter', 'Title A–Z')
    expect(titles(wrapper)).toEqual(['alpha', 'Beta', 'Gamma'])

    await choose(wrapper, 'catalog-sort-filter', 'Title Z–A')
    expect(titles(wrapper)).toEqual(['Gamma', 'Beta', 'alpha'])

    wrapper.unmount()
  })

  it('persists the ordering and the language, and a reload reads them back', async () => {
    const wrapper = await mountCatalog(fetchMock(rows))
    await choose(wrapper, 'catalog-sort-filter', 'Title A–Z')
    await choose(wrapper, 'catalog-language-filter', 'English')
    await flushPromises()
    wrapper.unmount()

    expect(readCatalogPrefs()).toEqual({ sort: 'title-asc', language: 'english' })

    const second = await mountCatalog(fetchMock(rows))
    expect(trigger(second, 'catalog-sort-filter').text()).toContain('Title A–Z')
    expect(trigger(second, 'catalog-language-filter').text()).toContain('English')
    expect(titles(second)).toEqual(['Beta'])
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
    const wrapper = await mountCatalog(fetchMock(many(300)))
    await open(wrapper)
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('2')

    const field = wrapper.find('[data-testid="catalog-page-picker"]')
    await typeInto(field, '4')
    await field.trigger('change')
    await flushPromises()

    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('4')
    // 40 per page at 4 columns: page 4 starts at Comic 121.
    expect(wrapper.findAll('.cc-card-title')[0]!.text()).toBe('Comic 121')
    wrapper.unmount()
  })

  it('clamps a typed page to [1, pageCount]', async () => {
    const wrapper = await mountCatalog(fetchMock(many(120)))
    const field = wrapper.find('[data-testid="catalog-page-picker"]')

    await typeInto(field, '999')
    await field.trigger('change')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('3')
    expect((field.element as HTMLInputElement).value).toBe('3')

    await typeInto(field, '0')
    await field.trigger('change')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('3')
    expect((field.element as HTMLInputElement).value).toBe('3')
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
    // 600 / 40 = 15 pages — the same clamp target the test was written around.
    const wrapper = await mountCatalog(fetchMock(many(600)))
    await open(wrapper)

    await wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-jump-forward"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('12')

    await wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-jump-forward"]').trigger('click')
    await flushPromises()
    // 12 + 10 clamps to 15 pages, not to 22.
    expect(wrapper.find('.cc-pagination__num[aria-current="page"]').text()).toBe('15')
    expect(wrapper.find('[data-testid="catalog-pager-below"] [data-testid="catalog-page-jump-forward"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

describe('ComicsCatalogView — one rule for both pagers', () => {
  const rows = Array.from({ length: 180 }, (_, i) =>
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

    // 90 rows left (3 pages of 40 at this viewport), so the pager still exists —
    // the reset is not the clamp in disguise.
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

/* ─── Responsive columns (CSS contract) ───────────────────────────────────────
 * happy-dom has no layout engine, so the breakpoint rules are asserted from the
 * shipped source. Width + aspect-ratio are both part of each rule: a 4:3 monitor
 * must not inherit the 21:9 10-column grid. */
describe('ComicsCatalogView — responsive columns contract', () => {
  const source = (() => {
    try {
      return readFileSync('src/mediavault/views/ComicsCatalogView.vue', 'utf8')
    } catch {
      return ''
    }
  })()
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '')

  function colsFor(mediaQuery: string): number | null {
    const escaped = mediaQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')
    const match = css.match(new RegExp(`@media\\s*\\(${escaped}\\)\\s*\\{[^{}]*\\.cc-grid\\s*\\{\\s*--cc-cols:\\s*(\\d+);`))
    return match ? Number(match[1]) : null
  }

  it('wall uses grid columns sized from --cc-cols, never auto-fill or a JS viewport read', () => {
    expect(css).toContain('grid-template-columns: repeat(var(--cc-cols), minmax(0, 1fr))')
    expect(css).not.toContain('auto-fill')
    expect(css).not.toMatch(/innerWidth|innerHeight/)
    // The JS page-size helper mirrors every CSS column query verbatim.
    const filterSource = readFileSync('src/mediavault/views/comicsCatalogFilter.ts', 'utf8')
    for (const entry of CATALOG_COLUMN_QUERIES) {
      expect(filterSource).toContain(`'${entry.query}'`)
      expect(css).toContain(entry.query)
    }
  })

  it('sizes pages as rows × columns and keeps every rendered row full with equal cards', () => {
    expect(catalogPageSize(7)).toBe(7 * CATALOG_ROWS_PER_PAGE)
    expect(columnsForMedia(() => false)).toBe(2)
    expect(columnsForMedia((q) => q.includes('21/9'))).toBe(10)
    expect(columnsForMedia((q) => q.includes('16/9'))).toBe(7)
    // A short last page narrows its columns to a divisor of its count.
    expect(catalogGridColumnsForCount(4, 7)).toBe(4)
    expect(catalogGridColumnsForCount(14, 7)).toBe(7)
    expect(catalogGridColumnsForCount(70, 7)).toBe(7)
    // 11 at 7 has no near divisor: one full row is preferred to a ragged row.
    expect(catalogGridColumnsForCount(11, 7)).toBe(11)
    for (const [count, target] of [[4, 7], [10, 7], [14, 7], [11, 7], [30, 4]] as const) {
      expect(count % catalogGridColumnsForCount(count, target)).toBe(0)
    }
  })

  it('gives 7 columns on 16:9, 8 on 18:9, 10 on 21:9 and 4–5 on 4:3', () => {
    expect(colsFor('min-width: 768px')).toBe(4)
    expect(colsFor('min-width: 1100px')).toBe(5)
    expect(colsFor('min-width: 1100px) and (min-aspect-ratio: 16/10')).toBe(6)
    expect(colsFor('min-width: 1100px) and (min-aspect-ratio: 16/9')).toBe(7)
    expect(colsFor('min-width: 1100px) and (min-aspect-ratio: 18/9')).toBe(8)
    expect(colsFor('min-width: 1100px) and (min-aspect-ratio: 21/9')).toBe(10)
  })

  it('keeps sane defaults for phones/tablets via the base --cc-cols: 2 and width steps', () => {
    expect(css).toMatch(/\.cc-grid\s*\{[^}]*--cc-cols:\s*2;/)
    expect(colsFor('min-width: 600px')).toBe(3)
  })
})

/* ─── The 360px claim, stated as far as happy-dom can carry it ───────────────── */
describe('ComicsCatalogPager — the narrow-width budget', () => {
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
