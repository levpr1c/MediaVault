/**
 * Lightbox E2E tests — Playwright
 *
 * Requires the Flask app running on localhost:5050 (or BASE_URL env var).
 * Tests open the lightbox via `window.Lb.open()` with synthetic data so
 * they do NOT depend on having real gallery files.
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

/* ── Helpers ────────────────────────────────────────────────── */

/** Synthetic gallery data used to open the lightbox via the global API. */
const SYNTH_DATA = [
  { path: '/test/img1.jpg', name: 'test1.jpg', tags: 'tag_a tag_b', width: 800, height: 600 },
  { path: '/test/img2.jpg', name: 'test2.jpg', tags: 'tag_c', width: 1024, height: 768 },
  { path: '/test/img3.jpg', name: 'test3.jpg', tags: 'tag_d tag_e', width: 1920, height: 1080 },
]

/** Wait for the page to be reachable, skip the suite otherwise. */
async function ensureServerAvailable(page: Page): Promise<boolean> {
  try {
    const res = await page.goto(BASE, { timeout: 8_000, waitUntil: 'domcontentloaded' })
    return res !== null && res.ok()
  } catch {
    return false
  }
}

/** Open the lightbox via the global window.Lb API with SYNTH_DATA. */
async function openLightboxViaApi(page: Page, index = 0): Promise<void> {
  await page.evaluate(({ data, idx }) => {
    window.Lb.open(idx, data, { arrowNav: true, tagPanel: true })
  }, { data: SYNTH_DATA, idx: index })
}

/* ── Tests ──────────────────────────────────────────────────── */

