import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, type Pinia } from 'pinia'
import i18n from '../i18n'
import SettingsApp from '../settings/SettingsApp.vue'
import { useSettingsStore, DEFAULT_SHOW_GALLERY_TAGS } from '../settings/stores/useSettingsStore'
import {
  useGalleryTags,
  useTagsOnHover,
  resetGalleryTags,
  SHOW_GALLERY_TAGS_KEY,
} from '../mediavault/composables/useGalleryTags'
import { useNotify } from '../shared/notify'

/* ═══════════════════════════════════════════════════════════
 * T9 + D6: SettingsApp — 2 таба (appearance + account), database
 * переехал в админку. (a) рендер 2 табов; (b) сегмент уровня →
 * per-device cookie mv-effects-level + html-атрибуты (БЕЗ POST /api/settings);
 * (b2) cookie wins над стором; (b3) без cookie активность едет за стором;
 * (c) 403 → error toast, состояние не меняется; (d) смена пароля →
 * /api/set_password; (e) mount-логика main.ts.
 * ═══════════════════════════════════════════════════════════ */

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
  effects_level: 3,
  browser_cache: 'default',
  fetch_backend: { rule34: 'api_raw', danbooru: 'api_raw', nhentai: 'api_raw', ehentai: 'api_raw' },
  metrics_snapshot_interval_sec: 300,
  metrics_retention_days: 7,
  metrics_token: '',
}

const SWITCH_ID = '#st-show-gallery-tags'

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
  document.documentElement.lang = 'en'
  // Изоляция: cookie уровня эффектов + html-атрибуты не должны перетекать между тестами
  document.cookie = 'mv-effects-level=;path=/;max-age=0'
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.documentElement.lang = 'en'
  delete document.documentElement.dataset.effectsLevel
  delete document.documentElement.dataset.threeBg
  delete document.documentElement.dataset.noEffects
  document.cookie = 'mv-effects-level=;path=/;max-age=0'
  const { toasts } = useNotify()
  toasts.splice(0, toasts.length)
})

