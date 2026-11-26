import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import { ensureCategoryMap } from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import { ensureTagCounts, resetPriorityTags } from '../mediavault/views/gallery/ui/use-gallery-priority-tags'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import GallerySidebar from '../mediavault/views/gallery/ui/GallerySidebar.vue'
import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'

/* ═══════════════════════════════════════════════════════════════
 * Контракт геометрии угла галереи (D11, squircle).
 *
 * Что держит этот сьюит:
 *   1. градация `@supports (corner-shape: squircle)` есть и покрывает
 *      плитку/чип/панель/лист/кнопку;
 *   2. радиусы остались legacy-шкалой (4/8/12/16/20), и КАЖДЫЙ fallback
 *      поверхности равен своему токену в `:root` — иначе `var()` молча
 *      разойдётся с токеном;
 *   3. чип воспроизводит `static/css/base.css:241` дословно (и его
 *      `white-space: nowrap` — причина, по которой оба чипа в галерее
 *      обязаны сами объявить `normal`);
 *   4. `9999px` не вернулся (отклонён владельцем);
 *   5. chamfer-идеи нет: ни `clip-path: polygon(...)`, ни `--chamfer`;
 *   6. ДОСТИЖИМОСТЬ: каждый класс, объявленный в corners.css, обязан
 *      быть ОТРЕНДЕРЕН живым компонентом.
 *
 * Пункт 6 — не косметика. corners.css до 2026-10-08 был написан на
 * мёртвом пространстве имён `gv3-*` (поколение, удалённое раньше в этой
 * же сессии): пересечение с живой стеной галереи было НУЛЕВЫМ, и ни
 * squircle, ни legacy-радиусы не достигали ни одного компонента. Сьюит,
 * проверявший CSS-файл изолированно, прошёл бы и до, и после
 * переименования — то есть не поймал бы дефект. Поэтому здесь читается
 * НЕ шаблон, а реальный DOM: монтируются три компонента, которые контракт
 * называет, и классами считаются те, что попали в отрендеренное дерево.
 *
 * Было (до прохода 3): регэксп по `<template>` всех `ui/*.vue`. Это ловило
 * переименование в шаблоне, но НЕ ловило класс, который шаблон пишет, а
 * компонент не монтирует (v-if, снятый маунт, выключенная ветка). Маунт
 * ловит: если `.gv-btn` исчезнет из DOM, секция выше всё равно объявит
 * его — и это ровно тот дефект, от которого файл написан.
 *
 * clip-path запрещён не из вкуса: он СРЕЗАЕТ box-shadow и рамки, а
 * акцентные тени под плитками — отдельная обязательная задача.
 * ═══════════════════════════════════════════════════════════════ */

/* Читаем исходник с диска, а не `?raw`: в vitest CSS-плагин Vite перехватывает
 * импорт и `?raw` для `.css` даёт ПУСТУЮ строку (проверено пробой). `node:fs` +
 * `process.cwd()` — тот же приём, что в galleryCss.ts, и заодно даёт обход
 * каталога: гард на `9999px`/`clip-path` переживёт новые файлы. */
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

/** Одно объявление, схлопнутое по пробелам, или `null`. */
function declaration(rule: string, property: string): string | null {
  const m = new RegExp(`(?:^|[;{}\\s])${property}\\s*:\\s*([^;]+)`).exec(rule)
  return m === null ? null : (m[1] as string).replace(/\s+/g, ' ').trim()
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

/* ── МЁРТВЫЕ СЕЛЕКТОРЫ — задекларированы, а не спрятаны ────────────────────────
 *
 * `.gv-wall__tile` (и `.gv-sheet`) НЕ рендерит ни один элемент: стену рисует
 * `ui/GalleryGrid.vue` как `.gv-wall`, плитку — `ui/GalleryTile.vue` как `.gv-tile`.
 * Итого squircle и legacy-радиусы сегодня красят три поверхности из пяти
 * (`.gv-chip`, `.gv-panel`, `.gv-btn` — все три живые), а плитка и лист мертвы.
 *
 * Починка принадлежит `mediavault/corners.css` (переименовать `.gv-wall__tile`
 * → `.gv-tile`), а эта задача — ТЕСТОВЫЙ слой, и production-CSS здесь не
 * трогается. Поэтому мёртвые записи ЗАДЕКЛАРИРОВАНЫ: список ниже делает
 * расхождение явным, и ДВУСТОРОННЯЯ проверка ловит и появление шестого
 * мёртвого селектора, и оживление одного из этих двух без правки списка. */
const DEAD_SELECTORS = ['.gv-wall__tile', '.gv-sheet']

/* ── ФИКСТУРЫ ДЛЯ МАУНТА ──────────────────────────────────────────────────── */

const ROW: GalleryFile = {
  path: 'gallery/corner-0.jpg',
  name: 'corner-0.jpg',
  tags: '1girls,ass,blush',
  type: 'image',
  width: 1000,
  height: 1500,
  mtime: 1_700_000_000,
  source_site: null,
  fetched: true,
}

const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 275, height: 153, column: 0 }

