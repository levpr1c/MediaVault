import { describe, it, expect } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createMediaVaultRouter } from '../mediavault/router'
// ?raw вместо импорта: ген1 удалён, импортировать его уже нельзя, а доказать
// его отсутствие в роутере можно только чтением исходника.
import routerSource from '../mediavault/router.ts?raw'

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

  // /gallery-v2 переживает обе смерти (gen1 и gen2 удалены) и указывает на новый
  // вид views/gallery/GalleryView.vue; /gallery-vue редиректит туда же, чтобы
  // старая закладка не упиралась в 404.
  it('/gallery-vue stays registered as a pure redirect record to /gallery-v2', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery-vue')
    expect(record).toBeDefined()
    expect(record!.redirect).toBe('/gallery-v2')
    // components === undefined ⇒ в роутере больше нет lazy-импорта ген1.
    expect(record!.components).toBeUndefined()
  })

  it('lands /gallery-vue on /gallery-v2 and records redirectedFrom', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    // Щедрый таймаут: push тянет lazy-import нового вида.
    await router.push('/gallery-vue')
    expect(router.currentRoute.value.path).toBe('/gallery-v2')
    expect(router.currentRoute.value.redirectedFrom?.path).toBe('/gallery-vue')
  }, 30000)

  it('resolves /gallery-v2 to a lazy component that resolves to a view module', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery-v2')
    expect(record).toBeDefined()
    expect(record!.name).toBe('gallery-v2')
    expect(record!.redirect).toBeUndefined()
    const route = router.resolve('/gallery-v2')
    const galleryComponent = route.matched[0].components!.default
    expect(galleryComponent).toBeTypeOf('function')
    const galleryView = await (galleryComponent as () => Promise<unknown>)()
    expect(galleryView).toBeDefined()
    expect((galleryView as { default?: unknown }).default).toBeDefined()
  })

  it('never mentions the deleted gen1 module in the router source', () => {
    expect(routerSource).not.toContain('GalleryVueView')
    expect(routerSource).not.toContain('gallery-v2/GalleryV2View')
  })

  it('defaults to web history with base /mediavault', () => {
    const router = createMediaVaultRouter()
    expect(router.options.history.base).toBe('/mediavault')
  })
})