describe('SettingsApp', () => {
  it('(a) renders both sections (appearance / account), no database section', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    await flushPromises()

    expect(wrapper.text()).toContain('Appearance')
    expect(wrapper.text()).toContain('Account')
    expect(wrapper.text()).not.toContain('Database')
  })

  it('(b) effects level segment writes cookie + html attrs, no POST /api/settings', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(settings))                // GET /api/settings
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    // Сегментный селектор уровня: 4 кнопки 3|2|1|0, активна текущая (store 3, cookie нет)
    const segments = wrapper.findAll('.st-seg-btn')
    expect(segments).toHaveLength(4)
    expect(wrapper.findAll('.st-seg-active')).toHaveLength(1)
    expect(wrapper.findAll('.st-seg-active')[0]!.text()).toContain('3')

    // клик по сегменту уровня 0 → cookie mv-effects-level=0 + html-атрибуты, БЕЗ POST
    await wrapper.find('.st-seg-btn[data-effects-level="0"]').trigger('click')
    await flushPromises()

    expect(document.cookie).toContain('mv-effects-level=0')
    expect(document.documentElement.dataset.effectsLevel).toBe('0')
    expect(document.documentElement.dataset.threeBg).toBe('0')
    expect(document.documentElement.dataset.noEffects).toBe('')

    // effects_level больше не едет на сервер: ни одного POST /api/settings
    const posts = (fetchMock.mock.calls as Array<[string, RequestInit?]>).filter(
      (c) => c[0] === '/api/settings' && c[1]?.method === 'POST',
    )
    expect(posts).toHaveLength(0)

    // cookie wins: активным становится именно сегмент 0, а не остаётся 3
    expect(wrapper.findAll('.st-seg-active')).toHaveLength(1)
    expect(wrapper.findAll('.st-seg-active')[0]!.text()).toContain('0')
  })

  it('(b2) active state: cookie wins over store when present', async () => {
    // cookie=1 при сторе 3 → активен сегмент 1 (per-device выбор приоритетнее)
    document.cookie = 'mv-effects-level=1;path=/;max-age=31536000'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))          // GET /api/settings
    const wrapper = mountApp()
    await flushPromises()

    expect(wrapper.findAll('.st-seg-active')).toHaveLength(1)
    expect(wrapper.findAll('.st-seg-active')[0]!.text()).toContain('1')
  })

  it('(b3) no cookie → active follows store.effectsLevel after loadSettings', async () => {
    // seed = 3, но GET /api/settings возвращает effects_level: 1, cookie отсутствует
    const serverSettings = { ...settings, effects_level: 1 }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(serverSettings)))    // GET /api/settings
    const wrapper = mountApp()
    await flushPromises()

    // активный сегмент не «застрял» на seed-значении 3 — переехал за сторожем на 1
    expect(wrapper.findAll('.st-seg-active')).toHaveLength(1)
    expect(wrapper.findAll('.st-seg-active')[0]!.text()).toContain('1')
  })

  it('(c) 403 on save shows error toast and keeps store state + UI value', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                                    // GET /api/settings
      .mockResolvedValueOnce(okJson({ enabled: false }))                          // GET /api/auth/2fa/status
      .mockResolvedValueOnce(failJson(403, 'forbidden'))                          // POST /api/settings → 403
    vi.stubGlobal('fetch', fetchMock)
    const pinia = createPinia()
    const wrapper = mountApp(pinia)
    await flushPromises()

    const store = useSettingsStore(pinia)
    expect(store.settings.browser_cache).toBe('default')

    // кастомный dropdown сохраняется по выбору опции → POST /api/settings
    await wrapper.find('#st-browser-cache').trigger('click') // открыть список
    const options = wrapper.findAll('li[role="option"]')
    expect(options.length).toBe(2) // default + nocache
    await options[1].trigger('click') // выбрать «Без кэша» (nocache)
    await flushPromises()

    expect(wrapper.find('.mv-toast-error').exists()).toBe(true)
    expect(wrapper.find('.mv-toast-error').text()).toContain('forbidden')
    // состояние не изменилось: ни в сторе, ни в UI
    expect(store.settings.browser_cache).toBe('default')
    expect(wrapper.find('#st-browser-cache .st-dd-value').text()).toBe('Default')
  })

  it('(d) account tab password flow posts to /api/set_password', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                                    // GET /api/settings
      .mockResolvedValueOnce(okJson({ enabled: false }))                          // GET /api/auth/2fa/status
      .mockResolvedValueOnce(okJson({ ok: true }))                                // POST /api/set_password
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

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

    expect(el.querySelector('.st-section')).not.toBeNull()
    expect(el.textContent).toContain('Appearance')
  })

  it('(f) header: shared AppHeader (mv brand) + 3 standard buttons, tabs still work', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    // AppHeader.toggleLocale пишет localStorage без try/catch — ин-мемори заглушка
    // как в AppHeader.test.ts.
    vi.stubGlobal(
      'localStorage',
      {
        getItem: vi.fn(() => null),
        setItem: vi.fn(),
        removeItem: vi.fn(),
        clear: vi.fn(),
        key: vi.fn(() => null),
        length: 0,
      } as unknown as Storage,
    )
    const wrapper = mountApp()
    await flushPromises()

    const header = wrapper.get('.app-header')
    expect(header.attributes('style')).toContain('--brand: #6366f1')
    expect(header.find('.app-brand').exists()).toBe(true)
    expect(header.find('.app-brand .brand-wordmark').text()).toBe('MediaVault')

    const actions = header.get('.app-actions')
    expect(actions.findAll('button').length).toBe(2)
    expect(actions.find('a[href="/"]').exists()).toBe(true)

    await actions.findAll('button')[1]!.trigger('click')
    expect(i18n.global.locale.value).toBe('ru')
    expect(document.documentElement.lang).toBe('ru')

    expect(wrapper.findAll('.st-section')).toHaveLength(2)
  })

  it('non-admin sees no readonly note, controls are enabled, seed username shown', async () => {
    document.body.innerHTML =
      `<div id="mv-settings" data-settings='${JSON.stringify(settings)}' ` +
      `data-username="bob" data-is-admin="false"></div>`
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    await flushPromises()

    expect(wrapper.find('.st-readonly-note').exists()).toBe(false)
    // первый theme-кнопка (после двух language-кнопок) не отключена
    const darkBtn = wrapper.findAll('.st-btn-outline')[2]!
    expect((darkBtn.element as HTMLButtonElement).disabled).toBe(false)
    // username из seed показан в account-табе
    expect(wrapper.find('.st-username').text()).toBe('bob')
  })

  it('2FA: enable flow fetches setup, shows QR, verifies code and shows recovery codes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okJson(settings))
      .mockResolvedValueOnce(okJson({ enabled: false }))
      .mockResolvedValueOnce(okJson({ secret: 'SECRET', qr_svg: '<svg>qr</svg>' }))
      .mockResolvedValueOnce(okJson({ recovery_codes: ['CODE1', 'CODE2'] }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    // Начальное состояние: 2FA отключена, кнопка Enable.
    expect(wrapper.text()).toContain('Disabled')
    await wrapper.find('.st-2fa-row .st-btn-primary').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledWith('/api/auth/2fa/setup')
    expect(wrapper.find('.st-2fa-qr').exists()).toBe(true)

    await wrapper.find('#st-2fa-code').setValue('123456')
    const verifyBtn = wrapper.findAll('.st-btn-primary').find((b) => b.text() === 'Verify')
    expect(verifyBtn).toBeDefined()
    await verifyBtn!.trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenLastCalledWith('/api/auth/2fa/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    })
    expect(wrapper.text()).toContain('CODE1')
    expect(wrapper.text()).toContain('CODE2')
  })

  it('2FA: disable flow posts code to /api/auth/2fa/disable', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okJson(settings))
      .mockResolvedValueOnce(okJson({ enabled: true }))
      .mockResolvedValueOnce(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    // Статус вернул enabled:true → показываем состояние «Включена» + Disable.
    expect(wrapper.text()).toContain('Enabled')
    await wrapper.find('.st-2fa-row .st-btn-outline').trigger('click')
    await flushPromises()
    expect(wrapper.find('#st-2fa-disable-code').exists()).toBe(true)

    await wrapper.find('#st-2fa-disable-code').setValue('654321')
    const verifyBtn = wrapper.findAll('.st-btn-primary').find((b) => b.text() === 'Verify')
    expect(verifyBtn).toBeDefined()
    await verifyBtn!.trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenLastCalledWith('/api/auth/2fa/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '654321' }),
    })
  })
})

