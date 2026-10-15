import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { useAutoScan } from '../content-mgmt/composables/useAutoScan'

/* ═══════════════════════════════════════════════════════════════
 * useAutoScan — cancel-save + save-all-from-cache.
 *
 * cancel() used to abort the SSE reader and throw away everything
 * the run had already found. It now persists that set first.
 *
 * The property worth locking is the signal split: the save must ride
 * its OWN AbortController, because the scan's abort happens first and
 * would otherwise kill the very request meant to preserve the work.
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

interface Call { url: string; body?: string; signal?: AbortSignal }

let fetchMock: ReturnType<typeof vi.fn>
let calls: Call[]

function record(input: unknown, init?: RequestInit): Call {
  const url = String(input)
  const call: Call = {
    url,
    body: typeof init?.body === 'string' ? init.body : undefined,
    signal: init?.signal ?? undefined,
  }
  calls.push(call)
  return call
}

beforeEach(() => {
  calls = []
  fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const call = record(input, init)
    if (call.url === '/api/save_all_fetched') {
      const paths = JSON.parse(call.body!).paths as string[]
      return jsonResponse({ results: [], saved: paths.length, total: paths.length })
    }
    throw new Error(`unexpected fetch ${call.url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
})

describe('useAutoScan — cancel()', () => {
  it('persists the paths found so far', async () => {
    fetchMock.mockImplementationOnce(async (input: unknown, init?: RequestInit) => {
      record(input, init)
      return new Response(sseStream([INFO, okFrame(1, 'a.jpg'), okFrame(2, 'b.jpg'), DONE]))
    })

    const scan = useAutoScan('/media', ref<string[]>([]))
    await scan.startScan()
    expect(scan.results.value).toHaveLength(2)

    const saved = await scan.cancel()

    const saveCall = calls.find(c => c.url === '/api/save_all_fetched')
    expect(saveCall).toBeDefined()
    expect(JSON.parse(saveCall!.body!).paths).toEqual(['a.jpg', 'b.jpg'])
    expect(saved).toBe(2)
    expect(scan.status.value).toBe('cancel_saved:2/2')
  })

  it('survives the abort — the save signal is never aborted', async () => {
    let scanSignal: AbortSignal | undefined
    fetchMock.mockImplementationOnce(async (input: unknown, init?: RequestInit) => {
      record(input, init)
      scanSignal = init?.signal ?? undefined
      return new Response(sseStream([INFO, okFrame(1, 'a.jpg'), DONE]))
    })

    const scan = useAutoScan('/media', ref<string[]>([]))
    await scan.startScan()
    await scan.cancel()

    // The scan's own signal IS aborted (the stream really was cancelled) …
    expect(scanSignal?.aborted).toBe(true)
    // … while the save request rode a separate controller and completed.
    const saveCall = calls.find(c => c.url === '/api/save_all_fetched')
    expect(saveCall?.signal).toBeDefined()
    expect(saveCall!.signal).not.toBe(scanSignal)
    expect(saveCall!.signal!.aborted).toBe(false)
    expect(scan.status.value).toBe('cancel_saved:1/1')
  })

  it('does not POST when the scan was cancelled before any result', async () => {
    // The endpoint 400s on an empty `paths` — a premature cancel must not call it.
    fetchMock.mockImplementationOnce(async (input: unknown, init?: RequestInit) => {
      record(input, init)
      return new Response(sseStream([INFO, DONE]))
    })

    const scan = useAutoScan('/media', ref<string[]>([]))
    await scan.startScan()

    const saved = await scan.cancel()

    expect(calls.filter(c => c.url === '/api/save_all_fetched')).toHaveLength(0)
    expect(saved).toBe(0)
    expect(scan.state.value).toBe('idle')
  })
})

describe('useAutoScan — saveAllFromCache()', () => {
  it('posts the auto-scan marker table, not the current run results', async () => {
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const call = record(input, init)
      if (call.url === '/api/auto_scanned_paths') {
        return jsonResponse({ paths: ['old/1.jpg', 'old/2.jpg', 'old/3.jpg'] })
      }
      if (call.url === '/api/save_all_fetched') {
        return jsonResponse({ results: [], saved: 3, total: 3 })
      }
      throw new Error(`unexpected fetch ${call.url}`)
    })

    const scan = useAutoScan('/media', ref<string[]>([]))
    await scan.saveAllFromCache()

    expect(calls[0].url).toBe('/api/auto_scanned_paths')
    const saveCall = calls.find(c => c.url === '/api/save_all_fetched')
    expect(JSON.parse(saveCall!.body!).paths).toEqual(['old/1.jpg', 'old/2.jpg', 'old/3.jpg'])
    expect(scan.status.value).toBe('cache_saved:3/3')
  })

  it('reports the empty-marker-table case instead of POSTing an empty list', async () => {
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const call = record(input, init)
      if (call.url === '/api/auto_scanned_paths') return jsonResponse({ paths: [] })
      throw new Error(`unexpected fetch ${call.url}`)
    })

    const scan = useAutoScan('/media', ref<string[]>([]))
    await scan.saveAllFromCache()

    expect(calls.filter(c => c.url === '/api/save_all_fetched')).toHaveLength(0)
    expect(scan.status.value).toBe('no_scanned_paths')
  })
})
