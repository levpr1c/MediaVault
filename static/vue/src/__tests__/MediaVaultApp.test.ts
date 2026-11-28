import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import MediaVaultApp from '../mediavault/MediaVaultApp.vue'

/* ═══════════════════════════════════════════════════════════════
 * C1: хедер MV — бренд + 4 навигационные кнопки
 * (Галерея | Комиксы | Поиск | Новое), БЕЗ переключателя подаппов
 * (admin / content-mgmt).
 * 1) В #nav ровно 4 ссылки: /mediavault/gallery-v2, /mediavault/comics,
 *    /mediavault/search, /mediavault/new (все — обычные <a>, не RouterLink).
 *    Первая — Vue-галерея (единственная в навигации с 2026-11-08; легаси
 *    осталась на /mediavault/gallery-legacy).
 *    Четвёртая — поиск v2 («что нового по тегу»); она живёт РЯДОМ с /search,
 *    а не вместо него, поэтому три прежних href остаются на своих местах.
 * 2) Ссылок на /admin и /content-mgmt/ НЕТ (переключатель удалён целиком).
 * 3) Лейблы из mv.nav.* локализованы (en: Gallery / Comics / Search / New).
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
  it('в #nav ровно 4 ссылки: /mediavault/gallery, /mediavault/comics, /mediavault/search, /mediavault/new', () => {
    const w = mountApp()
    const nav = w.get('.app-nav')
    const hrefs = nav.findAll('a').map((a) => a.attributes('href'))
    expect(hrefs).toEqual([
      '/mediavault/gallery',
      '/mediavault/comics',
      '/mediavault/search',
      '/mediavault/new',
    ])
  })

  it('нет ссылок на /admin и /content-mgmt/ (переключатель подаппов удалён)', () => {
    const w = mountApp()
    expect(w.find('a[href="/admin"]').exists()).toBe(false)
    expect(w.find('a[href="/content-mgmt/"]').exists()).toBe(false)
  })

  it('лейблы из mv.nav.* локализованы (en: Gallery | Comics | Search | New)', () => {
    const w = mountApp()
    const navText = w.get('.app-nav').text()
    expect(navText).toContain('Gallery')
    expect(navText).toContain('Comics')
    expect(navText).toContain('Search')
    expect(navText).toContain('New')
  })

  it('стандартные 3 кнопки AppHeader (язык/тема/home) на месте', () => {
    const w = mountApp()
    const actions = w.get('.app-actions')
    // тема + язык + четвёртая, SFW (единственный тумблер маски — в шапке)
    // + телефонный триггер группы действий (`⋯`, на десктопе `display: none`).
    expect(actions.findAll('button').length).toBe(4)
    expect(actions.find('[data-testid="sfw-toggle"]').exists()).toBe(true)
    expect(actions.find('a[href="/"]').exists()).toBe(true)
  })
})
