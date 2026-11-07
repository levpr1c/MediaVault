import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { useFileFilters, type UseFileFiltersReturn } from '../content-mgmt/composables/useFileFilters'

/* ═══════════════════════════════════════════════════════════════
 * useFileFilters — серверные фильтры/сортировка/пагинация галереи.
 * Комposable ходит сырым fetch → мокаем глобальный fetch идиомой
 * репозитория: vi.stubGlobal + vi.unstubAllGlobals.
 *
 * Контракт:
 *  - fetchGallery → GET /api/gallery?page&per_page&folders&sort&comics_scope[&q][&untagged];
 *  - comics_scope=exclude всегда: страницы комиксов отсекаются на сервере
 *    (по таблице comic_pages), поэтому никакой тумблер этого таба их не вернёт;
 *  - q попадает в запрос только когда непустой (trim);
 *  - untagged=true только когда noTagsOnly;
 *  - per_page клампится сверху до 200; legacy 0 проходит как 0;
 *  - поиск дебаунсится на 300ms и сбрасывает страницу на 1;
 *  - ответ маппится: files/total/pages → refs (никакого клиентского
 *    слайсинга/фильтрации — сервер присылает готовую страницу).
 * ═══════════════════════════════════════════════════════════════ */

interface CapturedCall {
  url: string
  method: string
}

let calls: CapturedCall[] = []
let wrapper: VueWrapper | null = null

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Мок fetch с маршрутизацией по handler'у; каждый вызов пишется в calls. */
function installFetch(handler: (url: string) => Response): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({ url, method: 'GET' })
    return handler(url)
  }))
}

const GALLERY_BODY = {
  files: [
    { path: 'pgseed-a.jpg', name: 'a.jpg', tags: 'cat', type: 'image', width: 10, height: 20, mtime: 1, fetched: false },
    { path: 'pgseed-b.webm', name: 'b.webm', tags: '', type: 'video', width: 30, height: 40, mtime: 2, fetched: true },
  ],
  total: 42,
  page: 1,
  per_page: 30,
  pages: 5,
}

function galleryHandler(url: string): Response {
  if (url.startsWith('/api/gallery')) return jsonResponse(GALLERY_BODY)
  return jsonResponse({ error: 'unexpected' }, 404)
}

/** Монтирует пустой компонент-хост, чтобы сработали watch/onBeforeUnmount. */
function setupComposable(): UseFileFiltersReturn {
  let result!: UseFileFiltersReturn
  wrapper = mount(defineComponent({
    setup() {
      result = useFileFilters()
      return () => ''
    },
  }))
  return result
}

function galleryUrls(): string[] {
  return calls.filter(c => c.url.startsWith('/api/gallery')).map(c => c.url)
}

function lastGalleryUrl(): string {
  const urls = galleryUrls()
  expect(urls.length, 'expected at least one /api/gallery call').toBeGreaterThan(0)
  return urls[urls.length - 1]!
}

function galleryParam(name: string): string {
  return new URL(lastGalleryUrl(), 'http://localhost').searchParams.get(name) ?? ''
}

/** localStorage в этом vitest-окружении отсутствует — ин-мемори заглушка (как в TagManagerPageSize.test.ts). */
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

