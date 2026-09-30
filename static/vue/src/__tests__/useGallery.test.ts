import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'
import {
  GALLERY_FETCHED_KEY,
  GALLERY_FOLDERS_KEY,
  GALLERY_SORT_CYCLE,
  GALLERY_SORT_KEY,
  hasNonMetaTags,
  isItemFetched,
} from '../mediavault/stores/useGallery'

/* ═══════════════════════════════════════════════════════════════
 * useGallery — Pinia-стор Vue-галереи (W2-T7, foundation todos 8-12).
 * fetch стабается глобально: контракт URL/params, маппинг
 * {files,total,pages}, error без затирания items, abort-ordering,
 * URL round-trip (page&pics&mode&q&folders&board), reset.
 * Структура зеркалит useComicsStore.test.ts (ближайший store-тест).
 * ═══════════════════════════════════════════════════════════════ */

const ITEM_A: GalleryItem = {
  path: 'gallery/a.jpg',
  name: 'a.jpg',
  tags: 'cat',
  type: 'image',
  width: 100,
  height: 200,
  mtime: 1700000001,
}

const ITEM_B: GalleryItem = {
  path: 'gallery/b.jpg',
  name: 'b.jpg',
  tags: 'dog',
  type: 'image',
  width: 300,
  height: 150,
  mtime: 1700000002,
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const fetchMock = vi.fn()

beforeEach(() => {
  setActivePinia(createPinia())
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  window.history.replaceState({}, '', '/')
  window.localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.history.replaceState({}, '', '/')
})

describe('useGallery — дефолты', () => {
  it('стартует с пустых items и дефолтов flow/all/page 1', () => {
    const store = useGallery()

    expect(store.items).toEqual([])
    expect(store.total).toBe(0)
    expect(store.page).toBe(1)
    expect(store.perPage).toBe(30)
    expect(store.query).toBe('')
    expect(store.folders).toEqual(['all'])
    expect(store.board).toBe('all')
    expect(store.mode).toBe('flow')
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })
})

describe('useGallery — fetchPage', () => {
  it('маппит {files,total,pages} и шлёт page/per_page/q/folders', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { files: [ITEM_A], total: 42, pages: 2 }))
    const store = useGallery()
    store.setFolders(['gallery'])
    store.setPage(2)

    await store.fetchPage()

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/api/gallery?')
    expect(url).toContain('page=2')
    expect(url).toContain('per_page=30')
    expect(url).toContain('folders=gallery')
    expect(store.items).toEqual([ITEM_A])
    expect(store.total).toBe(42)
    expect(store.pages).toBe(2)
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('q уходит только когда непустой; folders=all не уходит', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { files: [], total: 0, pages: 1 }))
    const store = useGallery()

    await store.fetchPage()

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).not.toContain('q=')
    expect(url).not.toContain('folders=')
  })

  it('сетевая ошибка пишет error и НЕ затирает items', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { files: [ITEM_A], total: 1, pages: 1 }))
    const store = useGallery()
    await store.fetchPage()
    expect(store.items).toEqual([ITEM_A])

    fetchMock.mockRejectedValueOnce(new Error('down'))
    await store.fetchPage()

    expect(store.error).toBe('down')
    expect(store.items).toEqual([ITEM_A])
    expect(store.loading).toBe(false)
  })

  it('медленный первый fetch, разрешённый последним, НЕ перезаписывает', async () => {
    let resolveFirst!: (r: Response) => void
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((res) => { resolveFirst = res }),
    )
    fetchMock.mockImplementationOnce(async () =>
      jsonResponse(200, { files: [ITEM_B], total: 1, pages: 1 }),
    )
    const store = useGallery()

    const p1 = store.fetchPage()
    const p2 = store.fetchPage()
    resolveFirst(jsonResponse(200, { files: [ITEM_A], total: 1, pages: 1 }))
    await Promise.all([p1, p2])

    expect(store.items).toEqual([ITEM_B])
  })
})

describe('useGallery — сеттеры и сброс страницы', () => {
  it('setQuery/setFolders/setBoard сбрасывают page в 1', () => {
    const store = useGallery()
    store.setPage(3)
    expect(store.page).toBe(3)

    store.setQuery('cat')
    expect(store.query).toBe('cat')
    expect(store.page).toBe(1)

    store.setPage(3)
    store.setFolders(['gallery', 'downloads'])
    expect(store.folders).toEqual(['gallery', 'downloads'])
    expect(store.page).toBe(1)

    store.setPage(3)
    store.setBoard('danbooru')
    expect(store.board).toBe('danbooru')
    expect(store.page).toBe(1)
  })

  it('setPage клампится к >= 1; setMode не трогает page', () => {
    const store = useGallery()
    store.setPage(0)
    expect(store.page).toBe(1)

    store.setPage(4)
    store.setMode('grid')
    expect(store.mode).toBe('grid')
    expect(store.page).toBe(4)
  })
})

