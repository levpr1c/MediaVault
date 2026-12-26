import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { firefox } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FALLBACK_CAT_COLORS } from '../shared/color'
import { SHARED_THEME_CSS, resolvedHex } from './sharedTheme'

/* Контраст светлой темы в слое токенов mediavault.
 * Замер — чтением отрендеренного пикселя через canvas (HANDOFF A.5):
 * happy-dom `getContext('2d')` → null, поэтому сьюит поднимает настоящий
 * Firefox (уже dev-зависимость `@playwright/test`), кладёт санитайзнутый
 * style.css в фикстуру, скриншотит свотчи и декодирует PNG обратно через
 * canvas/getImageData. `getComputedStyle` не используется нигде.
 * Пять категорий — живой состав БД `tag_categories` (artist/copyright/
 * general/character/meta); остальные ключи `shared/color.ts` вне скоупа. */

const CATEGORIES = ['artist', 'copyright', 'general', 'character', 'meta'] as const
type Category = (typeof CATEGORIES)[number]

/* Светлая палитра категорий: general 5.84/meta 8.22 на `#eef0fa`
 * (цели хендоффа 5.85/8.16, проверены собственным замером, не на веру). */
const LIGHT_CAT: Record<Category, string> = {
  artist: '#991b1b',
  copyright: '#1e40af',
  general: '#5b5b6e',
  character: '#14532d',
  meta: '#454559',
}
const LIGHT_SURFACE_VARS = ['--v2c-bg', '--v2c-surface', '--v2c-surface-container', '--v2c-surface-container-high']
const AA = 4.5

const styleCss = readFileSync(join(process.cwd(), 'src/mediavault/style.css'), 'utf8')
// Imports are inlined because happy-dom/Firefox fixture renders raw CSS text;
// the canonical shared tokens must cascade before the app's `--x: var(--th-*)` aliases.
const cssNoImports = `${SHARED_THEME_CSS}\n${styleCss.replace(/^@import[^;]+;/gm, '')}`

/** Честное сужение вместо non-null: бросает внятную ошибку, возвращает T. */
function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} not found`)
  return value
}

/** Убирает CSS-комментарии, иначе токен после прозы не находится (I30). */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Тело CSS-блока по селектору (приём MediaVaultCorners.test.ts). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return required(m, `block ${selector}`)[1] as string
}

/** Значение кастомного свойства внутри блока (null = нет override). */
function tokenIn(block: string, name: string): string | null {
  const m = block.match(new RegExp(`(?:^|;)\\s*--${name}\\s*:([^;]*)`))
  return m ? (m[1] as string).trim() : null
}

const dark = stripComments(cssBlock(styleCss, ':root'))
const light = stripComments(cssBlock(styleCss, '[data-theme="light"]'))

/** WCAG 2.x по пикселям RGB, прочитанным из canvas. */
function luminanceRGB(rgb: [number, number, number]): number {
  const lin = (c: number) => {
    const v = c / 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
}

function contrastRGB(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [luminanceRGB(a), luminanceRGB(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

interface Swatch {
  id: string
  cssVar: string
}
interface SamplePoint {
  id: string
  x: number
  y: number
}
interface SampleInput {
  png: string
  points: SamplePoint[]
}

let browser: Browser | undefined
let page: Page | undefined

beforeAll(async () => {
  browser = await firefox.launch()
  page = await required(browser, 'firefox browser').newPage({
    viewport: { width: 720, height: 480 },
    deviceScaleFactor: 1,
  })
}, 30000)

afterAll(async () => {
  await browser?.close()
  browser = undefined
  page = undefined
})

/* Рендерит свотчи на CSS-переменных, скриншотит и читает пиксели через
 * canvas — каскад `[data-theme]` разрешается браузером, не парсером теста. */
async function sampleTheme(theme: 'dark' | 'light', swatches: Swatch[]): Promise<Record<string, [number, number, number]>> {
  const activePage = required(page, 'playwright page')
  const html = `<html${theme === 'light' ? ' data-theme="light"' : ''}><head><style>${cssNoImports}.probe{display:flex;flex-wrap:wrap;gap:12px}.swatch{width:64px;height:64px}</style></head><body style="margin:0"><div class="probe">${swatches.map((s) => `<div class="swatch" data-swatch="${s.id}" style="background:${s.cssVar}"></div>`).join('')}</div></body></html>`
  await activePage.setContent(html)
  const points: SamplePoint[] = []
  for (const s of swatches) {
    const box = required(await activePage.locator(`[data-swatch="${s.id}"]`).boundingBox(), `box for ${s.id}`)
    points.push({ id: s.id, x: box.x + box.width / 2, y: box.y + box.height / 2 })
  }
  const b64 = (await activePage.screenshot()).toString('base64')
  return activePage.evaluate<Record<string, [number, number, number]>, SampleInput>((input) => {
    const run = async () => {
      const res = await fetch(`data:image/png;base64,${input.png}`)
      const bmp = await createImageBitmap(await res.blob())
      const canvas = document.createElement('canvas')
      canvas.width = bmp.width
      canvas.height = bmp.height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('2d context unavailable')
      ctx.drawImage(bmp, 0, 0)
      const found: Record<string, [number, number, number]> = {}
      for (const p of input.points) {
        const d = ctx.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data
        found[p.id] = [d[0], d[1], d[2]]
      }
      return found
    }
    return run()
  }, { png: b64, points })
}

describe('mediavault light theme: --v2c-primary has a light value that clears AA', () => {
  it('declares --v2c-primary and all five --cat-* in [data-theme="light"] with exact values', () => {
    expect(resolvedHex(styleCss, ':root', '--v2c-primary', 'dark')).toBe('#6366f1')
    expect(resolvedHex(styleCss, '[data-theme="light"]', '--v2c-primary', 'light')).toBe('#4338ca')
    for (const c of CATEGORIES) {
      expect(resolvedHex(styleCss, ':root', `--cat-${c}`, 'dark'), `dark --cat-${c}`).toBe(FALLBACK_CAT_COLORS[c])
      expect(resolvedHex(styleCss, '[data-theme="light"]', `--cat-${c}`, 'light'), `light --cat-${c}`).toBe(LIGHT_CAT[c])
    }
  })

  it('light --v2c-primary clears 4.5:1 on every light surface (canvas pixels)', async () => {
    const px = await sampleTheme('light', [
      { id: 'primary', cssVar: 'var(--v2c-primary)' },
      ...LIGHT_SURFACE_VARS.map((v, i) => ({ id: `surface-${i}`, cssVar: `var(${v})` })),
    ])
    const fg = required(px['primary'], 'primary pixel')
    for (let i = 0; i < LIGHT_SURFACE_VARS.length; i++) {
      const bg = required(px[`surface-${i}`], `surface-${i} pixel`)
      const r = contrastRGB(fg, bg)
      expect(r, `primary on ${LIGHT_SURFACE_VARS[i]} = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA)
    }
  })

  it('REGRESSION GUARD: dark --v2c surfaces are untouched', () => {
    for (const [name, value] of Object.entries({
      'v2c-bg': '#0f1119', 'v2c-surface': '#1a1c26',
      'v2c-surface-container': '#1e2030', 'v2c-surface-container-high': '#262836',
    })) {
      expect(resolvedHex(styleCss, ':root', `--${name}`, 'dark')).toBe(value)
    }
  })
})

