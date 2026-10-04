import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import GalleryV2ViewSource from '../mediavault/views/gallery-v2/GalleryV2View.vue?raw'
/* Правила оболочки вынесены в gv2Shell.css (нативный <style scoped src>),
 * а Vitest обнуляет css-импорты до ?raw — читаем файл через fs, как уже
 * делает GalleryV2Sidebar.test.ts для V2Sidebar.vue. */
const ShellCss = readFileSync(
  join(process.cwd(), 'src/mediavault/views/gallery-v2/gv2Shell.css'),
  'utf8',
)
const CSS_SOURCES: readonly string[] = [GalleryV2ViewSource, ShellCss]
import V2SidebarSource from '../mediavault/views/gallery-v2/V2Sidebar.vue?raw'
import V2ToolbarSource from '../mediavault/views/gallery-v2/V2Toolbar.vue?raw'
import i18n from '../i18n'

config.global.plugins = [i18n]

const mockFetch = vi.hoisted(() => vi.fn())

const V2_CHROME_KEY = 'mediavault_v2_chrome'

/** Extract a CSS rule block body by selector (GalleryVueView.test.ts idiom). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/** Base `.gv2-sidebar` rule body (skips the ≤900px media-query rule that
 *  cssBlock() would first-match — anchored on the sticky offset). */
function sidebarBaseBlock(): string {
  const re = /\.gv2-sidebar\s*\{([^}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(ShellCss)) !== null) {
    if (m[1]!.includes('top: 140px')) return m[1]!
  }
  return ''
}

function mountView(): VueWrapper {
  return mount(GalleryV2View, { attachTo: document.body })
}

function toolbarSlot(w: VueWrapper): DOMWrapper<Element> {
  return w.find('[data-testid="gv2-toolbar-slot"]')
}

function sidebarSlot(w: VueWrapper): DOMWrapper<Element> {
  return w.find('[data-testid="gv2-sidebar-slot"]')
}

