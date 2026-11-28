import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'
import i18n from '../i18n'
import ContentMgmtApp from '../content-mgmt/ContentMgmtApp.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'

/* ═══════════════════════════════════════════════════════════════
 * Роутер content-mgmt после полного рерайта: 6 чистых маршрутов +
 * редирект / → /tags. Легаси-алиасов НЕТ (/tags-manage, /comics-tags,
 * /comics-edit, /tags-group удалены), мёртвых /search и /search-legacy
 * тоже нет, /tag-aliases удалён вместе с фичей алиасов. Навигация
 * (сайдбар + хедер) рендерит ссылки на все живые разделы.
 * ═══════════════════════════════════════════════════════════════ */

/** Все path-записи роутера: 6 чистых маршрутов + редирект корня. */
const ACTIVE_ROUTES = [
  '/',
  '/tags',
  '/tag-categories',
  '/comics',
  '/tagfetch',
  '/tagfetch/manual',
  '/tagfetch/auto',
]

/** Удалённые маршруты — ни один не должен существовать. */
const DEAD_ROUTES = ['/search', '/search-legacy', '/tags-manage', '/comics-tags', '/comics-edit', '/tags-group']

/** Пункты навигации (сайдбар/хедер); вложенные /tagfetch/* туда не входят. */
const NAV_PATHS = ['/tags', '/tag-categories', '/comics', '/tagfetch']

let wrapper: VueWrapper | null = null
let router: Router | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  router = null
  document.body.innerHTML = ''
})

/* TagManagerView делает fetch в watch на mount — в happy-dom это кидает
 * unhandled error. Для навигационного теста вьюха не нужна: RouterView
 * стабим. */
const routerViewStub = {
  name: 'RouterView',
  template: '<div class="rv-stub" />',
}

describe('ContentMgmtApp — роутер и навигация', () => {
  it('роутер содержит ровно чистые маршруты; / редиректит на /tags', async () => {
    router = createContentMgmtRouter(createMemoryHistory())
    const routes = router.getRoutes().map((r) => r.path).sort()
    expect(routes).toEqual([...ACTIVE_ROUTES].sort())

    await router.push('/')
    await router.isReady()
    expect(router.currentRoute.value.path).toBe('/tags')
  })

  it('роутер не содержит мёртвых и легаси-роутов', () => {
    router = createContentMgmtRouter(createMemoryHistory())
    const routes = router.getRoutes().map((r) => r.path)
    for (const dead of DEAD_ROUTES) {
      expect(routes, `мёртвый маршрут ${dead} должен отсутствовать`).not.toContain(dead)
    }
  })

  it('навигация рендерит ссылки на все активные разделы (сайдбар + хедер)', async () => {
    router = createContentMgmtRouter(createMemoryHistory())
    await router.push('/tags')
    await router.isReady()
    wrapper = mount(ContentMgmtApp, {
      global: { plugins: [i18n, router], stubs: { RouterView: routerViewStub } },
    })

    // Каждый пункт есть и в сайдбаре, и в плоском хедере → минимум 2 ссылки.
    for (const path of NAV_PATHS) {
      const links = wrapper.findAll(`a[href="${path}"]`)
      expect(links.length, `ссылка ${path} должна быть в навигации`).toBeGreaterThanOrEqual(2)
    }

    // Мёртвые ссылки не рендерятся нигде.
    for (const dead of DEAD_ROUTES) {
      expect(wrapper.find(`a[href="${dead}"]`).exists(), `${dead} не должен рендериться`).toBe(false)
    }
  })

  it('текущий маршрут помечен aria-current, а не собственным классом-пилюлей', async () => {
    router = createContentMgmtRouter(createMemoryHistory())
    await router.push('/tags')
    await router.isReady()
    wrapper = mount(ContentMgmtApp, {
      global: { plugins: [i18n, router], stubs: { RouterView: routerViewStub } },
    })

    // Тот же механизм, что у RouterLink: `aria-current="page"` на активном
    // маршруте и ничего больше. Классов `--active` / `--pill` у пунктов нет —
    // стиль читает атрибут, поэтому разметка и состояние не могут разойтись.
    const items = wrapper.findAll('.cm-nav-item')
    expect(items.length).toBe(NAV_PATHS.length * 2)

    const current = wrapper.findAll('.cm-nav-item[aria-current="page"]')
    expect(current.length).toBe(2) // хедер + сайдбар
    for (const link of current) {
      expect(link.attributes('href')).toBe('/tags')
    }
    expect(current[0]!.classes()).not.toContain('cm-nav-item--active')
    expect(current[0]!.classes()).not.toContain('cm-nav-item--pill')
  })
})
