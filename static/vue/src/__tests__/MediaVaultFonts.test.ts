import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * Контракт двух шрифтов слоя mediavault (решение владельца
 * 2026-10-08: «для заголовка (ну в хедере) шрифт Unbounded нужен»).
 *
 * Это СОЗНАТЕЛЬНАЯ двух-гарнитурная система, а не остаток прошлой правки:
 *
 *   роль                              гарнитура         токен
 *   ─────────────────────────────────────────────────────────────
 *   body / UI / чипы / числа          IBM Plex Sans     --font
 *   заголовки, шапка страницы         Unbounded         --font-display
 *
 * Что держит этот сьюит:
 *   1. три @fontsource/unbounded-импорта на месте (400/600/700) —
 *      без них display-стек висит на несуществующем семействе;
 *   2. Unbounded идёт ПЕРВЫМ в --font-display, IBM Plex Sans — позже
 *      фолбэком (обратный порядок тихо убивает иерархию заголовка);
 *   3. IBM Plex Sanс по-прежнему импортируется и сидит в --font;
 *   4. РЕГРЕССИЯ-ЗАЩИТА: Unbounded НЕ появляется в --font — body-текст
 *      остаётся IBM Plex, иначе Unbounded расползётся по всему UI;
 *   5. заголовок в шапке (.brand-wordmark) берёт var(--font-display),
 *      а не наследует body-гарнитуру;
 *   6. вес заголовка (700) входит в импортированные веса Unbounded —
 *      иначе браузер СИНТЕЗИРУЕТ начертание, и это видно только глазами;
 *   7. font-токены НЕ получили light-переопределения — шрифт намеренно
 *      остаётся theme-neutral из :root (решение владельца).
 *
 * Почему отдельный сьюит, а не строчка в GalleryV2Chrome.test.ts:
 * `GalleryV2Chrome`/`GalleryV2Motion` пинят только `--v2c-`, `--glass-`
 * и `--input-` семейства; --font-display там не закреплён, а ломать его
 * молча нельзя — вьюхи
 * ссылаются на токен как на `var(--font-display, <fallback>)`, то есть
 * само-ссылка. Удаление/переименование токена делает объявление
 * ЦИКЛИЧЕСКИМ, и браузер отбрасывает его целиком (это уже написано
 * в style.css:84-88). Сьюит фиксирует ИМЯ токена отдельно от ЗНАЧЕНИЯ,
 * чтобы правка значения и правка имени никогда не смешались.
 *
 * `?raw` на `.css` в vitest даёт ПУСТУЮ строку (CSS-плагин Vite
 * перехватывает импорт) — читаем диск через node:fs + process.cwd(),
 * тем же приёмом, что c5-restored-classes.test.ts и MediaVaultCorners.test.ts.
 * ═══════════════════════════════════════════════════════════════ */

const MV_DIR = join(process.cwd(), 'src/mediavault')
const SHARED_DIR = join(process.cwd(), 'src/shared')

function filesUnder(dir: string, exts: readonly string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(path, exts)
    return exts.some((ext) => entry.name.endsWith(ext)) ? [path] : []
  })
}

const cssFiles = filesUnder(MV_DIR, ['.css'])
const styleCss = readFileSync(join(MV_DIR, 'style.css'), 'utf8')
const wordmark = readFileSync(join(SHARED_DIR, 'BrandWordmark.vue'), 'utf8')

/** Значение кастомного свойства из mediavault/style.css. */
function token(name: string): string {
  const decl = styleCss.match(new RegExp(`--${name}:([^;]*);`))
  expect(decl, `--${name} declaration not found in style.css`).not.toBeNull()
  return decl![1].trim()
}

/** Имена гарнитур в стеке, в порядке объявления. */
function families(stack: string): string[] {
  return stack
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ''))
    .filter((part) => part.length > 0)
}

describe('mediavault font layer: body = IBM Plex Sans, headings = Unbounded', () => {
  it('reads a non-empty style.css (guards the node:fs read, not ?raw)', () => {
    expect(styleCss.length).toBeGreaterThan(0)
    expect(cssFiles.length).toBeGreaterThan(0)
  })

  it('imports the Unbounded display face at 400/600/700', () => {
    for (const weight of ['400', '600', '700'] as const) {
      expect(
        styleCss,
        `@fontsource/unbounded/${weight}.css import is missing`,
      ).toContain(`@import '@fontsource/unbounded/${weight}.css';`)
    }
  })

  it('still imports IBM Plex Sans itself (body text must not hang on a missing family)', () => {
    expect(styleCss).toContain("@import '@ibm/plex-sans/css/ibm-plex-sans-all.min.css';")
  })

  it('keeps the --font-display token name (protected self-reference anchor)', () => {
    expect(styleCss).toContain('--font-display:')
    expect(styleCss).not.toContain('--font-display-title')
  })

  it('puts Unbounded FIRST in --font-display, with IBM Plex Sans as a later fallback', () => {
    const stack = families(token('font-display'))
    expect(stack[0], 'Unbounded must be the display face').toBe('Unbounded')
    expect(stack).toContain('IBM Plex Sans')
    expect(stack.indexOf('IBM Plex Sans')).toBeGreaterThan(stack.indexOf('Unbounded'))
  })

  it('--font keeps body text on IBM Plex Sans', () => {
    expect(families(token('font'))[0]).toBe('IBM Plex Sans')
  })

  it('REGRESSION GUARD: Unbounded must never leak into --font (body stays IBM Plex)', () => {
    expect(token('font')).not.toMatch(/unbounded/i)
  })

  it('the header heading (.brand-wordmark) uses var(--font-display), not the body face', () => {
    const block = wordmark.match(/\.brand-wordmark\s*\{([^}]*)\}/)
    expect(block, '.brand-wordmark block not found in BrandWordmark.vue').not.toBeNull()
    expect(block![1]).toMatch(/font-family:\s*var\(--font-display\)/)
  })

  it("the header heading's weight is one of the imported Unbounded weights (no synthetic bold)", () => {
    const block = wordmark.match(/\.brand-wordmark\s*\{([^}]*)\}/)![1]
    const weight = block.match(/font-weight:\s*(\d+)/)
    expect(weight, '.brand-wordmark has no numeric font-weight').not.toBeNull()
    expect(['400', '600', '700']).toContain(weight![1])
  })

  it('adds no light-theme font override (fonts stay theme-neutral from :root)', () => {
    const light = styleCss.slice(styleCss.indexOf('[data-theme="light"]'))
    expect(light).not.toContain('--font-display:')
    expect(light).not.toContain('--font:')
  })
})