import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { useAutoScan } from '../content-mgmt/composables/useAutoScan'

/* useAutoScan — real wire-format contract (tagfetch_scan.py).
 *
 * Drives the REAL parser in runScanWithRetry with a fake fetch returning
 * a ReadableStream of raw SSE bytes. Proves stats derivation across a
 * mixed stream, result push rules, and r34_tag_info bucketing.
 */

type AutoScanApi = ReturnType<typeof useAutoScan>

const encoder = new TextEncoder()

function sseStreamResponse(frames: unknown[]): Response {
  const bytes = frames.map((f) => encoder.encode(`data: ${JSON.stringify(f)}\n\n`))
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const b of bytes) c.enqueue(b)
      c.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function okFrame(index: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'progress',
    index,
    total: 5,
    status: 'ok',
    path: `rel/file${index}.jpg`,
    name: `file${index}.jpg`,
    found: 3,
    width: 800,
    height: 600,
    tag_colors: { tag1: '#ff0000' },
    dan_artist: ['dan_artist_1'],
    dan_character: ['dan_char_1'],
    dan_copyright: ['dan_copy_1'],
    dan_meta: ['dan_meta_1'],
    dan_general: ['dan_gen_1'],
    r34_tags: [],
    r34_tag_info: {},
    ...overrides,
  }
}

let wrapper: VueWrapper | null = null

function mountApi(frames: unknown[]): AutoScanApi {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => sseStreamResponse(frames)),
  )
  const holder: { api?: AutoScanApi } = {}
  const Comp = defineComponent({
    setup() {
      holder.api = useAutoScan('/media')
      return () => ''
    },
  })
  wrapper = mount(Comp)
  return holder.api as AutoScanApi
}

beforeEach(() => {
  wrapper = null
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('useAutoScan — real wire format', () => {
  it('derives stats across a mixed stream and adopts done as authoritative', async () => {
    const api = mountApi([
      { type: 'info', total_filtered: 5, total_all: 8, filtered_out: 3, scan_type: 'gallery' },
      okFrame(1),
      { type: 'progress', index: 2, total: 5, status: 'no_tags', path: 'rel/empty.jpg', name: 'empty.jpg' },
      { type: 'progress', index: 3, total: 5, status: 'skip', reason: 'has_tags' },
      { type: 'file_error', index: 4, total: 5, path: 'rel/bad.jpg', name: 'bad.jpg', error: 'ValueError' },
      okFrame(5),
      { type: 'done', saved: 10, errors: 1, skipped: 2, total: 5 },
    ])
    await api.startScan()
    await flushPromises()

    expect(api.state.value).toBe('done')
    expect(api.stats.value).toEqual({
      total: 5,
      saved: 10,
      skipped: 2,
      errors: 1,
      totalAll: 8,
      index: 5,
    })
  })

  it('info initializes counters: totalAll from total_all, total from total_filtered, index 0', async () => {
    const api = mountApi([
      { type: 'info', total_filtered: 1805, total_all: 2918, filtered_out: 1113, scan_type: 'gallery' },
      { type: 'done', saved: 0, errors: 0, skipped: 0, total: 1805 },
    ])
    await api.startScan()
    await flushPromises()

    expect(api.stats.value?.totalAll).toBe(2918)
    expect(api.stats.value?.total).toBe(1805)
  })

  it('pushes a result for ok, none for skip/no_tags', async () => {
    const api = mountApi([
      { type: 'info', total_filtered: 3, total_all: 3, filtered_out: 0, scan_type: 'gallery' },
      okFrame(1),
      { type: 'progress', index: 2, total: 3, status: 'no_tags', path: 'rel/empty.jpg', name: 'empty.jpg' },
      { type: 'progress', index: 3, total: 3, status: 'skip', reason: 'already_scanned' },
      { type: 'done', saved: 2, errors: 0, skipped: 2, total: 3 },
    ])
    await api.startScan()
    await flushPromises()

    expect(api.results.value).toHaveLength(1)
    const item = api.results.value[0]
    expect(item.filename).toBe('file1.jpg')
    expect(item.rel_path).toBe('rel/file1.jpg')
    expect(item.file_path).toBe('rel/file1.jpg')
    expect(item.status).toBe('ok')
    expect(item.thumbUrl).toBe('/api/thumbnail?path=rel%2Ffile1.jpg')
    expect(item.is_video).toBe(false)
    expect(item.width).toBe(800)
    expect(item.height).toBe(600)
  })

  it('merges tag_colors from ok frames', async () => {
    const api = mountApi([
      { type: 'info', total_filtered: 1, total_all: 1, filtered_out: 0, scan_type: 'gallery' },
      okFrame(1, { tag_colors: { tag1: '#ff0000', tag2: '#00ff00' } }),
      { type: 'done', saved: 1, errors: 0, skipped: 0, total: 1 },
    ])
    await api.startScan()
    await flushPromises()

    expect(api.tagColors.value).toEqual({ tag1: '#ff0000', tag2: '#00ff00' })
  })

  it('buckets r34_tags via r34_tag_info; unmapped tags land in general', async () => {
    const api = mountApi([
      { type: 'info', total_filtered: 1, total_all: 1, filtered_out: 0, scan_type: 'gallery' },
      okFrame(1, {
        dan_artist: [],
        dan_character: [],
        dan_copyright: [],
        dan_meta: [],
        dan_general: [],
        r34_tags: ['a1', 'c1', 'cr1', 'm1', 'g1', 'orphan'],
        r34_tag_info: { a1: 'artist', c1: 'character', cr1: 'copyright', m1: 'metadata', g1: 'tag' },
      }),
      { type: 'done', saved: 1, errors: 0, skipped: 0, total: 1 },
    ])
    await api.startScan()
    await flushPromises()

    const item = api.results.value[0]
    expect(item.tags_by_category?.['artist']).toEqual(['a1'])
    expect(item.tags_by_category?.['character']).toEqual(['c1'])
    expect(item.tags_by_category?.['copyright']).toEqual(['cr1'])
    expect(item.tags_by_category?.['meta']).toEqual(['m1'])
    expect(item.tags_by_category?.['general']).toEqual(['g1', 'orphan'])
  })

  it('tags_by_category includes all five dan buckets and tags falls back to a flat join', async () => {
    const api = mountApi([
      { type: 'info', total_filtered: 1, total_all: 1, filtered_out: 0, scan_type: 'gallery' },
      okFrame(1),
      { type: 'done', saved: 1, errors: 0, skipped: 0, total: 1 },
    ])
    await api.startScan()
    await flushPromises()

    const item = api.results.value[0]
    expect(item.tags_by_category?.['artist']).toEqual(['dan_artist_1'])
    expect(item.tags_by_category?.['character']).toEqual(['dan_char_1'])
    expect(item.tags_by_category?.['copyright']).toEqual(['dan_copy_1'])
    expect(item.tags_by_category?.['meta']).toEqual(['dan_meta_1'])
    expect(item.tags_by_category?.['general']).toEqual(['dan_gen_1'])
    expect(item.tags).toContain('dan_artist_1')
    expect(item.tags).toContain('dan_gen_1')
  })

  it('flags video by extension case-insensitively', async () => {
    const api = mountApi([
      { type: 'info', total_filtered: 1, total_all: 1, filtered_out: 0, scan_type: 'gallery' },
      okFrame(1, { path: 'rel/CLIP.MP4', name: 'CLIP.MP4' }),
      { type: 'done', saved: 1, errors: 0, skipped: 0, total: 1 },
    ])
    await api.startScan()
    await flushPromises()

    expect(api.results.value[0].is_video).toBe(true)
  })
})
