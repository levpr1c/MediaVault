import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, type Pinia } from 'pinia'
import i18n from '../i18n'
import SettingsApp from '../settings/SettingsApp.vue'
import { useNotify } from '../shared/notify'

/* ═══════════════════════════════════════════════════════════
 * D6 (Settings B+): настройки доступны ВСЕМ ролям.
 * (a) смена языка → documentElement.lang + cookie + CustomEvent;
 * (b) theme → POST /api/theme; (c) пароли не совпали → toast, без fetch;
 * (d) change_username → POST /api/account/change_username;
 * (e) noJS-обёртка: язык не ломает рендер при старте с ru-локалью.
 * ═══════════════════════════════════════════════════════════ */

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const settings = {
  media_dir: '/mnt/media',
  gallery_dir: 'Gallery',
  comics_dir: 'Comics',
  downloads_dir: 'Downloads',
  effects: true,
  three_bg: true,
  effects_level: 3,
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
  document.body.innerHTML =
    `<div id="mv-settings" data-settings='${JSON.stringify(settings)}' ` +
    `data-username="root" data-is-admin="true"></div>`
  i18n.global.locale.value = 'en'
  document.documentElement.lang = 'en'
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.documentElement.lang = 'en'
  const { toasts } = useNotify()
  toasts.splice(0, toasts.length)
})

describe('SettingsB (D6 — все роли)', () => {
  it('(a) language button switches document.lang, sets cookie and dispatches event', async () => {
    const wrapper = mountApp()
    await flushPromises()

    const dispatched = vi.fn()
    document.addEventListener('languageChanged', dispatched)

    await wrapper.findAll('.st-lang-btn')[1]!.trigger('click') // Russian

    expect(i18n.global.locale.value).toBe('ru')
    expect(document.documentElement.lang).toBe('ru')
    expect(document.cookie).toContain('mediavault_lang=ru')
    expect(dispatched).toHaveBeenCalledWith(expect.objectContaining({ detail: { lang: 'ru' } }))
  })

  it('(b) theme change posts to /api/theme', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                              // GET /api/settings
      .mockResolvedValueOnce(okJson({ enabled: false }))                    // GET /api/auth/2fa/status
      .mockResolvedValueOnce(okJson({ ok: true }))                          // POST /api/theme
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    const themeBtns = wrapper.findAll('.st-btn-outline')
    await themeBtns[3]!.trigger('click') // Light (после en/ru/dark)
    await flushPromises()

    const postCall = fetchMock.mock.calls[2]!
    expect(postCall[0]).toBe('/api/theme')
    expect(JSON.parse(postCall[1]!.body as string)).toEqual({ theme: 'light' })
  })

  it('(c) password mismatch shows toast, does not POST', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(settings))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    await wrapper.findAll('.st-tab')[1]!.trigger('click') // account
    await wrapper.find('#st-pw-new').setValue('newpass123')
    await wrapper.find('#st-pw-confirm').setValue('otherpass')
    await wrapper.find('.st-pw-submit').trigger('click')
    await flushPromises()

    expect(wrapper.find('.mv-toast-error').exists()).toBe(true)
    const postPaths = fetchMock.mock.calls.map((c) => c[0])
    expect(postPaths).not.toContain('/api/set_password')
  })

  it('(d) change username posts to /api/account/change_username', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                              // GET /api/settings
      .mockResolvedValueOnce(okJson({ enabled: false }))                    // GET /api/auth/2fa/status
      .mockResolvedValueOnce(okJson({ ok: true }))                          // POST /api/account/change_username
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    await wrapper.findAll('.st-tab')[1]!.trigger('click') // account
    await wrapper.find('#st-username-new').setValue('bob2')
    await wrapper.find('#st-username-password').setValue('oldpass')
    // кнопка смены имени — вторая .st-btn-primary
    const btns = wrapper.findAll('.st-btn-primary')
    await btns[1]!.trigger('click')
    await flushPromises()

    const postCall = fetchMock.mock.calls[2]!
    expect(postCall[0]).toBe('/api/account/change_username')
    expect(JSON.parse(postCall[1]!.body as string)).toEqual({ username: 'bob2', password: 'oldpass' })
  })
})