/** Классы ОТРЕНДЕРЕННОГО дерева: корень плюс каждый элемент с `class`. */
function renderedClasses(root: Element): Set<string> {
  const out = new Set<string>()
  const add = (el: Element): void => {
    for (const name of el.classList) out.add(name)
  }
  add(root)
  for (const el of root.querySelectorAll('[class]')) add(el)
  return out
}

let mounted: Array<{ unmount: () => void }> = []

function mountAll(): Set<string> {
  const pinia = createPinia()
  setActivePinia(pinia)

  const tile = mount(GalleryTile, {
    props: { item: ROW, placement: PLACEMENT, fit: 'cover', priority: false, categories: {}, cardStyle: 'card' },
  })
  const store = useGalleryStore()
  store.$patch({ items: [ROW] as never })
  const sidebar = mount(GallerySidebar, { global: { plugins: [pinia] } })
  const toolbar = mount(SettingsToolbar, { global: { plugins: [pinia] } })
  mounted = [tile, sidebar, toolbar]

  const classes = new Set<string>([
    ...renderedClasses(tile.element),
    ...renderedClasses(sidebar.element),
    ...renderedClasses(toolbar.element),
  ])
  return classes
}

beforeEach(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        cat_map: { '1girls': 'general', ass: 'general', blush: 'general' },
        files: [],
        total: 0,
        pages: 1,
        page: 1,
        per_page: 200,
        categories: {},
        folder_counts: {},
        site_counts: {},
        media_dir_set: true,
        current_folder: 'all',
        current_site: 'all',
      }),
    })),
  )
  resetPriorityTags()
  ensureTagCounts([ROW])
  await ensureCategoryMap()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.unstubAllGlobals()
})

