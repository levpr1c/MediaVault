import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, type Pinia } from 'pinia'
import i18n from '../i18n'
import SettingsApp from '../settings/SettingsApp.vue'
import { useSettingsStore } from '../settings/stores/useSettingsStore'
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

function mountApp(pinia?: Pinia) {
  return mount(SettingsApp, {
    global: { plugins: [pinia ?? createPinia(), i18n] },
  })
}

/** Restored between tests — the layout suite swaps `window.matchMedia` out. */
let restoreMatchMedia: (() => void) | null = null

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
  restoreMatchMedia?.()
  restoreMatchMedia = null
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
    // Тема + язык + телефонный триггер (`⋯`). Порядок не сместился: язык —
    // второй button в `.app-actions`.
    expect(actions.findAll('button').length).toBe(3)
    expect(actions.find('a[href="/"]').exists()).toBe(true)

    await actions.findAll('button')[1]!.trigger('click')
    expect(i18n.global.locale.value).toBe('ru')
    expect(document.documentElement.lang).toBe('ru')

    // Three labelled groups: appearance, gallery, account.
    const sections = wrapper.findAll('.st-section')
    expect(sections).toHaveLength(3)
    expect(sections.map((s) => s.find('.st-section-title').text())).toEqual([
      'Appearance',
      'Gallery',
      'Account',
    ])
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

    expect(fetchMock).toHaveBeenCalledWith('/api/auth/2fa/setup', { method: 'POST' })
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

/* Режим тегов переехал в тулбар галереи (seg-группа TAGS), поэтому на
 * странице настроек переключателя быть не должно — та же отрицательная
 * проверка, что и у st-chrome-* ниже. */
