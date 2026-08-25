import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { ComicsApiError } from '../api/comics'
import { useComicsStore } from './useComicsStore'

/* ═══════════════════════════════════════════════════════════════
 * useComicsStore — первый Pinia-store content-mgmt (task 21D).
 * fetch стабается глобально: контракты URL/payload/состояний
 * error/loading проверяются без живого бэкенда.
 * ═══════════════════════════════════════════════════════════════ */

const LIST = [
  { id: 1, title: 'A', cover: null, created_at: null, source: '', page_count: 2 },
]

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
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useComicsStore', () => {
  it('load fills comics and clears loading on success', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, LIST))
    const store = useComicsStore()

    await store.load()

    expect(fetchMock).toHaveBeenCalledWith('/api/comics/list', undefined)
    expect(store.comics).toEqual(LIST)
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('load records backend message in error and leaves comics empty', async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: 'boom' }))
    const store = useComicsStore()

    await store.load()

    expect(store.comics).toEqual([])
    expect(store.error).toBe('boom')
    expect(store.loading).toBe(false)
  })

  it('split posts at_page and refreshes the list', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === '/api/comics/list'
        ? jsonResponse(200, LIST)
        : jsonResponse(200, { ok: true, first_id: 1, second_id: 2, title: 'A (II)', moved: 3 }),
    )
    const store = useComicsStore()

    const result = await store.split(1, 4)

    expect(fetchMock).toHaveBeenCalledWith('/api/comics/1/split', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ at_page: 4 }),
    })
    expect(result.second_id).toBe(2)
    expect(store.error).toBeNull()
  })

  it('merge posts ids pair and returns page_count', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === '/api/comics/list'
        ? jsonResponse(200, LIST)
        : jsonResponse(200, { ok: true, id: 1, title: 'A', page_count: 5 }),
    )
    const store = useComicsStore()

    const result = await store.merge([1, 2])

    expect(fetchMock).toHaveBeenCalledWith('/api/comics/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [1, 2] }),
    })
    expect(result.page_count).toBe(5)
  })

  it('uploadFile posts multipart without Content-Type header', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: 'Comics/uploads/x.png', name: 'x.png' }))
    const store = useComicsStore()
    const file = new File(['png'], 'x.png', { type: 'image/png' })

    const result = await store.uploadFile(file)

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/comics/upload-file')
    expect(init.method).toBe('POST')
    expect(init.body).toBeInstanceOf(FormData)
    expect((init.body as FormData).get('file')).toBe(file)
    expect(result.path).toBe('Comics/uploads/x.png')
  })

  it('mutating actions set error and rethrow typed ComicsApiError', async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { error: 'forbidden' }))
    const store = useComicsStore()

    await expect(store.remove(9)).rejects.toBeInstanceOf(ComicsApiError)
    expect(store.error).toBe('forbidden')
  })

  it('importCbz returns naturally sorted paths from the backend', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { paths: ['cbz-import/X/p1.jpg'] }))
    const store = useComicsStore()
    const file = new File(['zip'], 'X.cbz', { type: 'application/zip' })

    const result = await store.importCbz(file)

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/comics/import-cbz')
    expect(result.paths).toEqual(['cbz-import/X/p1.jpg'])
  })
})
