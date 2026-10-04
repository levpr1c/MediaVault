import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { mount, config } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMediaVaultRouter } from '../mediavault/router'
import i18n from '../i18n'

/* The /gallery-v2 component grew from a bare stub (T1) into a wired
 * scaffold (T3: useI18n + useGallery + fetchPage on mount) — mounts
 * below provide the real i18n instance, a fresh pinia, and a fetch stub. */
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

describe('gallery-v2 route (T1)', () => {
  it('resolves /gallery-v2 to the GalleryV2View stub module', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery-v2')
    expect(record).toBeDefined()
    expect(record!.name).toBe('gallery-v2')
    const route = router.resolve('/gallery-v2')
    const galleryComponent = route.matched[0]!.components!.default
    expect(galleryComponent).toBeTypeOf('function')
    const galleryView = await (galleryComponent as () => Promise<unknown>)()
    expect(galleryView).toBeDefined()
    expect((galleryView as { default?: unknown }).default).toBeDefined()
  })

  it('stub renders <main data-testid="gv2-root">', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const route = router.resolve('/gallery-v2')
    const galleryComponent = route.matched[0]!.components!.default
    const galleryView = await (galleryComponent as () => Promise<{ default: unknown }>)()
    const w = mount(galleryView.default as object)
    expect(w.find('[data-testid="gv2-root"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-root"]').element.tagName).toBe('MAIN')
  })

  it('/gallery-vue still resolves to v1 (unchanged)', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery-vue')
    expect(record).toBeDefined()
    expect(record!.name).toBe('gallery-vue')
    const route = router.resolve('/gallery-vue')
    const galleryComponent = route.matched[0]!.components!.default
    expect(galleryComponent).toBeTypeOf('function')
    const galleryView = await (galleryComponent as () => Promise<unknown>)()
    expect(galleryView).toBeDefined()
    expect((galleryView as { default?: unknown }).default).toBeDefined()
  })
})
