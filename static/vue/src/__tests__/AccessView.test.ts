import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import i18n from '../i18n'
import AccessView from '../admin/views/AccessView.vue'
import { useNotify, NotifyHost } from '../shared/notify'
import { hasPerm } from '../admin/utils/hasPerm'
import type { AdminUser } from '../admin/stores/useAdminStore'

/* ───── CSS source contract (happy-dom не инжектит <style> из SFC) ───── */
const SFC_PATH = join(process.cwd(), 'src/admin/views/AccessView.vue')
const SFC_SOURCE = readFileSync(SFC_PATH, 'utf8')

function uvCssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SFC_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/* Shared shine/spring живут глобально в admin/style.css (групповые селекторы
   через запятую — ищем чанк правила, содержащий точный селектор). */
const SHARED_CSS = readFileSync(join(process.cwd(), 'src/admin/style.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)

function sharedCssBlock(selector: string): string {
  for (const chunk of SHARED_CSS.split('}')) {
    const brace = chunk.indexOf('{')
    if (brace === -1) continue
    if (chunk.slice(0, brace).split(',').some((s) => s.trim() === selector)) {
      return chunk.slice(brace + 1)
    }
  }
  return ''
}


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

const users: AdminUser[] = [
  { id: 1, username: 'root', role: 'admin', permissions: null, created_at: '2026-01-01 10:00:00' },
  { id: 2, username: 'bob', role: 'user', permissions: null, created_at: '2026-01-02 10:00:00' },
]

function mountView() {
  const Wrapper = {
    template: '<div><AccessView /><NotifyHost /></div>',
    components: { AccessView, NotifyHost },
  }
  return mount(Wrapper, {
    global: {
      plugins: [createPinia(), i18n],
    },
  })
}

beforeEach(() => {
  // self_id=1 → root — текущий пользователь
  document.body.innerHTML = '<div id="mv-admin-app" data-self-id="1"></div>'
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  // Clear shared toasts between tests
  const { toasts } = useNotify()
  toasts.splice(0, toasts.length)
})

describe('AccessView', () => {
  it('(a) renders rows from mocked GET and marks self', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users })))
    const wrapper = mountView()
    await flushPromises()

    const rows = wrapper.findAll('.uv-user-row')
    expect(rows).toHaveLength(2)
    expect(wrapper.text()).toContain('root')
    expect(wrapper.text()).toContain('bob')
    expect(wrapper.text()).toContain('Admin')
    expect(wrapper.text()).toContain('User')
    expect(wrapper.find('.uv-self-badge').text()).toContain('(you)')
  })

  it('(b) add flow POSTs correct body and refreshes the list', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ presets: defaultPresets }))
      .mockResolvedValueOnce(okJson({ ok: true }))
      .mockResolvedValueOnce(okJson({
        users: [...users, { id: 3, username: 'carol', role: 'admin', permissions: null, created_at: '2026-01-03 10:00:00' }],
      }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-add-btn').trigger('click')
    await wrapper.find('#uv-add-username').setValue('carol')
    await wrapper.find('#uv-add-password').setValue('secret123')
    await wrapper.find('#uv-add-role').setValue('admin')
    await wrapper.find('.uv-add-submit').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls).toHaveLength(5)
    expect(calls[0][0]).toBe('/api/settings')
    expect(calls[1][0]).toBe('/api/admin/access')
    expect(calls[2][0]).toBe('/api/admin/role-presets')
    expect(calls[3][0]).toBe('/api/admin/access')
    expect(calls[3][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(calls[3][1].body)).toEqual({ username: 'carol', password: 'secret123', role: 'admin' })
    expect(calls[4][0]).toBe('/api/admin/access')
    expect(wrapper.text()).toContain('carol')
  })

  it('(c) delete calls DELETE and removes the row', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ presets: defaultPresets }))
      .mockResolvedValueOnce(okJson({ ok: true }))
      .mockResolvedValueOnce(okJson({ users: [users[0]] }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    // root (id 1) — self, delete заблокирован; bob (id 2) — можно удалить
    await wrapper.findAll('.uv-user-row')[1].find('.uv-delete-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.uv-delete-confirm').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls[3][0]).toBe('/api/admin/access/2')
    expect(calls[3][1]).toMatchObject({ method: 'DELETE' })
    expect(wrapper.text()).not.toContain('bob')
    expect(wrapper.text()).toContain('root')
  })

  it('(d) expander renders role select + 8 checkboxes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users })))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.uv-user-row')[1].find('.uv-expand-btn').trigger('click')
    await nextTick()

    // панель прав всегда в DOM; строка берётся по индексу — ряды чередуются
    const permRow = wrapper.findAll('.uv-perm-row')[1]
    expect(permRow.exists()).toBe(true)
    const options = permRow.findAll('.uv-perm-select option')
    // god недоступен для назначения — только admin/moderator/user
    expect(options.map((o) => (o.element as HTMLOptionElement).value)).toEqual(['admin', 'moderator', 'user'])
    const boxes = permRow.findAll('.uv-perm-check input[type="checkbox"]')
    expect(boxes).toHaveLength(8)
    // user-пресет: view, comics, search, settings
    for (let i = 0; i < 4; i++) {
      expect((boxes[i].element as HTMLInputElement).checked).toBe(true)
    }
    for (let i = 4; i < 8; i++) {
      expect((boxes[i].element as HTMLInputElement).checked).toBe(false)
    }
  })

  it('(e) role change refills checkboxes from preset (moderator→user → view/comics/search/settings)', async () => {
    const modUsers: AdminUser[] = [
      { id: 1, username: 'root', role: 'admin', permissions: null, created_at: '2026-01-01 10:00:00' },
      { id: 2, username: 'bob', role: 'moderator', permissions: null, created_at: '2026-01-02 10:00:00' },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users: modUsers })))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.uv-user-row')[1].find('.uv-expand-btn').trigger('click')
    await nextTick()
    const permRow = wrapper.findAll('.uv-perm-row')[1]
    const select = permRow.find('.uv-perm-select')
    const boxes = () => permRow.findAll('.uv-perm-check input[type="checkbox"]')

    // moderator-пресет: view, comics, search, settings, tag, comics-edit, download (7 из 8)
    expect((select.element as HTMLSelectElement).value).toBe('moderator')
    for (let i = 0; i < 7; i++) {
      expect((boxes()[i].element as HTMLInputElement).checked).toBe(true)
    }
    expect((boxes()[7].element as HTMLInputElement).checked).toBe(false)

    // Смена роли на user → пресет user: view, comics, search, settings
    await select.setValue('user')
    await nextTick()
    for (let i = 0; i < 4; i++) {
      expect((boxes()[i].element as HTMLInputElement).checked).toBe(true)
    }
    for (let i = 4; i < 8; i++) {
      expect((boxes()[i].element as HTMLInputElement).checked).toBe(false)
    }
  })

  it('(f) manual checkbox edit then save POSTs {role, permissions}', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ presets: defaultPresets }))
      .mockResolvedValueOnce(okJson({ ok: true }))
      .mockResolvedValueOnce(okJson({ users }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.uv-user-row')[1].find('.uv-expand-btn').trigger('click')
    await nextTick()
    const permRow = wrapper.findAll('.uv-perm-row')[1]
    const boxes = permRow.findAll('.uv-perm-check input[type="checkbox"]')
    // tag (индекс 4) включён вручную поверх user-пресета
    await boxes[4].setValue(true)
    await permRow.find('.uv-perm-save').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls[3][0]).toBe('/api/admin/access/2/role')
    expect(calls[3][1]).toMatchObject({ method: 'POST' })
    const body = JSON.parse(calls[3][1].body)
    expect(body.role).toBe('user')
    expect(JSON.parse(body.permissions)).toEqual({
      view: true,
      comics: true,
      search: true,
      settings: true,
      tag: true,
      'comics-edit': false,
      download: false,
      admin: false,
    })
    expect(wrapper.find('.mv-toast-success').text()).toContain('Permissions saved')
  })

  it('(g) god/owner row: select disabled god, all checkboxes checked + disabled', async () => {
    const godUsers: AdminUser[] = [
      { id: 1, username: 'root', role: 'god', permissions: null, created_at: '2026-01-01 10:00:00' },
      { id: 2, username: 'bob', role: 'user', permissions: null, created_at: '2026-01-02 10:00:00' },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users: godUsers })))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.uv-user-row')[0].find('.uv-expand-btn').trigger('click')
    await nextTick()

    const permRow = wrapper.findAll('.uv-perm-row')[0]
    const select = permRow.find('.uv-perm-select')
    expect((select.element as HTMLSelectElement).disabled).toBe(true)
    expect((select.element as HTMLSelectElement).value).toBe('god')
    expect(permRow.findAll('.uv-perm-select option')).toHaveLength(1)
    const boxes = permRow.findAll('.uv-perm-check input[type="checkbox"]')
    expect(boxes).toHaveLength(8)
    for (const box of boxes) {
      expect((box.element as HTMLInputElement).checked).toBe(true)
      expect((box.element as HTMLInputElement).disabled).toBe(true)
    }
    expect(permRow.find('.uv-perm-save').attributes('disabled')).toBeDefined()
  })

  it('(m) perm rows always in DOM; only expanded row gets .uv-perm-open', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users })))
    const wrapper = mountView()
    await flushPromises()

    // панели прав существуют без клика — иначе grid-rows-анимация не запустится
    expect(wrapper.findAll('.uv-perm-row')).toHaveLength(2)
    expect(wrapper.findAll('.uv-perm-open')).toHaveLength(0)

    // раскрываем bob (id 2) — класс открытия только у его строки
    await wrapper.findAll('.uv-user-row')[1].find('.uv-expand-btn').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.uv-perm-row')[1].classes()).toContain('uv-perm-open')
    expect(wrapper.findAll('.uv-perm-row')[0].classes()).not.toContain('uv-perm-open')

    // повторный клик закрывает панель
    await wrapper.findAll('.uv-user-row')[1].find('.uv-expand-btn').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.uv-perm-open')).toHaveLength(0)
  })

  it('(n) reset 2FA: confirmation names the user, POSTs the right path, reloads', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ presets: defaultPresets }))
      .mockResolvedValueOnce(okJson({ ok: true }))
      .mockResolvedValueOnce(okJson({ users }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.uv-user-row')[1].find('.uv-reset-2fa-btn').trigger('click')
    await flushPromises()

    // Gate: the dialog names the user and nothing is posted yet.
    const modal = wrapper.find('.uv-modal-reset-2fa')
    expect(modal.exists()).toBe(true)
    expect(modal.text()).toContain('bob')
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('reset-2fa'))).toBe(false)

    await wrapper.find('.uv-reset-2fa-confirm').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    const post = calls.find((c) => c[0] === '/api/admin/users/2/reset-2fa')
    expect(post).toBeDefined()
    expect(post![1]).toMatchObject({ method: 'POST' })
    // The row must not be trusted after the mutation: the list is re-read.
    expect(calls[calls.length - 1][0]).toBe('/api/admin/access')
    expect(wrapper.find('.uv-modal-reset-2fa').exists()).toBe(false)
    expect(wrapper.find('.mv-toast-success').text()).toContain('2FA reset')
  })

  it('(o) reset 2FA is disabled for the god/owner row only', async () => {
    const godUsers: AdminUser[] = [
      { id: 1, username: 'root', role: 'god', permissions: null, created_at: '2026-01-01 10:00:00' },
      { id: 2, username: 'bob', role: 'user', permissions: null, created_at: '2026-01-02 10:00:00' },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users: godUsers })))
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.findAll('.uv-user-row')[0].find('.uv-reset-2fa-btn').attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('.uv-user-row')[1].find('.uv-reset-2fa-btn').attributes('disabled')).toBeUndefined()
  })

  it('(h) last-admin guard disables delete and role select for the only admin', async () => {
    const solo: AdminUser[] = [
      { id: 2, username: 'solo', role: 'admin', permissions: null, created_at: '2026-01-01 10:00:00' },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users: solo })))
    const wrapper = mountView()
    await flushPromises()

    const row = wrapper.find('.uv-user-row')
    expect(row.find('.uv-delete-btn').attributes('disabled')).toBeDefined()
    await row.find('.uv-expand-btn').trigger('click')
    await nextTick()
    expect((wrapper.find('.uv-perm-select').element as HTMLSelectElement).disabled).toBe(true)
    // solo не self (self_id=1) — self badge отсутствует
    expect(wrapper.find('.uv-self-badge').exists()).toBe(false)
  })

  it('(i) shows backend error toast and keeps list unchanged on 400', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ presets: defaultPresets }))
      .mockResolvedValueOnce(failJson(400, 'UNIQUE constraint failed'))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-add-btn').trigger('click')
    await wrapper.find('#uv-add-username').setValue('dupe')
    await wrapper.find('#uv-add-password').setValue('secret123')
    await wrapper.find('.uv-add-submit').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(wrapper.find('.mv-toast-error').exists()).toBe(true)
    expect(wrapper.find('.mv-toast-error').text()).toContain('UNIQUE constraint failed')
    expect(wrapper.findAll('.uv-user-row')).toHaveLength(2)
  })

  it('(j) deployment card renders personal and public radios', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ deployment: 'personal' })))
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.text()).toContain('Accessibility')
    const radios = wrapper.findAll('.uv-deploy-card input[type="radio"]')
    expect(radios).toHaveLength(2)
    expect((radios[0].element as HTMLInputElement).checked).toBe(true)
    expect((radios[1].element as HTMLInputElement).checked).toBe(false)
  })

  it('(k) deployment save POSTs {deployment} and shows success toast', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ presets: defaultPresets }))
      .mockResolvedValueOnce(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-deploy-card input[value="public"]').setValue(true)
    await wrapper.find('.uv-deploy-save').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls).toHaveLength(4)
    expect(calls[3][0]).toBe('/api/settings')
    expect(calls[3][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(calls[3][1].body)).toEqual({ deployment: 'public' })
    expect(wrapper.find('.mv-toast-success').text()).toContain('Deployment saved')
  })

  it('(l) deployment save shows error toast when save fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ presets: defaultPresets }))
      .mockResolvedValueOnce(failJson(500, 'boom'))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-deploy-card input[value="public"]').setValue(true)
    await wrapper.find('.uv-deploy-save').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(wrapper.find('.mv-toast-error').exists()).toBe(true)
    expect(wrapper.find('.mv-toast-error').text()).toContain('boom')
  })
})

