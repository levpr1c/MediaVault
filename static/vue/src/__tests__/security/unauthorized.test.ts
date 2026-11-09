import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { MotionPlugin } from 'motion-v'
import i18n from '../../i18n'
import LoginApp from '../../portal/LoginApp.vue'
import { hasPerm, parsePermissions, presetPermissions } from '../../admin/utils/hasPerm'
import { canDownloadContentSearch, readShellAuth } from '../../mediavault/utils/shellAuth'
import { SECTIONS, routeVisible, visibleRoutes, sectionVisible } from '../../portal/routes'

/* ═══════════════════════════════════════════════════════════
 * Phase G: Frontend security tests (vitest).
 *
 * Verifies frontend defense-in-depth: passwords never persisted
 * to localStorage, permission gating hides admin routes from
 * non-admin users, and the shell auth gate mirrors backend
 * has_permission semantics.
 *
 * These are UX-layer guards — the real enforcement is backend
 * (require_auth/require_admin). Tests assert the frontend does
 * NOT leak or over-expose.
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

beforeEach(() => {
  document.body.innerHTML = ''
  i18n.global.locale.value = 'en'
  document.documentElement.lang = 'en'
  stubLocalStorage()
})

afterEach(() => {
  vi.useRealTimers()
  localStorage.removeItem('mv-theme')
  localStorage.removeItem('mediavault_lang')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  document.documentElement.lang = 'en'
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

/* ─────────────────────────────────────────────────────────────
 * G2a: Login must NOT persist the password to localStorage.
 * ───────────────────────────────────────────────────────────── */

describe('login password not persisted', () => {
  function mountLogin(): VueWrapper {
    return mount(LoginApp, { global: { plugins: [i18n, MotionPlugin] } })
  }

  it('does not write the password to localStorage on successful login', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ ok: true })))
    stubLocation()
    document.documentElement.dataset.effectsLevel = '0'

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('superSecret123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // No key may contain the password or any credential material.
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      keys.push(localStorage.key(i) ?? '')
    }
    for (const k of keys) {
      const v = localStorage.getItem(k) ?? ''
      expect(k.toLowerCase()).not.toContain('pass')
      expect(v).not.toContain('superSecret123')
    }
  })

  it('does not write the password to localStorage on failed login', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failJson(401, { error: 'wrong_credentials' })))
    stubLocation()

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('wrongPass')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      keys.push(localStorage.key(i) ?? '')
    }
    for (const k of keys) {
      const v = localStorage.getItem(k) ?? ''
      expect(v).not.toContain('wrongPass')
    }
  })

  it('clears the password field value from the reactive form after submit', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ ok: true })))
    stubLocation()
    document.documentElement.dataset.effectsLevel = '0'

    const wrapper = mountLogin()
    await wrapper.find('#mv-login-username').setValue('admin')
    await wrapper.find('#mv-login-password').setValue('tempPass')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // The password input should not retain the value in the DOM after redirect.
    expect(wrapper.find('#mv-login-password').attributes('value')).not.toBe('tempPass')
  })
})

/* ─────────────────────────────────────────────────────────────
 * G2b: Permission gating — admin routes hidden from non-admin.
 * ───────────────────────────────────────────────────────────── */

describe('portal route permission gating', () => {
  it('admin route requires the admin permission', () => {
    const adminSection = SECTIONS.find((s) => s.id === 'admin')!
    const adminRoute = adminSection.routes[0]!
    expect(adminRoute.perm).toBe('admin')
    expect(routeVisible(adminRoute)).toBe(false) // default store role = 'user'
  })

  it('settings route is visible to any authenticated user', () => {
    const settingsSection = SECTIONS.find((s) => s.id === 'settings')!
    const settingsRoute = settingsSection.routes[0]!
    expect(settingsRoute.perm).toBeUndefined()
    expect(routeVisible(settingsRoute)).toBe(true)
  })

  it('content-mgmt routes require the tag permission', () => {
    const contentSection = SECTIONS.find((s) => s.id === 'content')!
    for (const r of contentSection.routes) {
      expect(r.perm).toBeDefined()
    }
  })

  it('admin section is hidden for a user without admin permission', () => {
    const adminSection = SECTIONS.find((s) => s.id === 'admin')!
    expect(sectionVisible(adminSection)).toBe(false)
  })
})

