/**
 * /metrics dual-auth E2E — Playwright
 *
 * Requires MediaVault running on localhost:5050 (or BASE_URL env var).
 *
 * Cases (live server, admin/admin credentials):
 *   1. no auth → 403 JSON {error: forbidden} (NOT a redirect)
 *   2. admin session cookie → 200 Prometheus text exposition
 *   3. Bearer <metrics_token> (fresh context, no cookies) → 200 — the
 *      token is set via POST /api/settings for the duration of the test
 *      and restored to '' afterwards (settings.json is left untouched)
 *   4. bad Bearer token → 403
 *
 * Run:
 *   cd static/vue && npx playwright test --config tests/e2e/playwright.config.ts
 */

import { test, expect, type Page } from '@playwright/test'

const BASE = process.env.BASE_URL || 'http://localhost:5050'
const ADMIN = { username: 'admin', password: 'admin' }
const TEST_TOKEN = 'e2e-metrics-token'

/**
 * Signed double-submit CSRF (`src/app/csrf.py`): every mutating request must
 * mirror the `csrf` cookie into `X-CSRF-Token`. `page.request` shares the
 * page's cookie jar, so reading the jar is enough — but the cookie only exists
 * after the first response, which is why this is called per request and not
 * cached at module load.
 */
async function csrfHeaders(page: Page): Promise<Record<string, string>> {
  const cookies = await page.context().cookies()
  const token = cookies.find((c) => c.name === 'csrf')?.value
  if (!token) throw new Error('csrf cookie missing — did the page load at all?')
  return { 'X-CSRF-Token': token }
}

/** Login via the API — the session cookie lands in the page's context. */
async function login(page: Page): Promise<void> {
  // `/api/login` is CSRF-exempt (no session exists yet), so the very first
  // response is what plants the `csrf` cookie for everything after it.
  const res = await page.request.post(`${BASE}/api/login`, { data: ADMIN })
  expect(res.ok(), 'admin login should succeed').toBeTruthy()
}

/** POST /api/settings is a partial merge — only metrics_token is touched. */
async function setMetricsToken(page: Page, token: string): Promise<void> {
  const res = await page.request.post(`${BASE}/api/settings`, {
    data: { metrics_token: token },
    headers: await csrfHeaders(page),
  })
  expect(res.ok(), 'settings update should succeed').toBeTruthy()
}

test.describe('/metrics dual-auth', () => {
  test('no auth → 403 (not a redirect)', async ({ playwright }) => {
    const ctx = await playwright.request.newContext({ baseURL: BASE })
    try {
      const res = await ctx.get('/metrics')
      expect(res.status()).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden' })
    } finally {
      await ctx.dispose()
    }
  })

  test('admin cookie → 200 with prometheus content', async ({ page }) => {
    await login(page)
    const res = await page.request.get('/metrics')
    expect(res.status()).toBe(200)
    const body = await res.text()
    expect(body).toContain('# HELP')
    expect(body).toContain('http_requests_total')
  })

  test('bad bearer token → 403', async ({ playwright }) => {
    const ctx = await playwright.request.newContext({ baseURL: BASE })
    try {
      const res = await ctx.get('/metrics', {
        headers: { Authorization: 'Bearer wrong-token' },
      })
      expect(res.status()).toBe(403)
    } finally {
      await ctx.dispose()
    }
  })

  test('bearer metrics_token → 200 without cookies (token restored after)', async ({ page, playwright }) => {
    await login(page)
    await setMetricsToken(page, TEST_TOKEN)
    try {
      /* Fresh context — NO cookies, only the Bearer header */
      const ctx = await playwright.request.newContext({ baseURL: BASE })
      try {
        const res = await ctx.get('/metrics', {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        })
        expect(res.status()).toBe(200)
        const body = await res.text()
        expect(body).toContain('http_requests_total')
      } finally {
        await ctx.dispose()
      }
    } finally {
      /* Always restore the original (empty) token */
      await setMetricsToken(page, '')
    }
  })
})
