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
    expect(CSS_SOURCE).toContain('--bg:#121212')
    expect(CSS_SOURCE).toContain('--accent:#f59e0b')
    expect(CSS_SOURCE).toContain('[data-theme="light"]')
  })

  it('легаси-классы content.css полностью удалены', () => {
    expect(CSS_SOURCE).not.toContain('.cm-page-title')
    expect(CSS_SOURCE).not.toContain('.cm-cats-search-icon')
    expect(CSS_SOURCE).not.toContain('.cm-comics-editor')
    expect(CSS_SOURCE).not.toContain('.cm-files-toolbar-desktop')
  })
})
