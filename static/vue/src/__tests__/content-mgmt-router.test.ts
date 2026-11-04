import { describe, it, expect } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createContentMgmtRouter } from '../content-mgmt/router'

/* ═══════════════════════════════════════════════════════════════
 * Роутер content-mgmt: 7 ленивых маршрутов + редирект '/' → '/tags',
 * база истории /content-mgmt. Статические контракты проверяем через
 * getRoutes()/resolve(); живая навигация — только по лёгкому
 * /tag-categories и по редиректу (щедрый таймаут на lazy-импорт).
 * ═══════════════════════════════════════════════════════════════ */

const NAMED_ROUTES: Array<{ path: string; name: string }> = [
  { path: '/tags', name: 'tags' },
  { path: '/tag-categories', name: 'tag-categories' },
  { path: '/comics', name: 'comics' },
  { path: '/comics/wizard', name: 'comics-wizard' },
  { path: '/tagfetch', name: 'tagfetch' },
  { path: '/tagfetch/manual', name: 'tagfetch-manual' },
  { path: '/tagfetch/auto', name: 'tagfetch-auto' },
]

describe('content-mgmt router — статические контракты', () => {
  it('содержит ровно 7 именованных маршрутов + корневой редирект', () => {
    const router = createContentMgmtRouter(createMemoryHistory())
    const records = router.getRoutes()

    expect(records).toHaveLength(8)

    for (const expected of NAMED_ROUTES) {
      const record = records.find((r) => r.path === expected.path)
      expect(record, `маршрут ${expected.path} отсутствует`).toBeDefined()
      expect(record!.name).toBe(expected.name)
    }
  })

  it("корневой маршрут '/' — чистый redirect на '/tags' без компонента", () => {
    const router = createContentMgmtRouter(createMemoryHistory())
    const root = router.getRoutes().find((r) => r.path === '/')

    expect(root).toBeDefined()
    expect(root!.redirect).toBe('/tags')
    expect(root!.components).toBeUndefined()
    expect(root!.name).toBeUndefined()
  })

  it('все 7 view подключены лениво (component = функция-импорт)', () => {
    const router = createContentMgmtRouter(createMemoryHistory())

    for (const { path } of NAMED_ROUTES) {
      const record = router.getRoutes().find((r) => r.path === path)
      expect(record!.components!.default, `lazy-import для ${path}`).toBeTypeOf('function')
    }
  })

  it('ленивые импорты резолвятся в реальные компоненты вьюх', async () => {
    const router = createContentMgmtRouter(createMemoryHistory())
    const categoriesRecord = router.getRoutes().find((r) => r.path === '/tag-categories')!
    const load = categoriesRecord.components!.default as () => Promise<{ default: unknown }>
    const mod = await load()

    expect(mod.default).toBeDefined()
  }, 30000)

  it('дефолтная история — web history с базой /content-mgmt', () => {
    const router = createContentMgmtRouter()
    // vue-router нормализует createWebHistory('/content-mgmt/') → base без хвостового слэша.
    expect(router.options.history.base).toBe('/content-mgmt')
  })
})

describe('content-mgmt router — живая навигация', () => {
  it("'/' редиректит на '/tags'", async () => {
    const router = createContentMgmtRouter(createMemoryHistory())
    await router.push('/')
    await router.isReady()

    expect(router.currentRoute.value.path).toBe('/tags')
    expect(router.currentRoute.value.redirectedFrom?.path).toBe('/')
  }, 30000)

  it('/tag-categories резолвится в именованный маршрут tag-categories', async () => {
    const router = createContentMgmtRouter(createMemoryHistory())
    await router.push('/tag-categories')
    await router.isReady()

    expect(router.currentRoute.value.name).toBe('tag-categories')
  }, 30000)
})