beforeEach(() => {
  calls = []
  vi.stubGlobal('localStorage', makeMemoryStorage())
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useFileFilters — параметры запроса', () => {
  it('fetchGallery строит /api/gallery с дефолтами page=1&per_page=30&folders&sort=name', async () => {
    installFetch(galleryHandler)
    const filters = setupComposable()

    await filters.fetchGallery()
    await flushPromises()

    expect(lastGalleryUrl()).toBe(
      '/api/gallery?page=1&per_page=30&folders=gallery%2Cdownloads&sort=name&comics_scope=exclude',
    )
  })

  /* Comic pages live in `comic_pages`, not in `source_site`, so the scope is a
     server filter and it is on EVERY request — see the module header. */
  it('comics_scope=exclude is never omitted, and the untagged switch keeps it', async () => {
    installFetch(galleryHandler)
    const filters = setupComposable()
    await filters.fetchGallery()
    await flushPromises()
    expect(galleryParam('comics_scope')).toBe('exclude')

    filters.noTagsOnly.value = true
    await flushPromises()
    expect(galleryParam('comics_scope')).toBe('exclude')
    expect(galleryParam('untagged')).toBe('true')
  })

  it('q попадает в запрос только когда непустой и обрезан по краям', async () => {
    vi.useFakeTimers()
    installFetch(galleryHandler)
    const filters = setupComposable()
    await filters.fetchGallery()
    await flushPromises()

    filters.fileSearch.value = '  cat  '
    await flushPromises()
    vi.advanceTimersByTime(299)
    await flushPromises()
    expect(galleryUrls()).toHaveLength(1) // debounce ещё не истёк

    vi.advanceTimersByTime(1)
    await flushPromises()
    expect(lastGalleryUrl()).toContain('q=cat')

    // Пустой (после trim) q не отправляется вовсе.
    filters.fileSearch.value = '   '
    await flushPromises()
    vi.advanceTimersByTime(300)
    await flushPromises()
    expect(lastGalleryUrl()).not.toContain('q=')
  })

  it('untagged=true уходит только при noTagsOnly', async () => {
    installFetch(galleryHandler)
    const filters = setupComposable()
    await filters.fetchGallery()
    await flushPromises()
    expect(lastGalleryUrl()).not.toContain('untagged')

    filters.noTagsOnly.value = true
    await flushPromises()
    expect(lastGalleryUrl()).toContain('untagged=true')
  })

  it('sort прокидывается как есть (passthrough)', async () => {
    installFetch(galleryHandler)
    const filters = setupComposable()
    await filters.fetchGallery()
    await flushPromises()

    filters.sortBy.value = 'oldest'
    await flushPromises()
    expect(lastGalleryUrl()).toContain('sort=oldest')
  })

  it('per_page клампится до 200; legacy 0 проходит как 0', async () => {
    installFetch(galleryHandler)
    const filters = setupComposable()

    filters.pageSize.value = 250
    await filters.fetchGallery()
    await flushPromises()
    expect(galleryParam('per_page')).toBe('200')

    filters.pageSize.value = 0
    await filters.fetchGallery()
    await flushPromises()
    expect(galleryParam('per_page')).toBe('0')
  })
})

describe('useFileFilters — переходы страниц', () => {
  it('goToPage перезапрашивает с новой страницей и клампится к totalPages', async () => {
    installFetch(galleryHandler)
    const filters = setupComposable()
    await filters.fetchGallery()
    await flushPromises()
    expect(filters.totalPages.value).toBe(5)

    filters.goToPage(2)
    await flushPromises()
    expect(lastGalleryUrl()).toContain('page=2')

    filters.goToPage(99)
    await flushPromises()
    expect(filters.page.value).toBe(5)
    expect(lastGalleryUrl()).toContain('page=5')
  })

  it('поиск сбрасывает страницу на 1 перед дебаунс-запросом', async () => {
    vi.useFakeTimers()
    installFetch(galleryHandler)
    const filters = setupComposable()
    await filters.fetchGallery()
    await flushPromises()

    filters.goToPage(3)
    await flushPromises()
    expect(filters.page.value).toBe(3)

    filters.fileSearch.value = 'dog'
    await flushPromises()
    vi.advanceTimersByTime(300)
    await flushPromises()
    expect(filters.page.value).toBe(1)
    expect(lastGalleryUrl()).toContain('page=1')
    expect(lastGalleryUrl()).toContain('q=dog')
  })
})

describe('useFileFilters — маппинг ответа', () => {
  it('files/total/pages из ответа попадают в refs без клиентского слайсинга', async () => {
    installFetch(galleryHandler)
    const filters = setupComposable()

    await filters.fetchGallery()
    await flushPromises()

    expect(filters.files.value).toHaveLength(GALLERY_BODY.files.length)
    expect(filters.files.value.map(f => f.path)).toEqual(['pgseed-a.jpg', 'pgseed-b.webm'])
    expect(filters.total.value).toBe(42)
    expect(filters.totalPages.value).toBe(5)
    expect(filters.loading.value).toBe(false)
    expect(filters.loadError.value).toBe('')
  })

  it('не-ok ответ → текст ошибки в loadError, файлы не тронуты', async () => {
    installFetch(() => new Response('boom', { status: 500 }))
    const filters = setupComposable()

    await filters.fetchGallery()
    await flushPromises()

    expect(filters.loadError.value).toContain('500')
    expect(filters.files.value).toHaveLength(0)
    expect(filters.loading.value).toBe(false)
  })
})