describe('mediavault corners (D11) — прогрессия squircle', () => {
  it('contract snapshot: @supports (corner-shape: squircle) присутствует в CSS галереи', () => {
    // Артефакт здесь — сам стиль: `corner-shape` не имеет DOM-поведения, а
    // `getComputedStyle` под этим конфигом пуст (css: true выключен).
    expect(cornersCss).toContain(SUPPORTS)
  })

  it('contract snapshot: внутри @supports ровно те пять поверхностей получают squircle', () => {
    const body = atRuleBody(cornersCss, SUPPORTS)
    const list = body.slice(0, body.indexOf('{')).replace(/\s+/g, ' ').trim()
    // Равенство списка (не `toContain` на каждое имя): добавленный или
    // потерянный селектор меняет ответ, а не проходит незамеченным.
    expect(list.split(', ')).toEqual(CONTRACT_SELECTORS)
    expect(declaration(body.slice(body.indexOf('{')), 'corner-shape')).toBe('squircle')
  })

  it('contract snapshot: браузер-специфичного кода и полифилов нет — @supports подхватит сам', () => {
    expect(CORNER_DECLS).not.toMatch(/@supports\s+not/)
    expect(CORNER_DECLS).not.toMatch(/-webkit-corner-shape|-moz-corner-shape/)
    // SVG-фолбэк / path() — тот же запрещённый класс решения, что и clip-path
    expect(CORNER_DECLS).not.toMatch(/path\(|clip-path|<svg/)
  })
})

/* ── ДОСТИЖИМОСТЬ ──
   Именно этот блок ловит исходный дефект. `corners.css` был на мёртвом
   `gv3-*`: файлы существовали, гарды проходили, правила не попадали ни
   в один отрендеренный элемент. */
describe('mediavault corners (D11) — достижимость контракта', () => {
  /** Классы, ОБЪЯВЛЕННЫЕ в corners.css, — предмет проверки, не список контракта. */
  function declaredClasses(): Set<string> {
    const out = new Set<string>()
    for (const match of CORNER_DECLS.matchAll(/\.([a-z][\w-]*)/gi)) out.add(match[1]!)
    return out
  }

  it('каждый класс corners.css либо отрендерен маунтом, либо задекларирован мёртвым', () => {
    const classes = mountAll()
    const declared = declaredClasses()

    // Верхняя сторона: файл всё ещё называет пять поверхностей контракта.
    for (const sel of CONTRACT_SELECTORS) {
      expect(declared.has(sel.slice(1)), `corners.css must declare ${sel}`).toBe(true)
    }
    // Нижняя: живая поверхность обязана быть в отрендеренном дереве.
    for (const sel of CONTRACT_SELECTORS.filter((s) => !DEAD_SELECTORS.includes(s))) {
      expect(classes.has(sel.slice(1)), `${sel} must be rendered by the gallery`).toBe(true)
    }
    // И мёртвые обязаны совпадать с задекларированными — новый мёртвый селектор
    // (или переименованный живой) валит этот тест вместо того, чтобы тихо
    // остаться в corners.css и красить ничего.
    const dead = [...declared].filter((cls) => !classes.has(cls)).map((cls) => `.${cls}`)
    expect(dead.sort()).toEqual([...DEAD_SELECTORS].sort())
  })

  it('плитка и лист по-прежнему названы контрактом — даже пока они мёртвы', () => {
    // ВЕРХНЯЯ СТОРОНА: если corners.css перестанет объявлять плитку, это должно
    // упасть здесь, до того как кто-нибудь переименует её в компоненте.
    expect(cornersCss).toContain(TILE)
    expect(atRuleBody(cornersCss, SUPPORTS)).toContain(TILE)
  })

  it('радиус плитки и squircle оба объявлены для селектора контракта', () => {
    expect(cssBlock(cornersCss, TILE)).toContain('border-radius: var(--radius-md, 12px)')
    expect(atRuleBody(cornersCss, SUPPORTS)).toContain(TILE)
  })
})

describe('mediavault corners (D11) — радиусы остались legacy', () => {
  /** `:root`-значение токена, как число, или NaN. */
  function rootToken(name: string): number {
    const m = new RegExp(`--${name}:\\s*(\\d+)px`).exec(cssBlock(styleCss, ':root'))
    return m === null ? Number.NaN : Number(m[1])
  }

  it('contract snapshot: :root закрепляет legacy-шкалу 4/8/12/16/20', () => {
    expect([rootToken('radius-chip'), rootToken('radius-sm'), rootToken('radius-md'), rootToken('radius-lg'), rootToken('radius-xl')]).toEqual([4, 8, 12, 16, 20])
  })

  it('contract snapshot: защищённые токены на месте — --radius:8px и --accent:#64b5f6', () => {
    expect(declaration(cssBlock(styleCss, ':root'), '--radius')).toBe('8px')
    expect(declaration(cssBlock(styleCss, ':root'), '--accent')).toBe('#64b5f6')
  })

  it('contract snapshot: fallback каждой поверхности РАВЕН своему токену в :root', () => {
    // Это и есть смысл `var(--radius-*, fallback)`: токен может не оказаться в
    // :root, и объявление обязано остаться тем же радиусом. Пин двух чисел
    // порознь такого не доказывает — совпадение доказывает.
    const surfaces: Array<[string, string]> = [
      [TILE, 'radius-md'],
      ['.gv-panel', 'radius-lg'],
      ['.gv-sheet', 'radius-xl'],
      ['.gv-btn', 'radius-sm'],
    ]
    for (const [selector, token] of surfaces) {
      const value = declaration(cssBlock(cornersCss, selector), 'border-radius') ?? ''
      const found = /var\(--([a-z-]+),\s*(\d+)px\)/.exec(value)
      expect(found, `${selector} must keep the token/fallback form`).not.toBeNull()
      expect(found![1]).toBe(token)
      expect(Number(found![2])).toBe(rootToken(token))
    }
  })

  /* Дословно static/css/base.css:241:
   * .tag-chip{display:inline-block;padding:2px 6px;border-radius:4px;margin:1px;
   *   font-size:12px;font-weight:500;background:var(--chip-bg);color:var(--chip-text);
   *   white-space:nowrap;transition:background .15s,color .15s} */
  it('contract snapshot: чип воспроизводит base.css:241 — радиус, падинг, типографика, переход', () => {
    const chip = cssBlock(cornersCss, '.gv-chip')
    expect(declaration(chip, 'border-radius')).toBe('4px')
    expect(declaration(chip, 'padding')).toBe('2px 6px')
    expect(declaration(chip, 'font-size')).toBe('12px')
    expect(declaration(chip, 'font-weight')).toBe('400')
    expect(declaration(chip, 'margin')).toBe('1px')
    // Не «просто значение»: это ГЛОБАЛЬНЫЙ `.gv-chip` в каскаде, и именно
    // поэтому оба живых чипа (тайл и сайдбар) обязаны сами объявить `normal`
    // (`GalleryTagLabelDecoding` §5). Убери эту строку — и их пины станут
    // зелёными на унаследованном `nowrap`, который режет подпись.
    expect(declaration(chip, 'white-space')).toBe('nowrap')
    expect(declaration(chip, 'transition')).toBe('background .15s, color .15s')
  })
})

describe('mediavault corners (D11) — запреты владельца', () => {
  it('contract snapshot: 9999px не встречается НИ РАЗУ в CSS галереи', () => {
    expect(ALL_DECLS.match(/9999px/g) ?? []).toHaveLength(0)
  })

  it('contract snapshot: clip-path: polygon(...) (скошенный угол) отсутствует в CSS галереи', () => {
    expect(ALL_DECLS).not.toMatch(/clip-path\s*:\s*polygon/)
  })

  it('contract snapshot: отменённая идея chamfer не возвращена — нет --chamfer / --clip-ch', () => {
    expect(ALL_DECLS).not.toContain('--chamfer')
    expect(ALL_DECLS).not.toContain('--clip-ch')
  })

  it('contract snapshot: радиусы не получили светло-темовых переопределений', () => {
    const light = cssBlock(styleCss, '[data-theme="light"]')
    expect(light).not.toContain('--radius')
  })
})
