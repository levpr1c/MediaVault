import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import DatabaseView from '../admin/views/DatabaseView.vue'

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

// ─── EventSource stub (auto-reconnect OFF, close() on error) ───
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

  addEventListener(type: string, cb: (e: { data: string }) => void): void {
    if (type === 'message') this.onmessage = cb
    if (type === 'error') this.onerror = cb as () => void
  }

  close(): void {
    this.closed = true
  }

  emit(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) })
  }

  emitError(): void {
    this.onerror?.()
  }
}

const settings = {
  media_dir: '/media',
  gallery_dir: 'Gallery',
  comics_dir: 'Comics',
  downloads_dir: 'Downloads',
}

function mountView() {
  return mount(DatabaseView, {
    global: {
      plugins: [createPinia(), i18n],
    },
  })
}

function stubFetch(overrides?: { settings?: unknown; mount?: unknown; pickFolder?: unknown }): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/settings') return Promise.resolve(okJson(overrides?.settings ?? settings))
    if (url === '/api/mount-check') return Promise.resolve(okJson(overrides?.mount ?? { mounted: true, empty: false }))
    if (url === '/api/pick_folder') return Promise.resolve(okJson(overrides?.pickFolder ?? { path: null }))
    if (url === '/api/regenerate_thumbnails/start') return Promise.resolve(okJson({ ok: true, token: 'test-token', expires_in: 60 }))
    return Promise.resolve(okJson({ ok: true }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  MockEventSource.instances = []
  vi.stubGlobal('EventSource', MockEventSource)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DatabaseView', () => {
  it('(a) tools grid renders all 14 tools', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.findAll('.db-tool')).toHaveLength(14)
  })

  it('(b) clear_database confirm → POST /api/clear_database', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-tool[data-tool="clear_database"]').trigger('click')
    await flushPromises()
    await wrapper.find('.db-confirm').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    const post = calls.find((c) => c[0] === '/api/clear_database')
    expect(post).toBeDefined()
    expect(post![1]).toMatchObject({ method: 'POST' })
  })

  it('(c) regen stream events update progress bar', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-tool[data-tool="regenerate_thumbnails"]').trigger('click')
    await flushPromises()
    await wrapper.find('.db-confirm').trigger('click')
    await flushPromises()

    const regen = MockEventSource.instances.find((es) => es.url.includes('regenerate_thumbnails/stream'))
    expect(regen).toBeDefined()
    regen!.emit({ type: 'start', total: 100 })
    regen!.emit({ type: 'progress', current: 50, total: 100, generated: 40, skipped: 10, failed: 0 })
    await flushPromises()

    const bar = wrapper.find('.db-regen-bar')
    expect(bar.attributes('style')).toContain('50%')
    expect(wrapper.text()).toContain('50 / 100')
  })

  it('(d) cancel posts /api/cancel_regen', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-tool[data-tool="regenerate_thumbnails"]').trigger('click')
    await flushPromises()
    await wrapper.find('.db-confirm').trigger('click')
    await flushPromises()
    await wrapper.find('.db-cancel-regen').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls.some((c) => c[0] === '/api/cancel_regen' && c[1]?.method === 'POST')).toBe(true)
  })

  it('(e) folders save calls POST /api/settings', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-folder-save').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    const post = calls.find((c) => c[0] === '/api/settings' && c[1]?.method === 'POST')
    expect(post).toBeDefined()
    const body = JSON.parse(post![1].body)
    expect(body).toMatchObject({
      media_dir: '/media',
      gallery_dir: 'Gallery',
      comics_dir: 'Comics',
      downloads_dir: 'Downloads',
    })
  })

  it('(f) scan progress bar updates from mocked SSE', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    const scan = MockEventSource.instances.find((es) => es.url.includes('scan-progress'))
    expect(scan).toBeDefined()
    scan!.emit({ status: 'scanning', total_folders: 10, folders_done: 5, current_folder: 'Gallery' })
    await flushPromises()

    const bar = wrapper.find('.db-scan-bar')
    expect(bar.attributes('style')).toContain('50%')
    expect(wrapper.text()).toContain('Gallery')
  })

  it('(g) pick_folder success path sets media_dir directly (no modal)', async () => {
    stubFetch({ pickFolder: { path: '/picked' } })
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-field-row .db-btn').trigger('click')
    await flushPromises()

    expect(wrapper.find('.db-modal').exists()).toBe(false)
    const input = wrapper.find('.db-field-row input')
    expect((input.element as HTMLInputElement).value).toBe('/picked')
  })

  it('(h) pick_folder {path: null} opens manual input modal', async () => {
    stubFetch({ pickFolder: { path: null } })
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-field-row .db-btn').trigger('click')
    await flushPromises()

    expect(wrapper.find('.db-modal').exists()).toBe(true)
    expect(wrapper.find('.db-manual-input').exists()).toBe(true)
    expect(wrapper.text()).toContain('Enter media directory')
  })

  it('(i) manual modal submit sets media_dir and closes', async () => {
    stubFetch({ pickFolder: { path: null } })
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-field-row .db-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.db-manual-input').setValue('/manual/path')
    await wrapper.find('.db-manual-apply').trigger('click')
    await flushPromises()

    expect(wrapper.find('.db-modal').exists()).toBe(false)
    const input = wrapper.find('.db-field-row input')
    expect((input.element as HTMLInputElement).value).toBe('/manual/path')
  })

  it('(j) manual modal cancel closes without mutation', async () => {
    stubFetch({ pickFolder: { path: null } })
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-field-row .db-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.db-manual-input').setValue('/should/not/apply')
    await wrapper.find('.db-manual-cancel').trigger('click')
    await flushPromises()

    expect(wrapper.find('.db-modal').exists()).toBe(false)
    const input = wrapper.find('.db-field-row input')
    expect((input.element as HTMLInputElement).value).toBe('/media')
  })
})