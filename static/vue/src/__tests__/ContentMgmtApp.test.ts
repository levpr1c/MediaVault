import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'
import i18n from '../i18n'
import ContentMgmtApp from '../content-mgmt/ContentMgmtApp.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'

/* ═══════════════════════════════════════════════════════════════
 * C6: навигация content-mgmt после удаления мёртвых роутов.
 * 1) Легаси-ссылка «Comics Tags» ведёт на ЖИВОЙ /content-mgmt/tags-manage
 *    (alias в роутере), а не на удалённый /content-mgmt/comics-tags.
 * 2) Роутер больше не содержит /search и /search-legacy (Q13, 404).
 * ═══════════════════════════════════════════════════════════════ */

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

describe('ContentMgmtApp — навигация (C6)', () => {
  it('ссылка «Comics Tags» ведёт на /content-mgmt/tags-manage (не comics-tags)', async () => {
    router = createContentMgmtRouter(createMemoryHistory())
    await router.push('/tags')
    await router.isReady()
    wrapper = mount(ContentMgmtApp, {
      global: { plugins: [i18n, router], stubs: { RouterView: routerViewStub } },
    })
    const legacyTags = wrapper.find('a[href="/content-mgmt/tags-manage"]')
    expect(legacyTags.exists(), 'должна быть ссылка /content-mgmt/tags-manage').toBe(true)
    expect(wrapper.find('a[href="/content-mgmt/comics-tags"]').exists()).toBe(false)
  })

  it('роутер не содержит мёртвых роутов /search и /search-legacy', async () => {
    router = createContentMgmtRouter(createMemoryHistory())
    const routes = router.getRoutes().map((r) => r.path)
    expect(routes).not.toContain('/search')
    expect(routes).not.toContain('/search-legacy')
    expect(routes).toContain('/tags-manage')
  })
})
