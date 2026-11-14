/**
 * `src/shell/index.ts` — what is left of the bundle that replaced
 * `templates/base.html`'s eleven `static/legacy/*.js` `<script>` tags.
 *
 * The template and its three extender pages are deleted (2026-11-15), so the
 * bundle is down to the two globals that still have readers in the SPA:
 * `window.MV_LOGGER` (`logger.ts`, used by `bootConfig.ts` for its own parse
 * warning) and `window.CONFIG` (`bootConfig.ts`, read by
 * `components/Lightbox.vue` for `cacheBuster` / `isAdmin` and by
 * `composables/useMediaUrl.ts` for `cacheBuster`).
 *
 * The wiring that could break silently is the ORDER, not the count: the logger
 * must exist before `bootConfig.ts` tries to warn, and `bootConfig.ts` must run
 * before anything reads `window.CONFIG`.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const BOOT_CONFIG = {
  mediaDir: '',
  mediaDirExists: false,
  mediaDirEmpty: false,
  page: '',
  subview: 'manual',
  theme: 'dark',
  cacheBuster: 7,
  isAdmin: true,
}

beforeAll(async () => {
  document.documentElement.setAttribute('data-log-level', 'warn')
  document.body.innerHTML = `<script type="application/json" id="mv-boot-config">${JSON.stringify(BOOT_CONFIG)}</script>`
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  await import('../shell')
})

describe('shell bundle wiring', () => {
  it('turns the JSON boot block into window.CONFIG', () => {
    const config = (window as unknown as Record<string, Record<string, unknown>>).CONFIG
    expect(config.cacheBuster).toBe(7)
    expect(config.theme).toBe('dark')
    expect(config.subview).toBe('manual')
    expect(config.isAdmin).toBe(true)
  })

  it('publishes the logger bootConfig.ts warns through', () => {
    const w = window as unknown as Record<string, unknown>
    expect(w.MV_LOGGER).toBeTruthy()
  })

  it('no longer publishes the page modules the deleted templates drove', () => {
    // A resurrected `data-action` dispatcher or tagfetch global would mean a
    // deleted page's wiring came back without its page.
    const w = window as unknown as Record<string, unknown>
    for (const name of [
      'CMHeader',
      'Shared',
      'TagfetchAPI',
      'Tagfetch',
      'MediaVaultAPI',
      'MediaVaultTags',
      'ManualTagfetch',
      'TagfetchAuto',
    ]) {
      expect(w[name], `${name} came back — nothing loads it any more`).toBeUndefined()
    }
  })
})