const defaultPresets: Record<string, string[]> = {
  user: ['view', 'comics', 'search', 'settings'],
  moderator: ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download'],
  admin: ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin'],
}

function mountWithPresets(presets: Record<string, string[]> = defaultPresets) {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
    .mockResolvedValueOnce(okJson({ users }))
    .mockResolvedValueOnce(okJson({ presets }))
  vi.stubGlobal('fetch', fetchMock)
  const wrapper = mountView()
  return { wrapper, fetchMock }
}

describe('Role presets editor', () => {
  it('(p1) renders 3 columns with correct role labels', async () => {
    const { wrapper } = mountWithPresets()
    await flushPromises()

    await wrapper.find('.uv-presets-header').trigger('click')
    await nextTick()

    const cols = wrapper.findAll('.uv-presets-col')
    expect(cols).toHaveLength(3)
    const titles = cols.map((c) => c.find('.uv-presets-col-title').text())
    expect(titles).toEqual(['User', 'Moderator', 'Admin'])
  })

  it('(p2) renders 8 checkboxes per column', async () => {
    const { wrapper } = mountWithPresets()
    await flushPromises()

    await wrapper.find('.uv-presets-header').trigger('click')
    await nextTick()

    const cols = wrapper.findAll('.uv-presets-col')
    for (const col of cols) {
      const checks = col.findAll('.uv-perm-check input[type="checkbox"]')
      expect(checks).toHaveLength(8)
    }
  })

  it('(p3) admin column: admin perm checkbox forced checked + disabled', async () => {
    const { wrapper } = mountWithPresets()
    await flushPromises()

    await wrapper.find('.uv-presets-header').trigger('click')
    await nextTick()

    const adminCol = wrapper.findAll('.uv-presets-col')[2]
    const checks = adminCol.findAll('.uv-perm-check input[type="checkbox"]')
    const adminCheck = checks[7]
    expect((adminCheck.element as HTMLInputElement).checked).toBe(true)
    expect((adminCheck.element as HTMLInputElement).disabled).toBe(true)
  })

  it('(p4) save triggers POST /api/admin/role-presets with correct body', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ presets: defaultPresets }))
      .mockResolvedValueOnce(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-presets-header').trigger('click')
    await nextTick()

    await wrapper.find('.uv-presets-save').trigger('click')
    await flushPromises()

    const postCall = fetchMock.mock.calls.find(
      (c: unknown[]) => c[0] === '/api/admin/role-presets' && (c[1] as Record<string, unknown>)?.method === 'POST',
    )
    expect(postCall).toBeDefined()
    const body = JSON.parse((postCall![1] as RequestInit).body as string)
    expect(body.presets.user).toEqual(['view', 'comics', 'search', 'settings'])
    expect(body.presets.moderator).toEqual(['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download'])
    expect(body.presets.admin).toEqual(['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin'])
    expect(wrapper.find('.mv-toast-success').text()).toContain('Role presets saved')
  })

  it('(p5) presets are fetched on mount (GET /api/admin/role-presets)', async () => {
    const { fetchMock } = mountWithPresets()
    await flushPromises()

    const getCalls = fetchMock.mock.calls.filter((c: unknown[]) => c[0] === '/api/admin/role-presets')
    expect(getCalls).toHaveLength(1)
    expect(getCalls[0][1]).toBeUndefined()
  })

  it('(p6) toggle collapses and re-expands the presets grid', async () => {
    const { wrapper } = mountWithPresets()
    await flushPromises()

    expect(wrapper.find('.uv-presets-open').exists()).toBe(false)

    await wrapper.find('.uv-presets-header').trigger('click')
    await nextTick()
    expect(wrapper.find('.uv-presets-open').exists()).toBe(true)

    await wrapper.find('.uv-presets-header').trigger('click')
    await nextTick()
    expect(wrapper.find('.uv-presets-open').exists()).toBe(false)
  })
})

