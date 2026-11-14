/**
 * THE LIGHTBOX ADMIN GATE — and the regression that silently removed it.
 *
 * ── THE BUG ────────────────────────────────────────────────────────────────
 * `Lightbox.vue` gated its admin-only tag controls ("delete tags" in the panel
 * header, the `Add tag` input) on `window.CONFIG?.isAdmin === true`. The ONLY
 * writer of that global was the `#mv-boot-config` block in
 * `templates/base.html`, and that block only ever reached a page that loaded
 * `dist/lightbox.js` — which was `base.html` alone. The two SPA pages that
 * actually mount this viewer (`/mediavault/gallery`, `/content-mgmt/*`, both
 * `mountLightbox()`) never loaded that bundle, so the read was `undefined` there
 * and BOTH controls were hidden from admins **before** `base.html` was deleted.
 * Deleting the template on 2026-11-15 removed the last writer, making the broken
 * gate total instead of partial.
 *
 * ── THE FIX THIS PINS ──────────────────────────────────────────────────────
 * The role is read from the surface that actually carries it: `data-role` on the
 * mount element, rendered server-side by `_mv_shell_auth` before the bundle runs
 * (`templates/mediavault.html:23`, `templates/content-mgmt.html:16` — both on
 * `#app`). `admin` and `god` are the two admin roles, the same pair
 * `templates/settings.html` publishes as `data-is-admin`; a bare test mount or an
 * unrecognised role grants nothing (`shared/perms.ts`).
 *
 * WHAT HAPPY-DOM CANNOT DO: it has no layout engine, so this suite proves
 * PRESENCE in the rendered tree, not that the input was visible on screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import Lightbox, { type LightboxFile } from '../components/Lightbox.vue'
import { ADMIN_ROLES, isAdminRole } from '../shared/perms'

const FILES: LightboxFile[] = [
  { path: '/test/img1.png', name: 'img1.png', type: 'image', tags: 'tag1' },
]

/** The selectors the gate owns. `.lb-input-row` wraps the tag input,
 *  `.lb-del-btn` is the header's delete-tags toggle — both `v-if="isAdmin"` in
 *  `LightboxPanel.vue`. */
const TAG_INPUT = '.lb-input-row'
const DELETE_TAGS = '.lb-del-btn'

let wrapper: VueWrapper | null = null

/** Mount the viewer with a shell element of the given role (or none at all). */
function mountShell(role: string | null): VueWrapper {
  document.body.innerHTML = ''
  if (role !== null) {
    const el = document.createElement('div')
    el.id = 'app'
    el.setAttribute('data-role', role)
    el.setAttribute('data-permissions', '')
    document.body.appendChild(el)
  }
  wrapper = mount(Lightbox, {
    props: { isOpen: true, currentIndex: 0, data: FILES, tagPanel: true },
    global: { stubs: { PhDownload: true } },
  })
  return wrapper
}

function shellRoleOf(body: string): string | null {
  const match = body.match(/data-role="\{\{\s*([^}]+?)\s*\}\}"/)
  return match ? match[1]! : null
}

