/**
 * Admin SPA (Vue) E2E smoke — Playwright
 *
 * Requires MediaVault running on localhost:5050 (or BASE_URL env var).
 *
 * Auth: admin/admin — the live-DB admin password (verified against
 * ~/.local/share/MediaVault/MediaVaultDataBase.db; plan's admin123 is only
 * used in the pytest fixture, which builds a temp DB).
 *
 * The admin SPA renders in English on the live server: admin.html emits
 * <html lang="{{ lang or 'en' }}"> and the i18n setup reads
 * document.documentElement.lang (default 'en'). Assertions therefore use
 * English strings.
 *
 * Run:
 *   cd static/vue && npx playwright test --config tests/e2e/playwright.config.ts
 */

import { test, expect, type Page } from '@playwright/test'

const BASE = process.env.BASE_URL || 'http://localhost:5050'
const ADMIN = { username: 'admin', password: 'admin' }

/** Login via the API — the session cookie lands in the page's context. */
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

test.describe('Admin SPA smoke', () => {
  test.beforeEach(async ({ page }) => {
    const ok = await ensureServerAvailable(page)
    test.skip(!ok, 'MediaVault not running — skipping E2E')
    await login(page)
  })

  test('dashboard loads with 6 KPI cards', async ({ page }) => {
    await page.goto(`${BASE}/admin`)
    await expect(page.locator('.dash-title')).toBeVisible({ timeout: 10_000 })

    /* KPI grid: Files, Comics, Database size, Tagged, Untagged, Users */
    const kpis = page.locator('.dash-kpi')
    await expect(kpis).toHaveCount(6)
    await expect(page.locator('.dash-kpi-label').first()).toBeVisible()

    /* KPI labels render in English on the live server */
    await expect(page.locator('.dash-kpi-label', { hasText: 'Files' }).first()).toBeVisible()
    await expect(page.locator('.dash-kpi-label', { hasText: 'Comics' }).first()).toBeVisible()

    /* KPI values are populated, not empty */
    const value = await page.locator('.dash-kpi-value').first().textContent()
    expect(value?.trim().length).toBeGreaterThan(0)

    /* Regression guard (T14-fix): the admin SPA must define design tokens on
       :root (static/vue/src/admin/style.css). Without them the scoped
       var(--x, fallback) self-references cycle → guaranteed-invalid → cards
       render with transparent backgrounds and zero borders. */
    const kpiBg = await page.locator('.dash-kpi').first().evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(kpiBg).not.toBe('rgba(0, 0, 0, 0)')
    const kpiBorderWidth = await page.locator('.dash-kpi').first().evaluate((el) => getComputedStyle(el).borderTopWidth)
    expect(parseFloat(kpiBorderWidth)).toBeGreaterThan(0)
  })

  test('users tab: table renders and add-user modal opens', async ({ page }) => {
    await page.goto(`${BASE}/admin/users`)
    await expect(page.locator('.uv-table')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('.uv-user-row').first()).toBeVisible()
    await expect(page.locator('.uv-username').first()).not.toHaveText('')

    /* Add User button opens the modal */
    const addBtn = page.locator('.uv-add-btn')
    await expect(addBtn).toBeVisible()
    await addBtn.click()
    await expect(page.locator('.uv-modal')).toBeVisible()
    await expect(page.locator('#uv-add-username')).toBeVisible()

    /* Cancel closes the modal */
    await page.locator('.uv-modal-cancel').click()
    await expect(page.locator('.uv-modal')).not.toBeVisible()
  })

  test('database tab renders all 13 tools', async ({ page }) => {
    await page.goto(`${BASE}/admin/database`)
    await expect(page.locator('.db-title')).toBeVisible({ timeout: 10_000 })

    const tools = page.locator('.db-tool')
    await expect(tools).toHaveCount(13)

    /* A known tool label renders (English locale) */
    await expect(page.locator('.db-tool', { hasText: 'Rehash' }).first()).toBeVisible()
  })

  test('ping test page loads with sources', async ({ page }) => {
    await page.goto(`${BASE}/admin/ping`)
    await expect(page.locator('.pt-title')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('.pt-summary')).toBeVisible()

    /* Sources grid populates from /api/admin-vue/sources */
    await expect(page.locator('.pt-checkbox-label').first()).toBeVisible({ timeout: 10_000 })
  })
})
