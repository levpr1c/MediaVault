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

  // 2026-11-09: у галереи ОДИН адрес. Владелец дважды сказал, что алиасы не
  // нужны: «/mediavault/gallery открывает /mediavault/gallery» и «не нужно
  // старые бесполезные URL». Поэтому /gallery-v2 и /gallery-vue УДАЛЕНЫ из
  // таблицы роутов, а не перенаправлены. Тест ниже фиксирует именно отсутствие:
  // если кто-то вернёт «совместимость», он упадёт.
  it('/gallery is the only gallery destination and it is not a redirect', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery')
    expect(record).toBeDefined()
    expect(record!.name).toBe('gallery')
    expect(record!.redirect).toBeUndefined()
    expect(record!.components!.default).toBeTypeOf('function')
  })

  it('registers no /gallery-v2 or /gallery-vue alias at all', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    for (const path of ['/gallery-v2', '/gallery-vue']) {
      expect(router.getRoutes().find((r) => r.path === path), path).toBeUndefined()
    }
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
