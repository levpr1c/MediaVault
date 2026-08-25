import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MotionPlugin } from 'motion-v'
import i18n from '../i18n'
import LoginApp from '../portal/LoginApp.vue'
import SetupApp from '../portal/SetupApp.vue'
import PortalToolbar from '../portal/PortalToolbar.vue'

/* ═══════════════════════════════════════════════════════════
 * E1: portal bundle (login + setup). (a) LoginApp → POST
 * /api/login, 401 → ошибка, ok → redirect '/'; show/hide
 * пароля. (b) SetupApp — мастер 3 шага: валидация аккаунта,
 * deployment, POST /setup с полным телом (credentials очищаются
 * от пустых полей), инфо-зона «зачем и почему» (hover/focus),
 * шаг 3: rule34/danbooru видны сразу, «Другие источники» —
 * аккордеон; «Пропустить» на шаге 3 шлёт /setup с пустыми media,
 * успех → зелёный статус → авто-редирект /login через 600ms.
 * Контракты: misc.py POST /setup, auth.py POST /api/login.
 * ═══════════════════════════════════════════════════════════ */

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, status: 200, json: async () => data }
}

function failJson(status: number, data: unknown): MockResponse {
  return { ok: false, status, json: async () => data }
}

function stubLocation(): { calls: string[] } {
  const calls: string[] = []
  const location = {
    get href(): string {
      return calls[calls.length - 1] ?? ''
    },
    set href(value: string) {
      calls.push(value)
    },
  }
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: location,
    writable: true,
  })
  return { calls }
}

const originalLocation = window.location

/* ───── CSS source contract (happy-dom не инжектит <style> из SFC; portal
 * style.css — отдельный файл, читаем его напрямую — конвенция cssBlock,
 * как в c5-restored-classes.test.ts) ───── */
const PORTAL_CSS_PATH = join(process.cwd(), 'src/portal/style.css')
const PORTAL_CSS_SOURCE = readFileSync(PORTAL_CSS_PATH, 'utf8')

function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = PORTAL_CSS_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

beforeEach(() => {
  document.body.innerHTML = ''
  i18n.global.locale.value = 'en'
  document.documentElement.lang = 'en'
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.documentElement.lang = 'en'
  // Изоляция: cookie уровня эффектов + html-атрибуты не должны перетекать
  // между тестами (initialEffectsLevel/threeBg читают их при монтировании).
  delete document.documentElement.dataset.effectsLevel
  delete document.documentElement.dataset.threeBg
  delete document.documentElement.dataset.noEffects
  document.cookie = 'mv-effects-level=;path=/;max-age=0'
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: originalLocation,
    writable: true,
  })
})

describe('LoginApp (portal)', () => {
  function mountLogin(): VueWrapper {
    return mount(LoginApp, { global: { plugins: [i18n, MotionPlugin] } })
  }

  it('renders username/password fields and sign-in button', () => {
    const wrapper = mountLogin()
    expect(wrapper.find('#mv-login-username').exists()).toBe(true)
    expect(wrapper.find('#mv-login-password').exists()).toBe(true)
    expect(wrapper.text()).toContain('Sign In')
    expect(wrapper.text()).toContain('Sign in to your account')
  })

  it('toggles password visibility on eye click', async () => {
    const wrapper = mountLogin()
    const input = wrapper.find('#mv-login-password')
    expect(input.attributes('type')).toBe('password')
    await wrapper.find('.portal-eye').trigger('click')
    expect(wrapper.find('#mv-login-password').attributes('type')).toBe('text')
    await wrapper.find('.portal-eye').trigger('click')
    expect(wrapper.find('#mv-login-password').attributes('type')).toBe('password')
  })

  it('posts credentials to /api/login and redirects to / on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const spy = stubLocation()

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('admin123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledWith('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    })
    expect(spy.calls).toContain('/')
  })

  it('shows error message on 401 wrong_credentials', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failJson(401, { error: 'wrong_credentials' })))
    const spy = stubLocation()

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('wrong')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.portal-error').text()).toContain('Invalid username or password')
    expect(spy.calls).toHaveLength(0)
  })

  it('shows server error on network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')))
    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('admin123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.portal-error').text()).toContain('Server error')
  })

  it('toolbar language toggle writes mediavault_lang cookie and dispatches languageChanged', async () => {
    const dispatched = vi.fn()
    document.addEventListener('languageChanged', dispatched as EventListener)
    const wrapper = mountLogin()
    const langBtn = wrapper.findAll('.portal-toolbar button')[1]!
    await langBtn.trigger('click')

    expect(i18n.global.locale.value).toBe('ru')
    expect(document.cookie).toContain('mediavault_lang=ru')
    expect(dispatched).toHaveBeenCalledTimes(1)
    expect(dispatched).toHaveBeenCalledWith(expect.objectContaining({ detail: { lang: 'ru' } }))
    document.removeEventListener('languageChanged', dispatched as EventListener)
  })
})

