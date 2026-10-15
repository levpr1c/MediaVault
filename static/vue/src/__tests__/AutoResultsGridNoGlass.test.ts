import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * AutoResultsGrid — ЗАПРЕТ стекла на сетке результатов.
 *
 * Это зеркало бана static/vue/AGENTS.md:81 («No backdrop-filter /
 * backdrop-blur on gallery grid or tile surfaces — banned outright»).
 * Tagfetch-грид собирает MasonryWall из карточек 220px, которые во
 * время скана растут без ограничения: 30-90 размытых плиток поверх
 * анимированного .tm-blob — гарантированный jank. Стекло разрешено
 * ТОЛЬКО на хроме (панели, рельс, попапы), и именно поэтому его
 * применяют остальные файлы фичи, а этот — никогда.
 *
 * Тест держит границу, а не описывает текущий CSS: любая будущая
 * попытка «добавить стекло и карточкам» упадёт здесь.
 * ═══════════════════════════════════════════════════════════════ */

const SFC_PATH = join(
  process.cwd(),
  'src/content-mgmt/components/tagfetch/AutoResultsGrid.vue',
)
const SFC_SOURCE = readFileSync(SFC_PATH, 'utf8')

/** Only the <style scoped> block, comments stripped — the ban is about
 *  declarations, and the WHY comment beside .arg-card names backdrop-filter
 *  in order to forbid it. */
function scopedCss(): string {
  const m = SFC_SOURCE.match(/<style[^>]*scoped[^>]*>([\s\S]*?)<\/style>/)
  expect(m, 'AutoResultsGrid.vue must keep a <style scoped> block').not.toBeNull()
  return m![1]!.replace(/\/\*[\s\S]*?\*\//g, '')
}

describe('AutoResultsGrid — стекло запрещено на карточках результатов', () => {
  it('в scoped-CSS нет ни backdrop-filter, ни backdrop-blur', () => {
    const css = scopedCss()
    expect(css).not.toMatch(/backdrop-filter/)
    expect(css).not.toMatch(/backdrop-blur/)
  })

  it('в scoped-CSS нет -webkit-backdrop-* (Chromium/WebKit обёртка тоже)', () => {
    expect(scopedCss()).not.toMatch(/-webkit-backdrop-/)
  })

  it('карточка не навешивает утилиту .glass-panel', () => {
    expect(SFC_SOURCE).not.toMatch(/class="[^"]*\bglass-panel\b[^"]*"[^>]*arg-card/)
    expect(SFC_SOURCE).not.toMatch(/class="arg-card[^"]*glass-panel/)
  })

  it('не ссылается на --glass-* токены напрямую', () => {
    expect(scopedCss()).not.toMatch(/var\(--glass-/)
  })

  it('РЕГРЕСС: карточка остаётся плоской --surface + хайрлайн (.file-card)', () => {
    // .file-card в content-mgmt/style.css — единственный источник поверхности.
    expect(SFC_SOURCE).toContain('class="arg-card file-card fx-corner"')
    const fileCard = readFileSync(
      join(process.cwd(), 'src/content-mgmt/style.css'),
      'utf8',
    ).match(/\.file-card\s*\{([^}]*)\}/)
    expect(fileCard).not.toBeNull()
    expect(fileCard![1]).toContain('background: var(--surface)')
  })
})