import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  cssBlock, kindOf, readCss, refSites, required, sourcesUnder, stripComments, tokenIn, type Kind,
} from './tokenSources'

/* ═══════════════════════════════════════════════════════════════
 * Стражи защищённого слоя токенов mediavault (`src/mediavault/style.css`).
 *
 * Держит СУЩЕСТВОВАНИЕ и ИМЯ, не значения:
 *   1. десять `--v2c-*`, а также `--glass-*`/`--input-*`, объявлены в `:root`
 *      и сохранили light-override;
 *   2. `--font-display`/`--font` живы в `:root`, без light-override;
 *      `--font-display` = Unbounded первым, Medeo Sans фолбэком;
 *   3. light-блок остаётся ТОЛЬКО ЦВЕТОВЫМ;
 *   4. ИНВАРИАНТ САМО-ССЫЛКИ — техническая причина «Do not remove»
 *      (style.css:32-36). Вьюхи/общие компоненты читают `var(--x, <fallback>)`;
 *      без объявления в `:root` такая ссылка ЦИКЛИЧЕСКА → guaranteed-invalid →
 *      браузер отбрасывает объявление целиком (прозрачный фон, граница 0px);
 *   5. СУЩЕСТВОВАНИЕ пяти `--cat-*` в обоих блоках; их потребитель и записанный
 *      долг «потребителя нет» живут в `MediaVaultCatTokens.test.ts` (B20-расщепление);
 *   6. пара `--tile-shadow*` (задача 29) — с ПРИЧИНОЙ выше.
 *
 * Сознательно НЕ проверяет: контраст и точные hex (`MediaVaultLightContrast`);
 * @fontsource-импорты, веса и `.brand-wordmark` (`MediaVaultFonts.test.ts`).
 *
 * Читатели — свои, из `tokenSources.ts` (там и причина, почему `?raw` не годится).
 * ═══════════════════════════════════════════════════════════════ */

const MV_DIR = join(process.cwd(), 'src/mediavault')
const SRC_DIR = join(process.cwd(), 'src')
const styleCss = readCss(join(MV_DIR, 'style.css'))

/* Порядок блоков важен для каскада (специфичность 0,1,0 у обоих → решает
 * source order), но его проверяет MediaVaultLightContrast, не этот сьюит. */
const dark = stripComments(cssBlock(styleCss, ':root'))
const light = stripComments(cssBlock(styleCss, '[data-theme="light"]'))

const V2C = [
  'v2c-primary', 'v2c-primary-container', 'v2c-bg', 'v2c-surface',
  'v2c-surface-container', 'v2c-surface-container-high', 'v2c-on-surface',
  'v2c-on-surface-variant', 'v2c-on-primary-container', 'v2c-shadow',
]
const GLASS = ['glass-bg', 'glass-border']
const INPUT = ['input-bg', 'input-border']
const CATEGORIES = ['cat-artist', 'cat-copyright', 'cat-general', 'cat-character', 'cat-meta']

/* ══ ТЕНИ ПЛИТКИ (задача 29) ══
   `--tile-shadow` / `--tile-shadow-hover` присоединены к PROTECTED с причиной:
   это ЕДИНСТВЕННЫЙ акцентный валютер в слое токенов. `--accent` запинен сырой
   строкой и менятьсь не может, поэтому токен тени ССЫЛАЕТСЯ на него, а не копирует
   hex — иначе копия разошлась бы с ним при первой же правке акцента. Читаются
   формой `var(--x, <fallback>)` (`tile-shadow.css`), то есть подпадают под
   инвариант само-ссылки и обязаны остаться объявлены в `:root`. */
const TILE_SHADOW = ['tile-shadow', 'tile-shadow-hover']

const PROTECTED = [...V2C, ...GLASS, ...INPUT, ...TILE_SHADOW, 'font-display', 'font']

