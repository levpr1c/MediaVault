import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { createMediaVaultRouter } from '../mediavault/router'
import i18n from '../i18n'
import { config } from '@vue/test-utils'

config.global.plugins = [i18n]

const mockFetch = vi.hoisted(() => vi.fn())

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockFetch.mockReset()
  mockFetch.mockImplementation(async () => ({
    ok: true,
    json: async () => ({ files: [], total: 0, pages: 1 }),
  }))
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('gallery-v4 route', () => {
  it('resolves /gallery-v4 to a lazy GalleryV4View component', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery-v4')
    expect(record, '/gallery-v4 route missing').toBeDefined()
    expect(record!.name).toBe('gallery-v4')
    const route = router.resolve('/gallery-v4')
    const component = route.matched[0]!.components!.default
    expect(component).toBeTypeOf('function')
    const mod = await (component as () => Promise<unknown>)()
    expect((mod as { default?: unknown }).default).toBeDefined()
  })

  it('declares exactly ONE route named gallery-v4 (no duplicate name)', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const named = router.getRoutes().filter((r) => r.name === 'gallery-v4')
    expect(named).toHaveLength(1)
  })

  it('does not evict the routes that already exist in this tree', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const names = router.getRoutes().map((r) => r.name)
    for (const kept of ['catalog', 'reader', 'search']) {
      expect(names, `${kept} route was evicted`).toContain(kept)
    }
  })
})