/* ═══════════════════════════════════════════════════════════
 * show_gallery_tags — переключатель «теги на карточках галереи».
 * (a) рендер с i18n-подписью (en + ru, т.е. НЕ хардкод);
 * (b) клик → POST /api/settings с ключом show_gallery_tags (существующий путь
 *     store.save, не отдельный fetch);
 * (c) дефолт true — ключа нет ни в seed, ни в ответе;
 * (c2) show_gallery_tags:false из ответа едет в стор и в UI;
 * (e) ошибка сохранения → переключатель возвращается к сохранённому значению;
 * (d) composable useGalleryTags: реактивное чтение, фолбэк true, инверсия
 *     useTagsOnHover, один запрос на SPA.
 * ═══════════════════════════════════════════════════════════ */
describe('SettingsApp — show_gallery_tags', () => {
  it('(a) renders a role=switch card labelled from i18n (en and ru, no hardcode)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    await flushPromises()

    const sw = wrapper.get(SWITCH_ID)
    expect(sw.attributes('role')).toBe('switch')
    expect(sw.attributes('aria-checked')).toBe('true')

    // Подпись/описание берутся из i18n-ключей, а не из строк в разметке.
    expect(wrapper.text()).toContain(i18n.global.t('settings.showGalleryTags.label'))
    expect(wrapper.text()).toContain(i18n.global.t('settings.showGalleryTags.description'))
    expect(wrapper.text()).toContain('Show tags on gallery cards')

    // label связан с кнопкой (`for` == id) — имя переключателя доступно скринридеру.
    expect(wrapper.get(`label[for="st-show-gallery-tags"]`).text())
      .toBe('Show tags on gallery cards')

    // Карточка — корень дочернего компонента, поэтому Vue вешает на неё scope-id
    // ОБОИХ компонентов: без родительского M3-карточка (.st-card из SettingsApp)
    // не применилась бы. Это опора на неявное поведение scoped-CSS.
    const card = wrapper.get(SWITCH_ID).element.closest('.st-card') as HTMLElement
    expect(card.getAttributeNames().filter((n) => n.startsWith('data-v-')).length)
      .toBeGreaterThanOrEqual(2)

    // Тот же переключатель на ru — доказательство, что текст не зашит.
    i18n.global.locale.value = 'ru'
    await flushPromises()
    expect(wrapper.text()).toContain('Показывать теги на карточках галереи')
    expect(wrapper.text()).not.toContain('Show tags on gallery cards')
  })

  it('(b) click sends show_gallery_tags through the existing save path (POST /api/settings)', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                                  // GET /api/settings
      .mockResolvedValueOnce(okJson({ enabled: false }))                        // GET /api/auth/2fa/status
      .mockResolvedValueOnce(okJson({ ok: true }))                              // POST /api/settings
    vi.stubGlobal('fetch', fetchMock)
    const pinia = createPinia()
    const wrapper = mountApp(pinia)
    await flushPromises()

    await wrapper.get(SWITCH_ID).trigger('click')
    await flushPromises()

    // Ровно тот же путь, что у browser_cache: store.save → mutateJson('/api/settings')
    const postCall = fetchMock.mock.calls.find(
      (c) => c[0] === '/api/settings' && c[1]?.method === 'POST',
    )
    expect(postCall).toBeDefined()
    expect(JSON.parse(postCall![1]!.body as string)).toEqual({ show_gallery_tags: false })
    expect((postCall![1]!.headers as Record<string, string>)['Content-Type'])
      .toBe('application/json')

    // Стор обновился, UI остался выключенным (оптимистичный ref подтверждён)
    expect(useSettingsStore(pinia).settings.show_gallery_tags).toBe(false)
    expect(useSettingsStore(pinia).showGalleryTags).toBe(false)
    expect(wrapper.get(SWITCH_ID).attributes('aria-checked')).toBe('false')

    // Повторный клик возвращает true тем же путём
    fetchMock.mockResolvedValueOnce(okJson({ ok: true }))
    await wrapper.get(SWITCH_ID).trigger('click')
    await flushPromises()
    const posts = (fetchMock.mock.calls as Array<[string, RequestInit?]>).filter(
      (c) => c[0] === '/api/settings' && c[1]?.method === 'POST',
    )
    expect(posts).toHaveLength(2)
    expect(JSON.parse(posts[1]![1]!.body as string)).toEqual({ show_gallery_tags: true })
  })

  it('(c) defaults to true — the key is absent from seed and from GET /api/settings', async () => {
    expect('show_gallery_tags' in settings).toBe(false)
    expect(DEFAULT_SHOW_GALLERY_TAGS).toBe(true)
    expect(SHOW_GALLERY_TAGS_KEY).toBe('show_gallery_tags')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const pinia = createPinia()
    const wrapper = mountApp(pinia)
    await flushPromises()

    expect(useSettingsStore(pinia).showGalleryTags).toBe(true)
    expect(wrapper.get(SWITCH_ID).classes()).toContain('st-switch-on')
    expect(wrapper.get(SWITCH_ID).attributes('aria-checked')).toBe('true')
  })

  it('(c2) show_gallery_tags:false from the server reaches the store and the UI', async () => {
    const pinia = createPinia()
    vi.stubGlobal(
      'fetch',
      vi.fn()
        .mockResolvedValueOnce(okJson({ ...settings, show_gallery_tags: false }))
        .mockResolvedValueOnce(okJson({ enabled: false })),
    )
    const wrapper = mountApp(pinia)
    await flushPromises()

    expect(useSettingsStore(pinia).showGalleryTags).toBe(false)
    expect(wrapper.get(SWITCH_ID).attributes('aria-checked')).toBe('false')
    expect(wrapper.get(SWITCH_ID).classes()).not.toContain('st-switch-on')
  })

  it('(e) failed save reverts the switch to the stored value', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))                                  // GET /api/settings
      .mockResolvedValueOnce(okJson({ enabled: false }))                        // GET /api/auth/2fa/status
      .mockResolvedValueOnce(failJson(403, 'forbidden'))                        // POST /api/settings → 403
    vi.stubGlobal('fetch', fetchMock)
    const pinia = createPinia()
    const wrapper = mountApp(pinia)
    await flushPromises()

    await wrapper.get(SWITCH_ID).trigger('click')
    await flushPromises()

    expect(wrapper.find('.mv-toast-error').exists()).toBe(true)
    expect(useSettingsStore(pinia).showGalleryTags).toBe(true)
    expect(wrapper.get(SWITCH_ID).attributes('aria-checked')).toBe('true')
  })
})