describe('useGallery — URL-синк', () => {
  it('set → URL содержит page&pics&mode&q&folders&board', () => {
    const store = useGallery()
    store.setPerPage(50)
    store.setMode('grid')
    store.setFolders(['gallery', 'downloads'])
    store.setBoard('danbooru')
    store.setPage(3)

    const qs = new URLSearchParams(window.location.search)
    expect(qs.get('page')).toBe('3')
    expect(qs.get('pics')).toBe('50')
    expect(qs.get('mode')).toBe('grid')
    expect(qs.get('folders')).toBe('gallery,downloads')
    expect(qs.get('board')).toBe('danbooru')
  })

  it('query пишется в URL с дебаунсом 150мс', () => {
    vi.useFakeTimers()
    const store = useGallery()

    store.setQuery('cat')
    expect(window.location.search).not.toContain('q=')

    vi.advanceTimersByTime(150)
    expect(new URLSearchParams(window.location.search).get('q')).toBe('cat')
  })

  it('fresh store читает URL при монтировании', () => {
    window.history.replaceState(
      {},
      '',
      '/?page=3&pics=50&mode=grid&q=cat&folders=gallery%2Cdownloads&board=danbooru',
    )
    setActivePinia(createPinia())
    const store = useGallery()

    expect(store.page).toBe(3)
    expect(store.perPage).toBe(50)
    expect(store.mode).toBe('grid')
    expect(store.query).toBe('cat')
    expect(store.folders).toEqual(['gallery', 'downloads'])
    expect(store.board).toBe('danbooru')
  })
})

describe('useGallery — reset', () => {
  it('чистит items/фильтры/пагинацию/error', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { files: [ITEM_A], total: 1, pages: 1 }))
    const store = useGallery()
    store.setPage(2)
    store.setBoard('danbooru')
    store.setMode('grid')
    await store.fetchPage()
    fetchMock.mockRejectedValueOnce(new Error('x'))
    await store.fetchPage()
    expect(store.error).not.toBeNull()

    store.reset()

    expect(store.items).toEqual([])
    expect(store.total).toBe(0)
    expect(store.page).toBe(1)
    expect(store.perPage).toBe(30)
    expect(store.query).toBe('')
    expect(store.folders).toEqual(['all'])
    expect(store.board).toBe('all')
    expect(store.mode).toBe('flow')
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })
})

describe('useGallery — sort (W2-T8)', () => {
  it('дефолт name; setSort сбрасывает page и пишет sort в URL', () => {
    const store = useGallery()
    expect(store.sort).toBe('name')

    store.setPage(3)
    store.setSort('newest')
    expect(store.sort).toBe('newest')
    expect(store.page).toBe(1)
    expect(new URLSearchParams(window.location.search).get('sort')).toBe('newest')

    store.setSort('name')
    expect(new URLSearchParams(window.location.search).has('sort')).toBe(false)
  })

  it('неизвестное значение фолбэчится в name (паритет с сервером)', () => {
    const store = useGallery()
    store.setSort('bogus')
    expect(store.sort).toBe('name')
  })

  it('sort уходит в query fetchPage (включая дефолтный name)', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { files: [ITEM_A], total: 1, pages: 1 }))
    const store = useGallery()
    store.setSort('oldest')

    await store.fetchPage()

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('sort=oldest')

    fetchMock.mockClear()
    fetchMock.mockResolvedValue(jsonResponse(200, { files: [ITEM_A], total: 1, pages: 1 }))
    store.setSort('name')
    await store.fetchPage()
    const [url2] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url2).toContain('sort=name')
  })

  it('слайсы page 1 и page 2 не пересекаются', async () => {
    const itemC: GalleryItem = { ...ITEM_A, path: 'gallery/c.jpg', name: 'c.jpg' }
    const itemD: GalleryItem = { ...ITEM_B, path: 'gallery/d.jpg', name: 'd.jpg' }
    fetchMock.mockImplementation((url: string) => {
      const u = new URL(url, 'http://localhost')
      const pageNum = Number(u.searchParams.get('page'))
      if (pageNum === 1)
        return Promise.resolve(jsonResponse(200, { files: [ITEM_A, ITEM_B], total: 4, pages: 2 }))
      return Promise.resolve(jsonResponse(200, { files: [itemC, itemD], total: 4, pages: 2 }))
    })
    const store = useGallery()

    store.setPage(1)
    await store.fetchPage()
    const page1 = store.items.map((i) => i.path)

    store.setPage(2)
    await store.fetchPage()
    const page2 = store.items.map((i) => i.path)

    expect(page1).toHaveLength(2)
    expect(page2).toHaveLength(2)
    expect(page1.filter((p) => page2.includes(p))).toEqual([])
    const [lastUrl] = fetchMock.mock.calls.at(-1) as [string, RequestInit]
    expect(lastUrl).toContain('page=2')
  })

  it('per_page=999 клампится к серверному капу 200', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { files: [], total: 0, pages: 1 }))
    const store = useGallery()
    store.setPerPage(999)
    expect(store.perPage).toBe(200)

    await store.fetchPage()

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('per_page=200')
  })

  it('fresh store читает sort из URL; reset возвращает name', () => {
    window.history.replaceState({}, '', '/?sort=newest')
    setActivePinia(createPinia())
    const store = useGallery()
    expect(store.sort).toBe('newest')

    store.setSort('oldest')
    store.reset()
    expect(store.sort).toBe('name')
    expect(new URLSearchParams(window.location.search).has('sort')).toBe(false)
  })
})