/* Existence of the five `--cat-*` is asserted HERE and BELOW; their consumer half
   (and the recorded consumer site) belongs to `MediaVaultCatTokens.test.ts`. */

/* ══ ИНВАРИАНТ САМО-ССЫЛКИ ══
   Замер production-кода (161 файл `.vue/.css/.ts` под `src/`, `__tests__`
   исключены; из `.css` комментарии вырезаны, иначе проза в style.css
   засчитывалась бы за потребителя). Классификация:
     'fallback' — есть `var(--x, <фолбэк>)`: самозащита от цикла;
     'bare'     — есть только `var(--x)`: якорь в `:root` всё равно нужен,
                  иначе значение унаследуется от `initial`;
     'none'     — потребителей нет вовсе.
   Это СНИМОК, а не проза: переименование в любом потребителе меняет
   классификацию и валит сьюит. */
const PORTAL_ONLY =
  'читает только src/portal/ (у него свой :root) как var(--x) без фолбэка; mediavault-слой — forward-declaration под задачи 23/24'
/** ВЫВОДИТСЯ, а не выписывается: добавление токена в V2C/GLASS/INPUT не должно
 *  оставлять здесь забытую запись. Два исключения, и оба — ЗАМЕРЕНЫ, не выбраны:
 *  `v2c-surface` — единственный, у кого фолбэк был с рождения (`portal/style.css`);
 *  `v2c-primary` — фолбэк появился на порте 2026-10-11: 21 чтение в `views/gallery/ui/`
 *  перешло на `var(--v2c-primary, #6366f1)`, потому что галерея унаследовала
 *  индигентовую шкалу, а не mediavault-голубой `--accent`.
 *  2026-11-09: `v2c-primary-container` / `v2c-bg` / `v2c-surface-container` /
 *  `v2c-on-surface` joined them — `shared/viewer/ComicViewer.vue` (mounted by
 *  FOUR builds, `--v2c-*` declared in only two) now reads all four with the
 *  mediavault dark literal, so admin/content-mgmt stop rendering the reader on a
 *  transparent background. Four fewer "bare" anchors is the measured result. */
const FALLBACK_READ = new Set([
  'v2c-primary', 'v2c-primary-container', 'v2c-bg', 'v2c-surface',
  'v2c-surface-container', 'v2c-on-surface',
  /* 2026-11-25 — the comics surfaces. `shared/viewer/ComicViewer.vue` is mounted by
     FOUR builds and only two of them declare this scale, so its controls, plates and
     loading chip now read these four with the mediavault literal as the fallback:
     `v2c-shadow`, `v2c-surface-container-high`, `v2c-on-surface-variant`,
     `v2c-on-primary-container`. Four fewer "bare" anchors is the measured result,
     exactly as the 2026-11-09 ComicViewer pass recorded for the first six. */
  'v2c-surface-container-high', 'v2c-on-surface-variant', 'v2c-on-primary-container', 'v2c-shadow',
])
const NO_FALLBACK = [...V2C.filter((name) => !FALLBACK_READ.has(name)), ...GLASS, ...INPUT]
const UNFALLBACKED: Record<string, string> =
  Object.fromEntries(NO_FALLBACK.map((name) => [name, PORTAL_ONLY]))
/* 'font-display' — задача 18 (GalleryEmptyState.vue): фолбэк обязателен, инвариант само-ссылки.
   Порядок — это порядок PROTECTED, потому что ниже он сравнивается с фильтром
   по тому же списку. */
const FALLBACK_OF = [
  'v2c-primary', 'v2c-primary-container', 'v2c-bg', 'v2c-surface',
  'v2c-surface-container', 'v2c-surface-container-high', 'v2c-on-surface',
  'v2c-on-surface-variant', 'v2c-on-primary-container', 'v2c-shadow',
  ...TILE_SHADOW, 'font-display', 'font',
]

const SOURCE = sourcesUnder(SRC_DIR)

