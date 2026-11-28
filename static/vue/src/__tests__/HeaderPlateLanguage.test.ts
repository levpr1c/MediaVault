import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextTick } from 'vue'

import i18n from '../i18n'
import AppHeader from '../shared/AppHeader.vue'
import { atRuleBody, cssBlock, declaration, stripComments } from './galleryCss'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — ONE SHAPE FOR EVERY HEADER CONTROL ON A PHONE (2026-11-29).
 *
 * The owner, against a 390px screenshot: «кнопки сделаны херово, вообще везде
 * в хедерах на мобиле». The defect was two shape languages in one row: nav
 * destinations were BARE icons (~34px tall, no border, no background, no
 * hit-area of their own) next to 32×32 boxed action buttons.
 *
 * The chosen language, recorded in `AppHeader.vue`: every control is a 44×44
 * plate (`hdr-plate`), and where 8 of them cannot fit (mediavault: 4
 * destinations + 4 actions) the ACTIONS collapse behind one plate of the same
 * shape, which opens the same list as 44px rows.
 *
 * WHAT THIS SUITE CAN DO. happy-dom has no layout engine, so nothing here
 * observes a painted pixel or a real box. What it observes is the source of
 * truth — the declarations that produce the box — plus the ARITHMETIC of the
 * row, which is the thing the phone decision actually depends on. The pixels
 * were checked separately in Firefox at 390×844 and 360×640; a green run here
 * is a necessary condition, never a substitute.
 * ═══════════════════════════════════════════════════════════════ */