describe('useGallery — boards (W4-T18)', () => {
  it('board=all: site= не уходит; site_counts маппится в siteCounts', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        files: [ITEM_A],
        total: 8,
        pages: 1,
        site_counts: { danbooru: 5, rule34: 3 },
      }),
    )
    const store = useGallery()
    expect(store.siteCounts).toEqual({})

    await store.fetchPage()

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).not.toContain('site=')
    expect(store.siteCounts).toEqual({ danbooru: 5, rule34: 3 })
  })

  it('setBoard(x): fetchPage шлёт site=x', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { files: [], total: 0, pages: 1 }))
    const store = useGallery()
    store.setBoard('danbooru')

    await store.fetchPage()

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('site=danbooru')
  })

  it('ответ без site_counts → siteCounts {} (fallback до лендинга todo 17)', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        files: [],
        total: 0,
        pages: 1,
        site_counts: { danbooru: 2 },
      }),
    )
    const store = useGallery()
    await store.fetchPage()
    expect(store.siteCounts).toEqual({ danbooru: 2 })

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { files: [], total: 0, pages: 1 }))
    await store.fetchPage()
    expect(store.siteCounts).toEqual({})
  })

  it('reset чистит siteCounts', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { files: [], total: 0, pages: 1, site_counts: { rule34: 1 } }),
    )
    const store = useGallery()
    await store.fetchPage()
    expect(store.siteCounts).toEqual({ rule34: 1 })

    store.reset()
    expect(store.siteCounts).toEqual({})
  })
})

describe('useGallery — fetched predicate (W6-T24)', () => {
  it('tagged → true; пусто/whitespace → false', () => {
    expect(hasNonMetaTags('cat')).toBe(true)
    expect(hasNonMetaTags('cat, dog')).toBe(true)
    expect(hasNonMetaTags('')).toBe(false)
    expect(hasNonMetaTags('   ')).toBe(false)
    expect(hasNonMetaTags(', ,')).toBe(false)
  })

  it('meta-only (sound/animated/photo/video/gif) → false', () => {
    for (const meta of ['sound', 'animated', 'photo', 'video', 'gif']) {
      expect(hasNonMetaTags(meta)).toBe(false)
    }
    expect(hasNonMetaTags('photo, video, animated')).toBe(false)
  })

  it('аспект-автотеги N:N → false; meta+real → true', () => {
    expect(hasNonMetaTags('16:9')).toBe(false)
    expect(hasNonMetaTags('3:4')).toBe(false)
    expect(hasNonMetaTags('photo, 16:9')).toBe(false)
    expect(hasNonMetaTags('photo, cat')).toBe(true)
    expect(hasNonMetaTags('16:9, dog')).toBe(true)
  })

  it('isItemFetched предпочитает готовый флаг сервера', () => {
    expect(isItemFetched({ ...ITEM_A, tags: '', fetched: true })).toBe(true)
    expect(isItemFetched({ ...ITEM_A, tags: 'cat', fetched: false })).toBe(false)
    expect(isItemFetched({ ...ITEM_A, tags: 'cat', fetched: undefined })).toBe(true)
    expect(isItemFetched({ ...ITEM_A, tags: 'photo', fetched: undefined })).toBe(false)
  })
})

