import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { setActivePinia, createPinia } from 'pinia'
import { createAdminRouter } from '../admin/router'
import i18n from '../i18n'
import { useAdminStore } from '../admin/stores/useAdminStore'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('admin router', () => {
  // Щедрый таймаут: router.push('/') ждёт lazy-импорт DashboardView.vue,
  // который тянет echarts (~1MB+). На холодном CI-кеше (Gitea, vitest v4)
  // transform/import превышает дефолтные 5000ms — тест падает по таймауту.
  it('redirects / to /dashboard', async () => {
    const router = createAdminRouter(createMemoryHistory('/admin/'))
    await router.push('/')
    expect(router.currentRoute.value.path).toBe('/dashboard')
  }, 30000)

  it('resolves /dashboard to the dashboard view component', async () => {
    const router = createAdminRouter(createMemoryHistory('/admin/'))
    await router.push('/dashboard')
    expect(router.currentRoute.value.name).toBe('dashboard')
  })

  it('resolves /settings to the settings view component', async () => {
    const router = createAdminRouter(createMemoryHistory('/admin/'))
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('settings')
  })

  it('defaults to web history with base /admin', () => {
    const router = createAdminRouter()
    // vue-router нормализует createWebHistory('/admin/') → base '/admin'
    expect(router.options.history.base).toBe('/admin')
  })
})

describe('i18n', () => {
  it('resolves admin.nav.dashboard to the English label', () => {
    expect(i18n.global.t('admin.nav.dashboard')).toBe('Dashboard')
  })

  it('resolves common keys in the fallback locale', () => {
    expect(i18n.global.t('common.loading')).toBe('Loading...')
  })
})

describe('useAdminStore', () => {
  it('loadUsers fetches /api/admin/users and fills state', async () => {
    setActivePinia(createPinia())
    const store = useAdminStore()

    const users = [
      { id: 1, username: 'admin', role: 'admin', created_at: '2026-01-01' },
      { id: 2, username: 'user', role: 'user', created_at: '2026-01-02' },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ users }),
    }))

    await store.loadUsers()

    expect(fetch).toHaveBeenCalledWith('/api/admin/users')
    expect(store.users).toEqual(users)
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('loadUsers sets error and keeps users empty on fetch failure', async () => {
    setActivePinia(createPinia())
    const store = useAdminStore()

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))

    await store.loadUsers()

    expect(store.users).toEqual([])
    expect(store.error).toBe('network down')
    expect(store.loading).toBe(false)
  })
})