describe('mediavault light theme: all five categories clear 4.5:1 in both themes (canvas pixels)', () => {
  it('measures category text colour against the container surface, dark and light', async () => {
    for (const theme of ['dark', 'light'] as const) {
      const px = await sampleTheme(theme, [
        ...CATEGORIES.map((c) => ({ id: c, cssVar: `var(--cat-${c})` })),
        { id: 'container', cssVar: 'var(--v2c-surface-container)' },
      ])
      const bg = required(px['container'], `${theme} container pixel`)
      for (const c of CATEGORIES) {
        const fg = required(px[c], `${theme} ${c} pixel`)
        const r = contrastRGB(fg, bg)
        expect(r, `${theme} --cat-${c} on container = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA)
      }
    }
  })
})

describe('mediavault light theme: protected tokens and colours-only block', () => {
  it('keeps the 10 --v2c-* names, order intact, primary before primary-container', () => {
    const names = (block: string) =>
      [...block.matchAll(/--v2c-[a-z-]+\s*:/g)].map((m) => (m[0] as string).replace(/\s*:$/, ''))
    expect(names(dark)).toHaveLength(10)
    expect(names(light).filter((n) => n !== '--v2c-primary')).toEqual(names(dark).filter((n) => n !== '--v2c-primary'))
    expect(light.indexOf('--v2c-primary-container:')).toBeGreaterThan(light.indexOf('--v2c-primary:'))
  })

  it('adds no light override for theme-neutral tokens and no prefers-color-scheme', () => {
    for (const name of [
      'radius', 'radius-chip', 'radius-sm', 'radius-md', 'radius-lg', 'radius-xl',
      'font', 'font-display', 'transition', 'theme-transition',
      'danger', 'success', 'warning',
      'pt-ok', 'pt-err', 'pt-run', 'pt-idle', 'pt-track',
    ]) {
      expect(tokenIn(light, name), `--${name}`).toBeNull()
    }
    expect(styleCss).not.toContain('prefers-color-scheme')
  })
})