/** Замер на 2026-10-08, пересчитан 2026-10-11 на порте галереи, пересчитан
 *  2026-11-09 после `ComicViewer`-фолбэков, пересчитан 2026-11-25 после того, как
 *  читалки комиксов и их управление перешли на форму `var(--x, <литерал>)`.
 *  Расхождение с ним — падение, а не молчаливая правка. */
const MEASURED: Record<string, Kind> = {
  'v2c-primary': 'fallback', 'v2c-primary-container': 'fallback', 'v2c-bg': 'fallback',
  'v2c-surface': 'fallback', 'v2c-surface-container': 'fallback',
  'v2c-surface-container-high': 'fallback', 'v2c-on-surface': 'fallback',
  'v2c-on-surface-variant': 'fallback', 'v2c-on-primary-container': 'fallback',
  'v2c-shadow': 'fallback', 'glass-bg': 'bare', 'glass-border': 'bare',
  'input-bg': 'bare', 'input-border': 'bare', 'font-display': 'fallback', font: 'fallback',
  'tile-shadow': 'fallback', 'tile-shadow-hover': 'fallback',
}

/* ═══════════════════════════════════════════════════════════════ */

describe('mediavault protected tokens: existence in :root', () => {
  it('reads a non-empty style.css off disk (guards the node:fs read, not ?raw)', () => {
    expect(styleCss.length).toBeGreaterThan(0)
    expect(dark.length).toBeGreaterThan(0)
    expect(light.length).toBeGreaterThan(0)
  })

  it('declares all ten --v2c-* M3 scale tokens in :root', () => {
    expect(V2C).toHaveLength(10)
    for (const name of V2C) expect(tokenIn(dark, name), `:root --${name}`).not.toBeNull()
  })

  it('declares each protected token in :root exactly once (a second copy is a silent fork)', () => {
    for (const name of PROTECTED) {
      const hits = dark.match(new RegExp(`--${name}\\s*:`, 'g')) ?? []
      expect(hits.length, `--${name} declared ${hits.length}x in :root`).toBe(1)
    }
  })

  it('keeps a light-theme override for every --v2c-* token', () => {
    for (const name of V2C) expect(tokenIn(light, name), `light --${name}`).not.toBeNull()
  })

  it('keeps --glass-*/--input-* in BOTH :root and light', () => {
    for (const name of [...GLASS, ...INPUT]) {
      expect(tokenIn(dark, name), `:root --${name}`).not.toBeNull()
      expect(tokenIn(light, name), `light --${name}`).not.toBeNull()
    }
  })

  it('keeps all five --cat-* in both blocks (existence; the consumer is registered below)', () => {
    for (const name of CATEGORIES) {
      expect(tokenIn(dark, name), `:root --${name}`).not.toBeNull()
      expect(tokenIn(light, name), `light --${name}`).not.toBeNull()
    }
  })
})

