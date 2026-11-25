import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n, { loadLocaleMessages } from '../i18n'
import AccessView from '../admin/views/AccessView.vue'
import type { AdminUser } from '../admin/stores/useAdminStore'

/**
 * T14: консолидация i18n — проверяем, что при locale 'ru' компоненты
 * рендерят русские строки (не захардкоженный английский).
 */
interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const users: AdminUser[] = [
  { id: 1, username: 'root', role: 'admin', permissions: null, created_at: '2026-01-01 10:00:00' },
  { id: 2, username: 'bob', role: 'user', permissions: null, created_at: '2026-01-02 10:00:00' },
]

function mountView() {
  return mount(AccessView, {
    global: {
      plugins: [createPinia(), i18n],
    },
  })
}

beforeEach(async () => {
  document.body.innerHTML = '<div id="mv-admin-app" data-self-id="1"></div>'
  i18n.global.locale.value = 'ru'
  // `ru` is a LAZY chunk now (`src/i18n/index.ts`), and `import()` always
  // resolves asynchronously, so the assignment above only queues the load.
  // Await it here — this is the suite that asserts Russian TEXT.
  await loadLocaleMessages('ru')
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  i18n.global.locale.value = 'en'
})

describe('i18n ru-locale', () => {
  it('renders AccessView with Russian labels', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users })))
    const wrapper = mountView()
    await flushPromises()

    const text = wrapper.text()
    // Заголовок раздела
    expect(text).toContain('Права доступа')
    // Вводного абзаца больше нет: заголовок раздела и колонки сами объясняют экран.
    expect(wrapper.find('.uv-intro').exists()).toBe(false)
    // Заголовки колонок
    expect(text).toContain('Имя пользователя')
    expect(text).toContain('Действия')
    // Бейдж ролей
    expect(text).toContain('Админ')
    expect(text).toContain('Пользователь')
    // Кнопка добавления
    expect(wrapper.find('.uv-add-btn').text()).toContain('Добавить')
    // Self-бейдж
    expect(wrapper.find('.uv-self-badge').text()).toContain('(вы)')
    // Нет английских UI-строк
    expect(text).not.toContain('Username')
    expect(text).not.toContain('Actions')
  })

  it('renders the add-user modal with Russian fields', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users })))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.uv-add-btn').trigger('click')
    const modalText = wrapper.find('.uv-modal-add').text()
    expect(modalText).toContain('Имя пользователя')
    expect(modalText).toContain('Пароль')
    expect(modalText).toContain('Отмена')
  })

  it('renders the delete confirm modal with Russian text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ users })))
    const wrapper = mountView()
    await flushPromises()

    // bob (id 2) — не self, кнопку удаления можно открыть
    await wrapper.findAll('.uv-user-row')[1].find('.uv-delete-btn').trigger('click')
    const modalText = wrapper.find('.uv-modal-delete').text()
    expect(modalText).toContain('Удалить пользователя')
    expect(modalText).toContain('bob')
    expect(modalText).toContain('Отмена')
  })
})
