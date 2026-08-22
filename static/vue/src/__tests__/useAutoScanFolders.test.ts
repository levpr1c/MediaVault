import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { useAutoScan } from '../content-mgmt/composables/useAutoScan'

/* ═══════════════════════════════════════════════════════════════
 * useAutoScan — folder-scoped scan body (plan todo #21).
 *
 * Contract:
 *  - startScan POSTs { folders: [...] } when the selection (after
 *    stripping the synthetic root '') is non-empty;
 *  - empty selection OR root-only ('') ⇒ body {} (legacy walk-all);
 *  - legacy single-arg call keeps sending {}.
 * ═══════════════════════════════════════════════════════════════ */

type AutoScanApi = ReturnType<typeof useAutoScan>

function sseDoneResponse(): Response {
  const payload = `data: ${JSON.stringify({ type: 'done', saved: 0, errors: 0, skipped: 0, total: 0 })}\n\n`
  return new Response(payload, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

let capturedBodies: string[] = []

function installFetchMock(): void {
  vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBodies.push(typeof init?.body === 'string' ? init.body : '')
    return sseDoneResponse()
  }))
}

function mountHarness(selection: string[] | null): AutoScanApi {
  const holder: { api?: AutoScanApi } = {}
  const Comp = defineComponent({
    setup() {
      const sel = selection === null ? undefined : ref(selection)
      holder.api = useAutoScan('/media', sel)
      return () => ''
    },
  })
  mount(Comp)
  return holder.api as AutoScanApi
}

beforeEach(() => {
  capturedBodies = []
  installFetchMock()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useAutoScan — folder-scoped request body', () => {
  it('sends { folders: [...] } when real folders are selected', async () => {
    const api = mountHarness(['gallery', 'downloads/sub'])
    await api.startScan()
    await flushPromises()

    expect(capturedBodies.length).toBe(1)
    expect(JSON.parse(capturedBodies[0])).toEqual({ folders: ['gallery', 'downloads/sub'] })
  })

  it('strips the synthetic root "" and still sends folders for the rest', async () => {
    const api = mountHarness(['', 'gallery'])
    await api.startScan()
    await flushPromises()

    expect(JSON.parse(capturedBodies[0])).toEqual({ folders: ['gallery'] })
  })

  it('REGRESSION: empty selection sends {} (legacy walk-all)', async () => {
    const api = mountHarness([])
    await api.startScan()
    await flushPromises()

    expect(capturedBodies[0]).toBe('{}')
  })

  it('root-only selection ("") means select-all ⇒ {} (legacy walk-all)', async () => {
    const api = mountHarness([''])
    await api.startScan()
    await flushPromises()

    expect(capturedBodies[0]).toBe('{}')
  })

  it('legacy single-arg call (no selection ref) still works ⇒ {}', async () => {
    const api = mountHarness(null)
    await api.startScan()
    await flushPromises()

    expect(capturedBodies[0]).toBe('{}')
  })
})