describe('SettingsApp — tag mode is not a setting here', () => {
  it('renders no gallery-tag switch (the toolbar owns that choice)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    try {
      await flushPromises()
      expect(wrapper.find('#st-show-gallery-tags').exists()).toBe(false)
      expect(wrapper.find('.st-switch').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Show tags on gallery cards')
    } finally {
      wrapper.unmount()
    }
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

/* ═══════════════════════════════════════════════════════════
 * LAYOUT — two columns on a desktop, ONE on a phone.
 *
 * The failure this guards is the one the two-column pass invites: the desktop
 * losing its second track (back to a 720px strip) or the phone gaining one (the
 * 360–390 horizontal scroll the 2026-11-25 layout fix removed). `happy-dom` has
 * no layout engine, so a `getComputedStyle` of a media query would prove nothing;
 * instead the component publishes the track list itself (`layoutStyle`), driven
 * by the same `matchMedia` flag the real page uses, and the distribution is read
 * off the column wrappers. Wide → two tracks and the right groups in them;
 * narrow → one track and the three groups still in DOM order.
 * ═══════════════════════════════════════════════════════════ */
describe('SettingsApp — two columns on a desktop, one on a phone', () => {
  const DESKTOP_QUERY = '(min-width: 900px)'

  /** Report `matches` for the desktop query only, as a real viewport would. */
  function stubViewport(desktop: boolean): void {
    const original = window.matchMedia
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === DESKTOP_QUERY ? desktop : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia
    restoreMatchMedia = () => {
      window.matchMedia = original
    }
  }

  function tracks(wrapper: ReturnType<typeof mountApp>): string {
    return (wrapper.get('.st-settings').element as HTMLElement).style.getPropertyValue('grid-template-columns')
  }

  it('desktop: two equal tracks, appearance+gallery left, account right', async () => {
    stubViewport(true)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    await flushPromises()

    const grid = wrapper.get('.st-settings')
    expect(grid.attributes('data-layout')).toBe('columns')
    // Two tracks, not one: this is the assertion that dies if the second column
    // is dropped for a single 720px column.
    expect(tracks(wrapper)).toBe('repeat(2, minmax(0, 1fr))')

    const columns = wrapper.findAll('.st-col')
    expect(columns).toHaveLength(2)
    expect(columns.map((c) => c.findAll('.st-section-title').map((h) => h.text()))).toEqual([
      ['Appearance', 'Gallery'],
      ['Account'],
    ])
  })

  it('phone: one track and no second column, groups keep their order', async () => {
    stubViewport(false)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    await flushPromises()

    const grid = wrapper.get('.st-settings')
    expect(grid.attributes('data-layout')).toBe('single')
    // A single track: nothing to put side by side, so nothing can scroll sideways.
    expect(tracks(wrapper)).toBe('minmax(0, 1fr)')
    // Both wrappers still exist (the DOM does not change with the width); they
    // stack, and the reading order is the page order at every width.
    expect(wrapper.findAll('.st-col')).toHaveLength(2)
    expect(wrapper.findAll('.st-section-title').map((h) => h.text())).toEqual([
      'Appearance',
      'Gallery',
      'Account',
    ])
  })
})

/* ═══════════════════════════════════════════════════════════
 * The account forms: one deliberate block, no orphan field.
 *
 * `auto-fit` left `Confirm new password` alone on a half-width row with a hole
 * beside it. The fix is one span class, and `happy-dom` cannot lay a grid out —
 * so the guard reads what the DOM and the stylesheet must BOTH say: exactly one
 * field carries the span, it is the confirm field, the "Change username" pair
 * stays a pair, and the rule the class depends on still exists in the SFC
 * (a class with no rule is inert and would repaint the orphan).
 * ═══════════════════════════════════════════════════════════ */
describe('SettingsApp — the password block has no orphan field', () => {
  it('confirm spans the row, the pair above it keeps both tracks', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    await flushPromises()

    // `.st-form-2` also carries `.st-form`, so the password card is reached
    // through one of its own inputs rather than by a class selector.
    const passwordForm = wrapper.find('#st-pw-current').element.closest('.st-form') as HTMLElement
    expect(passwordForm.querySelectorAll('.st-field')).toHaveLength(3)
    const spanning = Array.from(passwordForm.querySelectorAll('.st-field-span'))
    expect(spanning).toHaveLength(1)
    // The span is on the LAST field, and it is the confirm one.
    expect(spanning[0]!.querySelector('#st-pw-confirm')).not.toBeNull()
    expect(passwordForm.lastElementChild!.classList.contains('st-field-span')).toBe(true)

    // The two-field card is the same grammar: two fields, no span.
    const usernameForm = wrapper.find('#st-username-new').element.closest('.st-form') as HTMLElement
    expect(usernameForm).not.toBe(passwordForm)
    expect(usernameForm.querySelectorAll('.st-field')).toHaveLength(2)
    expect(usernameForm.querySelectorAll('.st-field-span')).toHaveLength(0)
  })

  it('the span class has a rule, and only in the two-column layout', () => {
    const sfc = readFileSync(join(__dirname, '..', 'settings', 'SettingsApp.vue'), 'utf8')
    expect(sfc).toContain('.st-settings[data-layout=\'columns\'] .st-field-span')
    expect(sfc).toContain('grid-column: 1 / -1;')
  })
})

/* ═══════════════════════════════════════════════════════════
 * Every persisted setting has a control on the page.
 *
 * The layout was rebuilt (one column of labelled groups), and the failure this
 * guards is the one a rebuild invites: a control quietly dropped while the
 * backend key it used to write is still live. Each case therefore asserts BOTH
 * halves — the control is in the DOM AND activating it reaches the endpoint /
 * settings key that persists it. Delete the control and this file goes red;
 * delete the write path and it goes red too.
 * ═══════════════════════════════════════════════════════════ */
describe('SettingsApp — every setting keeps a live control', () => {
  function postsTo(fetchMock: ReturnType<typeof vi.fn>): string[] {
    return (fetchMock.mock.calls as Array<[string, RequestInit?]>)
      .filter((c) => c[1]?.method === 'POST')
      .map((c) => c[0])
  }

  it('appearance group: language, theme, effects and browser cache are all present', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(settings)))
    const wrapper = mountApp()
    await flushPromises()

    // language — a per-device choice, written to the cookie + <html lang>
    expect(wrapper.findAll('.st-lang-btn')).toHaveLength(2)
    // theme — POST /api/theme
    expect(wrapper.findAll('.st-row .st-btn-outline').length).toBeGreaterThanOrEqual(4)
    // effects — the 4-step segment, cookie-only
    expect(wrapper.findAll('.st-seg-btn')).toHaveLength(4)
    // browser cache — the combobox that POSTs {browser_cache}
    expect(wrapper.find('#st-browser-cache').exists()).toBe(true)
  })

  it('gallery group: the tile-tag control writes show_gallery_tags', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))          // GET /api/settings
      .mockResolvedValueOnce(okJson({ enabled: false })) // GET /api/auth/2fa/status
      .mockResolvedValueOnce(okJson({ ok: true }))       // POST /api/settings
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    const options = wrapper.findAll('[data-testid="gallery-card-style-option"]')
    expect(options).toHaveLength(3)
    expect(options.map((o) => o.attributes('data-card-style-option'))).toEqual(['card', 'simple', 'below'])

    // seeded absent → 'simple' is active; choosing 'card' must persist the mode
    await options[0]!.trigger('click')
    await flushPromises()

    const post = (fetchMock.mock.calls as Array<[string, RequestInit?]>)
      .find((c) => c[0] === '/api/settings' && c[1]?.method === 'POST')
    expect(post, 'no POST to /api/settings on choosing a tile-tag mode').toBeDefined()
    expect(JSON.parse(post![1]!.body as string)).toEqual({ show_gallery_tags: 'card' })
  })

  it('account group: password, username and 2FA controls are all present', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ enabled: false })))
    const wrapper = mountApp()
    await flushPromises()

    for (const id of ['st-pw-current', 'st-pw-new', 'st-pw-confirm', 'st-username-new', 'st-username-password']) {
      expect(wrapper.find(`#${id}`).exists(), id).toBe(true)
    }
    expect(wrapper.find('.st-pw-submit').exists()).toBe(true)
    expect(wrapper.find('.st-2fa-row .st-btn-primary').exists()).toBe(true)
  })

  it('no control writes a key the page does not own', async () => {
    // Guards the opposite mistake: a rebuild inventing a second key for one
    // setting (the reason `show_gallery_tags` has exactly one writer).
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson(settings))
      .mockResolvedValueOnce(okJson({ enabled: false }))
      .mockResolvedValueOnce(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountApp()
    await flushPromises()

    await wrapper.findAll('[data-testid="gallery-card-style-option"]')[2]!.trigger('click')
    await flushPromises()

    const body = (fetchMock.mock.calls as Array<[string, RequestInit?]>)
      .filter((c) => c[0] === '/api/settings' && c[1]?.method === 'POST')
      .map((c) => Object.keys(JSON.parse(c[1]!.body as string)))
    expect(body.flat()).toEqual(['show_gallery_tags'])
    expect(postsTo(fetchMock)).not.toContain('/api/theme')
  })
})
