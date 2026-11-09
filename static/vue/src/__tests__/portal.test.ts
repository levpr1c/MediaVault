import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MotionPlugin } from 'motion-v'
import i18n from '../i18n'
import LoginApp from '../portal/LoginApp.vue'
import SetupApp from '../portal/SetupApp.vue'
import PortalToolbar from '../portal/PortalToolbar.vue'
import { readHomeConfig } from '../portal/store'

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

/** Every {@link mountSetup} wrapper, unmounted in `afterEach` (see the comment there). */
const mountedWrappers: VueWrapper[] = []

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

/* happy-dom 20 не предоставляет localStorage — инжектим минимальный
 * Storage-stub, иначе темы (PortalToolbar currentTheme/toggleTheme) не
 * запускаются в тестах вообще. */
function stubLocalStorage(): void {
  const store = new Map<string, string>()
  const storage = {
    get length(): number {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (key: string) => store.delete(key),
    setItem: (key: string, value: string) => store.set(key, String(value)),
  }
  vi.stubGlobal('localStorage', storage)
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
  stubLocalStorage()
})

afterEach(() => {
  // Unmount FIRST: the wizard's pending `/login` redirect is cancelled in its
  // `onBeforeUnmount`, so unmounting must happen while the timers are still the
  // ones it scheduled.
  for (const wrapper of mountedWrappers.splice(0)) {
    try {
      wrapper.unmount()
    } catch {
      // A wrapper whose component already unmounted itself.
    }
  }
  vi.useRealTimers()
  // localStorage-стаб ещё на месте — чистим ДО unstubAllGlobals.
  localStorage.removeItem('mv-theme')
  localStorage.removeItem('mediavault_lang')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  document.documentElement.lang = 'en'
  // Изоляция: cookie уровня эффектов + html-атрибуты + localStorage темы
  // не должны перетекать между тестами (initialEffectsLevel/threeBg/
  // currentTheme читают их при монтировании).
  delete document.documentElement.dataset.effectsLevel
  delete document.documentElement.dataset.threeBg
  delete document.documentElement.dataset.noEffects
  delete document.documentElement.dataset.theme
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

    // Effects-level 0: the CSS kill block disables the crossfade →
    // instant redirect. (The animated path — effects 1+ — is covered by
    // the CSS-driven dedicated test below.)
    document.documentElement.dataset.effectsLevel = '0'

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

  it('redirects immediately when effects are enabled (CSS-driven crossfade)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ ok: true })))
    const spy = stubLocation()
    document.documentElement.dataset.effectsLevel = '3'

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('admin123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // No JS choreography left: the cross-document View Transition is
    // triggered by the browser via portal/style.css `navigation: auto`,
    // so the redirect fires immediately after a successful login.
    expect(wrapper.find('.m3p-bg-mirror').classes()).not.toContain('m3p-leaving')
    expect(wrapper.find('.m3p-login-card').classes()).not.toContain('m3p-leaving')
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

  /* C9: тема. (a) клик по кнопке темы → data-theme + localStorage mv-theme +
   * POST /api/theme; (b) self-heal: сервер отрендерил data-theme (был пустым
   * на home до фикса pages.py), а пользователь уже сохранил mv-theme —
   * тулбар приводит DOM к сохранённой теме при монтировании (иначе первый
   * клик на home — визуальный no-op, «переключает» в уже отображаемую тему). */
  function stubMatchMedia(matches: boolean): void {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      () =>
        ({
          matches,
          media: '',
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList,
    )
  }

  it('theme toggle flips data-theme, persists mv-theme and posts /api/theme', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    stubMatchMedia(false)

    const wrapper = mountLogin()
    // useThemeWave биндит слушатель через watch(btnRef, {flush:'pre'}) —
    // колбэк выполняется в микротаске ПОСЛЕ mount; до flushPromises кнопка
    // ещё без слушателя (в браузере клик всегда позже маунта).
    await flushPromises()
    expect(document.documentElement.dataset.theme).toBe('dark')
    const themeBtn = wrapper.findAll('.portal-toolbar button')[0]!
    await themeBtn.trigger('click')

    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem('mv-theme')).toBe('light')
    expect(fetchMock).toHaveBeenCalledWith('/api/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'light' }),
    })
  })

  it('theme toggle back to dark posts /api/theme with theme=dark', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    stubMatchMedia(false)
    localStorage.setItem('mv-theme', 'light')
    delete document.documentElement.dataset.theme

    const wrapper = mountLogin()
    // Self-heal применил сохранённую тему к DOM при монтировании.
    await flushPromises()
    expect(document.documentElement.dataset.theme).toBe('light')
    const themeBtn = wrapper.findAll('.portal-toolbar button')[0]!
    await themeBtn.trigger('click')

    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('mv-theme')).toBe('dark')
    expect(fetchMock).toHaveBeenCalledWith('/api/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'dark' }),
    })
  })

  it('self-heals a stale server-rendered data-theme from localStorage on mount', async () => {
    // Имитация home после фикса pages.py: сервер отрендерил data-theme="dark",
    // но пользователь на login уже переключился на light (mv-theme=light в
    // localStorage). До C9 первый клик был no-op — сходимость отсутствовала.
    document.documentElement.dataset.theme = 'dark'
    localStorage.setItem('mv-theme', 'light')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ ok: true })))

    const wrapper = mountLogin()
    // Слушатель useThemeWave привязывается в микротаске после mount —
    // дожидаемся, прежде чем кликать.
    await flushPromises()
    expect(document.documentElement.dataset.theme).toBe('light')

    const themeBtn = wrapper.findAll('.portal-toolbar button')[0]!
    await themeBtn.trigger('click')
    // Первый клик теперь реально переключает light → dark.
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('mv-theme')).toBe('dark')
  })

  it('shows the 2FA step when login returns twofa:true and verifies the code', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okJson({ ok: true, twofa: true }))
      .mockResolvedValueOnce(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const spy = stubLocation()

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('admin123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // Первый шаг: логин вернул twofa → показываем поле кода, не редиректим.
    expect(spy.calls).toHaveLength(0)
    expect(wrapper.find('#mv-login-2fa-code').exists()).toBe(true)
    expect(wrapper.text()).toContain('Enter your two-factor code')

    await wrapper.find('#mv-login-2fa-code').setValue('123456')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(fetchMock).toHaveBeenLastCalledWith('/api/auth/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    })
    expect(spy.calls).toContain('/')
  })

  it('toggles to recovery code mode and posts to /api/auth/2fa/recovery', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okJson({ ok: true, twofa: true }))
      .mockResolvedValueOnce(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const spy = stubLocation()

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('admin123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('.portal-link').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Enter a recovery code')

    await wrapper.find('#mv-login-2fa-code').setValue('ABCDEFGH12345678')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(fetchMock).toHaveBeenLastCalledWith('/api/auth/2fa/recovery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'ABCDEFGH12345678' }),
    })
    expect(spy.calls).toContain('/')
  })

  it('shows invalid code error on 401 from the 2FA verify step', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okJson({ ok: true, twofa: true }))
      .mockResolvedValueOnce(failJson(401, { error: 'invalid_code' }))
    vi.stubGlobal('fetch', fetchMock)
    const spy = stubLocation()

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('admin123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('#mv-login-2fa-code').setValue('000000')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.portal-error').text()).toContain('Invalid code')
    expect(spy.calls).toHaveLength(0)
  })

  it('shows too-many-attempts error on 429 from the 2FA verify step', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okJson({ ok: true, twofa: true }))
      .mockResolvedValueOnce(failJson(429, { error: 'too_many_attempts' }))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('admin123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('#mv-login-2fa-code').setValue('000000')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.portal-error').text()).toContain('Too many attempts')
  })

  it('back-to-login returns from the 2FA step to the credentials form', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true, twofa: true }))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('admin123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('#mv-login-2fa-code').exists()).toBe(true)

    const links = wrapper.findAll('.portal-link')
    await links[1]!.trigger('click')
    await flushPromises()

    expect(wrapper.find('#mv-login-2fa-code').exists()).toBe(false)
    expect(wrapper.find('#mv-login-username').exists()).toBe(true)
  })
})

