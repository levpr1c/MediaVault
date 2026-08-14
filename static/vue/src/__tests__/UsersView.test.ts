import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import UsersView from '../admin/views/UsersView.vue'
import { hasPerm } from '../admin/utils/hasPerm'
import type { AdminUser } from '../admin/stores/useAdminStore'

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
  return mount(UsersView, {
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
})

describe('UsersView', () => {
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
    expect(calls).toHaveLength(4)
    expect(calls[0][0]).toBe('/api/settings')
    expect(calls[1][0]).toBe('/api/admin/users')
    expect(calls[2][0]).toBe('/api/admin/users')
    expect(calls[2][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(calls[2][1].body)).toEqual({ username: 'carol', password: 'secret123', role: 'admin' })
    // refresh после успешного добавления
    expect(calls[3][0]).toBe('/api/admin/users')
    expect(wrapper.text()).toContain('carol')
  })

  it('(c) delete calls DELETE and removes the row', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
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
    expect(calls[2][0]).toBe('/api/admin/users/2')
    expect(calls[2][1]).toMatchObject({ method: 'DELETE' })
    expect(wrapper.text()).not.toContain('bob')
    expect(wrapper.text()).toContain('root')
  })

  it('(d) expander renders role select + 6 checkboxes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users })))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.uv-user-row')[1].find('.uv-expand-btn').trigger('click')
    await nextTick()

    const permRow = wrapper.find('.uv-perm-row')
    expect(permRow.exists()).toBe(true)
    const options = permRow.findAll('.uv-perm-select option')
    // god недоступен для назначения — только admin/moderator/user
    expect(options.map((o) => (o.element as HTMLOptionElement).value)).toEqual(['admin', 'moderator', 'user'])
    const boxes = permRow.findAll('.uv-perm-check input[type="checkbox"]')
    expect(boxes).toHaveLength(6)
    // user-пресет: только view включён
    expect((boxes[0].element as HTMLInputElement).checked).toBe(true)
    for (let i = 1; i < 6; i++) {
      expect((boxes[i].element as HTMLInputElement).checked).toBe(false)
    }
  })

  it('(e) role change refills checkboxes from preset (moderator→user → only view)', async () => {
    const modUsers: AdminUser[] = [
      { id: 1, username: 'root', role: 'admin', permissions: null, created_at: '2026-01-01 10:00:00' },
      { id: 2, username: 'bob', role: 'moderator', permissions: null, created_at: '2026-01-02 10:00:00' },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users: modUsers })))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.uv-user-row')[1].find('.uv-expand-btn').trigger('click')
    await nextTick()
    const select = wrapper.find('.uv-perm-select')
    const boxes = () => wrapper.findAll('.uv-perm-check input[type="checkbox"]')

    // moderator-пресет: view/search/download/tag
    expect((select.element as HTMLSelectElement).value).toBe('moderator')
    for (let i = 0; i < 4; i++) {
      expect((boxes()[i].element as HTMLInputElement).checked).toBe(true)
    }
    for (let i = 4; i < 6; i++) {
      expect((boxes()[i].element as HTMLInputElement).checked).toBe(false)
    }

    // Смена роли на user → пресет user, ручные правки сброшены
    await select.setValue('user')
    await nextTick()
    expect((boxes()[0].element as HTMLInputElement).checked).toBe(true)
    for (let i = 1; i < 6; i++) {
      expect((boxes()[i].element as HTMLInputElement).checked).toBe(false)
    }
  })

  it('(f) manual checkbox edit then save POSTs {role, permissions}', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ ok: true }))
      .mockResolvedValueOnce(okJson({ users }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.uv-user-row')[1].find('.uv-expand-btn').trigger('click')
    await nextTick()
    const permRow = wrapper.find('.uv-perm-row')
    const boxes = permRow.findAll('.uv-perm-check input[type="checkbox"]')
    // search (индекс 1) включён вручную поверх user-пресета
    await boxes[1].setValue(true)
    await permRow.find('.uv-perm-save').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls[2][0]).toBe('/api/admin/users/2/role')
    expect(calls[2][1]).toMatchObject({ method: 'POST' })
    const body = JSON.parse(calls[2][1].body)
    expect(body.role).toBe('user')
    expect(JSON.parse(body.permissions)).toEqual({
      view: true,
      search: true,
      download: false,
      tag: false,
      comics: false,
      admin: false,
    })
    expect(wrapper.find('.uv-toast-success').text()).toContain('Permissions saved')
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

    const permRow = wrapper.find('.uv-perm-row')
    const select = permRow.find('.uv-perm-select')
    expect((select.element as HTMLSelectElement).disabled).toBe(true)
    expect((select.element as HTMLSelectElement).value).toBe('god')
    expect(permRow.findAll('.uv-perm-select option')).toHaveLength(1)
    const boxes = permRow.findAll('.uv-perm-check input[type="checkbox"]')
    expect(boxes).toHaveLength(6)
    for (const box of boxes) {
      expect((box.element as HTMLInputElement).checked).toBe(true)
      expect((box.element as HTMLInputElement).disabled).toBe(true)
    }
    expect(permRow.find('.uv-perm-save').attributes('disabled')).toBeDefined()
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
      .mockResolvedValueOnce(failJson(400, 'UNIQUE constraint failed'))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-add-btn').trigger('click')
    await wrapper.find('#uv-add-username').setValue('dupe')
    await wrapper.find('#uv-add-password').setValue('secret123')
    await wrapper.find('.uv-add-submit').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(wrapper.find('.uv-toast-error').exists()).toBe(true)
    expect(wrapper.find('.uv-toast-error').text()).toContain('UNIQUE constraint failed')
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
      .mockResolvedValueOnce(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-deploy-card input[value="public"]').setValue(true)
    await wrapper.find('.uv-deploy-save').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls).toHaveLength(3)
    expect(calls[2][0]).toBe('/api/settings')
    expect(calls[2][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(calls[2][1].body)).toEqual({ deployment: 'public' })
    expect(wrapper.find('.uv-toast-success').text()).toContain('Deployment saved')
  })

  it('(l) deployment save shows error toast when save fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(failJson(500, 'boom'))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-deploy-card input[value="public"]').setValue(true)
    await wrapper.find('.uv-deploy-save').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(wrapper.find('.uv-toast-error').exists()).toBe(true)
    expect(wrapper.find('.uv-toast-error').text()).toContain('boom')
  })
})

describe('hasPerm', () => {
  it('god grants every permission', () => {
    for (const p of ['view', 'search', 'download', 'tag', 'comics', 'admin']) {
      expect(hasPerm('god', null, p)).toBe(true)
    }
  })

  it('explicit permissions override the preset', () => {
    expect(hasPerm('user', '{"view":true}', 'view')).toBe(true)
    expect(hasPerm('user', '{"view":true}', 'download')).toBe(false)
    expect(hasPerm('user', '{"view":true}', 'search')).toBe(false)
  })

  it('falls back to role preset when no explicit permissions', () => {
    expect(hasPerm('moderator', null, 'tag')).toBe(true)
    expect(hasPerm('moderator', null, 'comics')).toBe(false)
    expect(hasPerm('user', null, 'view')).toBe(true)
    expect(hasPerm('user', null, 'search')).toBe(false)
  })
})