describe('SetupApp (portal)', () => {
  function mountSetup(): VueWrapper {
    return mount(SetupApp, { global: { plugins: [i18n, MotionPlugin] } })
  }

  async function fillAccount(
    wrapper: VueWrapper,
    opts: { username?: string; password?: string; confirm?: string } = {},
  ): Promise<void> {
    await wrapper.find('#mv-setup-username').setValue(opts.username ?? 'god')
    await wrapper.find('#mv-setup-password').setValue(opts.password ?? 'godpass')
    await wrapper.find('#mv-setup-confirm').setValue(opts.confirm ?? opts.password ?? 'godpass')
  }

  async function submitStep(wrapper: VueWrapper): Promise<void> {
    await wrapper.find('form').trigger('submit')
    await flushPromises()
  }

  it('renders 3-step wizard with wide layout and context info card', () => {
    const wrapper = mountSetup()
    expect(wrapper.findAll('.portal-steps .step')).toHaveLength(3)
    expect(wrapper.find('#mv-setup-username').exists()).toBe(true)
    // T18: текстовая метка «шаг N» заменена прогресс-баром (сегмент 1 активен)
    const segs = wrapper.findAll('.m3p-progress-seg')
    expect(segs).toHaveLength(3)
    expect(segs[0]?.classes()).toContain('active')
    expect(wrapper.find('.portal-grid').exists()).toBe(false)
    expect(wrapper.find('.portal-info').exists()).toBe(false)
    expect(wrapper.find('.setup-info-zone').exists()).toBe(true)
    expect(wrapper.findAll('.setup-section')).toHaveLength(0)
    expect(wrapper.text()).toContain('Create the owner account')
  })

  it('does not render the PortalToolbar on setup (toolbar stays on login only)', () => {
    const wrapper = mountSetup()
    expect(wrapper.findComponent(PortalToolbar).exists()).toBe(false)
  })

  it('setup header stacks title above step text and places info zone on the right (cssBlock)', () => {
    const header = cssBlock('.setup-header')
    expect(header).toContain('display: flex')
    expect(header).toContain('justify-content: space-between')
    expect(header).toContain('align-items: flex-start')
    const row = cssBlock('.setup-header-title-row')
    expect(row).toContain('flex-direction: column')
    const zone = cssBlock('.setup-info-zone')
    expect(zone).toContain('max-width: 55%')
  })

  it('validates: empty username blocks next', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper, { username: '', password: 'godpass', confirm: 'godpass' })
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('.portal-error').text()).toContain('Username is required')
    expect(wrapper.find('#mv-setup-username').exists()).toBe(true)
  })

  it('validates: short password blocks next', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper, { password: 'abc', confirm: 'abc' })
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('.portal-error').text()).toContain('at least 4 characters')
  })

  it('validates: password mismatch blocks next', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper, { password: 'godpass', confirm: 'otherpass' })
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('.portal-error').text()).toContain('do not match')
  })

  it('walks through all 3 steps', async () => {
    const wrapper = mountSetup()
    const activeSeg = (i: number) => wrapper.findAll('.m3p-progress-seg')[i]?.classes()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    // T18: шаги различаются по прогресс-бару — текстовая метка «шаг N» удалена
    expect(activeSeg(1)).toContain('active')

    await submitStep(wrapper)
    expect(activeSeg(2)).toContain('active')

    await wrapper.find('.btn-ghost').trigger('click')
    await flushPromises()
    expect(activeSeg(1)).toContain('active')
  })

  it('has no skip button on step 1', () => {
    const wrapper = mountSetup()
    expect(wrapper.find('.btn-ghost').exists()).toBe(false)
  })

  it('shows deployment, appearance and performance sections on step 2 with empty info zone', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)

    expect(wrapper.findAll('.setup-section')).toHaveLength(3)
    expect(wrapper.text()).toContain('Deployment mode')
    expect(wrapper.find('.setup-info-zone').text()).toBe('')

    await wrapper.find('input[name="deployment"][value="public"]').setValue(true)
    await flushPromises()
    expect(wrapper.find('.setup-info-zone').text()).toBe('')
  })

  it('wraps the three step-2 sections in the setup-step2-grid (3-column layout)', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)

    const grid = wrapper.find('.setup-step2-grid')
    expect(grid.exists()).toBe(true)
    expect(grid.findAll('.setup-section')).toHaveLength(3)
    // CSS-контракт: grid-обёртка строит 3 равные колонки (конвенция cssBlock)
    expect(cssBlock('.setup-step2-grid')).toContain('grid-template-columns: repeat(3, 1fr)')
    // Все сегменты шага 2 унифицированы — компактного варианта --sm больше нет
    expect(PORTAL_CSS_SOURCE).not.toContain('segmented--sm')
  })

  it('shows media dir and API keys on step 3; other sources open on toggle', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    await submitStep(wrapper)

    // rule34 + danbooru visible immediately, without any click
    expect(wrapper.findAll('.keys-group').length).toBeGreaterThanOrEqual(2)
    expect(wrapper.find('#mv-setup-rule34-uid').exists()).toBe(true)
    expect(wrapper.find('#mv-setup-danbooru-login').exists()).toBe(true)
    expect(wrapper.find('#mv-setup-mediadir').exists()).toBe(true)
    // CSS-контракт: спейсер ставит input mediaDir на строку полей ввода
    expect(cssBlock('.setup-media-title-gap')).toContain('visibility: hidden')
    expect(cssBlock('.setup-media-title-gap')).toContain('height: 50.5px')

    // «Other sources» body is always in the DOM — visibility is the .open class
    const collapse = wrapper.find('.portal-collapse')
    expect(wrapper.find('.portal-collapse-body').exists()).toBe(true)
    expect(collapse.classes()).not.toContain('open')
    expect(wrapper.find('#mv-setup-nhentai-key').exists()).toBe(true)

    await wrapper.find('.portal-collapse-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.find('.portal-collapse').classes()).toContain('open')
    expect(wrapper.find('#mv-setup-nhentai-key').exists()).toBe(true)
  })

  it('posts full body to /setup, shows success status, redirects after ~600ms', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true, redirect: '/login' }))
    vi.stubGlobal('fetch', fetchMock)
    const spy = stubLocation()

    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    await wrapper.find('input[name="deployment"][value="public"]').setValue(true)
    await submitStep(wrapper)
    await wrapper.find('#mv-setup-mediadir').setValue('~/media')
    await submitStep(wrapper)

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/setup')
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    const body = JSON.parse((init as RequestInit).body as string) as Record<string, unknown>
    expect(body.username).toBe('god')
    expect(body.password).toBe('godpass')
    expect(body.deployment).toBe('public')
    expect(body.media_dir).toBe('~/media')
    expect(['dark', 'light']).toContain(body.theme)
    expect([0, 1, 2, 3]).toContain(body.effects_level)
    expect(['en', 'ru']).toContain(body.lang)
    expect(body.credentials).toEqual({})

    expect(wrapper.find('.portal-success').exists()).toBe(true)
    expect(wrapper.text()).toContain('Account created')
    expect(spy.calls).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(600)
    expect(spy.calls).toContain('/login')
  })

  it('info zone fills on hover and focus and empties on leave', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    await submitStep(wrapper)

    const zone = wrapper.find('.setup-info-zone')
    expect(zone.text()).toBe('')

    await wrapper.find('[data-help="MediaDir"]').trigger('mouseenter')
    await flushPromises()
    expect(zone.text()).toContain('media library')
    await wrapper.find('[data-help="MediaDir"]').trigger('mouseleave')
    await flushPromises()
    expect(zone.text()).toBe('')

    await wrapper.find('#mv-setup-mediadir').trigger('focusin')
    await flushPromises()
    expect(zone.text()).toContain('media library')
    await wrapper.find('#mv-setup-mediadir').trigger('focusout')
    await flushPromises()
    expect(zone.text()).toBe('')
  })

  it('level segments carry data-help and fill the info zone on hover', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)

    const level3 = wrapper.find('[data-help="Level3"]')
    expect(level3.exists()).toBe(true)
    expect(level3.text()).toContain('All effects')

    await level3.trigger('mouseenter')
    await flushPromises()
    expect(wrapper.find('.setup-info-zone').text()).toContain('Maximum effects')

    await level3.trigger('mouseleave')
    await flushPromises()
    expect(wrapper.find('.setup-info-zone').text()).toBe('')
  })

  it('clicking a level segment writes the mv-effects-level cookie and html data attribute', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)

    const level2 = wrapper.find('[data-help="Level2"]')
    expect(level2.exists()).toBe(true)
    await level2.trigger('click')
    await flushPromises()

    // applyLevel: cookie (per-device персист, как mediavault_lang) + атрибуты <html>
    expect(document.cookie).toContain('mv-effects-level=2')
    expect(document.documentElement.dataset.effectsLevel).toBe('2')
    expect(document.documentElement.dataset.threeBg).toBe('0')
  })

  it('skip on step 3 posts /setup with empty media_dir and credentials', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true, redirect: '/login' }))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    await submitStep(wrapper)
    await wrapper.find('#mv-setup-mediadir').setValue('~/media')
    await wrapper.find('.portal-collapse-toggle').trigger('click')
    await flushPromises()
    await wrapper.find('#mv-setup-rule34-uid').setValue('u1')

    const ghostButtons = wrapper.findAll('.btn-ghost')
    expect(ghostButtons).toHaveLength(2)
    await ghostButtons[1]!.trigger('click')
    await flushPromises()

    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string) as {
      media_dir: string
      credentials: Record<string, Record<string, string>>
    }
    expect(body.media_dir).toBe('')
    expect(body.credentials).toEqual({})
  })

  it('omits empty credential fields and keeps filled ones', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true, redirect: '/login' }))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    await submitStep(wrapper)

    await wrapper.find('.portal-collapse-toggle').trigger('click')
    await flushPromises()
    await wrapper.find('#mv-setup-rule34-uid').setValue('u1')
    await wrapper.find('#mv-setup-rule34-key').setValue('')
    await wrapper.find('#mv-setup-danbooru-login').setValue('')
    await wrapper.find('#mv-setup-danbooru-key').setValue('dk')
    await submitStep(wrapper)

    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string) as {
      credentials: Record<string, Record<string, string>>
    }
    expect(body.credentials.rule34).toEqual({ uid: 'u1' })
    expect(body.credentials.danbooru).toEqual({ key: 'dk' })
    expect('nhentai' in body.credentials).toBe(false)
  })

  it('shows username_taken error on 400', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failJson(400, { error: 'username_taken' })))
    const spy = stubLocation()

    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    await submitStep(wrapper)
    await submitStep(wrapper)

    expect(wrapper.find('.portal-error').text()).toContain('already taken')
    expect(spy.calls).toHaveLength(0)
  })

  it('shows already_setup error on 404', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failJson(404, { error: 'already_setup' })))
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    await submitStep(wrapper)
    await submitStep(wrapper)

    expect(wrapper.find('.portal-error').text()).toContain('already set up')
  })

  it('stepper marks completed steps as done and current step as active', async () => {
    const wrapper = mountSetup()

    let steps = wrapper.findAll('.portal-steps .step')
    expect(steps).toHaveLength(3)
    expect(steps[0]!.classes()).toContain('active')
    expect(steps.some((s) => s.classes().includes('done'))).toBe(false)

    await fillAccount(wrapper)
    await submitStep(wrapper)
    await flushPromises()
    steps = wrapper.findAll('.portal-steps .step')
    expect(steps[0]!.classes()).toContain('done')
    expect(steps[1]!.classes()).toContain('active')
    expect(steps[2]!.classes()).not.toContain('done')
  })

  it('side back button is hidden on step 1 and navigates backward from step 2', async () => {
    const wrapper = mountSetup()
    expect(wrapper.find('.setup-nav--left .btn-ghost').exists()).toBe(false)

    await fillAccount(wrapper)
    await submitStep(wrapper)
    await flushPromises()

    const back = wrapper.find('.setup-nav--left .btn-ghost')
    expect(back.exists()).toBe(true)
    expect(back.text()).toContain('Back')

    await back.trigger('click')
    await flushPromises()
    // T18: возврат на шаг 1 проверяется по прогресс-бару (метка «шаг N» удалена)
    const segsAfterBack = wrapper.findAll('.m3p-progress-seg')
    expect(segsAfterBack[0]?.classes()).toContain('active')
    expect(segsAfterBack[1]?.classes()).not.toContain('done')
    expect(wrapper.find('.setup-nav--left .btn-ghost').exists()).toBe(false)
  })

  it('forward button is disabled while account is invalid and enabled when valid', async () => {
    const wrapper = mountSetup()
    expect(wrapper.find('.setup-nav-btn--forward').attributes('disabled')).toBeDefined()

    await wrapper.find('#mv-setup-username').setValue('god')
    await wrapper.find('#mv-setup-password').setValue('godpass')
    await wrapper.find('#mv-setup-confirm').setValue('godpass')
    await flushPromises()
    expect(wrapper.find('.setup-nav-btn--forward').attributes('disabled')).toBeUndefined()
  })

  it('side forward button advances steps and labels the last step Finish', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await flushPromises()

    const fwd = wrapper.find('.setup-nav-btn--forward')
    expect(fwd.text()).toContain('Next')
    await fwd.trigger('click')
    await flushPromises()
    // T18: прогресс-бар вместо текстовой метки шага
    expect(wrapper.findAll('.m3p-progress-seg')[1]?.classes()).toContain('active')

    await wrapper.find('.setup-nav-btn--forward').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.m3p-progress-seg')[2]?.classes()).toContain('active')
    expect(wrapper.find('.setup-nav-btn--forward').text()).toContain('Finish setup')
  })

  it('skip button appears only on the last step and submits /setup', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true, redirect: '/login' }))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountSetup()
    expect(wrapper.find('.setup-nav--right .btn-ghost').exists()).toBe(false)

    await fillAccount(wrapper)
    await submitStep(wrapper)
    await flushPromises()
    expect(wrapper.find('.setup-nav--right .btn-ghost').exists()).toBe(false)

    await submitStep(wrapper)
    await flushPromises()
    const skip = wrapper.find('.setup-nav--right .btn-ghost')
    expect(skip.exists()).toBe(true)
    expect(skip.text()).toContain('Skip')

    await skip.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/setup', expect.anything())
    expect(wrapper.find('.portal-success').exists()).toBe(true)
  })
})
