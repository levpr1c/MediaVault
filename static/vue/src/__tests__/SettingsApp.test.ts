import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, type Pinia } from 'pinia'
import i18n from '../i18n'
import SettingsApp from '../settings/SettingsApp.vue'
import { useSettingsStore } from '../settings/stores/useSettingsStore'

/* ═══════════════════════════════════════════════════════════════
 * T9: SettingsApp — страница настроек в основном бандле.
 * (a) рендер 3 табов; (b) save → POST /api/settings с merged patch
 *     включая metrics_*; (c) 403 → error toast, состояние не меняется;
 * (d) смена пароля → /api/set_password; (e) mount-логика main.ts
 *     (через settings/mount.ts — #mv-settings + dynamic import).
 * ═══════════════════════════════════════════════════════════════ */

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

function failJson(status: number, error: string): MockResponse {
  return { ok: false, status, json: async () => ({ error }) }
}

const settings = {
  media_dir: '/mnt/media',
  gallery_dir: 'Gallery',
  comics_dir: 'Comics',
  downloads_dir: 'Downloads',
  effects: true,
  three_bg: true,
  browser_cache: 'default',
  fetch_backend: { rule34: 'api_raw', danbooru: 'api_raw', nhentai: 'api_raw', ehentai: 'api_raw' },
  metrics_snapshot_interval_sec: 300,
  metrics_retention_days: 7,
  metrics_token: '',
}

function mountApp(pinia?: Pinia) {
  return mount(SettingsApp, {
    global: { plugins: [pinia ?? createPinia(), i18n] },
  })
}

beforeEach(() => {
  // Серверный shell: #mv-settings с data-settings (как в templates/settings.html)
  document.body.innerHTML =
    `<div id="mv-settings" data-settings='${JSON.stringify(settings)}' ` +
    `data-username="root" data-is-admin="true"></div>`
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('SettingsApp', () => {
  it('(a) renders 3 tabs (appearance / database / account)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    await flushPromises()

    const tabs = wrapper.findAll('.st-tab')
    expect(tabs).toHaveLength(3)
    expect(tabs[0]!.text()).toContain('Appearance')
    expect(tabs[1]!.text()).toContain('Database')
    expect(tabs[2]!.text()).toContain('Account')
  })

  it('(b) save posts merged patch incl. metrics_* to /api/settings', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                                    // GET /api/settings
      .mockResolvedValueOnce(okJson({ mounted: true, empty: false }))             // GET /api/mount-check
      .mockResolvedValueOnce(okJson({ ok: true, scan_needed: false }))            // POST /api/settings
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    await wrapper.findAll('.st-tab')[1]!.trigger('click') // database tab
    await wrapper.find('#st-fetch-backend-rule34').setValue('gallerydl')
    await wrapper.find('#st-metrics-interval').setValue('600')
    await wrapper.find('#st-metrics-token').setValue('tok123')
    await wrapper.find('.st-db-save').trigger('click')
    await flushPromises()

    const postCall = fetchMock.mock.calls[2]!
    expect(postCall[0]).toBe('/api/settings')
    expect(postCall[1]).toMatchObject({ method: 'POST' })
    const body = JSON.parse(postCall[1]!.body as string) as Record<string, unknown>
    expect(body.fetch_backend).toEqual({ rule34: 'gallerydl', danbooru: 'api_raw', nhentai: 'api_raw', ehentai: 'api_raw' })
    expect(body.metrics_snapshot_interval_sec).toBe(600)
    expect(body.metrics_retention_days).toBe(7)
    expect(body.metrics_token).toBe('tok123')
  })

  it('(c) 403 on save shows error toast and keeps store state + UI value', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                                    // GET /api/settings
      .mockResolvedValueOnce(okJson({ mounted: true, empty: false }))             // GET /api/mount-check
      .mockResolvedValueOnce(failJson(403, 'forbidden'))                          // POST /api/settings → 403
    vi.stubGlobal('fetch', fetchMock)
    const pinia = createPinia()
    const wrapper = mountApp(pinia)
    await flushPromises()

    const store = useSettingsStore(pinia)
    expect(store.settings.browser_cache).toBe('default')

    // select сохраняется по @change → POST /api/settings
    await wrapper.find('#st-browser-cache').setValue('nocache')
    await flushPromises()

    expect(wrapper.find('.st-toast-error').exists()).toBe(true)
    expect(wrapper.find('.st-toast-error').text()).toContain('forbidden')
    // состояние не изменилось: ни в сторе, ни в UI
    expect(store.settings.browser_cache).toBe('default')
    expect((wrapper.find('#st-browser-cache').element as HTMLSelectElement).value).toBe('default')
  })

  it('(d) account tab password flow posts to /api/set_password', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                                    // GET /api/settings
      .mockResolvedValueOnce(okJson({ mounted: true, empty: false }))             // GET /api/mount-check
      .mockResolvedValueOnce(okJson({ ok: true }))                                // POST /api/set_password
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    await wrapper.findAll('.st-tab')[2]!.trigger('click') // account tab
    await wrapper.find('#st-pw-current').setValue('oldpass')
    await wrapper.find('#st-pw-new').setValue('newpass123')
    await wrapper.find('#st-pw-confirm').setValue('newpass123')
    await wrapper.find('.st-pw-submit').trigger('click')
    await flushPromises()

    const postCall = fetchMock.mock.calls[2]!
    expect(postCall[0]).toBe('/api/set_password')
    expect(postCall[1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(postCall[1]!.body as string)).toEqual({ current_password: 'oldpass', password: 'newpass123' })
  })

  it('(e) main.ts mount logic: with #mv-settings present the dynamic import mounts SettingsApp', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const { mountSettingsApp } = await import('../settings/mount')
    const el = document.getElementById('mv-settings')!
    mountSettingsApp(el)
    await flushPromises()
    await flushPromises()

    expect(el.querySelector('.st-tab')).not.toBeNull()
    expect(el.textContent).toContain('Appearance')
  })

  it('shows read-only note for non-admin and keeps seeded data', async () => {
    document.body.innerHTML =
      `<div id="mv-settings" data-settings='${JSON.stringify(settings)}' ` +
      `data-username="bob" data-is-admin="false"></div>`
    // не-админ: GET /api/settings → 403, но seed из шаблона уже есть
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failJson(403, 'forbidden')))
    const wrapper = mountApp()
    await flushPromises()

    expect(wrapper.find('.st-readonly-note').exists()).toBe(true)
    expect((wrapper.find('#st-media-dir').element as HTMLInputElement).value).toBe('/mnt/media')
  })
})
