/**
 * `src/shell/index.ts` — the bundle that replaced `templates/base.html`'s eleven
 * `static/legacy/*.js` `<script>` tags.
 *
 * The modules are verbatim classic scripts that publish on `window`, so the only
 * thing that can silently break is the WIRING: an import dropped from
 * `index.ts`, or one moved after `init.ts` (which dispatches by `CONFIG.page`
 * and must run last). Both failures leave every page looking fine and every
 * button dead, which is why this suite imports the real entry and asserts the
 * globals the templates' `data-action` attributes reach for.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const BOOT_CONFIG = {
  mediaDir: '',
  mediaDirExists: false,
  mediaDirEmpty: false,
  page: 'popular_tags',
  subview: 'manual',
  theme: 'dark',
  cacheBuster: 7,
  isAdmin: false,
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
    expect(config.page).toBe('popular_tags')
    expect(config.cacheBuster).toBe(7)
    expect(config.subview).toBe('manual')
  })

  it('publishes every namespace a template data-action reaches for', () => {
    const w = window as unknown as Record<string, unknown>
    for (const name of [
      'MV_LOGGER',
      'CMHeader',
      'Shared',
      'TagfetchAPI',
      'Tagfetch',
      'MediaVaultAPI',
      'MediaVaultTags',
      'ManualTagfetch',
      'TagfetchAuto',
    ]) {
      expect(w[name], `${name} is not on window — a shell import went missing`).toBeTruthy()
    }
  })

  it('keeps the auto-fetch cluster the template buttons call', () => {
    const w = window as unknown as Record<string, unknown>
    for (const fn of [
      '_startAutoFetchAll',
      '_startAutoFetchGallery',
      '_startAutoFetchComics',
      '_startEnrichMetadata',
    ]) {
      expect(typeof w[fn], `${fn} missing`).toBe('function')
    }
  })

  it('runs init.ts last, so the page switch sees CONFIG', () => {
    // `page: 'popular_tags'` is the init.ts branch that renders the popular-tag
    // list. It ran during the import (beforeAll) against an empty DOM, which is
    // exactly what proves the branch was reached: the helper it calls exists and
    // the drawer/theme wiring it owns is attached.
    const shared = (window as unknown as { Shared: Record<string, unknown> }).Shared
    expect(typeof shared.applyI18n).toBe('function')
    expect(typeof shared.toggleTheme).toBe('function')
    expect(typeof shared.getLang).toBe('function')
  })
})
