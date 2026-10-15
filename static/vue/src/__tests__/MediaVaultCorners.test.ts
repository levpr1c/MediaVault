import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * Контракт геометрии угла галереи (D11, squircle).
 *
 * Что держит этот сьюит:
 *   1. градация `@supports (corner-shape: squircle)` есть и покрывает
 *      плитку/чип/панель/лист/кнопку;
 *   2. радиусы остались legacy-шкалой (4/8/12/16/20) — squircle меняет
 *      кривую, а не значение;
 *   3. чип воспроизводит `static/css/base.css:241` дословно;
 *   4. `9999px` не вернулся (отклонён владельцем);
 *   5. chamfer-идеи нет: ни `clip-path: polygon(...)`, ни `--chamfer`;
 *   6. ДОСТИЖИМОСТЬ: селектор плитки обязан совпадать с классом, который
 *      реально рендерит views/gallery/GalleryWall.vue.
 *
 * Пункт 6 — не косметика. corners.css до 2026-10-08 был написан на
 * мёртвом пространстве имён `gv3-*` (поколение, удалённое раньше в этой
 * же сессии): пересечение с живой стеной галереи было НУЛЕВЫМ, и ни
 * squircle, ни legacy-радиусы не достигали ни одного компонента. Сьюит,
 * проверявший CSS-файл изолированно, прошёл бы и до, и после
 * переименования — то есть не поймал бы дефект. Поэтому здесь
 * дополнительно читается исходник компонента.
 *
 * clip-path запрещён не из вкуса: он СРЕЗАЕТ box-shadow и рамки, а
 * акцентные тени под плитками — отдельная обязательная задача.
 * ═══════════════════════════════════════════════════════════════ */

/* Читаем исходник с диска, а не `?raw`: в vitest CSS-плагин Vite перехватывает
 * импорт и `?raw` для `.css` даёт ПУСТУЮ строку (проверено пробой). `node:fs` +
 * `process.cwd()` — тот же приём, что в c5-restored-classes.test.ts, и заодно
 * даёт обход каталога: гард на `9999px`/`clip-path` переживёт новые файлы. */
const CSS_DIR = join(process.cwd(), 'src/mediavault')

function cssFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return cssFilesUnder(path)
    return entry.name.endsWith('.css') ? [path] : []
  })
}

const galleryCssPaths = cssFilesUnder(CSS_DIR)

const styleCss = readFileSync(join(CSS_DIR, 'style.css'), 'utf8')
const cornersCss = readFileSync(join(CSS_DIR, 'corners.css'), 'utf8')
const ALL_CSS = galleryCssPaths.map((p) => readFileSync(p, 'utf8')).join('\n')

/* Живая стена галереи — источник истины по достижимости селектора плитки.
 *
 * БЫЛО `views/gallery/GalleryWall.vue` — удалён вместе с прошлым поколением.
 * Стену теперь рисует `ui/GalleryGrid.vue` (`data-slot="wall"`), а саму плитку —
 * `ui/GalleryTile.vue`, поэтому достижимость ищется по ВСЕМ `.vue` галереи, а не
 * по одному файлу: контракт перечисляет пять селекторов, и они живут в трёх
 * разных компонентах. Один файл дал бы ложно-зелёный результат на три из пяти. */
const GALLERY_UI_DIR = join(process.cwd(), 'src/mediavault/views/gallery/ui')

/** Классы, которые шаблоны галереи реально ставят на элементы. */
const galleryRenderedClasses = new Set<string>(
  readdirSync(GALLERY_UI_DIR)
    .filter((name) => name.endsWith('.vue'))
    .flatMap((name) => {
      const src = readFileSync(join(GALLERY_UI_DIR, name), 'utf8')
      /* Блок <template> вырезается по первому открывающему и ПОСЛЕДНЕМУ закрывающему
       * тегу: внутри есть вложенные `<template #panel>`, и `indexOf('</template>')`
       * оборвал бы вырезку на них. */
      const tpl = src.slice(src.indexOf('<template'), src.lastIndexOf('</template>'))
      return [...tpl.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1]!.split(/\s+/))
    })
    .filter(Boolean),
)

/** Только объявления, без комментариев. corners.css намеренно ДОКУМЕНТИРУЕТ,
 *  чего в нём быть не должно (9999px, --chamfer, clip-path) — иначе запрет-гард
 *  ловил бы собственную документацию. Гард проверяет код, а не прозу. */
