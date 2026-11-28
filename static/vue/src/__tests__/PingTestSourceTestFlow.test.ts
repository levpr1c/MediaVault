/**
 * The admin source test may not be started by a bare GET.
 *
 * `runTests()` must first POST to `/api/admin-vue/source-test/start` (the
 * CSRF-covered write that mints a one-time token) and only then open the
 * EventSource with that token. Reverting it to a query-string GET turns the
 * first test red: no POST is made and the EventSource carries `sources=`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent } from 'vue'
import i18n from '../i18n'
import { usePingTest } from '../admin/composables/usePingTest'

class MockEventSource {
  static instances: MockEventSource[] = []
  url: string
  onmessage: ((e: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  closed = false

  constructor(url: string) {
    this.url = url
    MockEventSource.instances.push(this)
  }

  close(): void {
    this.closed = true
  }

  emit(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) })
  }
}

function mountComposable(): ReturnType<typeof usePingTest> {
  const harness = defineComponent({
    setup() {
      // Nested in an object so the refs stay refs: Vue only unwraps the
      // top-level keys of a setup() return value.
      return { api: usePingTest() }
    },
    render: () => null,
  })
  const vm = mount(harness, { global: { plugins: [i18n] } }).vm as unknown as { api: ReturnType<typeof usePingTest> }
  return vm.api
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  MockEventSource.instances = []
  vi.stubGlobal('EventSource', MockEventSource)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('usePingTest source-test flow', () => {
  it('(a) POSTs for a token, then streams with it', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve({ ok: true, json: async () => ({ ok: true, token: 'test-token', expires_in: 60 }) }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const vm = mountComposable()
    vm.selectedSources.value = new Set(['rule34', 'danbooru'])
    vm.selectedTests.value = new Set(['ping', 'search'])
    vm.customTag.value = 'kitten'

    await vm.runTests()
    await flushPromises()

    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('/api/admin-vue/source-test/start')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      sources: ['rule34', 'danbooru'],
      tests: ['ping', 'search'],
      tag: 'kitten',
    })

    // The stream is opened with the token, never with the raw selection.
    expect(MockEventSource.instances).toHaveLength(1)
    expect(MockEventSource.instances[0].url).toBe('/api/admin-vue/source-test?token=test-token')
    expect(MockEventSource.instances[0].url).not.toContain('sources=')

    MockEventSource.instances[0].emit({ status: 'started', sources_count: 2 })
    expect(vm.totalSources.value).toBe(2)
    MockEventSource.instances[0].emit({ status: 'complete' })
    expect(MockEventSource.instances[0].closed).toBe(true)
    expect(vm.isRunning.value).toBe(false)
  })

  it('(b) a refused start opens no stream and surfaces the error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 403,
          json: async () => ({ error: 'csrf_failed' }),
        }),
      ),
    )

    const vm = mountComposable()
    vm.selectedSources.value = new Set(['rule34'])
    await vm.runTests()
    await flushPromises()

    expect(MockEventSource.instances).toHaveLength(0)
    expect(vm.isRunning.value).toBe(false)
    expect(vm.loadError.value).toBe('csrf_failed')
  })
})
