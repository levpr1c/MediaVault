import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import MediaVaultApp from '../mediavault/MediaVaultApp.vue'

/* ═══════════════════════════════════════════════════════════════
 * C1: хедер MV — бренд + 3 навигационные кнопки (Галерея | Комиксы | Поиск),
 * БЕЗ переключателя подаппов (admin / content-mgmt).
 * 1) В #nav ровно 3 ссылки: /mediavault/gallery, /mediavault/comics,
 *    /mediavault/search (все — обычные <a>, не RouterLink).
 * 2) Ссылок на /admin и /content-mgmt/ НЕТ (переключатель удалён целиком).
 * 3) Лейблы из mv.nav.* локализованы (en: Gallery / Comics / Search).
 * ═══════════════════════════════════════════════════════════════ */

let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

/* ContentMgmtApp.test.ts-паттерн: вьюху SPA-роутера тестировать не нужно —
   RouterView стабим (ленивые импорты вьюх в happy-dom дёргают fetch/network). */
const routerViewStub = {
  name: 'RouterView',
  template: '<div class="rv-stub" />',
}

function mountApp(): VueWrapper {
  wrapper = mount(MediaVaultApp, {
    global: { plugins: [i18n], stubs: { RouterView: routerViewStub } },
  })
  return wrapper
}

describe('MediaVaultApp — навигация (C1)', () => {
  it('в #nav ровно 3 ссылки: /mediavault/gallery, /mediavault/comics, /mediavault/search', () => {
    const w = mountApp()
    const nav = w.get('.app-nav')
    const hrefs = nav.findAll('a').map((a) => a.attributes('href'))
    expect(hrefs).toEqual(['/mediavault/gallery', '/mediavault/comics', '/mediavault/search'])
  })

  it('нет ссылок на /admin и /content-mgmt/ (переключатель подаппов удалён)', () => {
    const w = mountApp()
    expect(w.find('a[href="/admin"]').exists()).toBe(false)
    expect(w.find('a[href="/content-mgmt/"]').exists()).toBe(false)
  })

  it('лейблы из mv.nav.* локализованы (en: Gallery | Comics | Search)', () => {
    const w = mountApp()
    const navText = w.get('.app-nav').text()
    expect(navText).toContain('Gallery')
    expect(navText).toContain('Comics')
    expect(navText).toContain('Search')
  })

  it('стандартные 3 кнопки AppHeader (язык/тема/home) на месте', () => {
    const w = mountApp()
    const actions = w.get('.app-actions')
    expect(actions.findAll('button').length).toBe(2) // тема + язык
    expect(actions.find('a[href="/"]').exists()).toBe(true)
  })
})