describe('useGallery — fetchedOnly store (W6-T24)', () => {
  it('дефолт false; setFetched сбрасывает page и пишет fetched=1 в URL', () => {
    const store = useGallery()
    expect(store.fetchedOnly).toBe(false)

    store.setPage(3)
    store.setFetched(true)
    expect(store.fetchedOnly).toBe(true)
    expect(store.page).toBe(1)
    expect(new URLSearchParams(window.location.search).get('fetched')).toBe('1')

    store.setFetched(false)
    expect(store.fetchedOnly).toBe(false)
    expect(new URLSearchParams(window.location.search).has('fetched')).toBe(false)
  })

  it('fresh store читает fetched=1 из URL; reset чистит', () => {
    window.history.replaceState({}, '', '/?fetched=1')
    setActivePinia(createPinia())
    const store = useGallery()
    expect(store.fetchedOnly).toBe(true)

    store.reset()
    expect(store.fetchedOnly).toBe(false)
    expect(new URLSearchParams(window.location.search).has('fetched')).toBe(false)
  })

  it('localStorage: write on change, restore on setup, URL бьёт stored', () => {
    const store = useGallery()
    store.setFetched(true)
    expect(window.localStorage.getItem(GALLERY_FETCHED_KEY)).toBe('1')
    store.setFetched(false)
    expect(window.localStorage.getItem(GALLERY_FETCHED_KEY)).toBeNull()

    window.localStorage.setItem(GALLERY_FETCHED_KEY, '1')
    window.history.replaceState({}, '', '/')
    setActivePinia(createPinia())
    expect(useGallery().fetchedOnly).toBe(true)

    window.history.replaceState({}, '', '/?q=x')
    setActivePinia(createPinia())
    expect(useGallery().fetchedOnly).toBe(true)

    window.history.replaceState({}, '', '/?fetched=1')
    window.localStorage.removeItem(GALLERY_FETCHED_KEY)
    setActivePinia(createPinia())
    expect(useGallery().fetchedOnly).toBe(true)
  })

  it('private mode (localStorage throws) не роняет стор', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    try {
      setActivePinia(createPinia())
      const store = useGallery()
      expect(store.fetchedOnly).toBe(false)
      expect(() => store.setFetched(true)).not.toThrow()
      expect(store.fetchedOnly).toBe(true)
    } finally {
      getSpy.mockRestore()
      setSpy.mockRestore()
    }
  })
})

describe('useGallery — sort cycle + folders persist (W6-T24)', () => {
  it('цикл name→newest→oldest→name через GALLERY_SORT_CYCLE', () => {
    expect([...GALLERY_SORT_CYCLE]).toEqual(['name', 'newest', 'oldest'])
    const store = useGallery()
    const step = (): void => {
      const idx = GALLERY_SORT_CYCLE.indexOf(store.sort)
      store.setSort(GALLERY_SORT_CYCLE[(idx + 1) % GALLERY_SORT_CYCLE.length]!)
    }
    expect(store.sort).toBe('name')
    step()
    expect(store.sort).toBe('newest')
    step()
    expect(store.sort).toBe('oldest')
    step()
    expect(store.sort).toBe('name')
  })

  it('смена sort → page=1 в URL (omission при name)', () => {
    const store = useGallery()
    store.setPage(4)
    store.setSort('newest')
    expect(store.page).toBe(1)
    const qs = new URLSearchParams(window.location.search)
    expect(qs.get('sort')).toBe('newest')
    expect(qs.get('page')).toBeNull()
  })

  it('setFolders пишет mediavault_folder_filter; restore при отсутствии URL', () => {
    const store = useGallery()
    store.setFolders(['gallery', 'downloads'])
    expect(window.localStorage.getItem(GALLERY_FOLDERS_KEY)).toBe('gallery,downloads')

    window.history.replaceState({}, '', '/')
    setActivePinia(createPinia())
    expect(useGallery().folders).toEqual(['gallery', 'downloads'])

    window.history.replaceState({}, '', '/?folders=comics')
    setActivePinia(createPinia())
    expect(useGallery().folders).toEqual(['comics'])
  })

  it('setSort пишет mediavault_sort; restore при отсутствии URL', () => {
    const store = useGallery()
    store.setSort('oldest')
    expect(window.localStorage.getItem(GALLERY_SORT_KEY)).toBe('oldest')

    window.history.replaceState({}, '', '/')
    setActivePinia(createPinia())
    expect(useGallery().sort).toBe('oldest')
  })
})
