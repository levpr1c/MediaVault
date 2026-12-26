import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * Source-контракт content-mgmt/style.css после полного рерайта.
 * Легаси-классы content.css (.cm-page-title, .cm-cats-search-icon,
 * .cm-comics-editor, .cm-files-toolbar-desktop) НЕ восстановлены —
 * CSS переписан с нуля: FX-эффекты (.fx-*), стандартизированная
 * кнопка .action-btn и дизайн-токены :root. Проверяем, что новые
 * классы, на которые опираются переработанные вьюхи, присутствуют,
 * а легаси-селекторы исчезли.
 * ═══════════════════════════════════════════════════════════════ */

import { SHARED_THEME_CSS, resolvedHex } from './sharedTheme'

const CSS_PATH = join(process.cwd(), 'src/content-mgmt/style.css')
const CSS_SOURCE = readFileSync(CSS_PATH, 'utf8')

/** Extract a CSS rule block body by selector (e.g. ".fx-shine") */
function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = CSS_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

describe('content-mgmt/style.css — контракт рерайта', () => {
  it('.fx-shine — блик-проход (карточки комиксов)', () => {
    const block = cssBlock('.fx-shine')
    expect(block).toContain('position: relative')
    expect(block).toContain('overflow: hidden')
  })

  it('.fx-underline::after — подчёркивание пунктов навигации', () => {
    const block = cssBlock('.fx-underline::after')
    expect(block).toContain('background: var(--accent)')
    expect(block).toContain('pointer-events: none')
  })

  it('.fx-spring — пружина иконок навигации', () => {
    const block = cssBlock('.fx-spring')
    expect(block).toContain('transition: transform')
  })

  it('.action-btn — стандартизированная кнопка тулбаров', () => {
    const block = cssBlock('.action-btn')
    expect(block).toContain('display: inline-flex')
    expect(block).toContain('cursor: pointer')
  })

  it(':root-токены заанкорены (SPA не грузит base.css)', () => {
    expect(SHARED_THEME_CSS).toContain('--th-bg: #121212')
    expect(SHARED_THEME_CSS).toContain('--th-amber: #f59e0b')
    expect(resolvedHex(CSS_SOURCE, ':root', '--bg')).toBe('#121212')
    expect(resolvedHex(CSS_SOURCE, ':root', '--accent')).toBe('#f59e0b')
    expect(CSS_SOURCE).toContain('[data-theme="light"]')
    expect(CSS_SOURCE).toContain("@import '../shared/theme/theme.css';")
  })

  it('легаси-классы content.css полностью удалены', () => {
    expect(CSS_SOURCE).not.toContain('.cm-page-title')
    expect(CSS_SOURCE).not.toContain('.cm-cats-search-icon')
    expect(CSS_SOURCE).not.toContain('.cm-comics-editor')
    expect(CSS_SOURCE).not.toContain('.cm-files-toolbar-desktop')
  })

  /* ── Vision 2F glass (tagfetch) ────────────────────────────────────────
     Приложенная семейка, а НЕ пересказ палитры: каждое значение
     считается из своих токенов (--surface / --accent / --warning /
     --shadow). Акцент остаётся янтарным — порт галереи тут запрещён. */

  const GLASS_TOKENS = [
    '--glass-bg',
    '--glass-bg-warn',
    '--glass-border',
    '--glass-border-strong',
    '--glass-blur',
    '--glass-shadow',
    '--glass-shadow-lift',
  ] as const

  /** Body of the block that defines the glass family for a given selector. */
  function glassBlock(selector: string): string {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const found = [...CSS_SOURCE.matchAll(new RegExp(esc + '\\s*\\{([^}]*)\\}', 'g'))]
      .map(m => m[1]!)
      .find(body => body.includes('--glass-bg:'))
    expect(found, `${selector} block must define --glass-bg`).toBeDefined()
    return found!
  }

  it.each(GLASS_TOKENS)('%s объявлен в :root (dark-тема)', (token) => {
    expect(glassBlock(':root')).toMatch(new RegExp(`${token}:`))
  })

  it.each(GLASS_TOKENS)('%s переопределён в [data-theme="light"]', (token) => {
    expect(glassBlock('[data-theme="light"]')).toMatch(new RegExp(`${token}:`))
  })

  it('стекло НЕ хардкодит ни акцент, ни палитру — только свои токены', () => {
    const root = glassBlock(':root')
    // Amber #f59e0b — собственная идентичность сборки, в glass её быть не должно.
    expect(root).not.toContain('#f59e0b')
    // Indigo галереи — прямая запрещённая переносилка.
    expect(root).not.toContain('#6366f1')
    for (const token of GLASS_TOKENS) {
      const value = root.match(new RegExp(`${token}:([^;]*);`))![1]!
      expect(value).not.toMatch(/#[0-9a-f]{3,8}/i)
    }
  })

  it('.glass-panel — единственный рецепт плавающей панели', () => {
    const block = cssBlock('.glass-panel')
    expect(block).toContain('background: var(--glass-bg)')
    expect(block).toContain('border: 1px solid var(--glass-border)')
    expect(block).toContain('box-shadow: var(--glass-shadow)')
    expect(block).toContain('backdrop-filter: blur(var(--glass-blur))')
    // Статичная поверхность: анимировать собственную панель нельзя —
    // каждый кадр перерисовывает всё, что под ней.
    expect(block).not.toContain('transition')
  })
})
