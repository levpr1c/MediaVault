import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'
import i18n from '../i18n'
import TagFetchView from '../content-mgmt/views/TagFetchView.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'

/* ═══════════════════════════════════════════════════════════════
 * TagFetchView — лендинг с двумя карточками-режимами.
 * Карточка = RouterLink на /tagfetch/manual и /tagfetch/auto.
 * Навигация проверяется через РЕАЛЬНЫЙ memory-роутер (клик по
 * ссылке → currentRoute), как в mediavault-router.test.ts.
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

async function mountAtLanding(): Promise<VueWrapper> {
  router = createContentMgmtRouter(createMemoryHistory())
  await router.push('/tagfetch')
  await router.isReady()
  const w = mount(TagFetchView, { global: { plugins: [i18n, router] } })
  wrapper = w
  return w
}

describe('TagFetchView — карточки режимов', () => {
  it('рендерит ровно две карточки со ссылками на manual и auto', async () => {
    const w = await mountAtLanding()

    const links = w.findAll('a.tf-card')
    expect(links).toHaveLength(2)
    expect(w.find('a[href="/tagfetch/manual"]').exists()).toBe(true)
    expect(w.find('a[href="/tagfetch/auto"]').exists()).toBe(true)
  })

  it('тексты карточек резолвят cm.tagfetch.manual/auto + описания (en)', async () => {
    const w = await mountAtLanding()

    expect(w.text()).toContain(en.cm.tagfetch.hint)
    expect(w.text()).toContain(en.cm.tagfetch.manual)
    expect(w.text()).toContain(en.cm.tagfetch.manualDesc)
    expect(w.text()).toContain(en.cm.tagfetch.auto)
    expect(w.text()).toContain(en.cm.tagfetch.autoDesc)

    // Симметрия: те же ключи существуют и в ru.
    for (const key of ['hint', 'manual', 'manualDesc', 'auto', 'autoDesc'] as const) {
      expect(ru.cm.tagfetch[key], `ru.cm.tagfetch.${key} отсутствует`).toBeDefined()
    }
  })

  it('клик по карточке Auto навигирует на /tagfetch/auto (реальный роутер)', async () => {
    const w = await mountAtLanding()

    await w.find('a[href="/tagfetch/auto"]').trigger('click')
    // Ленивый импорт вьюхи резолвится на макротасках — flushPromises мало.
    await vi.waitFor(() => expect(router!.currentRoute.value.path).toBe('/tagfetch/auto'), { timeout: 20000 })

    expect(router!.currentRoute.value.name).toBe('tagfetch-auto')
  }, 30000)

  it('клик по карточке Manual навигирует на /tagfetch/manual (реальный роутер)', async () => {
    const w = await mountAtLanding()

    await w.find('a[href="/tagfetch/manual"]').trigger('click')
    await vi.waitFor(() => expect(router!.currentRoute.value.path).toBe('/tagfetch/manual'), { timeout: 20000 })

    expect(router!.currentRoute.value.name).toBe('tagfetch-manual')
  }, 30000)
})