function readChrome(): Record<string, unknown> {
  return JSON.parse(localStorage.getItem(V2_CHROME_KEY) ?? '{}') as Record<string, unknown>
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockFetch.mockReset()
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    if (u.includes('/api/categories')) {
      return { ok: true, json: async () => ({ categories: [], members: {} }) }
    }
    if (u.includes('/api/popular_tags')) {
      return { ok: true, json: async () => ({ tags: [] }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/* Pinned-only invariant: the pin/unpin chrome toggle is being DELETED, so
 * `docked` ("Закрепить" = PINNED) is the single surviving variant and
 * `floating` ("Открепить" = UNPINNED) must vanish from the DOM classes, from
 * the CSS and from the persisted payload. An absent / invalid / legacy-
 * floating key must therefore all render the SAME docked chrome, and the read
 * path must stay SIDE-EFFECT-FREE: the legacy `toolbar`/`sidebar` fields are
 * IGNORED, never migrated on read. `sidebarHidden` is a SEPARATE feature that
 * survives this cleanup — the two must not be conflated. TDD: written RED
 * first; GREEN lands with the production change, not here. */
describe('GalleryV2Chrome — pinned-only invariant', () => {
  it('pinned-only: absent, invalid and legacy-floating chrome payloads all render docked chrome', async () => {
    /* One docked recipe asserted through the public slots + layout scope, so
     * the three seeds below differ ONLY in what lands in localStorage. */
    const expectDocked = (w: VueWrapper): void => {
      const tb = toolbarSlot(w)
      expect(tb.classes()).toContain('is-docked')
      expect(tb.classes()).not.toContain('is-floating')
      const sb = sidebarSlot(w)
      expect(sb.classes()).toContain('is-docked')
      expect(sb.classes()).not.toContain('is-floating')
      expect(w.find('.gv2-layout').classes()).toContain('is-dock-sidebar')
    }

    // Case 1 — no key at all: a fresh first run is already pinned.
    localStorage.removeItem(V2_CHROME_KEY)
    const absent = mountView()
    try {
      await flushPromises()
      expectDocked(absent)
    } finally {
      absent.unmount()
    }

    // Case 2 — unparseable payload must not resurrect the deleted variant.
    localStorage.setItem(V2_CHROME_KEY, 'not-json{{{')
    const invalid = mountView()
    try {
      await flushPromises()
      expectDocked(invalid)
    } finally {
      invalid.unmount()
    }

    /* Case 3 — the migration case: a payload written by the OLD build still
     * names `floating`, and it must be IGNORED on read (honouring it would
     * re-render the deleted variant for every existing user). */
    localStorage.setItem(
      V2_CHROME_KEY,
      JSON.stringify({ toolbar: 'floating', sidebar: 'floating', sidebarHidden: false }),
    )
    const legacyFloating = mountView()
    try {
      await flushPromises()
      expectDocked(legacyFloating)
    } finally {
      legacyFloating.unmount()
    }

    /* Case 4 — `sidebarHidden` is NOT pinning: dropping the toolbar/sidebar
     * fields must not drop it, and the reopen button must keep working. */
    localStorage.setItem(
      V2_CHROME_KEY,
      JSON.stringify({ toolbar: 'sideways', sidebarHidden: true }),
    )
    const garbled = mountView()
    try {
      await flushPromises()
      expect(toolbarSlot(garbled).classes()).toContain('is-docked')
      expect(sidebarSlot(garbled).classes()).toContain('is-hidden')
      expect(garbled.find('[data-testid="gv2-sidebar-reopen"]').exists()).toBe(true)
    } finally {
      garbled.unmount()
    }

    /* Case 5 — the floating CSS panels are deleted; the docked ones survive
     * flush (radius 0) so the pinned chrome keeps its wall-join recipe. */
    expect(cssBlock(ShellCss, '.gv2-toolbar.is-floating')).toBe('')
    expect(cssBlock(ShellCss, '.gv2-sidebar.is-floating')).toBe('')
    expect(cssBlock(ShellCss, '.gv2-toolbar.is-docked')).toContain('border-radius: 0')
    expect(cssBlock(ShellCss, '.gv2-sidebar.is-docked')).toContain('border-radius: 0')

    /* Case 6 — no stray floating literal may survive in the view source: a
     * dead class binding, a dead default, a dead type member or a stale
     * comment all land here. */
    for (const src of CSS_SOURCES) {
      expect(src).not.toContain("'floating'")
      expect(src).not.toContain('is-floating')
    }

    /* Case 7 — the persisted payload is `{sidebarHidden}` and NOTHING else.
     * `toEqual` on the WHOLE object (not `readChrome().sidebarHidden`) is the
     * strictness that makes this case RED today: the current code writes
     * three keys, and a surviving key is a surviving pin/unpin surface. */
    localStorage.removeItem(V2_CHROME_KEY)
    const persist = mountView()
    try {
      await flushPromises()
      await persist.find('[data-testid="gv2-sidebar-hide"]').trigger('click')
      expect(readChrome()).toEqual({ sidebarHidden: true })
    } finally {
      persist.unmount()
    }
  })

  /* PRESERVATION test — expected to PASS against the current code, and it
   * must keep passing after the pinned-only cleanup. Its whole purpose is to
   * block the tempting regression "the storage listener is now pointless
   * (chrome can no longer be set from another tab), so delete it": the
   * settings page is still a cross-tab writer of `sidebarHidden`, so removing
   * the listener would silently freeze the gallery's hide state out of sync. */
  it('storage event still syncs sidebarHidden across tabs', async () => {
    const w = mountView()
    try {
      await flushPromises()
      expect(sidebarSlot(w).classes()).not.toContain('is-hidden')
      /* External writer (the settings page) flips the SAME key while the
       * gallery stays open — a storage event must re-render, no remount. */
      localStorage.setItem(V2_CHROME_KEY, JSON.stringify({ sidebarHidden: true }))
      window.dispatchEvent(new StorageEvent('storage', { key: V2_CHROME_KEY }))
      await flushPromises()
      await w.vm.$nextTick()
      expect(sidebarSlot(w).classes()).toContain('is-hidden')
    } finally {
      w.unmount()
    }
  })
})

/* W5-chrome2: per-element float toggles moved to the settings page — this
 * block is superseded by the Chrome2 pin-toggle/storage tests above. */

describe('GalleryV2Chrome2 — pin toggles live in settings only', () => {
  it('gallery chrome carries no pin toggles; hide + reopen stay', async () => {
    const w = mountView()
    try {
      await flushPromises()
      expect(w.find('[data-testid="gv2-toolbar-float"]').exists()).toBe(false)
      expect(w.find('[data-testid="gv2-sidebar-float"]').exists()).toBe(false)
      expect(w.find('[data-testid="gv2-group-chrome"]').exists()).toBe(false)
      /* Visibility controls are NOT pinning — hide + reopen stay working. */
      expect(w.find('[data-testid="gv2-sidebar-hide"]').exists()).toBe(true)
      await w.find('[data-testid="gv2-sidebar-hide"]').trigger('click')
      expect(w.find('[data-testid="gv2-sidebar-reopen"]').exists()).toBe(true)
    } finally {
      w.unmount()
    }
  })

  it('no toggle-chrome emit surface remains in toolbar/sidebar sources', () => {
    expect(V2ToolbarSource).not.toContain('toggle-chrome')
    expect(V2ToolbarSource).not.toContain('gv2-toolbar-float')
    expect(V2SidebarSource).not.toContain('toggle-chrome')
    expect(V2SidebarSource).not.toContain('gv2-sidebar-float')
    expect(GalleryV2ViewSource).not.toContain('toggle-chrome')
  })

  it('docked sidebar uses the docked toolbar panel recipe', () => {
    /* Shared docked values — one recipe, mirrored in both blocks (no
     * floating radius/shadow/margins on either docked panel). */
    const toolbar = cssBlock(ShellCss, '.gv2-toolbar.is-docked')
    const sidebar = cssBlock(ShellCss, '.gv2-sidebar.is-docked')
    for (const v of ['border-radius: 0', 'margin: 0', 'box-shadow: none']) {
      expect(toolbar).toContain(v)
      expect(sidebar).toContain(v)
    }
    expect(sidebar).toContain('border: none')
  })
})

describe('GalleryV2Chrome — full hide + toolbar reopen', () => {
  it('hide adds is-hidden + collapses layout + shows reopen; reopen restores', async () => {
    const w = mountView()
    try {
      await flushPromises()
      await w.find('[data-testid="gv2-sidebar-hide"]').trigger('click')
      expect(sidebarSlot(w).classes()).toContain('is-hidden')
      expect(w.find('.gv2-layout').classes()).toContain('is-no-sidebar')
      expect(readChrome().sidebarHidden).toBe(true)
      const reopen = w.find('[data-testid="gv2-sidebar-reopen"]')
      expect(reopen.exists()).toBe(true)
      await reopen.trigger('click')
      expect(sidebarSlot(w).classes()).not.toContain('is-hidden')
      expect(w.find('.gv2-layout').classes()).not.toContain('is-no-sidebar')
      expect(readChrome().sidebarHidden).toBe(false)
      expect(w.find('[data-testid="gv2-sidebar-reopen"]').exists()).toBe(false)
    } finally {
      w.unmount()
    }
  })
})

describe('GalleryV2Chrome — CSS contracts (demo 1-2 values)', () => {
  it('toolbar docked is flush (no radius, no shadow, bottom border)', () => {
    const block = cssBlock(ShellCss, '.gv2-toolbar.is-docked')
    expect(block).toContain('border-radius: 0')
    expect(block).toContain('margin: 0')
    expect(block).toContain('border-bottom: 1px solid var(--v2c-surface-container)')
    expect(block).toContain('box-shadow: none')
  })

  it('sidebar docked is the docked panel recipe (toolbar mirror)', () => {
    /* cssBlock() first-matches the ≤900px media-query rule, so anchor the
     * base rule on its sticky offset. */
    expect(sidebarBaseBlock()).toContain('border: 1px solid var(--glass-border)')
    expect(sidebarBaseBlock()).toContain('border-radius: 20px')
    const docked = cssBlock(ShellCss, '.gv2-sidebar.is-docked')
    expect(docked).toContain('border-radius: 0')
    expect(docked).toContain('margin: 0')
    expect(docked).toContain('border: none')
    expect(docked).toContain('box-shadow: none')
  })

  it('sidebar hide animates: opacity/transform/visibility end-state + layout collapses', () => {
    /* W5-sidebar-anim: the panel slides+fades out (no display:none — the
     * transition needs the node alive; visibility hidden ends focusability). */
    const hidden = cssBlock(ShellCss, '.gv2-sidebar.is-hidden')
    expect(hidden).toContain('opacity: 0')
    expect(hidden).toContain('transform: translateX(-100%)')
    expect(hidden).toContain('visibility: hidden')
    expect(hidden).not.toContain('display: none')
    /* The grid column collapses with the panel (0 track + gap 0 keeps the
     * hidden end state identical to the old single-column layout). */
    const layout = cssBlock(ShellCss, '.gv2-layout.is-no-sidebar')
    expect(layout).toContain('grid-template-columns: 0 minmax(0, 1fr)')
    expect(layout).toContain('gap: 0')
  })

  it('scrollbar is themed, comfortable, contained in a hidden-overflow frame', () => {
    const box = cssBlock(V2SidebarSource, '.gv2-tags')
    expect(box).toContain('scrollbar-width: auto')
    expect(box).toContain('scrollbar-color: var(--v2c-primary) transparent')
    expect(cssBlock(V2SidebarSource, '.gv2-tags::-webkit-scrollbar')).toContain('width: 12px')
    const thumb = cssBlock(V2SidebarSource, '.gv2-tags::-webkit-scrollbar-thumb')
    expect(thumb).toContain('background: var(--v2c-primary)')
    expect(thumb).toContain('border-radius: 8px')
    expect(thumb).toContain('background-clip: content-box')
    expect(cssBlock(V2SidebarSource, '.gv2-tags::-webkit-scrollbar-track')).toContain(
      'background: transparent',
    )
    /* Frame: the view shell clips so the thumb never overlaps the panel radius. */
    expect(sidebarBaseBlock()).toContain('overflow: hidden')
  })
})

describe('GalleryV2Chrome — docked wall-join (legacy flush sidebar)', () => {
  it('layout always carries the dock scope', async () => {
    /* The dock scope is UNCONDITIONAL: docked is the only surviving variant,
     * so a first run with no persisted key still joins the wall. */
    localStorage.removeItem(V2_CHROME_KEY)
    const w = mountView()
    try {
      await flushPromises()
      expect(w.find('.gv2-layout').classes()).toContain('is-dock-sidebar')
      expect(w.find('.gv2-layout').classes()).not.toContain('is-no-sidebar')
    } finally {
      w.unmount()
    }
    /* `is-no-sidebar` is not pinning — it tracks `sidebarHidden` and only
     * that: persisted hidden collapses the wall-join column, hidden off it. */
    localStorage.setItem(V2_CHROME_KEY, JSON.stringify({ sidebarHidden: true }))
    const hidden = mountView()
    try {
      await flushPromises()
      expect(hidden.find('.gv2-layout').classes()).toContain('is-dock-sidebar')
      expect(hidden.find('.gv2-layout').classes()).toContain('is-no-sidebar')
    } finally {
      hidden.unmount()
    }
  })

  it('docked layout joins the wall: no gap, no wall-side padding, stretched row', () => {
    const dock = cssBlock(ShellCss, '.gv2-layout.is-dock-sidebar')
    expect(dock).toContain('gap: 0')
    expect(dock).toContain('padding: 0 20px 0 0')
    expect(dock).toContain('align-items: stretch')
    // Breathing room moves onto the main column so the grid never touches chrome.
    const main = cssBlock(ShellCss, '.gv2-layout.is-dock-sidebar .gv2-main')
    expect(main).toContain('padding: 20px 0 20px 20px')
    // Base (float) layout keeps its card spacing: wall-join cannot leak.
    const base = cssBlock(ShellCss, '.gv2-layout')
    expect(base).toContain('gap: 20px')
    expect(base).toContain('padding: 20px')
  })

  it('docked sidebar stretches full height, inner box goes square + full-bleed', () => {
    const docked = cssBlock(ShellCss, '.gv2-sidebar.is-docked')
    expect(docked).toContain('border-radius: 0')
    expect(docked).toContain('border-right: 1px solid var(--v2c-surface-container)')
    expect(docked).toContain('align-self: stretch')
    expect(docked).toContain('max-height: none')
    const inner = cssBlock(ShellCss, '.gv2-sidebar.is-docked :deep(.gv2-tags)')
    expect(inner).toContain('height: 100%')
    expect(inner).toContain('max-height: none')
    expect(inner).toContain('border-radius: 0')
    // Sticky offset + hide animation live in the base rule, untouched.
    expect(sidebarBaseBlock()).toContain('top: 140px')
    expect(sidebarBaseBlock()).toContain('position: sticky')
  })
})