describe('portal style.css — cross-document View Transition contract', () => {
  it('opts into cross-document navigations with the H crossfade', () => {
    expect(cssBlock('@view-transition')).toContain('navigation: auto')
    expect(PORTAL_CSS_SOURCE).toMatch(/@keyframes mv-h-old\s*\{/)
    expect(PORTAL_CSS_SOURCE).toMatch(/@keyframes mv-h-new\s*\{/)
    expect(PORTAL_CSS_SOURCE).toContain('html:not([data-effects-level="0"]):not([style*="--x:"])::view-transition-old(root)')
    expect(PORTAL_CSS_SOURCE).toContain('html:not([data-effects-level="0"]):not([style*="--x:"])::view-transition-new(root)')
  })

  it('scopes the theme-toggle wave to same-document inline --x', () => {
    expect(PORTAL_CSS_SOURCE).toContain(':root[style*="--x:"]::view-transition-new(root)')
    expect(PORTAL_CSS_SOURCE).toContain('@keyframes portal-theme-wave')
  })

  it('gates the crossfade for reduced-motion and effects-level 0', () => {
    expect(PORTAL_CSS_SOURCE).toContain('html[data-effects-level="0"]:not([style*="--x:"])::view-transition-old(root)')
    expect(PORTAL_CSS_SOURCE).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{/)
  })

  it('drops the JS-only m3p-leaving choreography from the handoff', () => {
    expect(PORTAL_CSS_SOURCE).not.toContain('.m3p-leaving')
  })
})

describe('portal style.css — toolbar cards + prism border (C9)', () => {
  it('toolbar buttons are opaque Admin-style cards with radius 8px and a real border', () => {
    const btn = cssBlock('.portal-toolbar button')
    expect(btn).toContain('border-radius: 8px')
    expect(btn).toContain('background: var(--toolbar-btn-bg)')
    expect(btn).toContain('border: 1px solid var(--toolbar-btn-border)')
    const hover = cssBlock('.portal-toolbar button:hover')
    expect(hover).toContain('background: var(--toolbar-btn-bg-hover)')
  })

  it('dark and light themes define opaque toolbar button tokens (Admin card colors)', () => {
    expect(PORTAL_CSS_SOURCE).toContain('--toolbar-btn-bg: #1e1e1e')
    expect(PORTAL_CSS_SOURCE).toContain('--toolbar-btn-border: #333')
    expect(PORTAL_CSS_SOURCE).toContain('--toolbar-btn-bg: #ffffff')
    expect(PORTAL_CSS_SOURCE).toContain('--toolbar-btn-border: #ddd')
  })

  it('the login card is the vision-2f glass surface, not a prismatic border', () => {
    // The animated prism `::before` is gone: gradient belongs to BrandWordmark
    // and to nothing else on this page.
    expect(cssBlock('.m3p-login-card::before')).toBe('')
    // Matched as a RULE / a DECLARATION, because the block comments above now
    // name both in order to record that they are gone.
    expect(PORTAL_CSS_SOURCE).not.toMatch(/@keyframes m3pPrismShift\s*\{/)
    expect(PORTAL_CSS_SOURCE).not.toMatch(/--m3p-prism:/)

    const card = cssBlock('.m3p-login-card')
    // The ELEVATED hairline: 8% of amber on a dark drifting scene is an edge
    // nobody can see, and this card has no second surface behind it.
    expect(card).toContain('border: 1px solid var(--glass-border-strong)')
    expect(card).toContain('border-radius: var(--radius-hero)')
    expect(card).toContain('box-shadow: var(--glass-shadow)')
  })

  it('the amber scope re-points --accent for login and setup only', () => {
    // Vision 2f values win inside `.m3p-scope`; the global (home) accent is
    // untouched, which is the whole scope of the merge.
    const scope = cssBlock('.m3p-scope')
    expect(scope).toContain('--accent: #f59e0b')
    expect(scope).toContain('--accent-contrast: #121212')
    expect(scope).toContain('--radius-hero: 14px')
    expect(scope).toContain('--radius-chip: 6px')
    expect(PORTAL_CSS_SOURCE).toContain('--accent: #6366f1')
    // The dark amber pair is 8.72:1; #fff on amber is 2.15:1 and must not be
    // used as button ink.
    expect(cssBlock('.m3p-btn-primary')).toContain('color: var(--accent-contrast)')
    expect(cssBlock('.m3p-setup-card .btn-primary')).toContain('color: var(--accent-contrast)')
  })
})

describe('SetupApp (portal) — the wizard shell', () => {
  /**
   * `stubs: { transition: false }` matters. @vue/test-utils stubs `<Transition>`
   * by default, which removes the `mode="out-in"` behaviour AND the
   * `@after-enter` hook that moves focus — the two things this screen is
   * tested for. The real component resolves in a frame here, because a DOM
   * without a layout engine reports a zero-length transition.
   */
  function mountSetup(): VueWrapper {
    const wrapper = mount(SetupApp, {
      global: { plugins: [i18n, MotionPlugin], stubs: { transition: false } },
      attachTo: document.body,
    })
    // Tracked, because a SUCCESSFUL submit schedules `/login` 600 ms out. Without
    // unmounting, that timer fires inside the NEXT test and writes to ITS
    // `window.location` stub — which is exactly how `username_taken` failed with
    // `expected ['/login'] to have a length of 0`. `SetupApp.onBeforeUnmount`
    // now calls `wizard.dispose()`, so unmounting is what cancels it.
    mountedWrappers.push(wrapper)
    return wrapper
  }

  /**
   * The step body is swapped with `<Transition mode="out-in">`, so the incoming
   * component mounts only after the outgoing one has left. In a DOM without a
   * layout engine that leave is resolved on a frame callback, not on a promise —
   * so the wait is a real timer, not `flushPromises`.
   */
  async function settle(): Promise<void> {
    await flushPromises()
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(80)
    else await new Promise((resolve) => setTimeout(resolve, 60))
    await flushPromises()
  }

  async function fillAccount(
    wrapper: VueWrapper,
    opts: { username?: string; password?: string; confirm?: string } = {},
  ): Promise<void> {
    await wrapper.find('#mv-setup-username').setValue(opts.username ?? 'god')
    await wrapper.find('#mv-setup-password').setValue(opts.password ?? 'godpass1')
    await wrapper.find('#mv-setup-confirm').setValue(opts.confirm ?? opts.password ?? 'godpass1')
    await flushPromises()
  }

  /** Enter on the card's single form — the same path as clicking the primary
   *  button, because that button is `type="submit"`. */
  async function submitStep(wrapper: VueWrapper): Promise<void> {
    await wrapper.find('form').trigger('submit')
    await settle()
  }

  async function goToDeployment(wrapper: VueWrapper): Promise<void> {
    await fillAccount(wrapper)
    await submitStep(wrapper)
  }

  async function goToMedia(wrapper: VueWrapper): Promise<void> {
    await goToDeployment(wrapper)
    await submitStep(wrapper)
  }

  it('renders the 880px card, the 3-segment progress bar and the real stepper buttons', () => {
    const wrapper = mountSetup()

    expect(wrapper.find('.portal-card--setup').exists()).toBe(true)
    expect(wrapper.find('#mv-setup-username').exists()).toBe(true)

    // Progress bar: three segments, the first is active (role=progressbar).
    const bar = wrapper.find('.m3p-progress')
    expect(bar.attributes('role')).toBe('progressbar')
    expect(bar.attributes('aria-valuenow')).toBe('1')
    const segs = wrapper.findAll('.m3p-progress-seg')
    expect(segs).toHaveLength(3)
    expect(segs[0]?.classes()).toContain('active')

    // Stepper: three REAL buttons, current one announced with aria-current.
    const dots = wrapper.findAll('.portal-steps .step')
    expect(dots).toHaveLength(3)
    expect(dots[0]?.element.tagName).toBe('BUTTON')
    expect(dots[0]?.attributes('aria-current')).toBe('step')
    expect(dots[1]?.attributes('aria-current')).toBeUndefined()
    // …and the steps not yet reached cannot be jumped to.
    expect(dots[1]?.attributes('disabled')).toBeDefined()
    expect(dots[2]?.attributes('disabled')).toBeDefined()
    expect(dots[0]?.attributes('aria-label')).toContain('Owner account')

    // Header: brand + the per-step sentence, no right-hand "what you get" panel.
    expect(wrapper.find('.setup-subtitle').text()).toContain('Create the owner account')
    expect(wrapper.find('.setup-info-zone').exists()).toBe(true)
    expect(wrapper.find('.portal-grid').exists()).toBe(false)
    expect(wrapper.find('.portal-info').exists()).toBe(false)
  })

  it('does not render the PortalToolbar on setup (toolbar stays on login only)', () => {
    const wrapper = mountSetup()
    expect(wrapper.findComponent(PortalToolbar).exists()).toBe(false)
  })

  it('collapses the info line with a 0fr grid track instead of reserving a row', () => {
    const zone = cssBlock('.setup-info-zone')
    expect(zone).toContain('display: grid')
    expect(zone).toContain('grid-template-rows: 1fr')
    const empty = cssBlock('.setup-info-zone.is-empty')
    expect(empty).toContain('grid-template-rows: 0fr')
    // The header is a single column: brand row, progress, info line.
    const header = cssBlock('.setup-header')
    expect(header).toContain('flex-direction: column')
  })

  it('validates: empty username blocks next and says what is wrong', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper, { username: '', password: 'godpass1', confirm: 'godpass1' })
    await submitStep(wrapper)
    expect(wrapper.find('.portal-error').text()).toContain('Username is required')
    expect(wrapper.find('#mv-setup-username').exists()).toBe(true)
    expect(wrapper.find('.setup-nav-btn--forward').attributes('disabled')).toBeDefined()
  })

  it('validates: short password blocks next', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper, { password: 'abc', confirm: 'abc' })
    await submitStep(wrapper)
    expect(wrapper.find('.portal-error').text()).toContain('at least 8 characters')
  })

  it('shows the password hint from the same constant and keeps next disabled at 7 chars', async () => {
    const wrapper = mountSetup()
    // The hint is visible before typing (8 appears in both en and ru strings).
    expect(wrapper.find('.portal-hint').text()).toContain('8')
    await fillAccount(wrapper, { password: '1234567', confirm: '1234567' })
    expect(wrapper.find('.portal-hint').classes()).toContain('portal-hint-bad')
    expect(wrapper.find('.setup-nav-btn--forward').attributes('disabled')).toBeDefined()
  })

  it('validates: password mismatch blocks next', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper, { password: 'godpass1', confirm: 'otherpass' })
    await submitStep(wrapper)
    expect(wrapper.find('.portal-error').text()).toContain('do not match')
  })

  it('marks the step error as a live region and keeps it mounted while empty', async () => {
    const wrapper = mountSetup()
    const error = wrapper.find('.portal-error')
    // Mounted from the first render, empty and collapsed: a live region has to be
    // in the DOM before the text arrives to be announced.
    expect(error.exists()).toBe(true)
    expect(error.attributes('role')).toBe('alert')
    expect(error.classes()).toContain('is-empty')
    expect(error.text()).toBe('')

    await fillAccount(wrapper, { username: '' })
    expect(wrapper.find('.portal-error').classes()).not.toContain('is-empty')
  })

  it('Enter on an invalid step explains itself instead of doing nothing', async () => {
    const wrapper = mountSetup()
    // The primary button is disabled, so the browser fires no submit event at
    // all; the key press still has to produce an answer.
    await wrapper.find('#mv-setup-username').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.find('.portal-error').text()).toContain('Username is required')
  })

  it('moves focus to the incoming step heading', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    const heading = wrapper.find('[data-step-heading]')
    expect(heading.exists()).toBe(true)
    // The heading names the STEP ("Mode and appearance"); the section titles
    // below it ("Deployment mode" / "Appearance" / "Effects") name its parts.
    expect(heading.text()).toBe('Mode and appearance')
    // Focus lands on the Transition's `@after-enter`, i.e. one frame after the
    // incoming step mounts — waited for, not slept on, so a loaded machine cannot
    // make this a coin toss.
    await vi.waitFor(() => expect(document.activeElement).toBe(heading.element), { timeout: 2000 })
  })

  it('walks through all 3 steps', async () => {
    const wrapper = mountSetup()
    const activeSeg = (i: number) => wrapper.findAll('.m3p-progress-seg')[i]?.classes()
    await fillAccount(wrapper)
    await submitStep(wrapper)
    expect(activeSeg(1)).toContain('active')

    await submitStep(wrapper)
    expect(activeSeg(2)).toContain('active')

    await wrapper.find('.setup-nav--left .btn-ghost').trigger('click')
    await settle()
    expect(activeSeg(1)).toContain('active')
  })

  it('has no skip button on step 1', () => {
    const wrapper = mountSetup()
    expect(wrapper.find('.setup-nav--right .btn-ghost').exists()).toBe(false)
  })

  it('shows three sections on step 2 and fills the info line on hover', async () => {
    const wrapper = mountSetup()
    await goToDeployment(wrapper)

    const grid = wrapper.find('.setup-step2-grid')
    expect(grid.exists()).toBe(true)
    expect(grid.findAll('.setup-section')).toHaveLength(3)
    expect(wrapper.text()).toContain('Deployment mode')
    expect(cssBlock('.setup-step2-grid')).toContain('grid-template-columns: 1.25fr 1fr 1.1fr')
    expect(PORTAL_CSS_SOURCE).not.toContain('segmented--sm')

    const zone = wrapper.find('.setup-info-zone')
    expect(zone.text()).toBe('')
    expect(zone.classes()).toContain('is-empty')

    await wrapper.find('.setup-step2-grid .setup-section').trigger('mouseenter')
    await flushPromises()
    expect(zone.text()).toContain('localhost')
    await wrapper.find('.setup-step2-grid .setup-section').trigger('mouseleave')
    await flushPromises()
    expect(zone.text()).toBe('')
  })

  it('deployment radio cards are real radios inside the label', async () => {
    const wrapper = mountSetup()
    await goToDeployment(wrapper)

    await wrapper.find('input[name="deployment"][value="public"]').setValue(true)
    await flushPromises()
    expect(wrapper.find('input[name="deployment"][value="public"]').element).toHaveProperty('checked', true)
    expect(wrapper.findAll('.portal-radio label.selected')).toHaveLength(1)
  })

  it('shows media dir and API keys on step 3; other sources open on toggle', async () => {
    const wrapper = mountSetup()
    await goToMedia(wrapper)

    // The two primary sources are visible immediately, without any click.
    expect(wrapper.findAll('.keys-group').length).toBeGreaterThanOrEqual(2)
    expect(wrapper.find('#mv-setup-rule34-uid').exists()).toBe(true)
    expect(wrapper.find('#mv-setup-danbooru-login').exists()).toBe(true)
    expect(wrapper.find('#mv-setup-mediadir').exists()).toBe(true)

    // DEPARTURE 3: the columns line up because both open with a heading row.
    // The measured 50.5px spacer is gone from both the DOM and the stylesheet.
    expect(wrapper.find('.setup-media-title-gap').exists()).toBe(false)
    expect(cssBlock('.setup-media-title-gap')).toBe('')
    expect(PORTAL_CSS_SOURCE).not.toContain('height: 50.5px')

    // The accordion body is always in the DOM — visibility is the `.open` class.
    const collapse = wrapper.find('.portal-collapse')
    expect(collapse.classes()).not.toContain('open')
    expect(wrapper.find('#mv-setup-nhentai-key').exists()).toBe(true)
    expect(wrapper.find('.portal-collapse-toggle').attributes('aria-expanded')).toBe('false')

    await wrapper.find('.portal-collapse-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.find('.portal-collapse').classes()).toContain('open')
    expect(wrapper.find('.portal-collapse-toggle').attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('#mv-setup-nhentai-key').exists()).toBe(true)
  })

  it('posts the full body to /setup, then shows the success panel and redirects', async () => {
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
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/setup')
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } })
    const body = JSON.parse((init as RequestInit).body as string) as Record<string, unknown>
    expect(body.username).toBe('god')
    expect(body.password).toBe('godpass1')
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

  it('the success panel reports the payload it sent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ ok: true, redirect: '/login' })))
    const wrapper = mountSetup()
    await fillAccount(wrapper, { username: 'owner' })
    await submitStep(wrapper)
    await wrapper.find('input[name="deployment"][value="public"]').setValue(true)
    await submitStep(wrapper)
    await wrapper.find('#mv-setup-mediadir').setValue('/srv/library')
    await wrapper.find('.portal-collapse-toggle').trigger('click')
    await wrapper.find('#mv-setup-rule34-uid').setValue('4242')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const summary = wrapper.find('.setup-summary').text()
    expect(summary).toContain('owner')
    expect(summary).toContain('/srv/library')
    expect(summary).toContain('rule34')
  })

  it('info zone fills on hover and focus and empties on leave', async () => {
    const wrapper = mountSetup()
    await goToMedia(wrapper)

    const zone = wrapper.find('.setup-info-zone')
    expect(zone.text()).toBe('')

    const section = wrapper.findAll('.setup-media-row .setup-section')[0]!
    await section.trigger('mouseenter')
    await flushPromises()
    expect(zone.text()).toContain('media library')
    await section.trigger('mouseleave')
    await flushPromises()
    expect(zone.text()).toBe('')

    await wrapper.find('#mv-setup-mediadir').trigger('focus')
    await flushPromises()
    expect(wrapper.find('.setup-info-zone').text()).toContain('media library')
    await wrapper.find('#mv-setup-mediadir').trigger('blur')
    await flushPromises()
    expect(wrapper.find('.setup-info-zone').text()).toBe('')
  })

  it('clicking a level segment writes the mv-effects-level cookie and html attribute', async () => {
    const wrapper = mountSetup()
    await goToDeployment(wrapper)

    const level2 = wrapper.findAll('.segmented-btn').find((b) => b.text().includes('2'))
    expect(level2).toBeDefined()
    await level2!.trigger('click')
    await flushPromises()

    expect(document.cookie).toContain('mv-effects-level=2')
    expect(document.documentElement.dataset.effectsLevel).toBe('2')
    expect(document.documentElement.dataset.threeBg).toBe('0')
  })

  it('the effects segmented control is a radiogroup with one tab stop', async () => {
    const wrapper = mountSetup()
    await goToDeployment(wrapper)

    const group = wrapper.findAll('[role="radiogroup"]').at(-1)!
    expect(group.attributes('aria-label')).toBe('Effects')
    const radios = group.findAll('[role="radio"]')
    expect(radios).toHaveLength(4)
    // Roving tabindex: exactly one option is reachable with Tab.
    expect(radios.filter((r) => r.attributes('tabindex') === '0')).toHaveLength(1)
    expect(radios[0]?.attributes('aria-checked')).toBe('true')
  })

  it('skip on step 3 posts /setup with an empty media_dir and no credentials', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true, redirect: '/login' }))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountSetup()
    await goToMedia(wrapper)
    await wrapper.find('#mv-setup-mediadir').setValue('~/media')
    await wrapper.find('.portal-collapse-toggle').trigger('click')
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
    await goToMedia(wrapper)

    await wrapper.find('.portal-collapse-toggle').trigger('click')
    await flushPromises()
    await wrapper.find('#mv-setup-rule34-uid').setValue('u1')
    await wrapper.find('#mv-setup-danbooru-login').setValue('')
    await wrapper.find('#mv-setup-danbooru-key').setValue('dk')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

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
    await goToMedia(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.portal-error').text()).toContain('already taken')
    expect(spy.calls).toHaveLength(0)
  })

  it('shows already_setup error on 404', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failJson(404, { error: 'already_setup' })))
    const wrapper = mountSetup()
    await goToMedia(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.portal-error').text()).toContain('already set up')
  })

  it('stepper marks completed steps as done and lets you jump back to them', async () => {
    const wrapper = mountSetup()

    let steps = wrapper.findAll('.portal-steps .step')
    expect(steps[0]!.classes()).toContain('active')
    expect(steps.some((s) => s.classes().includes('done'))).toBe(false)

    await goToDeployment(wrapper)
    steps = wrapper.findAll('.portal-steps .step')
    expect(steps[0]!.classes()).toContain('done')
    expect(steps[1]!.classes()).toContain('active')
    expect(steps[1]!.attributes('aria-current')).toBe('step')

    // A reached step is a button you may click; an unreached one is disabled.
    expect(steps[0]!.attributes('disabled')).toBeUndefined()
    await steps[0]!.trigger('click')
    await settle()
    expect(wrapper.findAll('.m3p-progress-seg')[0]?.classes()).toContain('active')
  })

  it('side back button is hidden on step 1 and navigates backward from step 2', async () => {
    const wrapper = mountSetup()
    expect(wrapper.find('.setup-nav--left .btn-ghost').exists()).toBe(false)

    await goToDeployment(wrapper)
    const back = wrapper.find('.setup-nav--left .btn-ghost')
    expect(back.exists()).toBe(true)
    expect(back.text()).toContain('Back')

    await back.trigger('click')
    await settle()
    expect(wrapper.findAll('.m3p-progress-seg')[0]?.classes()).toContain('active')
    expect(wrapper.find('.setup-nav--left .btn-ghost').exists()).toBe(false)
  })

  it('forward button is disabled while account is invalid and enabled when valid', async () => {
    const wrapper = mountSetup()
    expect(wrapper.find('.setup-nav-btn--forward').attributes('disabled')).toBeDefined()

    await fillAccount(wrapper)
    expect(wrapper.find('.setup-nav-btn--forward').attributes('disabled')).toBeUndefined()
  })

  it('the primary button is a submit and labels the last step Finish setup', async () => {
    const wrapper = mountSetup()
    await fillAccount(wrapper)
    await flushPromises()

    const fwd = wrapper.find('.setup-nav-btn--forward')
    expect(fwd.attributes('type')).toBe('submit')
    expect(fwd.text()).toContain('Next')
    await fwd.trigger('click')
    await settle()
    expect(wrapper.findAll('.m3p-progress-seg')[1]?.classes()).toContain('active')

    await wrapper.find('.setup-nav-btn--forward').trigger('click')
    await settle()
    expect(wrapper.findAll('.m3p-progress-seg')[2]?.classes()).toContain('active')
    expect(wrapper.find('.setup-nav-btn--forward').text()).toContain('Finish setup')
  })

  it('skip button appears only on the last step and submits /setup', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockResolvedValue(okJson({ ok: true, redirect: '/login' }))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountSetup()
    expect(wrapper.find('.setup-nav--right .btn-ghost').exists()).toBe(false)

    await goToDeployment(wrapper)
    expect(wrapper.find('.setup-nav--right .btn-ghost').exists()).toBe(false)

    await submitStep(wrapper)
    const skip = wrapper.find('.setup-nav--right .btn-ghost')
    expect(skip.exists()).toBe(true)
    expect(skip.text()).toContain('Skip')

    await skip.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/setup', expect.anything())
    expect(wrapper.find('.portal-success').exists()).toBe(true)
  })
})