describe('mediavault protected tokens: font tokens', () => {
  it('declares --font-display with Unbounded FIRST and Medeo Sans later as fallback', () => {
    const stack = required(tokenIn(dark, 'font-display'), '--font-display')
      .split(',').map((p) => p.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
    expect(stack[0], 'Unbounded must be the display face').toBe('Unbounded')
    expect(stack.indexOf('Medeo Sans')).toBeGreaterThan(stack.indexOf('Unbounded'))
  })

  it('REGRESSION GUARD: --font keeps Medeo Sans and never leaks Unbounded', () => {
    const body = required(tokenIn(dark, 'font'), '--font')
    expect(body).toContain('Medeo Sans')
    expect(body).not.toMatch(/unbounded/i)
  })

  it('adds no light override for --font-display or --font (fonts stay theme-neutral)', () => {
    expect(tokenIn(light, 'font-display')).toBeNull()
    expect(tokenIn(light, 'font')).toBeNull()
  })
})

describe('mediavault light block stays a COLOURS-ONLY override', () => {
  it('declares no non-colour token family in [data-theme="light"]', () => {
    const themeNeutral = [
      'radius', 'radius-chip', 'radius-sm', 'radius-md', 'radius-lg', 'radius-xl',
      'transition', 'theme-transition', 'danger', 'success', 'warning', 'font', 'font-display',
    ]
    for (const name of themeNeutral) expect(tokenIn(light, name), `light must not override --${name}`).toBeNull()
  })
})

describe('mediavault protected tokens: self-reference invariant', () => {
  it('scans production source broadly enough for the invariant to mean anything', () => {
    const paths = SOURCE.map(([path]) => path)
    expect(SOURCE.length).toBeGreaterThan(100)
    expect(paths.some((p) => p.endsWith(join('shared', 'BrandWordmark.vue')))).toBe(true)
    expect(paths.some((p) => p.includes('__tests__'))).toBe(false)
  })

  it('MEASURED classification matches the recorded snapshot exactly', () => {
    const measured: Record<string, Kind> = {}
    for (const name of PROTECTED) measured[name] = kindOf(SOURCE, name)
    expect(measured).toEqual(MEASURED)
  })

  it('every protected token WITHOUT a var(--x, <fallback>) site carries a recorded reason', () => {
    for (const name of PROTECTED.filter((n) => refSites(SOURCE, n, true).length === 0)) {
      const reason = UNFALLBACKED[name]
      expect(reason, `--${name} has no fallback site and no recorded reason`).toBeTruthy()
      expect(reason!.length).toBeGreaterThan(20)
    }
  })

  it('the recorded reason list is exact — no stale entries left behind', () => {
    const measured = new Set(PROTECTED.filter((n) => refSites(SOURCE, n, true).length === 0))
    expect(new Set(Object.keys(UNFALLBACKED))).toEqual(measured)
  })

  it('every token that DOES self-reference does so at the recorded sites', () => {
    const suffix = (name: string) => refSites(SOURCE, name, true).map((p) => p.split('src').pop())
    expect(FALLBACK_OF).toEqual(PROTECTED.filter((n) => refSites(SOURCE, n, true).length > 0))
    expect(suffix('font').join(' ')).toContain(join('shared', 'notify', 'NotifyHost.vue'))
    expect(suffix('v2c-surface').join(' ')).toContain(join('portal', 'style.css'))
    expect(suffix('font-display').join(' ')).toContain(join('mediavault', 'views', 'gallery', 'ui', 'GalleryEmptyState.css'))
  })

  /* Двусторонняя достижимость (приём MediaVaultCorners): с обеих сторон, не по
   * одной — односторонняя проверка была бы зелёной и на мёртвом `:root`. */
  const ANCHORS = [
    ['font-display', join('shared', 'BrandWordmark.vue'), /font-family:\s*var\(--font-display\s*\)/],
    ['font-display', join('mediavault', 'views', 'gallery', 'ui', 'GalleryEmptyState.css'), /font-family:\s*var\(--font-display\s*,/],
    ['font', join('shared', 'notify', 'NotifyHost.vue'), /font-family:\s*var\(--font\s*,/],
  ] as const
  it('anchored font tokens are read by the shared components that render in this SPA', () => {
    for (const [name, relPath, reader] of ANCHORS) {
      expect(tokenIn(dark, name), `--${name} must stay anchored in :root`).not.toBeNull()
      expect(readFileSync(join(SRC_DIR, relPath), 'utf8'), `${relPath} must still read --${name}`)
        .toMatch(reader)
    }
  })
})

/* The `--cat-*` half of this file — five category tokens plus their one recorded
 * production consumer — was split out to `MediaVaultCatTokens.test.ts` on B20 (this
 * file sat on the 250-line ceiling). The split moved the `describe` but left the
 * ORIGINAL block here, so both files asserted the same consumer site and both went
 * red together. It is removed rather than kept in sync: one owner per rule. */