/* Контракт чтения для галереи (другой SPA-билд): дефолт ВСЕГДА true —
 * отсутствующий ключ, 401 и сетевая ошибка не имеют права спрятать теги. */
describe('useGalleryTags — composable', () => {
  beforeEach(() => resetGalleryTags())
  afterEach(() => {
    resetGalleryTags()
    vi.unstubAllGlobals()
  })

  it('(d1) defaults to true and keeps it when the key is missing from the response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({ effects_level: 3 }))
    vi.stubGlobal('fetch', fetchMock)

    const showTags = useGalleryTags()
    expect(showTags.value).toBe(true) // первая отрисовка — default-ON

    await flushPromises()
    expect(showTags.value).toBe(true)
    expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/settings')).toHaveLength(1)
  })

  it('(d2) reactive update from false, inverted useTagsOnHover, one request per SPA', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({ show_gallery_tags: false }))
    vi.stubGlobal('fetch', fetchMock)

    const showTags = useGalleryTags()
    const tagsOnHover = useTagsOnHover()
    expect(showTags.value).toBe(true) // до ответа
    expect(tagsOnHover.value).toBe(false)

    await flushPromises()
    expect(showTags.value).toBe(false)
    expect(tagsOnHover.value).toBe(true)

    // Второй/третий вызовы не плодят запросы — состояние общее на модуль.
    void useGalleryTags()
    void useTagsOnHover()
    await flushPromises()
    expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/settings')).toHaveLength(1)
  })

  it('(d3) non-ok response and network failure both leave the default true', async () => {
    const failMock = vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })
    vi.stubGlobal('fetch', failMock)
    const onUnauth = useGalleryTags()
    await flushPromises()
    expect(onUnauth.value).toBe(true)
    resetGalleryTags()

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const offline = useGalleryTags()
    await flushPromises()
    expect(offline.value).toBe(true)
  })
})

/* W5-chrome2 (b): переключатель pin/unpin вырезан из Settings целиком —
 * остаётся только закреплённый вариант chrome галереи, значит Settings
 * больше не предлагает настройку «закрепить/открепить панели».
 * TDD: RED first (карточка st-chrome-* всё ещё рендерится в проде). */
describe('SettingsApp gallery chrome', () => {
  it('gallery chrome card is gone — pinning is not a setting', async () => {
    localStorage.clear()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    try {
      await flushPromises()
      /* Ни карточки st-card, ни её четырёх кнопок Float/Dock в DOM быть не должно. */
      for (const id of [
        'st-chrome-card',
        'st-chrome-toolbar-float',
        'st-chrome-toolbar-dock',
        'st-chrome-sidebar-float',
        'st-chrome-sidebar-dock',
      ]) {
        expect(wrapper.find(`[data-testid="${id}"]`).exists(), id).toBe(false)
      }
    } finally {
      wrapper.unmount()
      localStorage.clear()
    }
  })
})