/* ─────────────────────────────────────────────────────────────
 * G2c: hasPerm mirrors backend has_permission semantics.
 * ───────────────────────────────────────────────────────────── */

describe('hasPerm frontend mirror', () => {
  it('god role grants every permission', () => {
    expect(hasPerm('god', null, 'admin')).toBe(true)
    expect(hasPerm('god', null, 'download')).toBe(true)
    expect(hasPerm('god', null, 'view')).toBe(true)
  })

  it('user role preset does NOT include admin or download', () => {
    expect(hasPerm('user', null, 'admin')).toBe(false)
    expect(hasPerm('user', null, 'download')).toBe(false)
    expect(hasPerm('user', null, 'view')).toBe(true)
  })

  it('explicit permissions override the role preset', () => {
    // user with explicit download=true → allowed
    expect(hasPerm('user', '{"download":true}', 'download')).toBe(true)
    // admin with explicit download=false → denied (explicit wins)
    expect(hasPerm('admin', '{"download":false}', 'download')).toBe(false)
  })

  it('unknown role grants NOTHING (fail-closed, no user-preset inheritance)', () => {
    // The backend still presets `user` for an unrecognised role; the client does not.
    // "I do not recognise this role" is not a reason to render an affordance, and the
    // backend 403 is what actually decides. `view` is the dangerous one: inheriting the
    // user preset here is exactly how a made-up role used to get the whole reader.
    expect(hasPerm('hacker', null, 'admin')).toBe(false)
    expect(hasPerm('hacker', null, 'view')).toBe(false)
    expect(hasPerm('hacker', null, 'download')).toBe(false)
  })

  it('an absent role is UNKNOWN and grants nothing', () => {
    expect(hasPerm(null, null, 'view')).toBe(false)
    expect(hasPerm(undefined, null, 'view')).toBe(false)
    expect(hasPerm('', null, 'view')).toBe(false)
    expect(hasPerm('   ', '{"view":true}', 'view')).toBe(false)
  })

  it('parsePermissions rejects malformed JSON', () => {
    expect(parsePermissions('not-json')).toBeNull()
    expect(parsePermissions('')).toBeNull()
    expect(parsePermissions(null)).toBeNull()
  })

  it('parsePermissions only keeps known perms', () => {
    const parsed = parsePermissions('{"admin":true,"evil":true,"view":false}')
    expect(parsed).toEqual({ admin: true, view: false })
    expect('evil' in (parsed ?? {})).toBe(false)
  })

  it('presetPermissions returns a JSON string of the role preset', () => {
    const userPreset = JSON.parse(presetPermissions('user')) as Record<string, boolean>
    expect(userPreset.admin).toBeUndefined()
    expect(userPreset.view).toBe(true)
  })
})

/* ─────────────────────────────────────────────────────────────
 * G2d: Shell auth gate — canDownloadContentSearch.
 * ───────────────────────────────────────────────────────────── */

describe('shell auth download gate', () => {
  it('returns false when no #app element (unknown shell → fail-closed)', () => {
    document.body.innerHTML = ''
    expect(canDownloadContentSearch()).toBe(false)
  })

  it('returns true for god role', () => {
    document.body.innerHTML = '<div id="app" data-role="god"></div>'
    expect(canDownloadContentSearch()).toBe(true)
  })

  it('returns false for user role without download permission', () => {
    document.body.innerHTML = '<div id="app" data-role="user" data-permissions="{}"></div>'
    expect(canDownloadContentSearch()).toBe(false)
  })

  it('returns true for user role with explicit download permission', () => {
    document.body.innerHTML =
      '<div id="app" data-role="user" data-permissions=\'{"download":true}\'></div>'
    expect(canDownloadContentSearch()).toBe(true)
  })

  it('readShellAuth reads role and permissions from #app data attributes', () => {
    document.body.innerHTML =
      '<div id="app" data-role="admin" data-permissions=\'{"download":true}\'></div>'
    const auth = readShellAuth()
    expect(auth.role).toBe('admin')
    expect(auth.permissions).toContain('download')
  })
})
