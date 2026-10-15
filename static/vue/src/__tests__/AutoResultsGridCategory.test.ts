import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import AutoResultsGrid, {
  resetAutoResultsCategoryCache,
} from '../content-mgmt/components/tagfetch/AutoResultsGrid.vue'
import type { AutoResultItem } from '../content-mgmt/components/tagfetch/auto-types'

/* GAP-4: card chips use server-verbatim colors (one cached GET
 * /api/categories per session; local map is fallback only) and the
 * lightbox open carries tags + _tagsByCategory (never drops them).
 * Server color is off-palette (#0a0b0c) to prove verbatim reuse. */

const MasonryWallStub = {
  name: 'MasonryWall',
  props: { items: { type: Array, required: true } },
  template: '<div class="masonry-stub"><template v-for="(it, i) in items" :key="i"><slot :item="it" /></template></div>',
}

function makeItem(partial: Partial<AutoResultItem> = {}): AutoResultItem {
  return {
    filename: 'file.jpg',
    rel_path: 'file.jpg',
    file_path: '/media/file.jpg',
    status: 'ok',
    thumbUrl: '/api/thumbnail?path=file.jpg',
    tags_by_category: { artist: ['picasso'], general: ['sky'] },
    ...partial,
  }
}

function mountGrid(results: AutoResultItem[]): VueWrapper {
  return mount(AutoResultsGrid, {
    props: { results },
    global: { plugins: [i18n], stubs: { MasonryWall: MasonryWallStub } },
    attachTo: document.body,
  })
}

function jsonResponse(data: unknown): Response {
  return { ok: true, json: async () => data } as unknown as Response
}

let lbOpen: ReturnType<typeof vi.fn>

beforeEach(() => {
  resetAutoResultsCategoryCache()
  lbOpen = vi.fn()
  Object.defineProperty(window, 'Lb', { value: { open: lbOpen }, configurable: true, writable: true })
  document.body.innerHTML = ''
})

afterEach(() => {
  resetAutoResultsCategoryCache()
  Object.defineProperty(window, 'Lb', { value: undefined, configurable: true, writable: true })
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GAP-4 AutoResultsGrid server-verbatim chip colors', () => {
  it('chip color comes from GET /api/categories (not the local map)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ categories: [{ name: 'artist', color: '#0a0b0c' }] })),
    )
    const w = mountGrid([makeItem()])
    await flushPromises()
    const picasso = w.findAll('.arg-chip').find((c) => c.text() === 'picasso')!
    // #0a0b0c → rgb(10, 11, 12); local artist fallback would be 255,68,68.
    expect(picasso.attributes('style') ?? '').toMatch(/10,\s*11,\s*12/)
    expect(picasso.attributes('style') ?? '').not.toMatch(/255,\s*68,\s*68/)
    w.unmount()
  })

  it('offline categories degrade to the local map (never uncolored-crash)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('down')
      }),
    )
    const w = mountGrid([makeItem()])
    await flushPromises()
    const picasso = w.findAll('.arg-chip').find((c) => c.text() === 'picasso')!
    expect(picasso.attributes('style') ?? '').toMatch(/255,\s*68,\s*68/)
    w.unmount()
  })

  it('one GET per session across remounts (no per-open fetch)', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ categories: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const w1 = mountGrid([makeItem()])
    await flushPromises()
    w1.unmount()
    const w2 = mountGrid([makeItem()])
    await flushPromises()
    w2.unmount()
    expect(
      fetchMock.mock.calls.filter((c: unknown[]) => String(c[0]).includes('/api/categories')),
    ).toHaveLength(1)
  })
})

describe('GAP-4 AutoResultsGrid lightbox open', () => {
  it('rows carry tags + _tagsByCategory (categories survive the open)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ categories: [] })))
    const w = mountGrid([makeItem({ tags: 'picasso, sky' })])
    await flushPromises()
    await w.find('.arg-card').trigger('click')
    expect(lbOpen).toHaveBeenCalledTimes(1)
    const items = lbOpen.mock.calls[0]![1] as Array<Record<string, unknown>>
    expect(items[0]!['tags']).toBe('picasso, sky')
    expect(items[0]!['_tagsByCategory']).toEqual({ artist: ['picasso'], general: ['sky'] })
    w.unmount()
  })

  it('flat tags derive a CSV fallback when the item has no tags string', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ categories: [] })))
    const bare = makeItem({ tags: undefined })
    const w = mountGrid([bare])
    await flushPromises()
    await w.find('.arg-card').trigger('click')
    const items = lbOpen.mock.calls[0]![1] as Array<Record<string, unknown>>
    expect(String(items[0]!['tags'])).toContain('picasso')
    expect(items[0]!['_tagsByCategory']).toEqual({ artist: ['picasso'], general: ['sky'] })
    w.unmount()
  })
})
