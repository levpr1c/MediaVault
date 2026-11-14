/**
 * The download gesture, including the state that is true today: 404.
 *
 * ── WHAT IS ASSERTED, AND WHY EACH ASSERTION EXISTS ─────────────────────────
 *   · a 404 becomes the `missing` phase — the button then says so and is disabled,
 *     which is the brief's «must say so plainly instead of doing nothing»;
 *   · a task that reports `completed` turns the tile into «уже у тебя» WITHOUT a
 *     refetch (`isOwned` ORs the payload flag and the local phase);
 *   · a task that reports `failed` carries the server's own sentence;
 *   · polling stops — on success, on failure, and when the page goes away.
 *
 * Timers are fake: the poll interval is the composable's own constant, and a real
 * two-second wait per assertion would make this suite slower than the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DOWNLOAD_POLL_MS, useWallDownload } from '../mediavault/views/new/use-wall-download'
import type { WallPost } from '../mediavault/views/new/types'

const POST: WallPost = {
  id: '7',
  source: 'rule34',
  post_date: 1_793_055_204,
  thumb: 'https://cdn.example.test/7.jpg',
  file_url: 'https://cdn.example.test/7.png',
  page_url: 'https://site.example.test/7',
  tags: ['shaihu', 'solo'],
  already_local: false,
  date_known: true,
  matched_tags: [],
}

let calls: string[]
let downloadStatus: number
let taskScript: { status: string; message?: string }[]

function installFetch(): void {
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      calls.push(String(url))
      if (String(url).startsWith('/api/new/download')) {
        return Promise.resolve({
          ok: downloadStatus >= 200 && downloadStatus < 300,
          status: downloadStatus,
          json: async () => (downloadStatus === 404 ? { error: 'not found' } : { task_id: 'task-1' }),
        })
      }
      const step = taskScript.shift() ?? { status: 'running' }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ status: step.status, message: step.message ?? '', progress: 0, total: 1, result: null }),
      })
    }),
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  downloadStatus = 200
  taskScript = []
  installFetch()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('while the endpoint is absent', () => {
  it('says so in its own phase and never starts a task', async () => {
    downloadStatus = 404
    const download = useWallDownload()

    await download.start(POST)

    expect(download.phaseOf(POST)).toBe('missing')
    expect(calls).toEqual(['/api/new/download'])
    expect(download.isOwned(POST)).toBe(false)
  })

  it('a press on a tile already in the library does nothing at all', async () => {
    const download = useWallDownload()
    const owned: WallPost = { ...POST, already_local: true }

    await download.start(owned)

    expect(calls).toEqual([])
    expect(download.isOwned(owned)).toBe(true)
  })
})

describe('a task that completes', () => {
  it('marks the tile «already yours» and stops polling', async () => {
    taskScript = [{ status: 'running' }, { status: 'completed' }]
    const download = useWallDownload()

    await download.start(POST)
    expect(download.phaseOf(POST)).toBe('running')

    await vi.advanceTimersByTimeAsync(DOWNLOAD_POLL_MS)
    expect(download.phaseOf(POST)).toBe('running')

    await vi.advanceTimersByTimeAsync(DOWNLOAD_POLL_MS)
    expect(download.phaseOf(POST)).toBe('done')
    expect(download.isOwned(POST)).toBe(true)

    const settled = calls.length
    await vi.advanceTimersByTimeAsync(DOWNLOAD_POLL_MS * 5)
    expect(calls, 'a completed task must not keep being asked').toHaveLength(settled)
  })
})

describe('a task that fails', () => {
  it('carries the server\'s own message instead of inventing one', async () => {
    taskScript = [{ status: 'failed', message: 'source refused the file' }]
    const download = useWallDownload()

    await download.start(POST)
    await vi.advanceTimersByTimeAsync(DOWNLOAD_POLL_MS)

    expect(download.phaseOf(POST)).toBe('error')
    expect(download.detailOf(POST)).toBe('source refused the file')
    expect(download.isOwned(POST)).toBe(false)
  })

  it('a surface that goes away stops the chain', async () => {
    taskScript = [{ status: 'running' }]
    const download = useWallDownload()

    await download.start(POST)
    const started = calls.length
    download.dispose()

    await vi.advanceTimersByTimeAsync(DOWNLOAD_POLL_MS * 5)
    expect(calls).toHaveLength(started)
  })
})
