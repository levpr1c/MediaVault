import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * C5: 4 класса, потерянные при миграции фазы B, вернуты в общий
 * content-mgmt/style.css (источник: static/css/content.css).
 * SPA-шелл content-mgmt не грузит легаси content.css — без этих
 * правил cm-page-title/иконка/редактор/тулбар теряли стили.
 * ═══════════════════════════════════════════════════════════════ */

const CSS_PATH = join(process.cwd(), 'src/content-mgmt/style.css')
const CSS_SOURCE = readFileSync(CSS_PATH, 'utf8')

/** Extract a CSS rule block body by selector (e.g. ".cm-page-title") */
function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = CSS_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

describe('C5 — восстановленные классы content-mgmt (source contract)', () => {
  it('.cm-page-title — заголовок страницы (легаси content.css:7/:593)', () => {
    const block = cssBlock('.cm-page-title')
    expect(block).toContain('flex-shrink: 0')
    expect(block).toContain('font-size: 20px')
    expect(block).toContain('font-weight: 700')
    expect(block).toContain('color: var(--text)')
  })

  it('.cm-cats-search-icon — иконка фильтра категорий', () => {
    const block = cssBlock('.cm-cats-search-icon')
    expect(block).toContain('flex-shrink: 0')
    expect(block).toContain('color: var(--text2)')
    expect(block).toContain('pointer-events: none')
  })

  it('.cm-comics-editor — модификатор .cm-main (легаси content.css:6)', () => {
    const block = cssBlock('.cm-comics-editor')
    expect(block).toContain('display: flex')
    expect(block).toContain('flex-direction: column')
    expect(block).toContain('padding: 20px 24px')
  })

  it('.cm-files-toolbar-desktop — тулбар файлов (легаси content.css:170)', () => {
    const block = cssBlock('.cm-files-toolbar-desktop')
    expect(block).toContain('display: flex')
  })
})
