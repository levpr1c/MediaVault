/**
 * Home freeze baseline — pixel + byte guards for `/` (Vision 2F home page).
 *
 * The portal bundle serves three templates (home/login/setup) from ONE
 * style.css. Waves 2-3 restyle login/setup halves; this suite freezes the
 * home half so any accidental bleed is caught immediately.
 *
 * Two layers:
 *  1. Pixel snapshots of `/` for desktop/mobile × dark/light (maxDiffPixels: 0).
 *     Determinism levers (no server-state mutation):
 *       - theme forced via addInitScript setting <html data-theme> BEFORE
 *         navigation (the attribute is what drives theming);
 *       - cookie mv-effects-level=1 → data-no-effects → blob animation off;
 *       - reducedMotion: 'reduce' kills remaining CSS motion;
 *       - entrance springs settle before capture (fonts.ready + delay).
 *  2. Byte-guard: the /*! HOME-FREEZE-START … END *​/ region of the committed
 *     fixture portal.baseline.css must stay byte-identical to the current
 *     build output dist/portal/assets/portal.css. Meaningful the moment
 *     anyone rebuilds portal after touching style.css.
 *
 * Run (server on :5050 required):
 *   cd static/vue && npx playwright test --config tests/e2e/playwright.config.ts home-freeze
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5050'
const ADMIN = { username: 'admin', password: 'admin' }

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BASELINE_CSS = path.join(HERE, '__fixtures__', 'home-freeze', 'portal.baseline.css')
const DIST_CSS = path.join(HERE, '..', '..', '..', 'dist', 'portal', 'assets', 'portal.css')

const START_MARKER = '/*! HOME-FREEZE-START */'
const END_MARKER = '/*! HOME-FREEZE-END */'

/** Login via the API — session cookie lands in the page's context. */
async function login(page: Page): Promise<void> {
  const res = await page.request.post(`${BASE}/api/login`, { data: ADMIN })
  expect(res.ok(), 'admin login should succeed').toBeTruthy()
}

/** Skip the whole suite when the server is unreachable. */
async function ensureServerAvailable(page: Page): Promise<boolean> {
  try {
    const res = await page.goto(`${BASE}/login`, { timeout: 8_000, waitUntil: 'domcontentloaded' })
    return res !== null && res.ok()
  } catch {
    return false
  }
}

interface ConsoleIssues {
  errors: string[]
  jsErrors: string[]
}

/** Collect console error + pageerror events. Attach BEFORE navigating. */
function watchConsoleIssues(page: Page): ConsoleIssues {
  const issues: ConsoleIssues = { errors: [], jsErrors: [] }
  page.on('console', (msg) => {
    if (msg.type() === 'error') issues.errors.push(msg.text())
  })
  page.on('pageerror', (err) => issues.jsErrors.push(err.message))
  return issues
}

function expectNoConsoleErrors(issues: ConsoleIssues): void {
  expect(issues.jsErrors, `uncaught JS errors: ${issues.jsErrors.join(' | ')}`).toEqual([])
  const real = issues.errors.filter((e) => !e.includes('Failed to load resource'))
  expect(real, `console errors: ${real.join(' | ')}`).toEqual([])
}

interface Combo {
  name: string
  width: number
  height: number
  theme: 'dark' | 'light'
}

const COMBOS: Combo[] = [
  { name: 'desktop-dark', width: 1280, height: 800, theme: 'dark' },
  { name: 'desktop-light', width: 1280, height: 800, theme: 'light' },
  { name: 'mobile-dark', width: 375, height: 667, theme: 'dark' },
  { name: 'mobile-light', width: 375, height: 667, theme: 'light' },
]

test.describe('home freeze baseline', () => {
  test.use({ reducedMotion: 'reduce' })

  for (const combo of COMBOS) {
    test(`pixel freeze: / ${combo.name}`, async ({ page }) => {
      const ok = await ensureServerAvailable(page)
      test.skip(!ok, 'MediaVault not running — skipping E2E')
      await login(page)

      const issues = watchConsoleIssues(page)

      await page.context().addCookies([
        { name: 'mv-effects-level', value: '1', url: BASE },
      ])
      await page.addInitScript((theme) => {
        const apply = () => document.documentElement.setAttribute('data-theme', theme)
        if (document.documentElement) apply()
        else document.addEventListener('DOMContentLoaded', apply, { once: true })
      }, combo.theme)
      await page.setViewportSize({ width: combo.width, height: combo.height })

      await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' })
      await expect(page.locator('.v2c-grid')).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(1_200)

      await expect(page).toHaveScreenshot(`home-freeze/${combo.name}.png`, {
        maxDiffPixels: 0,
        fullPage: false,
      })

      expectNoConsoleErrors(issues)
    })
  }

  test('byte-guard no-server-needed: HOME-FREEZE region identical to committed baseline', () => {
    if (!existsSync(DIST_CSS)) {
      test.skip(
        true,
        `dist build missing (${DIST_CSS}) — run "npx vite build --config vite.portal.config.ts" first`,
      )
      return
    }
    const baseline = readFileSync(BASELINE_CSS)
    const current = readFileSync(DIST_CSS)

    const sliceOf = (buf: Buffer): Buffer => {
      const start = buf.indexOf(START_MARKER)
      const end = buf.indexOf(END_MARKER)
      expect(start, `marker ${START_MARKER} missing`).toBeGreaterThanOrEqual(0)
      expect(end, `marker ${END_MARKER} missing`).toBeGreaterThan(start)
      return buf.subarray(start, end + END_MARKER.length)
    }

    const baseSlice = sliceOf(baseline)
    const curSlice = sliceOf(current)

    expect(
      curSlice.equals(baseSlice),
      [
        'HOME-FREEZE region drifted from baseline.',
        `baseline bytes: ${baseSlice.length}, current bytes: ${curSlice.length}`,
        'If the home redesign is intentional, regenerate __fixtures__/home-freeze/portal.baseline.css.',
      ].join('\n'),
    ).toBe(true)
  })
})