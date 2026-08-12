import { describe, it, expect } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createMediaVaultRouter } from '../mediavault/router'

describe('mediavault router', () => {
  // A4: /mediavault/comics/ — стабильный deep-link. Роут ОБЯЗАН рендерить каталог
  // без редиректа на '/': URL /comics/ не должен переписываться.
  // Щедрый таймаут: router.push ждёт lazy-import ComicsCatalogView.vue (+ Phosphor).
  it('renders the catalog at /comics/ without redirecting to /', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    await router.push('/comics/')
    expect(router.currentRoute.value.path).toBe('/comics/')
    expect(router.currentRoute.value.redirectedFrom).toBeUndefined()
  }, 30000)

  it('resolves /comics/ to the same view module as / (catalog)', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const comicsRoute = router.resolve('/comics/')
    const catalogRoute = router.resolve('/')
    const comicsComponent = comicsRoute.matched[0].components!.default
    const catalogComponent = catalogRoute.matched[0].components!.default
    expect(comicsComponent).toBeTypeOf('function')
    const [comicsView, catalogView] = await Promise.all([
      (comicsComponent as () => Promise<unknown>)(),
      (catalogComponent as () => Promise<unknown>)(),
    ])
    expect(comicsView).toBe(catalogView)
  })

  it('defines /comics/ as a plain component route — no redirect record, no duplicate name', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/comics/')
    expect(record).toBeDefined()
    expect(record!.redirect).toBeUndefined()
    expect(record!.components!.default).toBeTypeOf('function')
    expect(record!.name).toBeUndefined()
    // '/' владеет именем 'catalog'; дубликат запрещён vue-router 4.
    expect(router.getRoutes().filter((r) => r.name === 'catalog')).toHaveLength(1)
  })

  it('defaults to web history with base /mediavault', () => {
    const router = createMediaVaultRouter()
    expect(router.options.history.base).toBe('/mediavault')
  })
})
