import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import UsersView from '../admin/views/UsersView.vue'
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
  { id: 1, username: 'root', role: 'admin', created_at: '2026-01-01 10:00:00' },
  { id: 2, username: 'bob', role: 'user', created_at: '2026-01-02 10:00:00' },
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
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ ok: true }))
      .mockResolvedValueOnce(okJson({
        users: [...users, { id: 3, username: 'carol', role: 'admin', created_at: '2026-01-03 10:00:00' }],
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
    expect(calls).toHaveLength(3)
    expect(calls[0][0]).toBe('/api/admin/users')
    expect(calls[1][0]).toBe('/api/admin/users')
    expect(calls[1][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(calls[1][1].body)).toEqual({ username: 'carol', password: 'secret123', role: 'admin' })
    // refresh после успешного добавления
    expect(calls[2][0]).toBe('/api/admin/users')
    expect(wrapper.text()).toContain('carol')
  })

  it('(c) delete calls DELETE and removes the row', async () => {
    const fetchMock = vi.fn()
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
    expect(calls[1][0]).toBe('/api/admin/users/2')
    expect(calls[1][1]).toMatchObject({ method: 'DELETE' })
    expect(wrapper.text()).not.toContain('bob')
    expect(wrapper.text()).toContain('root')
  })

  it('(d) role toggle POSTs the new role', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ users }))
      .mockResolvedValueOnce(okJson({ ok: true }))
      .mockResolvedValueOnce(okJson({ users }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    // bob — 'user', toggle должен слать { role: 'admin' }
    await wrapper.findAll('.uv-user-row')[1].find('.uv-role-btn').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls[1][0]).toBe('/api/admin/users/2/role')
    expect(calls[1][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(calls[1][1].body)).toEqual({ role: 'admin' })
  })

  it('(e) last-admin guard disables delete and role demote for the only admin', async () => {
    const solo: AdminUser[] = [{ id: 2, username: 'solo', role: 'admin', created_at: '2026-01-01 10:00:00' }]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users: solo })))
    const wrapper = mountView()
    await flushPromises()

    const row = wrapper.find('.uv-user-row')
    expect(row.find('.uv-delete-btn').attributes('disabled')).toBeDefined()
    expect(row.find('.uv-role-btn').attributes('disabled')).toBeDefined()
    // solo не self (self_id=1) — self badge отсутствует
    expect(wrapper.find('.uv-self-badge').exists()).toBe(false)
  })

  it('shows backend error toast and keeps list unchanged on 400', async () => {
    const fetchMock = vi.fn()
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

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.uv-toast-error').exists()).toBe(true)
    expect(wrapper.find('.uv-toast-error').text()).toContain('UNIQUE constraint failed')
    expect(wrapper.findAll('.uv-user-row')).toHaveLength(2)
  })
})
