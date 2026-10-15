import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { useAutoScan } from '../content-mgmt/composables/useAutoScan'

/* ═══════════════════════════════════════════════════════════════
 * AutoScan save contract.
 *
 * Regression: handleSave() posted `{}`, and /api/save_all_fetched
 * answers 400 'bad params' on an empty `paths` list. The button
 * always failed even with hundreds of found results.
 * ═══════════════════════════════════════════════════════════════ */

function sseStream(frames: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(c) {
      for (const f of frames) c.enqueue(enc.encode(`data: ${f}\n\n`))
      c.close()
    },
  })
}

const INFO = JSON.stringify({ type: 'info', total_filtered: 3, total_all: 3, filtered_out: 0, scan_type: 'gallery' })

function okFrame(i: number, path: string): string {
  return JSON.stringify({
    type: 'progress', index: i, total: 3, status: 'ok', path, name: path,
    found: 2, width: 10, height: 10, tag_colors: {},
    dan_artist: [], dan_character: [], dan_copyright: [], dan_meta: [], dan_general: ['x'],
    r34_tags: [], r34_tag_info: {},
  })
}

const DONE = JSON.stringify({ type: 'done', saved: 2, errors: 0, skipped: 0, total: 3 })

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

describe('useAutoScan — handleSave', () => {
  it('posts the collected paths, never an empty body', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(sseStream([INFO, okFrame(1, 'a.jpg'), okFrame(2, 'b.jpg'), DONE])))
      .mockResolvedValueOnce(jsonResponse({
        results: [
          { path: 'a.jpg', name: 'a.jpg', saved: true, tags_count: 2 },
          { path: 'b.jpg', name: 'b.jpg', saved: true, tags_count: 2 },
        ],
        saved: 2,
        total: 2,
      }))

    const scan = useAutoScan('/media', ref<string[]>([]))
    await scan.startScan()
    expect(scan.results.value).toHaveLength(2)

    await scan.handleSave()

    const saveCall = fetchMock.mock.calls.find(c => String(c[0]).includes('save_all_fetched'))
    expect(saveCall).toBeDefined()
    const body = JSON.parse(String(saveCall?.[1]?.body))
    expect(body.paths).toEqual(['a.jpg', 'b.jpg'])
    expect(scan.state.value).toBe('done')
  })

  it('skips the request entirely when nothing was found', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(sseStream([INFO, JSON.stringify({ type: 'done', saved: 0, errors: 0, skipped: 0, total: 3 })])),
    )

    const scan = useAutoScan('/media', ref<string[]>([]))
    await scan.startScan()
    await scan.handleSave()

    expect(fetchMock.mock.calls.filter(c => String(c[0]).includes('save_all_fetched'))).toHaveLength(0)
    expect(scan.state.value).toBe('error')
  })
})
