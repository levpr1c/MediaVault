import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import { useComicsTagging, type UseComicsTaggingReturn } from '../content-mgmt/composables/useComicsTagging'
import type { CategoryVm } from '../content-mgmt/components/tabs/tab-types'

/* ═══════════════════════════════════════════════════════════════
 * useComicsTagging — comics data/logic composable contract.
 *
 * Mocked idiom from useFileFilters.test.ts (vi.stubGlobal fetch)
 * + i18n plugin because the composable calls useI18n() internally.
 *
 * Contract:
 *  - loadComics → GET /api/comics/list; populates comics ref;
 *    snapshots categories at load time.
 *  - openComic(id) → POST /api/comics/get + GET /api/fileinfo;
 *    populates selectedComic, comicPages, viewerVisible, pageTags.
 *  - save flow: addPageTag/removePageTag → POST /api/comics/pages/tag|untag
 *    then re-reads page tags via GET /api/fileinfo.
 *  - navigatePage(±1) → loads tags for the new page.
 *  - dropTagOnComic(tag, comic) → fetches detail, tags every page sequentially.
 *  - closeViewer → resets all viewer state.
 * ═══════════════════════════════════════════════════════════════ */

interface CapturedCall {
  url: string
  method: string
  body?: unknown
}

let calls: CapturedCall[] = []
let wrapper: VueWrapper | null = null

const COMIC_LIST = [
  { id: 1, title: 'Comic A', cover: null, source: 'r34', page_count: 2 },
  { id: 2, title: 'Comic B', cover: null, source: 'dan', page_count: 1 },
]

const COMIC_DETAIL = {
  id: 1,
  title: 'Comic A',
  cover: null,
  pages: [
    { page_number: 1, path: 'Comics/A/01.png' },
    { page_number: 2, path: 'Comics/A/02.png' },
  ],
}

const CATEGORIES: CategoryVm[] = [
  { name: 'general', color: '#cccccc', members: ['tag1', 'tag2', 'landscape'] },
  { name: 'artist', color: '#ff4444', members: ['artist_x'] },
]

function jsonResponse(data: unknown): Response {
  return { ok: true, json: async () => data } as unknown as Response
}

function errorResponse(status: number, msg: string): Response {
  return { ok: false, status, json: async () => ({ error: msg }) } as unknown as Response
}

function installFetchMock(): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(init.body as string) as Record<string, unknown> : undefined
    calls.push({ url, method, body })

    if (url === '/api/comics/list' && method === 'GET') {
      return jsonResponse(COMIC_LIST)
    }
    if (url === '/api/comics/get' && method === 'POST') {
      return jsonResponse(COMIC_DETAIL)
    }
    if (url.startsWith('/api/fileinfo') && method === 'GET') {
      // Simulate tags for the first page, empty for the second.
      const u = new URL(url, 'http://localhost')
      const path = u.searchParams.get('path') ?? ''
      const tags = path.includes('01.png') ? 'tag1,tag2' : ''
      return jsonResponse({ db_tags: tags })
    }
    if (url === '/api/comics/pages/tag' && method === 'POST') {
      return jsonResponse({ ok: true })
    }
    if (url === '/api/comics/pages/untag' && method === 'POST') {
      return jsonResponse({ ok: true })
    }
    return errorResponse(404, `unexpected: ${url}`)
  }))
}

function setupComposable(): UseComicsTaggingReturn {
  let result!: UseComicsTaggingReturn
  wrapper = mount(defineComponent({
    setup() {
      result = useComicsTagging({
        categories: () => CATEGORIES,
        dragTag: () => '',
      })
      return () => ''
    },
  }), {
    global: { plugins: [i18n] },
  })
  return result
}