beforeEach(() => {
  // happy-dom has no ResizeObserver and no layout; the viewer only needs the
  // callbacks to exist (`composables/useViewportSize.ts`).
  ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE GATE — the role on the mount element decides
 * ═══════════════════════════════════════════════════════════════════ */

describe('lightbox admin gate · data-role drives the tag controls', () => {
  it.each(['admin', 'god'])('shows the admin tag controls for data-role="%s"', (role) => {
    mountShell(role)
    // The regression: both of these used to be missing for an admin, because the
    // gate asked a global that no SPA page ever had.
    expect(document.querySelector(TAG_INPUT), `${TAG_INPUT} for role ${role}`).not.toBeNull()
    expect(document.querySelector(DELETE_TAGS), `${DELETE_TAGS} for role ${role}`).not.toBeNull()
  })

  it.each(['user', 'moderator'])('hides the admin tag controls for data-role="%s"', (role) => {
    mountShell(role)
    // The panel must RENDER for the negative to mean anything: "no tag input" is
    // only evidence if the surface that would carry it is on screen.
    expect(document.querySelector('.lb-metadata'), 'the panel itself must render').not.toBeNull()
    expect(document.querySelector(TAG_INPUT), `${TAG_INPUT} for role ${role}`).toBeNull()
    expect(document.querySelector(DELETE_TAGS), `${DELETE_TAGS} for role ${role}`).toBeNull()
  })

  it('hides them when the document carries no shell element at all', () => {
    // A bare mount, a dev harness, a page that is not a shell: `unknown` grants
    // nothing (`shared/perms.ts`), and this is the state every other lightbox
    // suite runs in — which is why they still see no admin controls.
    mountShell(null)
    expect(document.querySelector('.lb-metadata'), 'the panel itself must render').not.toBeNull()
    expect(document.querySelector(TAG_INPUT)).toBeNull()
    expect(document.querySelector(DELETE_TAGS)).toBeNull()
  })

  it('does not let an unrecognised role inherit the admin pair', () => {
    mountShell('superuser')
    expect(document.querySelector(TAG_INPUT)).toBeNull()
    expect(document.querySelector(DELETE_TAGS)).toBeNull()
  })

  it('ignores the order of the shell probe: `#mv-admin-app` works too', () => {
    document.body.innerHTML = ''
    const el = document.createElement('div')
    el.id = 'mv-admin-app'
    el.setAttribute('data-role', 'god')
    document.body.appendChild(el)
    wrapper = mount(Lightbox, {
      props: { isOpen: true, currentIndex: 0, data: FILES, tagPanel: true },
      global: { stubs: { PhDownload: true } },
    })
    expect(document.querySelector(TAG_INPUT)).not.toBeNull()
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · THE HELPER — the role set, spelled out
 * ═══════════════════════════════════════════════════════════════════ */

describe('lightbox admin gate · the role set is admin + god, and nothing else', () => {
  it('is exactly the pair settings.html publishes as data-is-admin', () => {
    expect(ADMIN_ROLES).toEqual(['admin', 'god'])
    for (const role of ['admin', 'god', '  Admin  ', 'GOD']) expect(isAdminRole(role), role).toBe(true)
    for (const role of ['user', 'moderator', '', null, undefined, 'superuser']) expect(isAdminRole(role), String(role)).toBe(false)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · THE WIRING — the attribute the gate reads is the one templates render
 * ═══════════════════════════════════════════════════════════════════ */

describe('lightbox admin gate · it reads a surface the server really renders', () => {
  it.each(['mediavault.html', 'content-mgmt.html'])(
    'templates/%s mounts on `#app` and carries a server-rendered data-role',
    (name) => {
      // The helper probes `#app` first; a mount-id move would make the gate look at
      // an element that no longer carries the role.
      const html = readFileSync(join(process.cwd(), '..', '..', 'templates', name), 'utf8')
      expect(html).toMatch(/id="app"/)
      expect(shellRoleOf(html), `${name} must render data-role server-side`).not.toBeNull()
    },
  )

  it('no longer reads the deleted `window.CONFIG` writer', () => {
    // `#mv-boot-config` lived in `templates/base.html` alone and that template is
    // deleted. A resurrected read would gate admin controls on `undefined` again.
    // Comments are prose (both files explain the removal BY NAME), so the guard
    // looks at executable lines only — the same `stripComments` discipline the
    // motion suites use.
    const code = (source: string): string =>
      source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '')
    for (const file of ['src/components/Lightbox.vue', 'src/composables/useMediaUrl.ts']) {
      expect(code(readFileSync(join(process.cwd(), file), 'utf8')), `${file} must not read window.CONFIG`)
        .not.toContain('window.CONFIG')
    }
  })
})
