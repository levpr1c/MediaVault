import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import DatabaseView from '../admin/views/DatabaseView.vue'
import { useNotify } from '../shared/notify'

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
  const { toasts } = useNotify()
  toasts.splice(0, toasts.length)
})

describe('DatabaseView', () => {
  it('(a) tools grid renders every distinct tool (14: remove_duplicates was a duplicate label)', async () => {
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

  it('(k) full rescan: confirmation gate first, then POST /api/rescan/full', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-full-rescan').trigger('click')
    await flushPromises()

    // Gate: opening the dialog must not fire the request.
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/rescan/full')).toBe(false)
    const modal = wrapper.find('.db-modal-full-rescan')
    expect(modal.exists()).toBe(true)
    // The dialog states the truth: DB rows are deleted, disk is not.
    expect(modal.text()).toContain('Nothing is deleted from disk')

    await wrapper.find('.db-full-confirm').trigger('click')
    await flushPromises()

    const post = fetchMock.mock.calls.find((c) => c[0] === '/api/rescan/full')
    expect(post).toBeDefined()
    expect(post![1]).toMatchObject({ method: 'POST' })
    expect(wrapper.find('.db-modal-full-rescan').exists()).toBe(false)
  })

  it('(l) full rescan: cancel closes without calling the endpoint', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-full-rescan').trigger('click')
    await flushPromises()
    await wrapper.find('.db-full-cancel').trigger('click')
    await flushPromises()

    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/rescan/full')).toBe(false)
    expect(wrapper.find('.db-modal-full-rescan').exists()).toBe(false)
  })

  it('(m) full rescan button is disabled while a scan runs and re-enables on done', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    const btn = () => wrapper.find('.db-full-rescan')
    expect(btn().attributes('disabled')).toBeUndefined()

    const scan = MockEventSource.instances.find((es) => es.url.includes('scan-progress'))
    expect(scan).toBeDefined()
    scan!.emit({ status: 'full_scan', total_folders: 0, folders_done: 0 })
    await flushPromises()
    expect(btn().attributes('disabled')).toBeDefined()

    await btn().trigger('click')
    await flushPromises()
    expect(wrapper.find('.db-modal-full-rescan').exists()).toBe(false)

    scan!.emit({ status: 'done' })
    await flushPromises()
    expect(btn().attributes('disabled')).toBeUndefined()
  })

  it('(n) full rescan: {skipped: scan_in_progress} surfaces as an error notice', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/settings') return Promise.resolve(okJson(settings))
      if (url === '/api/mount-check') return Promise.resolve(okJson({ mounted: true, empty: false }))
      if (url === '/api/rescan/full') {
        return Promise.resolve(okJson({ ok: true, async: true, skipped: 'scan_in_progress' }))
      }
      return Promise.resolve(okJson({ ok: true }))
    }))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-full-rescan').trigger('click')
    await flushPromises()
    await wrapper.find('.db-full-confirm').trigger('click')
    await flushPromises()

    expect(
      useNotify().toasts.some((x) => x.message === 'Scan already in progress' && x.type === 'error'),
    ).toBe(true)
  })

  it('(o) full rescan: 400 no media_dir surfaces as an error notice', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/settings') return Promise.resolve(okJson(settings))
      if (url === '/api/mount-check') return Promise.resolve(okJson({ mounted: true, empty: false }))
      if (url === '/api/rescan/full') {
        return Promise.resolve({
          ok: false,
          status: 400,
          json: async () => ({ ok: false, error: 'no media_dir' }),
        } as never)
      }
      return Promise.resolve(okJson({ ok: true }))
    }))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.db-full-rescan').trigger('click')
    await flushPromises()
    await wrapper.find('.db-full-confirm').trigger('click')
    await flushPromises()

    expect(
      useNotify().toasts.some(
        (x) => x.message === 'No media directory is set — save a folder first' && x.type === 'error',
      ),
    ).toBe(true)
  })
})
/* ═══════════════════════════════════════════════════════════
 * The panel was restructured (folders first, tools grouped, SFW prose cut).
 * The failure a restructure invites is the silent one: a control dropped while
 * its endpoint stays live. These two cases fail if any tool, any folder field or
 * any SFW control leaves the page.
 * ═══════════════════════════════════════════════════════════ */
describe('DatabaseView — no control may disappear', () => {
  const ALL_TOOLS = [
    'clear_thumb_cache', 'regenerate_thumbnails', 'generate_missing_thumbnails',
    'clear_browser_cache', 'clear_tag_cache', 'save_fetched_tags', 'clear_tags',
    'find_duplicates', 'deduplicate', 'find_samples',
    'rehash', 'clear_database', 'clear_all', 'delete_all',
  ]

  it('every tool keeps a button, and every button sits in one of the five groups', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    const rendered = wrapper.findAll('.db-tool').map((b) => b.attributes('data-tool'))
    expect(rendered).toEqual(expect.arrayContaining(ALL_TOOLS))
    expect(new Set(rendered).size).toBe(ALL_TOOLS.length)

    const groups = wrapper.findAll('.db-tool-group').map((g) => g.attributes('data-group'))
    expect(groups).toEqual(['thumbs', 'cache', 'tags', 'duplicates', 'data'])
    // No button lives outside a group: an orphan would render with no heading.
    const inGroups = wrapper.findAll('.db-tool-group .db-tool')
    expect(inGroups).toHaveLength(ALL_TOOLS.length)
  })

  it('every persisted folder setting keeps an input', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    const values = wrapper.findAll('[data-folders] .db-folder-grid input').map((i) => (i.element as HTMLInputElement).value)
    expect(values).toEqual(['/media', 'Gallery', 'Comics', 'Downloads'])
    expect(wrapper.find('[data-folders] .db-folder-save').exists()).toBe(true)
  })

  it('SFW panel keeps run / cancel / auto controls and both readouts', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('[data-sfw-classify]').exists()).toBe(true)
    expect(wrapper.find('.db-sfw-run').exists()).toBe(true)
    expect(wrapper.find('.db-sfw-cancel').exists()).toBe(true)
    expect(wrapper.find('.db-sfw-auto-box').exists()).toBe(true)
    expect(wrapper.find('[data-sfw-last-run]').exists()).toBe(true)
    // The invented explainer paragraphs are gone; the panel is chips + numbers.
    expect(wrapper.find('.db-sfw-hint').exists()).toBe(false)
    expect(wrapper.find('.db-sfw-weakness').exists()).toBe(false)
  })
})