test.describe('Lightbox E2E', () => {
  test.beforeEach(async ({ page }) => {
    const ok = await ensureServerAvailable(page)
    test.skip(!ok, 'Flask app not running — skipping E2E')
    await login(page)
  })

  /* ── 1. Page load ─────────────────────────────────────── */

  test('gallery page loads', async ({ page }) => {
    const res = await page.goto(`${BASE}/mediavault/gallery-legacy`)
    expect(res).not.toBeNull()
    expect(res!.ok()).toBeTruthy()

    /* The gallery container should exist */
    const gallery = page.locator('#gallery')
    await expect(gallery).toBeAttached()
  })

  /* ── 2. Lightbox opens via global API ─────────────────── */

  test('lightbox opens on window.Lb.open()', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const lb = page.locator('.shared-lightbox')
    await expect(lb).toBeVisible({ timeout: 5_000 })
    await expect(lb).toHaveAttribute('role', 'dialog')
  })

  /* ── 3. Lightbox closes on Escape ─────────────────────── */

  test('lightbox closes on Escape', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const lb = page.locator('.shared-lightbox')
    await expect(lb).toBeVisible({ timeout: 5_000 })

    await page.keyboard.press('Escape')
    await expect(lb).not.toBeVisible({ timeout: 5_000 })
  })

  /* ── 4. Close button (X) works ────────────────────────── */

  test('lightbox closes on close button click', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const lb = page.locator('.shared-lightbox')
    await expect(lb).toBeVisible({ timeout: 5_000 })

    await page.click('.lightbox-close')
    await expect(lb).not.toBeVisible({ timeout: 5_000 })
  })

  /* ── 5. Position indicator ────────────────────────────── */

  test('position indicator shows current index', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    /* Position text should contain "1 / 3" (1-indexed) */
    const pos = page.locator('.lb-pos')
    await expect(pos).toBeVisible({ timeout: 5_000 })
    await expect(pos).toContainText('1 / 3')
  })

  /* ── 6. Keyboard navigation — arrows ──────────────────── */

  test('arrow keys navigate between items', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const pos = page.locator('.lb-pos')
    await expect(pos).toContainText('1 / 3', { timeout: 5_000 })

    /* → next */
    await page.keyboard.press('ArrowRight')
    await expect(pos).toContainText('2 / 3', { timeout: 3_000 })

    /* → next again */
    await page.keyboard.press('ArrowRight')
    await expect(pos).toContainText('3 / 3', { timeout: 3_000 })

    /* ← prev */
    await page.keyboard.press('ArrowLeft')
    await expect(pos).toContainText('2 / 3', { timeout: 3_000 })
  })

  /* ── 7. Home / End keys ───────────────────────────────── */

  test('Home and End keys jump to first/last item', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 1) /* start at index 1 */

    const pos = page.locator('.lb-pos')
    await expect(pos).toContainText('2 / 3', { timeout: 5_000 })

    await page.keyboard.press('End')
    await expect(pos).toContainText('3 / 3', { timeout: 3_000 })

    await page.keyboard.press('Home')
    await expect(pos).toContainText('1 / 3', { timeout: 3_000 })
  })

  /* ── 8. Arrow-button navigation ───────────────────────── */

  test('arrow buttons navigate between items', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const pos = page.locator('.lb-pos')
    await expect(pos).toContainText('1 / 3', { timeout: 5_000 })

    /* Click right arrow button */
    await page.click('.lb-arrow.right')
    await expect(pos).toContainText('2 / 3', { timeout: 3_000 })

    /* Click left arrow button */
    await page.click('.lb-arrow.left')
    await expect(pos).toContainText('1 / 3', { timeout: 3_000 })
  })

  /* ── 9. Keyboard shortcuts overlay ────────────────────── */

  test('shortcuts overlay opens on ? and closes on Escape', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const lb = page.locator('.shared-lightbox')
    await expect(lb).toBeVisible({ timeout: 5_000 })

    /* Press ? to open shortcuts overlay */
    await page.keyboard.press('?')
    const overlay = page.locator('.lb-shortcuts-overlay')
    await expect(overlay).toBeVisible({ timeout: 3_000 })

    /* Press Escape to close it */
    await page.keyboard.press('Escape')
    await expect(overlay).not.toBeVisible({ timeout: 3_000 })

    /* Lightbox itself should still be open */
    await expect(lb).toBeVisible()
  })

  /* ── 10. Shortcuts overlay closes on click-outside ────── */

  test('shortcuts overlay closes on backdrop click', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    await expect(page.locator('.shared-lightbox')).toBeVisible({ timeout: 5_000 })

    await page.keyboard.press('?')
    const overlay = page.locator('.lb-shortcuts-overlay')
    await expect(overlay).toBeVisible({ timeout: 3_000 })

    /* Click on overlay background (self handler) */
    await overlay.click({ position: { x: 10, y: 10 } })
    await expect(overlay).not.toBeVisible({ timeout: 3_000 })
  })

  /* ── 11. Toolbar visible when lightbox open ───────────── */

  test('toolbar is visible when lightbox is open', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const toolbar = page.locator('.lightbox-toolbar')
    await expect(toolbar).toBeVisible({ timeout: 5_000 })
  })

  /* ── 12. Media container visible ──────────────────────── */

  test('media container is visible when lightbox is open', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const media = page.locator('.lightbox-media')
    await expect(media).toBeVisible({ timeout: 5_000 })
  })

  /* ── 13. Overlay background visible ───────────────────── */

  test('overlay background is visible when lightbox is open', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const bg = page.locator('.sl-overlay-bg')
    await expect(bg).toBeVisible({ timeout: 5_000 })
  })

  /* ── 14. Escape closes shortcuts overlay when open ────── */

  test('Escape closes shortcuts overlay before closing lightbox', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const lb = page.locator('.shared-lightbox')
    await expect(lb).toBeVisible({ timeout: 5_000 })

    /* Open shortcuts */
    await page.keyboard.press('?')
    await expect(page.locator('.lb-shortcuts-overlay')).toBeVisible({ timeout: 3_000 })

    /* First Escape closes shortcuts overlay */
    await page.keyboard.press('Escape')
    await expect(page.locator('.lb-shortcuts-overlay')).not.toBeVisible({ timeout: 3_000 })

    /* Lightbox is still open */
    await expect(lb).toBeVisible()

    /* Second Escape closes lightbox */
    await page.keyboard.press('Escape')
    await expect(lb).not.toBeVisible({ timeout: 5_000 })
  })

  /* ── 15. Slideshow toggle (S key) ────────────────────── */

  test('S key starts slideshow (no error)', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const lb = page.locator('.shared-lightbox')
    await expect(lb).toBeVisible({ timeout: 5_000 })

    /* Press S — should not throw; position should advance after interval */
    const pos = page.locator('.lb-pos')
    await expect(pos).toContainText('1 / 3', { timeout: 5_000 })

    await page.keyboard.press('s')

    /* Wait up to 6s for auto-advance (default interval ~4s) */
    await expect(pos).toContainText('2 / 3', { timeout: 6_000 })

    /* Stop slideshow with S again, then Escape */
    await page.keyboard.press('s')
    await page.keyboard.press('Escape')
    await expect(lb).not.toBeVisible({ timeout: 5_000 })
  })

  /* ── 16. Fullscreen toggle (F key) ────────────────────── */

  test('F key toggles fullscreen class', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const content = page.locator('.lightbox-content')
    await expect(content).toBeVisible({ timeout: 5_000 })

    /* F should add .fullscreen class */
    await page.keyboard.press('f')
    await expect(content).toHaveClass(/fullscreen/, { timeout: 3_000 })

    /* F again should remove it */
    await page.keyboard.press('f')
    await expect(content).not.toHaveClass(/fullscreen/, { timeout: 3_000 })
  })

  /* ── 17. Tag panel visible with tagPanel option ───────── */

  test('tag panel is visible when opened with tagPanel: true', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 0)

    const panel = page.locator('.lightbox-panel')
    await expect(panel).toBeVisible({ timeout: 5_000 })
  })

  /* ── 18. Multiple opens and closes ────────────────────── */

  test('lightbox can be opened and closed multiple times', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    const lb = page.locator('.shared-lightbox')

    /* Open → Close → Open → Close */
    for (let i = 0; i < 3; i++) {
      await openLightboxViaApi(page, 0)
      await expect(lb).toBeVisible({ timeout: 5_000 })
      await page.keyboard.press('Escape')
      await expect(lb).not.toBeVisible({ timeout: 5_000 })
    }
  })

  /* ── 19. Opening at specific index ────────────────────── */

  test('lightbox opens at specified index', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    await openLightboxViaApi(page, 2) /* open at last item */

    const pos = page.locator('.lb-pos')
    await expect(pos).toContainText('3 / 3', { timeout: 5_000 })
  })

  /* ── 20. Mobile/desktop breakpoint (768px) ─────────────── */

  test('lightbox works below and above the 768px breakpoint', async ({ page }) => {
    await page.goto(`${BASE}/mediavault/gallery-legacy`)
    const lb = page.locator('.shared-lightbox')
    const pos = page.locator('.lb-pos')

    /* Mobile viewport (< 768): single-file mode must keep working */
    await page.setViewportSize({ width: 480, height: 800 })
    await openLightboxViaApi(page, 0)
    await expect(lb).toBeVisible({ timeout: 5_000 })
    await expect(pos).toContainText('1 / 3', { timeout: 5_000 })
    await page.keyboard.press('ArrowRight')
    await expect(pos).toContainText('2 / 3', { timeout: 3_000 })
    await page.keyboard.press('Escape')
    await expect(lb).not.toBeVisible({ timeout: 5_000 })

    /* Desktop viewport (> 768): gallery mode still works */
    await page.setViewportSize({ width: 1440, height: 900 })
    await openLightboxViaApi(page, 0)
    await expect(lb).toBeVisible({ timeout: 5_000 })
    await expect(pos).toContainText('1 / 3', { timeout: 5_000 })
    await page.keyboard.press('ArrowRight')
    await expect(pos).toContainText('2 / 3', { timeout: 3_000 })
    await page.keyboard.press('Escape')
    await expect(lb).not.toBeVisible({ timeout: 5_000 })
  })
})
