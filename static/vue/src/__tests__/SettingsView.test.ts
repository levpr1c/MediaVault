import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import SettingsView from '../admin/views/SettingsView.vue'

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

function mountView() {
  return mount(SettingsView, {
    global: {
      plugins: [createPinia(), i18n],
    },
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('SettingsView', () => {
  it('(a) renders deployment radios and checks personal when settings.deployment is personal', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ deployment: 'personal' })))
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.text()).toContain('Deployment mode')
    const radios = wrapper.findAll('input[type="radio"]')
    expect(radios).toHaveLength(2)
    expect((radios[0].element as HTMLInputElement).checked).toBe(true)
    expect((radios[1].element as HTMLInputElement).checked).toBe(false)
  })

  it('(b) checks public radio when settings.deployment is public', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ deployment: 'public' })))
    const wrapper = mountView()
    await flushPromises()

    const radios = wrapper.findAll('input[type="radio"]')
    expect((radios[0].element as HTMLInputElement).checked).toBe(false)
    expect((radios[1].element as HTMLInputElement).checked).toBe(true)
  })

  it('(c) defaults to personal when settings have no deployment key', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ theme: 'dark' })))
    const wrapper = mountView()
    await flushPromises()

    const radios = wrapper.findAll('input[type="radio"]')
    expect((radios[0].element as HTMLInputElement).checked).toBe(true)
  })

  it('(d) save POSTs /api/settings {deployment} and shows success toast', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(okJson({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.sv-radio input[value="public"]').setValue(true)
    await wrapper.find('.sv-save-btn').trigger('click')
    await flushPromises()

    const calls = fetchMock.mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[1][0]).toBe('/api/settings')
    expect(calls[1][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(calls[1][1].body)).toEqual({ deployment: 'public' })
    expect(wrapper.find('.sv-toast-success').exists()).toBe(true)
    expect(wrapper.find('.sv-toast-success').text()).toContain('Settings saved')
  })

  it('(e) shows error toast when save fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ deployment: 'personal' }))
      .mockResolvedValueOnce(failJson(500, 'boom'))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.sv-radio input[value="public"]').setValue(true)
    await wrapper.find('.sv-save-btn').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.sv-toast-error').exists()).toBe(true)
    expect(wrapper.find('.sv-toast-error').text()).toContain('boom')
  })
})