const ROOT = join(import.meta.dirname, '..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

/**
 * The phone block that belongs to THIS change, located by its marker comment.
 * `atRuleBody` finds the FIRST matching prelude, and both `portal/style.css`
 * and the admin sheet already carry other 599.98 blocks — so the marker is the
 * only unambiguous anchor.
 */
const MARK = 'ТЕЛЕФОН: ОДНА ФОРМА НА ВСЮ ШАПКУ'
function phoneBlockAfter(source: string, marker = MARK): string {
  const at = source.indexOf(marker)
  if (at < 0) return ''
  return atRuleBody(source.slice(at), '@media (max-width: 599.98px)')
}

const APP_HEADER = read('shared/AppHeader.vue')
const HEADER_CSS = stripComments(APP_HEADER)
/** The phone block, brace-balanced so the following `@media` cannot leak in. */
const PHONE = atRuleBody(APP_HEADER, '@media (max-width: 599.98px)')

/** 44px is the tap-target floor the rest of this tree already uses. */
const PLATE = 44

/**
 * Body of the rule that NAMES `selector` — tolerant of a selector list, which
 * `cssBlock` is not (it requires `{` right after the selector). Two controls
 * sharing one declaration block is the point here: portal's toolbar button and
 * its account button must land on the same plate, so they are one rule.
 */
function ruleBody(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hit = new RegExp(`${esc}\\s*[,{]`).exec(css)
  if (hit === null) return ''
  const open = css.indexOf('{', hit.index)
  if (open < 0) return ''
  return css.slice(open + 1, css.indexOf('}', open))
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    media: '',
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({} as Response)))
  vi.stubGlobal('localStorage', {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    key: vi.fn(() => null),
    length: 0,
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountHeader(): VueWrapper {
  wrapper = mount(AppHeader, {
    props: { app: 'mv', sfw: true },
    slots: {
      nav: '<a href="/mediavault/gallery" class="mv-nav-link hdr-plate" aria-label="Gallery">G</a>',
    },
    global: { plugins: [i18n] },
  })
  return wrapper
}

describe('шапка на телефоне — одной форме подчиняется каждый контрол', () => {
  it('плашка объявлена: 44×44, та же рамка, заливка и радиус', () => {
    expect(PHONE, 'нет блока @media (max-width: 599.98px) — телефонная форма не объявлена').not.toBe('')

    // Every plate in the row is the SAME recipe — read out of one declaration
    // block, not restated per call site.
    const plate = cssBlock(PHONE, '.app-header .app-actions :deep(.hdr-plate)')
    expect(declaration(plate, 'width')).toBe(`${PLATE}px`)
    expect(declaration(plate, 'height')).toBe(`${PLATE}px`)
    expect(declaration(plate, 'min-width')).toBe(`${PLATE}px`)
    expect(declaration(plate, 'border')).toBe('1px solid var(--border)')
    expect(declaration(plate, 'background')).toBe('var(--surface2)')
    expect(declaration(plate, 'border-radius')).toBe('var(--radius)')

    // Destinations go through the same rule: the selector list names the nav.
    expect(PHONE).toContain('.app-header .app-nav :deep(.hdr-plate)')
  })

  it('в смонтированной шапке плашкой помечен КАЖДЫЙ контрол', () => {
    const w = mountHeader()

    const controls = [
      ...w.get('.app-nav').findAll('a'),
      ...w.get('.app-actions').findAll('button'),
      ...w.get('.app-actions').findAll('a'),
    ]
    expect(controls.length).toBe(6) // 1 назначение + SFW + тема + язык + home + триггер
    const bare = controls.filter((c) => !c.classes().includes('hdr-plate') && !c.classes().includes('app-btn'))
    expect(bare.map((c) => c.html())).toEqual([])
  })

  it('подпись достижима у каждого действия: title + aria-label', () => {
    const w = mountHeader()
    for (const el of w.get('.app-actions').findAll('button, a')) {
      expect(el.attributes('aria-label'), el.html()).toBeTruthy()
      expect(el.attributes('title'), el.html()).toBeTruthy()
    }
  })
})

describe('шапка на телефоне — действия уходят за одну плашку', () => {
  it('на десктопе группа — display: contents, то есть разметка не меняет ряд', () => {
    const list = cssBlock(HEADER_CSS, '.app-act-list')
    expect(declaration(list, 'display')).toBe('contents')
    // И триггер на десктопе не отрисован.
    expect(declaration(cssBlock(HEADER_CSS, '.app-act-trigger'), 'display')).toBe('none')
  })

  it('на телефоне список закрыт, триггер виден, он же помечен как раскрывающий', async () => {
    expect(declaration(cssBlock(PHONE, '.app-act-list'), 'display')).toBe('none')
    expect(declaration(cssBlock(PHONE, '.app-act-trigger'), 'display')).toBe('inline-flex')

    const w = mountHeader()
    const trigger = w.get('[data-testid="header-actions-toggle"]')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(trigger.attributes('aria-controls')).toBe('app-act-list')

    await trigger.trigger('click')
    expect(w.get('[data-testid="header-actions-toggle"]').attributes('aria-expanded')).toBe('true')
    expect(w.get('#app-act-list').classes()).toContain('app-act-list--open')
  })

  it('Escape закрывает список; повторный клик по триггеру — тоже', async () => {
    const w = mountHeader()
    await w.get('[data-testid="header-actions-toggle"]').trigger('click')
    await nextTick()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(w.get('[data-testid="header-actions-toggle"]').attributes('aria-expanded')).toBe('false')

    await w.get('[data-testid="header-actions-toggle"]').trigger('click')
    await w.get('[data-testid="header-actions-toggle"]').trigger('click')
    expect(w.get('#app-act-list').classes()).not.toContain('app-act-list--open')
  })

  it('в раскрытом списке плашка становится строкой той же высоты', () => {
    const row = cssBlock(PHONE, '.app-actions :deep(.app-act-list--open .hdr-plate)')
    expect(declaration(row, 'width')).toBe('100%')
    expect(declaration(row, 'height')).toBe(`${PLATE}px`)
    // Слот #actions (content-mgmt: SfwToggle) приезжает своим классом —
    // в списке он обязан стать такой же строкой.
    expect(declaration(cssBlock(PHONE, '.app-actions :deep(.app-act-list--open > *)'), 'height')).toBe(`${PLATE}px`)
  })
})

describe('шапка на телефоне — ряд помещается в 390 и в 360', () => {
  /* All numbers below are the ones the CSS actually declares for the phone
     block, and the ≤480 block that lands on top of it: padding 0 10px, row gap
     8, nav gap 4, action gap 6, brand plate 44. */
  const PADDING = 10 * 2
  const ROW_GAP = 8
  const NAV_GAP = 4
  const ACTION_GAP = 6

  function rowWidth(destinations: number, actions: number): number {
    const nav = destinations * PLATE + (destinations - 1) * NAV_GAP
    const act = actions * PLATE + (actions - 1) * ACTION_GAP
    return PADDING + PLATE /* бренд */ + ROW_GAP + nav + ROW_GAP + act
  }

  it('8 плашек в 390 не влезают — поэтому действия и сгруппированы', () => {
    // Negative control: if this ever fits, the overflow grouping lost its reason.
    expect(rowWidth(4, 4)).toBeGreaterThan(390)
  })

  it('бренд + 4 назначения + одна плашка действий влезает и в 360', () => {
    const width = rowWidth(4, 1)
    expect(width).toBe(312)
    expect(width).toBeLessThanOrEqual(360)
  })
})

describe('остальные шапки — тот же язык', () => {
  it('слоты назначений mediavault и content-mgmt несут общий класс плашки', () => {
    expect(read('mediavault/MediaVaultApp.vue')).toContain('class="mv-nav-link hdr-plate"')
    expect(read('content-mgmt/ContentMgmtApp.vue')).toContain('class="cm-nav-item hdr-plate"')
  })

  it('admin: пункт шапки получает ту же плашку 44×44', () => {
    const admin = read('admin/style.css')
    const phone = phoneBlockAfter(admin)
    const item = cssBlock(phone, '.admin-shell .admin-header .admin-nav-item')
    expect(declaration(item, 'width')).toBe(`${PLATE}px`)
    expect(declaration(item, 'height')).toBe(`${PLATE}px`)
    expect(declaration(item, 'border')).toBe('1px solid var(--border)')
    expect(declaration(item, 'background')).toBe('var(--surface2)')
  })

  it('portal: тулбар и аккаунт — одна плашка, а не 32px прямоугольник и круг', () => {
    const portal = read('portal/style.css')
    const phone = phoneBlockAfter(portal)
    // Одно правило на все три контрола ряда: `.portal-toolbar button` накрывает
    // и аккаунт-кнопку (она лежит внутри `.portal-toolbar`), а (0,1,1) бьёт
    // собственное `.v2c-acct-btn` с его кругом 40px из замороженного региона.
    const btn = ruleBody(phone, '.portal-toolbar button')
    expect(declaration(btn, 'width')).toBe(`${PLATE}px`)
    expect(declaration(btn, 'height')).toBe(`${PLATE}px`)
    expect(declaration(btn, 'border-radius')).toBe('var(--radius-sm)')
    // Всё это — ПОСЛЕ замороженного региона портала: его байты не тронуты.
    expect(portal.indexOf(MARK)).toBeGreaterThan(portal.indexOf('/*! HOME-FREEZE-END */'))
  })
})
