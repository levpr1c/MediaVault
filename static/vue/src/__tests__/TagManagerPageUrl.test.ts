/**
 * The tag manager's page is an address (`?page=N`), so Back steps back a page.
 *
 * ── THE OWNER'S REPORT ───────────────────────────────────────────────────────
 * «Вот я на странице управления тегами, переключился на 7-ю страницу, нажал
 * назад — и меня перекинуло на другую страницу (на категории тегов), а не на
 * предыдущую страницу списка.» Measured in Firefox against the live server
 * before this change: pressing page 7 left `history.length` unchanged, so Back
 * had no list entry to consume and left `/content-mgmt/tags` for whatever route
 * preceded it. That is exactly the reported behaviour, reproduced.
 *
 * ── WHAT IS DRIVEN HERE ──────────────────────────────────────────────────────
 * A real memory router, a real click on the pager, a real `router.back()`.
 * Removing the `?page` route watcher in `useFileFilters` fails the Back tests —
 * nothing here matches source strings.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'

import i18n from '../i18n'
import TagManagerView from '../content-mgmt/views/TagManagerView.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'

const PAGES = 12
const PER_PAGE = 30

const galleryCalls: string[] = []

function galleryFile(i: number) {
  return {
    path: `/media/file_${String(i).padStart(3, '0')}.jpg`,
    name: `file_${String(i).padStart(3, '0')}.jpg`,
    tags: '',
    type: 'image',
    width: 800,
    height: 600,
    mtime: 1_700_000_000 + i,
    fetched: false,
  }
}

function jsonResponse(data: unknown): Response {
  return { ok: true, json: async () => data } as unknown as Response
}

function installFetchMock(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (u.startsWith('/api/gallery')) {
      galleryCalls.push(u)
      const requested = Number(new URL(u, 'http://x').searchParams.get('page') ?? '1')
      return jsonResponse({
        files: Array.from({ length: PER_PAGE }, (_, i) => galleryFile((requested - 1) * PER_PAGE + i)),
        total: PAGES * PER_PAGE,
        page: requested,
        per_page: PER_PAGE,
        pages: PAGES,
      })
    }
    if (u.startsWith('/api/categories')) return jsonResponse({ categories: [], members: {} })
    if (u.startsWith('/api/popular_tags')) return jsonResponse({ tags: [] })
    if (u.startsWith('/api/comics/list')) return jsonResponse([])
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

/** Real `MasonryWall` breaks under happy-dom; render the slot straight. */
const MasonryWallStub = {
  name: 'MasonryWall',
  props: { items: { type: Array, required: true } },
  template: '<div class="masonry-stub"><template v-for="(it, i) in items" :key="i"><slot :item="it" /></template></div>',
}

/** This vitest environment has no localStorage — in-memory stand-in. */
function makeMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => void map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() { return map.size },
  } as unknown as Storage
}

let wrapper: VueWrapper | null = null
let router: Router | null = null

async function settle(): Promise<void> {
  await flushPromises()
  await flushPromises()
}

async function mountTagsPage(path = '/tags'): Promise<VueWrapper> {
  router = createContentMgmtRouter(createMemoryHistory())
  await router.push(path)
  await router.isReady()
  wrapper = mount(TagManagerView, {
    global: { plugins: [i18n, router], stubs: { MasonryWall: MasonryWallStub } },
  })
  await settle()
  return wrapper
}

function pageButton(page: number) {
  return wrapper!.findAll('.tm-page-btn').find((btn) => btn.text() === String(page))!
}

function activePage(): string | undefined {
  return wrapper!.find('.tm-page-btn--active').text()
}

beforeEach(() => {
  galleryCalls.length = 0
  vi.stubGlobal('localStorage', makeMemoryStorage())
  installFetchMock()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  router = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('tag manager · the list page lives in the address', () => {
  it('a page click writes `?page=7` and requests page 7', async () => {
    await mountTagsPage()
    expect(activePage()).toBe('1')

    await pageButton(7).trigger('click')
    await settle()

    expect(activePage()).toBe('7')
    expect(router!.currentRoute.value.query.page).toBe('7')
    expect(galleryCalls.at(-1)).toContain('page=7')
  })

  it('Back returns to the previous list page instead of leaving the tag manager', async () => {
    await mountTagsPage()

    await pageButton(7).trigger('click')
    await settle()
    await pageButton(8).trigger('click')
    await settle()
    expect(activePage()).toBe('8')

    router!.back()
    await settle()
    expect(router!.currentRoute.value.path, 'still the tag manager').toBe('/tags')
    expect(activePage(), 'one Back = one list page').toBe('7')
    expect(galleryCalls.at(-1)).toContain('page=7')

    router!.back()
    await settle()
    expect(activePage()).toBe('1')
    expect(router!.currentRoute.value.query.page).toBeUndefined()
  })

  it('the reported case: from another route, page 7 then Back returns to page 1 of the list', async () => {
    await mountTagsPage()
    // The entry the old Back used to reach: the categories screen.
    await router!.push('/tag-categories')
    await settle()
    await router!.push('/tags')
    await settle()

    await pageButton(7).trigger('click')
    await settle()

    router!.back()
    await settle()
    expect(router!.currentRoute.value.path, 'never teleports to another route').toBe('/tags')
    expect(activePage()).toBe('1')
  })

  it('a cold `?page=5` deep link lands on page 5', async () => {
    await mountTagsPage('/tags?page=5')
    expect(activePage()).toBe('5')
    expect(galleryCalls.some((call) => call.includes('page=5'))).toBe(true)
  })

  it('a filter reset REPLACES `?page` instead of pushing another entry', async () => {
    await mountTagsPage()
    await pageButton(3).trigger('click')
    await settle()
    expect(router!.currentRoute.value.query.page).toBe('3')

    const sortButton = wrapper!.findAll('button').find((btn) => /By name|По имени/.test(btn.text()))!
    await sortButton.trigger('click')
    await settle()

    expect(activePage()).toBe('1')
    expect(router!.currentRoute.value.query.page).toBeUndefined()
  })

  it('switching tabs PUSHES, so Back returns to the Files tab', async () => {
    await mountTagsPage()
    await pageButton(7).trigger('click')
    await settle()

    const comicsTab = wrapper!.findAll('button').find((btn) => /^(Comics|Комиксы)$/.test(btn.text().trim()))!
    await comicsTab.trigger('click')
    await settle()
    expect(router!.currentRoute.value.query.mode).toBe('comics')

    router!.back()
    await settle()
    expect(router!.currentRoute.value.query.mode).toBeUndefined()
    expect(wrapper!.find('.tm-files-panel').exists()).toBe(true)
    expect(activePage()).toBe('7')
  })
})
