import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import PluginsView from '../admin/views/PluginsView.vue'

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const plugins = [
  {
    name: 'demo_plugin',
    version: '1.2.3',
    author: 'Demo Dev',
    description: 'Test plugin for vitest',
    plugin_type: 'both',
    status: 'loaded',
    enabled: true,
  },
  {
    name: 'other_plugin',
    version: '',
    author: '',
    description: '',
    plugin_type: 'tagfetch',
    status: 'disabled',
    enabled: false,
  },
]

function mountView() {
  return mount(PluginsView, {
    global: {
      plugins: [createPinia(), i18n],
    },
  })
}

function stubFetch(overrides?: { plugins?: unknown; toggle?: MockResponse }): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/admin/plugins') return Promise.resolve(okJson(overrides?.plugins ?? { plugins }))
    if (url.startsWith('/api/admin/plugins/') && url.endsWith('/toggle')) {
      if (overrides?.toggle) return Promise.resolve(overrides.toggle)
      // /api/admin/plugins/{name}/toggle → parts[4] = name
      const name = url.split('/')[4]
      const current = plugins.find((p) => p.name === name)
      return Promise.resolve(
        okJson({ name, enabled: !(current?.enabled ?? true), note: 'Restart required to apply changes' }),
      )
    }
    return Promise.resolve(okJson({ ok: true }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('PluginsView', () => {
  it('(a) renders plugin rows from GET /api/admin/plugins', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    const row = wrapper.find('.plugins-row[data-plugin="demo_plugin"]')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('demo_plugin')
    expect(row.text()).toContain('1.2.3')
    expect(row.text()).toContain('Demo Dev')
    expect(row.text()).toContain('Test plugin for vitest')
    expect(row.text()).toContain('Loaded')

    const row2 = wrapper.find('.plugins-row[data-plugin="other_plugin"]')
    expect(row2.exists()).toBe(true)
    expect(row2.text()).toContain('Disabled')

    // toggle state reflects `enabled`
    expect(wrapper.find('.plugins-switch[data-plugin-name="demo_plugin"]').attributes('aria-checked')).toBe('true')
    expect(wrapper.find('.plugins-switch[data-plugin-name="other_plugin"]').attributes('aria-checked')).toBe('false')
  })

  it('(b) toggle posts to POST /api/admin/plugins/{name}/toggle, flips row, shows note', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.plugins-switch[data-plugin-name="demo_plugin"]').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    const post = calls.find((c) => c[0] === '/api/admin/plugins/demo_plugin/toggle' && c[1]?.method === 'POST')
    expect(post).toBeDefined()

    // row enabled state flipped
    const sw = wrapper.find('.plugins-switch[data-plugin-name="demo_plugin"]')
    expect(sw.attributes('aria-checked')).toBe('false')
    expect(wrapper.find('.plugins-row[data-plugin="demo_plugin"] .plugins-status').text()).toBe('Disabled')

    // note from the toggle response is visible
    expect(wrapper.find('.plugins-note').text()).toContain('Restart required to apply changes')
  })

  it('(c) empty plugins array renders empty-state text', async () => {
    stubFetch({ plugins: { plugins: [] } })
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.plugins-empty').exists()).toBe(true)
    expect(wrapper.find('.plugins-empty').text()).toContain('No plugins found')
    expect(wrapper.find('.plugins-table').exists()).toBe(false)
  })
})