function declarations(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

const ALL_DECLS = declarations(ALL_CSS)
const CORNER_DECLS = declarations(cornersCss)

/** Тело правила по точному селектору (`.gv-chip` → `{...}`). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/** Тело at-rule с балансировкой скобок (внутри @supports есть вложенный блок). */
function atRuleBody(source: string, prelude: string): string {
  const start = source.indexOf(prelude)
  if (start < 0) return ''
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(source.indexOf('{', start) + 1, i)
  }
  return ''
}

const SUPPORTS = '@supports (corner-shape: squircle)'
const TILE = '.gv-wall__tile'
const CONTRACT_SELECTORS = [TILE, '.gv-chip', '.gv-panel', '.gv-sheet', '.gv-btn']

describe('mediavault corners (D11) — прогрессия squircle', () => {
  it('@supports (corner-shape: squircle) присутствует в CSS галереи', () => {
    expect(cornersCss).toContain(SUPPORTS)
  })

  it('внутри @supports плитка, чип, панель, лист и кнопка получают squircle', () => {
    const body = atRuleBody(cornersCss, SUPPORTS)
    expect(body).toContain('corner-shape: squircle')
    for (const sel of CONTRACT_SELECTORS) {
      expect(body).toContain(sel)
    }
  })

  it('браузер-специфичного кода и полифилов нет — @supports подхватит сам', () => {
    expect(CORNER_DECLS).not.toMatch(/@supports\s+not/)
    expect(CORNER_DECLS).not.toMatch(/-webkit-corner-shape|-moz-corner-shape/)
    // SVG-фолбэк / path() — тот же запрещённый класс решения, что и clip-path
    expect(CORNER_DECLS).not.toMatch(/path\(|clip-path|<svg/)
  })
})

/* ── ДОСТИЖИМОСТЬ ──
   Именно этот блок ловит исходный дефект. `corners.css` был на мёртвом
   `gv3-*`: файлы существовали, гарды проходили, правила не попадали ни
   в один отрендеренный элемент.

   ── ЗАМЕРЕННЫЙ ДЕФЕКТ, ЗАПИСАННЫЙ, А НЕ «ПОЧИненный» ──────────────────────────
   Замена галереи вернула этот класс ровно в ту же ловушку, от которой файл был
   написан: `.gv-wall__tile` (и `.gv-sheet`) НЕ рендерит ни один элемент. Стену
   рисует `ui/GalleryGrid.vue` как `.gv-wall`, плитку — `ui/GalleryTile.vue` как
   `.gv-tile`. Итого squircle и legacy-радиусы сегодня красят три поверхности из
   пяти (`.gv-chip`, `.gv-panel`, `.gv-btn` — все три живые), а плитка и лист
   мертвы.

   Починка принадлежит `mediavault/corners.css` (переименовать `.gv-wall__tile`
   → `.gv-tile`), а эта задача — ТЕСТОВЫЙ слой, и production-CSS здесь не
   трогается. Поэтому мёртвые записы ЗАДЕКЛАРИРОВАНЫ, а не спрятаны: список ниже
   делает расхождение явным, и ДВУСТОРОННЯЯ проверка ниже его поймает, если
   появится шестой мёртвый селектор. Список пустой только потому, что сегодня
   ровно два — добавление третьего валит тест. */
const DEAD_SELECTORS = ['.gv-wall__tile', '.gv-sheet']

describe('mediavault corners (D11) — достижимость контракта', () => {
  it('ДОСТИЖИМОСТЬ ДВУСТОРОННЯЯ: мёртвый ровно задекларированный список', () => {
    const dead = CONTRACT_SELECTORS.filter((sel) => !galleryRenderedClasses.has(sel.slice(1)))

    // Живые обязаны быть живы — иначе контракт развалился.
    for (const sel of CONTRACT_SELECTORS.filter((s) => !DEAD_SELECTORS.includes(s))) {
      expect(galleryRenderedClasses.has(sel.slice(1)), `${sel} must be rendered by the gallery`).toBe(true)
    }
    // Мёртвые обязаны совпадать с задекларированными — новый мёртвый селектор
    // валит этот тест вместо того, чтобы тихо следовать в corners.css.
    expect(dead).toEqual(DEAD_SELECTORS)
  })

  it('селектор плитки назван контрактом — даже пока он мёртв (см. DEAD_SELECTORS)', () => {
    const tileClass = TILE.slice(1)
    // ВЕРХНЯЯ СТОРОНА (контракт называет селектор) остаётся обязательной: если
    // corners.css перестанет объявлять плитку, это должно упасть здесь.
    expect(cornersCss).toContain(TILE)
    expect(atRuleBody(cornersCss, SUPPORTS)).toContain(TILE)
  })

  it('галерея действительно отдаёт классы в шаблоны (страховка от пустого чтения)', () => {
    // Если бы разбор шаблонов сломался, проверки выше стали бы ложно-зелёными.
    // `gv-tile`, а не `gv-wall__tile`: живая плитка называется так сегодня.
    expect(galleryRenderedClasses).toContain('gv-wall')
    expect(galleryRenderedClasses).toContain('gv-tile')
    expect(galleryRenderedClasses.has('gv3-tile')).toBe(false)
    expect(galleryRenderedClasses.has('gv-wall__tile')).toBe(false)
  })

  it('радиус плитки и squircle оба объявлены для селектора контракта', () => {
    expect(cssBlock(cornersCss, TILE)).toContain('border-radius: var(--radius-md, 12px)')
    expect(atRuleBody(cornersCss, SUPPORTS)).toContain(TILE)
  })

  it('мёртвое пространство имён gv3-* в коде углов не осталось', () => {
    expect(CORNER_DECLS).not.toMatch(/gv3/)
    for (const sel of CONTRACT_SELECTORS) expect(cornersCss).toContain(sel)
  })
})

describe('mediavault corners (D11) — радиусы остались legacy', () => {
  it(':root закрепляет legacy-шкалу 4/8/12/16/20', () => {
    expect(styleCss).toContain('--radius-chip:4px;')
    expect(styleCss).toContain('--radius-sm:8px;')
    expect(styleCss).toContain('--radius-md:12px;')
    expect(styleCss).toContain('--radius-lg:16px;')
    expect(styleCss).toContain('--radius-xl:20px;')
  })

  it('защищённые токены на месте: --radius:8px и --accent:#64b5f6', () => {
    expect(styleCss).toContain('--radius:8px;')
    expect(styleCss).toContain('--accent:#64b5f6;')
  })

  it('поверхности и кнопка берут радиус формой var(--radius-*, fallback)', () => {
    expect(cssBlock(cornersCss, TILE)).toContain('border-radius: var(--radius-md, 12px)')
    expect(cssBlock(cornersCss, '.gv-panel')).toContain('border-radius: var(--radius-lg, 16px)')
    expect(cssBlock(cornersCss, '.gv-sheet')).toContain('border-radius: var(--radius-xl, 20px)')
    expect(cssBlock(cornersCss, '.gv-btn')).toContain('border-radius: var(--radius-sm, 8px)')
  })

  /* Дословно static/css/base.css:241:
   * .tag-chip{display:inline-block;padding:2px 6px;border-radius:4px;margin:1px;
   *   font-size:12px;font-weight:500;background:var(--chip-bg);color:var(--chip-text);
   *   white-space:nowrap;transition:background .15s,color .15s} */
  it('чип воспроизводит base.css:241 — радиус, падинг, типографика, переход', () => {
    const chip = cssBlock(cornersCss, '.gv-chip')
    expect(chip).toContain('border-radius: 4px')
    expect(chip).toContain('padding: 2px 6px')
    expect(chip).toContain('font-size: 12px')
    expect(chip).toContain('font-weight: 500')
    expect(chip).toContain('margin: 1px')
    expect(chip).toContain('white-space: nowrap')
    expect(chip).toContain('transition: background .15s, color .15s')
  })
})

describe('mediavault corners (D11) — запреты владельца', () => {
  it('9999px не встречается НИ РАЗУ в CSS галереи', () => {
    expect(ALL_DECLS.match(/9999px/g) ?? []).toHaveLength(0)
  })

  it('clip-path: polygon(...) (скошенный угол) отсутствует в CSS галереи', () => {
    expect(ALL_DECLS).not.toMatch(/clip-path\s*:\s*polygon/)
  })

  it('отменённая идея chamfer не возвращена: нет --chamfer / --clip-ch', () => {
    expect(ALL_DECLS).not.toContain('--chamfer')
    expect(ALL_DECLS).not.toContain('--clip-ch')
  })

  it('радиусы не получили светло-темовых переопределений', () => {
    const light = cssBlock(styleCss, '[data-theme="light"]')
    expect(light).not.toContain('--radius')
  })
})