beforeEach(() => {
  calls = []
  installFetchMock()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('useComicsTagging — loadComics', () => {
  it('fetches GET /api/comics/list and populates comics + snapshots categories', async () => {
    const c = setupComposable()

    expect(c.comics.value).toHaveLength(0)
    expect(c.comicsLoading.value).toBe(false)

    await c.loadComics()
    await flushPromises()

    expect(c.comics.value).toHaveLength(2)
    expect(c.comics.value[0]!.title).toBe('Comic A')
    expect(c.comicsError.value).toBe('')
    expect(c.comicsLoading.value).toBe(false)
    // GET /api/comics/list was called.
    expect(calls.some(c => c.url === '/api/comics/list' && c.method === 'GET')).toBe(true)
  })

  it('network error → comicsError populated, comics empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'server down' }) }) as unknown as Response))
    const c = setupComposable()

    await c.loadComics()
    await flushPromises()

    expect(c.comics.value).toHaveLength(0)
    expect(c.comicsError.value).toContain('server down')
    expect(c.comicsLoading.value).toBe(false)
  })
})

describe('useComicsTagging — openComic', () => {
  it('fetches POST /api/comics/get + GET /api/fileinfo, opens viewer with pages and tags', async () => {
    const c = setupComposable()

    await c.openComic(COMIC_LIST[0]!)
    await flushPromises()

    expect(c.selectedComic.value).not.toBeNull()
    expect(c.selectedComic.value!.id).toBe(1)
    expect(c.comicPages.value).toHaveLength(2)
    expect(c.currentPageIndex.value).toBe(0)
    expect(c.viewerVisible.value).toBe(true)
    // First page tags loaded from /api/fileinfo.
    expect(c.pageTags.value['Comics/A/01.png']).toEqual(['tag1', 'tag2'])
    expect(c.currentPageTags.value).toEqual(['tag1', 'tag2'])
    // /api/comics/get + /api/fileinfo called.
    expect(calls.some(c => c.url === '/api/comics/get' && c.method === 'POST')).toBe(true)
    expect(calls.some(c => c.url.startsWith('/api/fileinfo') && c.method === 'GET')).toBe(true)
  })
})

describe('useComicsTagging — navigatePage', () => {
  it('navigating right loads tags for the next page', async () => {
    const c = setupComposable()
    await c.openComic(COMIC_LIST[0]!)
    await flushPromises()

    expect(c.currentPageIndex.value).toBe(0)

    await c.navigatePage(1)
    await flushPromises()

    expect(c.currentPageIndex.value).toBe(1)
    // Second page has no tags.
    expect(c.pageTags.value['Comics/A/02.png']).toEqual([])
    expect(c.currentPageTags.value).toEqual([])
  })

  it('navigating past bounds is a no-op', async () => {
    const c = setupComposable()
    await c.openComic(COMIC_LIST[0]!)
    await flushPromises()

    // Already at index 0 — going left should not change.
    await c.navigatePage(-1)
    expect(c.currentPageIndex.value).toBe(0)

    // Navigate to last page, then try to go past.
    await c.navigatePage(1)
    await c.navigatePage(1)
    expect(c.currentPageIndex.value).toBe(1) // max index for 2 pages
    await c.navigatePage(1)
    expect(c.currentPageIndex.value).toBe(1) // no change
  })
})

describe('useComicsTagging — addPageTag / removePageTag', () => {
  it('addPageTag POSTs /api/comics/pages/tag then re-reads tags', async () => {
    const c = setupComposable()
    await c.openComic(COMIC_LIST[0]!)
    await flushPromises()

    c.addPageTag('new_tag')
    await flushPromises()

    // POST /api/comics/pages/tag was called.
    const tagCall = calls.find(c => c.url === '/api/comics/pages/tag' && c.method === 'POST')
    expect(tagCall).toBeDefined()
    expect(tagCall!.body).toEqual({ path: 'Comics/A/01.png', tag: 'new_tag', source: '' })

    // Tag search cleared after add.
    expect(c.tagSearch.value).toBe('')
  })

  it('addPageTag with a known category tag sends source=manual', async () => {
    const c = setupComposable()
    await c.loadComics() // snapshots comicCategories
    await c.openComic(COMIC_LIST[0]!)
    await flushPromises()

    c.addPageTag('tag1') // in general category
    await flushPromises()

    const tagCall = calls.find(c => c.url === '/api/comics/pages/tag' && c.method === 'POST')
    expect(tagCall).toBeDefined()
    expect(tagCall!.body).toEqual({ path: 'Comics/A/01.png', tag: 'tag1', source: 'manual' })
  })

  it('removePageTag POSTs /api/comics/pages/untag', async () => {
    const c = setupComposable()
    await c.openComic(COMIC_LIST[0]!)
    await flushPromises()

    c.removePageTag('tag1')
    await flushPromises()

    const untagCall = calls.find(c => c.url === '/api/comics/pages/untag' && c.method === 'POST')
    expect(untagCall).toBeDefined()
    expect(untagCall!.body).toEqual({ path: 'Comics/A/01.png', tag: 'tag1' })
  })

  it('empty/whitespace tag is ignored', async () => {
    const c = setupComposable()
    await c.openComic(COMIC_LIST[0]!)
    await flushPromises()

    const tagCallsBefore = calls.filter(c => c.url === '/api/comics/pages/tag').length
    c.addPageTag('   ')
    await flushPromises()
    expect(calls.filter(c => c.url === '/api/comics/pages/tag').length).toBe(tagCallsBefore)
  })
})

describe('useComicsTagging — filteredSuggestions', () => {
  it('searching matches category members case-insensitively, max 12', async () => {
    const c = setupComposable()

    c.tagSearch.value = 'tag'
    await flushPromises()

    expect(c.filteredSuggestions.value).toEqual([
      { name: 'tag1' },
      { name: 'tag2' },
    ])

    c.tagSearch.value = 'ARTIST'
    await flushPromises()
    expect(c.filteredSuggestions.value).toEqual([
      { name: 'artist_x' },
    ])

    c.tagSearch.value = ''
    await flushPromises()
    expect(c.filteredSuggestions.value).toEqual([])
  })
})

describe('useComicsTagging — dropTagOnComic', () => {
  it('fetches comic detail, then POSTs /api/comics/pages/tag for every page', async () => {
    const c = setupComposable()

    await c.dropTagOnComic('drop_tag', COMIC_LIST[0]!)
    await flushPromises()

    // /api/comics/get called once for detail.
    const getCall = calls.filter(c => c.url === '/api/comics/get' && c.method === 'POST')
    expect(getCall).toHaveLength(1)

    // Two pages → two tag calls.
    const tagCalls = calls.filter(c => c.url === '/api/comics/pages/tag' && c.method === 'POST')
    expect(tagCalls).toHaveLength(2)
    expect(tagCalls[0]!.body).toEqual({ path: 'Comics/A/01.png', tag: 'drop_tag', source: '' })
    expect(tagCalls[1]!.body).toEqual({ path: 'Comics/A/02.png', tag: 'drop_tag', source: '' })

    // Saving flag reset.
    expect(c.saving.value).toBe(false)
  })

  it('empty tag is a no-op', async () => {
    const c = setupComposable()
    const callsBefore = calls.length

    await c.dropTagOnComic('', COMIC_LIST[0]!)
    await flushPromises()

    expect(calls.length).toBe(callsBefore)
  })
})

describe('useComicsTagging — closeViewer', () => {
  it('resets all viewer state', async () => {
    const c = setupComposable()
    await c.openComic(COMIC_LIST[0]!)
    await flushPromises()

    expect(c.viewerVisible.value).toBe(true)
    expect(c.selectedComic.value).not.toBeNull()

    c.closeViewer()

    expect(c.viewerVisible.value).toBe(false)
    expect(c.selectedComic.value).toBeNull()
    expect(c.comicPages.value).toHaveLength(0)
    expect(c.currentPageIndex.value).toBe(0)
    expect(c.pageTags.value).toEqual({})
    expect(c.tagSearch.value).toBe('')
  })
})
