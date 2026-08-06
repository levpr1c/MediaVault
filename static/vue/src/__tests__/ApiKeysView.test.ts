import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import ApiKeysView from '../admin/views/ApiKeysView.vue'

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const settings = {
  credentials: {
    rule34: { uid: 'r34uid', key: 'r34key' },
    danbooru: { login: 'danlogin', key: 'dankey' },
    nhentai: { key: 'nhkey' },
    ehentai: { key: 'ehkey' },
    joyreactor: { username: 'jruser', password: 'jrpass' },
  },
  fetch_backend: { rule34: 'api_raw', danbooru: 'gallerydl' },
}

const pluginCredentials = {
  credentials: {
    myplugin: {
      username: { type: 'string', title: 'Plugin Login', format: 'text', default: '' },
      password: { type: 'string', title: 'Plugin Password', format: 'password', default: '' },
    },
  },
}

function mountView() {
  return mount(ApiKeysView, {
    global: {
      plugins: [createPinia(), i18n],
    },
  })
}

function stubFetch(overrides?: {
  settings?: unknown
  credStatus?: unknown
  pluginCreds?: unknown
  setBackend?: MockResponse
}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/settings') return Promise.resolve(okJson(overrides?.settings ?? settings))
    if (url === '/api/credential_status')
      return Promise.resolve(okJson(overrides?.credStatus ?? { active: 'plain', available: ['KeyringStore', 'plain'] }))
    if (url === '/api/admin/plugin-credentials')
      return Promise.resolve(okJson(overrides?.pluginCreds ?? pluginCredentials))
    if (url === '/api/set_credential_backend') {
      return Promise.resolve(overrides?.setBackend ?? okJson({ ok: true, current: 'KeyringStore' }))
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

describe('ApiKeysView', () => {
  it('(a) renders per-site credential rows from GET /api/settings', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    for (const site of ['rule34', 'danbooru', 'nhentai', 'ehentai', 'joyreactor']) {
      expect(wrapper.find(`.api-site-card[data-site="${site}"]`).exists()).toBe(true)
    }

    const rule34 = wrapper.find('.api-site-card[data-site="rule34"]')
    expect((rule34.find('input[data-field="uid"]').element as HTMLInputElement).value).toBe('r34uid')
    expect((rule34.find('input[data-field="key"]').element as HTMLInputElement).value).toBe('r34key')
    // secret fields are password-typed until revealed
    expect(rule34.find('input[data-field="key"]').attributes('type')).toBe('password')
    expect(wrapper.find('.api-site-card[data-site="joyreactor"] input[data-field="password"]').attributes('type')).toBe('password')
  })

  it('(b) save posts credentials + fetch_backend to POST /api/settings, no secrets in console', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.api-site-card[data-site="rule34"] input[data-field="key"]').setValue('SUPER_SECRET_R34')
    await wrapper.find('.api-site-card[data-site="joyreactor"] input[data-field="password"]').setValue('SUPER_SECRET_JR')
    await wrapper.find('.api-backend-select[data-site="rule34"]').setValue('gallerydl')
    await wrapper.find('.api-save-btn').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    const post = calls.find((c) => c[0] === '/api/settings' && c[1]?.method === 'POST')
    expect(post).toBeDefined()
    const body = JSON.parse(post![1].body as string)
    expect(body.credentials.rule34).toEqual({ uid: 'r34uid', key: 'SUPER_SECRET_R34' })
    expect(body.credentials.joyreactor).toEqual({ username: 'jruser', password: 'SUPER_SECRET_JR' })
    expect(body.fetch_backend.rule34).toBe('gallerydl')
    expect(body.fetch_backend.danbooru).toBe('gallerydl')

    const logged = [...logSpy.mock.calls, ...warnSpy.mock.calls].flat().map(String)
    expect(logged.some((s) => s.includes('SUPER_SECRET_R34'))).toBe(false)
    expect(logged.some((s) => s.includes('SUPER_SECRET_JR'))).toBe(false)

    logSpy.mockRestore()
    warnSpy.mockRestore()
  })

  it('(c) backend switch posts {backend} to /api/set_credential_backend', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.api-cred-option[data-backend="KeyringStore"]').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    const post = calls.find((c) => c[0] === '/api/set_credential_backend' && c[1]?.method === 'POST')
    expect(post).toBeDefined()
    const body = JSON.parse(post![1].body as string)
    expect(body).toEqual({ backend: 'KeyringStore' })
    expect(wrapper.find('.api-cred-status strong').text()).toBe('KeyringStore')
    expect((wrapper.find('.api-cred-option[data-backend="KeyringStore"] input').element as HTMLInputElement).checked).toBe(true)
  })

  it('(c2) shows error text when backend rejects with 400', async () => {
    stubFetch({
      setBackend: { ok: false, status: 400, json: async () => ({ error: 'KeyringStore not available', current: 'plain' }) },
    })
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.api-cred-option[data-backend="KeyringStore"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('.api-keyring-error').text()).toContain('KeyringStore not available')
    // active backend stays on plain
    expect((wrapper.find('.api-cred-option[data-backend="plain"] input').element as HTMLInputElement).checked).toBe(true)
    expect((wrapper.find('.api-cred-option[data-backend="KeyringStore"] input').element as HTMLInputElement).checked).toBe(false)
  })

  it('(d) plugin credential schema fields render from GET /api/admin/plugin-credentials', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    const card = wrapper.find('.api-site-card[data-plugin="myplugin"]')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('Plugin Login')
    expect(card.text()).toContain('Plugin Password')
    expect(card.find('input[data-field="password"]').attributes('type')).toBe('password')
  })
})
