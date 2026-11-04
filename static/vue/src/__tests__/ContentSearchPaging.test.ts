/**
 * Sparse paging contract for useSearch.
 *
 * Pins the fix for the "endless /api/content-mgmt/search" storm: a far page
 * jump must cost ONE request (at most a handful), never a sequential walk of
 * every page in between, and the paginator must expose the server-reported
 * hypothetical page count.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useSearch } from '../mediavault/hooks/useSearch'

const TOTAL = 3600
const PER_API = 100

function item(id: number) {
  return { id, preview_url: `https://example.com/${id}.jpg`, file_count: 1 }
}

/** Stub /api/content-mgmt/search: page N → items [(N-1)*100+1 .. N*100] */
function stubServer(): ReturnType<typeof vi.fn> {
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (!u.includes('/api/content-mgmt/search')) {
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
    }
    const page = Number(new URL(u, 'http://x').searchParams.get('page') || '1')
    const start = (page - 1) * PER_API
    const results = Array.from({ length: PER_API }, (_, i) => item(start + i + 1))
      .filter((r) => r.id <= TOTAL)
    return Promise.resolve({
      ok: true,
      json: async () => ({
        results: { rule34: { results, total: TOTAL } },
        total: TOTAL,
        cat_colors: {},
      }),
    })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('useSearch — sparse paging', () => {
  beforeEach(() => {
    ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn(), close: vi.fn() }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('search fetches one page and exposes the hypothetical page count', async () => {
    const fetchFn = stubServer()
    const s = useSearch()
    s.setSelectedSites(['r34'])
    await s.search('big_ass')

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(s.pageItems.value.length).toBe(30)
    expect(s.pageItems.value[0].id).toBe(1)
    expect(s.totalPages.value).toBe(TOTAL / 30)
  })

  it('a far jump costs ONE request and lands on the right slice', async () => {
    const fetchFn = stubServer()
    const s = useSearch()
    s.setSelectedSites(['r34'])
    await s.search('big_ass')
    fetchFn.mockClear()

    await s.goToPage(30)
    // page 30 at 30/page starts at index 870 → api page 9, offset 70.
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(s.currentPage.value).toBe(30)
    expect(s.pageItems.value.length).toBe(30)
    expect(s.pageItems.value[0].id).toBe(871)
    expect(s.pageItems.value[29].id).toBe(900)

    fetchFn.mockClear()
    await s.goToPage(120)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(s.pageItems.value[0].id).toBe(3571)
  })

  it('re-visiting a cached page issues no request', async () => {
    const fetchFn = stubServer()
    const s = useSearch()
    s.setSelectedSites(['r34'])
    await s.search('big_ass')
    await s.goToPage(30)
    fetchFn.mockClear()

    await s.goToPage(30)
    await s.goToPage(30)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('page size change re-slices the cache instead of re-searching', async () => {
    const fetchFn = stubServer()
    const s = useSearch()
    s.setSelectedSites(['r34'])
    await s.search('big_ass')
    fetchFn.mockClear()

    s.setPageSize(90)
    await s.goToPage(1)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(s.pageItems.value.length).toBe(90)
    expect(s.totalPages.value).toBe(TOTAL / 90)
  })

  it('stops at an empty API page instead of looping', async () => {
    const fn = vi.fn((url: string | URL | Request) => {
      const u = String(url)
      const page = Number(new URL(u, 'http://x').searchParams.get('page') || '1')
      const results = page === 1 ? Array.from({ length: 10 }, (_, i) => item(i + 1)) : []
      return Promise.resolve({
        ok: true,
        json: async () => ({
          results: { rule34: { results, total: 1000 } },
          // Server claims a lot more than it can deliver — the jump must stop
          // on the first empty page, not walk the rest of the range.
          total: 1000,
          cat_colors: {},
        }),
      })
    })
    vi.stubGlobal('fetch', fn)

    const s = useSearch()
    s.setSelectedSites(['r34'])
    await s.search('tiny')
    fn.mockClear()
    await s.goToPage(2)

    expect(s.pageItems.value.length).toBe(0)
    expect(fn.mock.calls.length).toBeLessThanOrEqual(2)
  })
})
