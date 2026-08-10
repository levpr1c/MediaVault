/**
 * SPA smoke — MediaVault comics app + Content Management (Vue SPA) — Playwright
 *
 * Requires MediaVault running on localhost:5050 (or BASE_URL env var).
 * Covers the Vue SPA shells that replaced legacy pages in phase B (F6):
 *   - /mediavault/comics/          → catalog (ComicsCatalogView)
 *   - /mediavault/comics/<id>      → reader (ComicReaderView)
 *   - /content-mgmt/tags           → TagManagerView (SPA route /tags)
 * Specs assert on SPA structural elements only (no data-dependent content),
 * so they work with an empty or populated live DB.
 *
 * D8 (post-B): every SPA page must load with ZERO JS console errors.
 * The live DB has users → all page routes require a session, so we log in
 * as admin/admin before each test (same pattern as admin.spec.ts).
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

interface ConsoleIssues {
  /** console.error messages (non-network) */
  errors: string[]
  /** uncaught JS exceptions (pageerror) */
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

/**
 * D8 gate: no uncaught JS exceptions and no console.error, EXCEPT benign
 * network 404s ("Failed to load resource") — e.g. a gallery thumbnail for a
 * file that is missing from disk in the live DB. Those are data conditions,
 * not SPA bugs.
 */
function expectNoConsoleErrors(issues: ConsoleIssues): void {
  expect(issues.jsErrors, `uncaught JS errors: ${issues.jsErrors.join(' | ')}`).toEqual([])
  const real = issues.errors.filter((e) => !e.includes('Failed to load resource'))
  expect(real, `console errors: ${real.join(' | ')}`).toEqual([])
}

test.describe('SPA smoke (mediavault + content-mgmt)', () => {
  test.beforeEach(async ({ page }) => {
    const ok = await ensureServerAvailable(page)
    test.skip(!ok, 'MediaVault not running — skipping E2E')
    await login(page)
  })

  test('mediavault comics catalog renders the SPA shell', async ({ page }) => {
    const issues = watchConsoleIssues(page)
    const res = await page.goto(`${BASE}/mediavault/comics/`, { waitUntil: 'domcontentloaded' })
    expect(res).not.toBeNull()
    expect(res!.ok()).toBeTruthy()
    await expect(page.locator('.cc-h1')).toHaveText('Comics')
    expectNoConsoleErrors(issues)
  })

  test('mediavault comics reader route renders for an unknown id', async ({ page }) => {
    const issues = watchConsoleIssues(page)
    const res = await page.goto(`${BASE}/mediavault/comics/999999`, { waitUntil: 'domcontentloaded' })
    expect(res).not.toBeNull()
    expect(res!.ok()).toBeTruthy()
    await expect(page.locator('.cr-root')).toBeAttached()
    expectNoConsoleErrors(issues)
  })

  test('content-mgmt /tags renders the TagManagerView shell', async ({ page }) => {
    const issues = watchConsoleIssues(page)
    const res = await page.goto(`${BASE}/content-mgmt/tags`, { waitUntil: 'domcontentloaded' })
    expect(res).not.toBeNull()
    expect(res!.ok()).toBeTruthy()
    await expect(page.locator('.cm-tagmanager')).toBeAttached()
    expectNoConsoleErrors(issues)
  })

  test('legacy deep-link /content-mgmt/tags-manage still resolves (SPA alias)', async ({ page }) => {
    const issues = watchConsoleIssues(page)
    const res = await page.goto(`${BASE}/content-mgmt/tags-manage`, { waitUntil: 'domcontentloaded' })
    expect(res).not.toBeNull()
    expect(res!.ok()).toBeTruthy()
    await expect(page.locator('.cm-tagmanager')).toBeAttached()
    expectNoConsoleErrors(issues)
  })
})