/* ═══════════════════════════════════════════════════════════
 * The home shell hands its config over as a data attribute, not as
 * `window.MV_HOME_CONFIG` in an inline <script> (CSP: per-render server data can
 * never be hashed). `readHomeConfig` is the only reader, so it is what makes
 * `templates/home.html`'s `data-home-config` worth anything.
 * ═══════════════════════════════════════════════════════════ */

describe('portal store — data-home-config (CSP move)', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('parses the attribute the shell renders', () => {
    document.body.innerHTML =
      '<div id="mv-home" data-home-config=\'{"media_dir": "/media/x", "media_dir_empty": true}\'></div>'
    expect(readHomeConfig()).toEqual({ media_dir: '/media/x', media_dir_empty: true })
  })

  it('returns null (no warning banner) when the page is not the home shell', () => {
    document.body.innerHTML = '<div id="mv-login"></div>'
    expect(readHomeConfig()).toBeNull()
  })

  it('returns null on a malformed payload instead of throwing', () => {
    document.body.innerHTML = '<div id="mv-home" data-home-config="{not json}"></div>'
    expect(readHomeConfig()).toBeNull()
  })

  it('the home template no longer ships a global config script', () => {
    const template = readFileSync(join(__dirname, '../../../../templates/home.html'), 'utf8')
    expect(template).toContain('data-home-config')
    expect(template).not.toContain('MV_HOME_CONFIG')
    expect(template).not.toMatch(/<script>window/)
  })
})