describe('hasPerm', () => {
  it('god grants every permission', () => {
    for (const p of ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin']) {
      expect(hasPerm('god', null, p)).toBe(true)
    }
  })

  it('explicit permissions override the preset', () => {
    expect(hasPerm('user', '{"view":true}', 'view')).toBe(true)
    expect(hasPerm('user', '{"view":true}', 'download')).toBe(false)
    expect(hasPerm('user', '{"view":true}', 'admin')).toBe(false)
  })

  it('falls back to role preset when no explicit permissions', () => {
    expect(hasPerm('moderator', null, 'tag')).toBe(true)
    expect(hasPerm('moderator', null, 'admin')).toBe(false)
    expect(hasPerm('user', null, 'view')).toBe(true)
    expect(hasPerm('user', null, 'admin')).toBe(false)
  })
})

/* ─── CSS-контракт эффектов (паттерн .db-tool: shine + spring) на ВСЕХ кнопках ─── */
describe('uv-btn animation contract', () => {
  it('.uv-btn::after имеет shine-трансформацию translateX(-120%)', () => {
    const block = sharedCssBlock('.uv-btn::after')
    expect(block).toContain('transform: translateX(-120%)')
    expect(block).toContain('linear-gradient(105deg')
    expect(block).toContain('transition: transform 0.5s ease')
  })

  it('.uv-btn:hover:not(:disabled)::after смещает блик в translateX(280%)', () => {
    const block = sharedCssBlock('.uv-btn:hover:not(:disabled)::after')
    expect(block).toContain('transform: translateX(280%)')
  })

  it('.uv-btn svg имеет spring-переход + hover/active scale', () => {
    const block = sharedCssBlock('.uv-btn svg')
    expect(block).toContain('transition: transform 0.45s cubic-bezier(0.34, 1.56, 0.64, 1)')
    expect(sharedCssBlock('.uv-btn:hover:not(:disabled) svg')).toContain('transform: scale(1.15)')
    expect(sharedCssBlock('.uv-btn:active:not(:disabled) svg')).toContain('transform: scale(0.9)')
  })

  it('.uv-perm-collapse анимирует grid-template-rows 0fr↔1fr (выезжающее меню)', () => {
    const block = uvCssBlock('.uv-perm-collapse')
    expect(block).toContain('display: grid')
    expect(block).toContain('grid-template-rows: 0fr')
    expect(uvCssBlock('.uv-perm-open .uv-perm-collapse')).toContain('grid-template-rows: 1fr')
  })

  it('scoped reduced-motion guard отключает переходы кнопок и экспандера', () => {
    const m = SFC_SOURCE.match(/@media \(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/)
    expect(m, 'AccessView.vue должен иметь свой prefers-reduced-motion guard').toBeTruthy()
    const block = m![1]!
    expect(block).toContain('.uv-btn::after')
    expect(block).toContain('.uv-btn svg')
    expect(block).toContain('transition: none !important')
  })
})
