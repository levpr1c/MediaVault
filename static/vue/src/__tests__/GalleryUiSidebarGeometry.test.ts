/**
 * PORTED 2026-10-11 from `gallery-mockup/src/ui/sidebar-geometry.spec.ts`.
 *
 * Sidebar geometry — a column beside the wall on desktop, a drawer over it on a
 * phone, and a chrome silhouette that never crosses either.
 *
 * ── WHAT DID NOT SURVIVE THE PORT, STATED RATHER THAN SILENTLY DROPPED ────────
 * This is a narrower file than the mockup's, and every narrowing has a cause:
 *
 *  1. **THE HEADER IS GONE FROM THE GALLERY.** MediaVault's app shell already
 *     renders the only header (`MediaVaultApp.vue:30` → `shared/AppHeader.vue`),
 *     as a flex SIBLING of `<main class="mv-main">` — it is not inside the
 *     gallery's flow and never offset it. So the mockup's `mainTop.desktop`,
 *     `headerStickyTop`, `headerHeight` and every `toolbarBottom()` derived from
 *     them describe geometry that does not exist here. The header offset that DID
 *     exist in the port — an inherited 92px, the mockup's in-page `AppHeader` —
 *     was removed on 2026-10-11, and `--gsb-flow-top` is now `0`. That removal is
 *     guarded by `GalleryPortTokensAndBackground.test.ts`; what is asserted HERE is
 *     that the card's own rest position is the whole of its threshold.
 *  2. **THE CASCADE IS NOT RESOLVED HERE.** The mockup read
 *     `getComputedStyle` and got real values because its vitest config injected
 *     stylesheets. This build's does not enable `css: true`, so every computed
 *     property is `''` and each of those rows would compare `''` to `''`. All of
 *     them are sheet reads here, which is the only place the declarations exist.
 *  3. **THE COLLAPSE TOGGLE IS NOT IN THE GALLERY.** It lived in the mockup's
 *     `AppHeader.vue`. The store's `toggleSidebar()` and the panel's `--collapsed`
 *     class survive; the button does not, so the collapse is driven through the
 *     store rather than through a click on a control this build does not render.
 *
 * ── AND WHAT THIS FILE STILL OWES ─────────────────────────────────────────────
 * The boxes. happy-dom computes no layout and every rect is 0×0 — the last row
 * PROVES that rather than assuming it — so no intersection is asserted here. The
 * mockup's `scripts/verify-overlay-geometry.mjs` was NOT ported: it drives a real
 * browser at five widths, and there is no honest substitute for it in happy-dom.
 *
 * ── THE TWO TIERS, AND WHICH ROW IS WHICH ────────────────────────────────────
 * `contract snapshot:` describes are chrome geometry: there is no component to
 * mount and `getComputedStyle` is `''` here, so the declaration IS the artefact.
 * `sidebar geometry · the DOM a mount can answer` is the behavioural half — the
 * flex row, the toolbar's groups and the store-driven collapse, read off a real
 * mount of `ui/GalleryView.vue`.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration, readUi, stripComments } from './galleryCss'

const sidebarCss = readUi('GallerySidebar.css')
const sheet = stripComments(sidebarCss)

const DRAWER_AT_RULE = '@media (max-width: 599.98px)'
const DRAWER_INDEX = sheet.indexOf(DRAWER_AT_RULE)

/**
 * The drawer's at-rule is the one place the sidebar leaves the flow, so everything
 * before it IS the desktop cascade, read as text.
 */
function desktopSheet(): string {
  if (DRAWER_INDEX < 0) throw new Error('no drawer at-rule')
  return sheet.slice(0, DRAWER_INDEX)
}

/** Every `.gv-sidebar` rule before the drawer block, comment-stripped. */
function desktopSidebarRules(): readonly string[] {
  return [...desktopSheet().matchAll(/\.gv-sidebar\s*(?![\w-])[^{}]*\{([^}]*)\}/g)].map((m) => m[1] as string)
}

/** The drawer's own `.gv-sidebar` body. */
function drawerBody(): string {
  const block = new RegExp(
    `@media\\s*\\(max-width:\\s*599\\.98px\\)\\s*\\{[\\s\\S]*?\\.gv-sidebar\\s*\\{([^}]*)\\}`,
  ).exec(sheet)
  if (block === null) throw new Error('no @media (max-width: 599.98px) .gv-sidebar rule')
  return block[1] as string
}

/** The drawer block's own slice of the sheet, from its at-rule to its close. */
function drawerBlock(): string {
  if (DRAWER_INDEX < 0) throw new Error('no drawer at-rule')
  let depth = 0
  for (let i = sheet.indexOf('{', DRAWER_INDEX); i < sheet.length; i += 1) {
    if (sheet[i] === '{') depth += 1
    else if (sheet[i] === '}' && --depth === 0) return sheet.slice(DRAWER_INDEX, i + 1)
  }
  throw new Error('unterminated drawer at-rule')
}

/** One token's value inside a rule body, as a number. */
function tokenPx(body: string, token: string): number {
  const raw = declaration(body, token)
  const parsed = Number.parseFloat(raw ?? 'NaN')
  if (!Number.isFinite(parsed)) throw new Error(`not a length: --${token} = ${raw}`)
  return parsed
}

let wrapper: VueWrapper | null = null

function mountView(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(GalleryView, {
    attachTo: document.body,
    global: { plugins: [pinia], stubs: { GalleryGrid: true } },
  })
  return wrapper
}

function root(): Element {
  if (wrapper === null) throw new Error('nothing mounted')
  return wrapper.element as Element
}

function sidebarEl(): HTMLElement {
  return root().querySelector<HTMLElement>('.gv-sidebar')!
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: [], total: 0, pages: 1, page: 1, per_page: 200,
        categories: {}, folder_counts: {}, site_counts: {},
        media_dir_set: true, current_folder: 'all', current_site: 'all',
      }),
    })),
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('sidebar geometry · the DOM a mount can answer', () => {
  it('is the LEFT flex item of a two-child row, and the toolbar is in the other child', () => {
    mountView()
    const body = root().querySelector<HTMLElement>('.gv-body')!
    const [sidebar, main] = [...body.children] as HTMLElement[]
    expect(sidebar.classList.contains('gv-sidebar')).toBe(true)
    expect(main.classList.contains('gv-main')).toBe(true)
    // The toolbar is in `.gv-main`, so the two cannot touch: they are in
    // DIFFERENT boxes, which is why the silhouette can never cross the sidebar.
    expect(root().querySelector('[data-slot="chrome"]')!.closest('.gv-main')).not.toBeNull()
    expect(root().querySelector('[data-slot="chrome"]')!.closest('.gv-sidebar')).toBeNull()
  })

  it('the toolbar this protects is really there, mounted, with its six controls', () => {
    mountView()
    const groups = [...root().querySelectorAll('[data-slot="toolbar"] [data-group]')].map((g) =>
      g.getAttribute('data-group'),
    )
    const order = [...new Set(groups)]
    for (const key of ['density', 'sort', 'grid', 'per-page']) {
      expect(order, `toolbar group ${key}`).toContain(key)
    }
  })

  it('collapsing still flips the same class and the store, with no JS media query', () => {
    const view = mountView()
    const store = useGalleryStore()
    const sidebar = sidebarEl()

    expect(store.sidebarOpen).toBe(true)
    expect(sidebar.classList.contains('gv-sidebar--collapsed')).toBe(false)

    store.toggleSidebar()
    return view.vm.$nextTick().then(() => {
      expect(sidebar.classList.contains('gv-sidebar--collapsed')).toBe(true)
      expect(sidebar.getAttribute('data-open')).toBe('false')
    })
  })
})

describe('contract snapshot: the desktop sidebar is a column, not an overlay', () => {
  it('is IN FLOW: no rule before the drawer block gives `.gv-sidebar` a position', () => {
    mountView()
    // happy-dom evaluates no media query, so the BASE cascade is the desktop
    // cascade — but the base cascade is read here as TEXT, because this build
    // resolves no computed style at all (file header).
    const rules = desktopSidebarRules()
    expect(rules.length).toBeGreaterThan(0)
    for (const body of rules) {
      expect(declaration(body, 'position'), body.slice(0, 60)).toBeNull()
      expect(declaration(body, 'inset')).toBeNull()
    }
  })

  it('is 276px of flex basis open: the card\'s 260px plus the 16px it floats by', () => {
    const body = desktopSidebarRules().find((b) => /--gsb-column/.test(b))!
    // The column is NOT the card and must never be asserted as one.
    expect(declaration(body, '--gsb-inset')).toBe('16px')
    expect(declaration(body, '--gsb-column')).toBe('calc(260px + var(--gsb-inset))')
    expect(declaration(body, 'flex')).toBe('0 0 auto')
    expect(declaration(body, 'width')).toBe('var(--gsb-column)')
    expect(tokenPx(body, '--gsb-inset')).toBe(16)

    const panel = (/\.gv-panel\s*(?![\w-])[^{}]*\{([^}]*)\}/.exec(desktopSheet()) ?? [])[1] as string
    expect(declaration(panel, '--gsb-panel-width')).toBe('260px')
    expect(tokenPx(panel, '--gsb-panel-width')).toBe(260)
  })

  it('animates `width` on the COLUMN, and never `width` on the card', () => {
    const column = desktopSidebarRules().find((b) => /transition/.test(b))!
    expect(declaration(column, 'transition')).toMatch(/width\s+0\.16s/)

    const panel = (/\.gv-panel\s*(?![\w-])[^{}]*\{([^}]*)\}/.exec(desktopSheet()) ?? [])[1] as string
    expect(declaration(panel, 'transition')).not.toMatch(/(^|[\s,])width\s/)
    // It transitions TRANSFORM instead — the collapse moves the card, not its box.
    expect(declaration(panel, 'transition')).toContain('transform 0.16s')
    expect(declaration(panel, 'width')).toBe('var(--gsb-panel-width)')
  })

  it('the card floats by `--gsb-inset` on the left, and the page background frames it', () => {
    const panel = (/\.gv-panel\s*(?![\w-])[^{}]*\{([^}]*)\}/.exec(desktopSheet()) ?? [])[1] as string
    expect(declaration(panel, 'margin')).toBe('16px 0 0 16px')
    expect(declaration(panel, 'width')).toBe('var(--gsb-panel-width)')
    // The column carries NO left padding of its own: the 16px belongs to the card's
    // margin, so the column's width and the card's float are one number each.
    const column = desktopSidebarRules().find((b) => /--gsb-column/.test(b))!
    expect(declaration(column, 'padding-left')).toBeNull()
  })

  it('the card sticks at its OWN rest position, so the movement is zero, not small', () => {
    const panel = (/\.gv-panel\s*(?![\w-])[^{}]*\{([^}]*)\}/.exec(desktopSheet()) ?? [])[1] as string
    // `--gsb-flow-top` is 0: the header that offset it is a SIBLING of `.mv-main`,
    // so it never offset this flow. Sticky PUSHES a box down to its threshold, and
    // with a zero offset the threshold IS the card's own 16px margin.
    expect(declaration(panel, '--gsb-flow-top')).toBe('0px')
    expect(declaration(panel, 'top')).toBe('calc(var(--gsb-flow-top) + var(--gsb-inset))')
    expect(declaration(panel, 'margin')).toBe('16px 0 0 16px')
    // Asserted as the SUM, not as two independent literals: zero-drift is the whole
    // property `--gsb-flow-top` exists to serve.
    // `--gsb-inset` is declared on the COLUMN and INHERITED by the card, so it is
    // read from its owner rather than from the rule that consumes it — and the sum
    // is what is asserted, because zero-drift between the two is the property.
    const owner = desktopSidebarRules().find((b) => /--gsb-inset/.test(b))!
    expect(tokenPx(panel, '--gsb-flow-top') + tokenPx(owner, '--gsb-inset')).toBe(16)
  })

  it('the wall keeps its 16px gutter, which is now the clearance, not a bonus', () => {
    const main = readUi('GalleryView.vue')
    const block = /\.gv-main\s*\{([^}]*)\}/.exec(stripComments(main))?.[1] ?? ''
    expect(declaration(block, 'padding')).toBe('16px')
    expect(declaration(block, 'min-width')).toBe('0')
  })
})

describe('contract snapshot: the drawer still leaves the flow', () => {
  it('the drawer block is the ONLY place the box leaves the flow', () => {
    const body = drawerBody()
    expect(declaration(body, 'position')).toBe('fixed')
    // …and it is the LAST such declaration: nothing AFTER the block may re-fix it.
    // Scanned from the block's close, not from its open — starting at the at-rule
    // would match the very declaration being checked.
    const after = sheet.slice(sheet.indexOf(drawerBlock()) + drawerBlock().length)
    expect(after).not.toMatch(/\.gv-sidebar\s*(?![\w-])[^{}]*\{[^}]*position:\s*fixed/)
    // The one other `position: fixed` in the sheet is the SCRIM, which is genuinely
    // an overlay and always was.
    expect(cssBlock(sidebarCss, '.gv-scrim')).toMatch(/position:\s*fixed/)
  })

  it('`--gsb-top` clears the app header, and the chrome band it used to clear is gone', () => {
    const body = drawerBody()
    // Until 2026-11-25 this was 127px = 16 + 95 (the silhouette) + 16, the
    // mockup's 207 with the 80px header removed. The phone no longer mounts the
    // silhouette at all — `MobileChrome.vue`'s compact bar stands in for it — so
    // the drawer starts under the app header (`AppHeader.vue`: 56px) and covers
    // that bar, exactly as the chosen frame's drawer covers its app bar.
    expect(declaration(body, '--gsb-top')).toBe('calc(56px + env(safe-area-inset-top, 0px))')
    expect(declaration(body, '--gsb-left')).toBe('14px')
    expect(declaration(body, '--gsb-bottom')).toBe('calc(14px + env(safe-area-inset-bottom, 0px))')
  })

  it('one source of truth per axis: `top`/`left`/`bottom` are the tokens, with no literal left', () => {
    const body = drawerBody()
    expect(declaration(body, 'top')).toBe('var(--gsb-top)')
    expect(declaration(body, 'left')).toBe('var(--gsb-left)')
    expect(declaration(body, 'bottom')).toBe('var(--gsb-bottom)')
    // The desktop column width, capped by a viewport share so a 320px phone gets
    // a drawer with a peek of wall rather than a 260px card out of a 264px box.
    expect(declaration(body, 'width')).toBe('min(var(--gsb-panel-width), 80vw)')
  })

  it('the drawer SLIDES by its own inset, not by the desktop column arithmetic', () => {
    // TWO different collapses, and conflating them is the bug this row exists to
    // stop. On DESKTOP the column shrinks 276 → 0 and the card is carried by the
    // difference, so its transform names all three terms. In the DRAWER there is no
    // column to shrink — the box is fixed and its own width never changes — so the
    // transform is `-100%` plus the left inset. Reading the base rule here would
    // pass while the drawer, which is the one that animates, regressed.
    const drawer = /\.gv-sidebar--collapsed\s+\.gv-panel\s*\{([^}]*)\}/.exec(drawerBlock())?.[1] ?? ''
    expect(drawer).not.toBe('')
    expect(declaration(drawer, 'transform')).toBe('translateX(calc(-100% - var(--gsb-left)))')
    expect(declaration(drawer, 'transform')).not.toContain('--gsb-column')

    const desktop = /\.gv-sidebar--collapsed\s+\.gv-panel\s*\{([^}]*)\}/.exec(desktopSheet())?.[1] ?? ''
    expect(declaration(desktop, 'transform')).toBe(
      'translateX(calc(var(--gsb-column) - var(--gsb-panel-width) - 16px))',
    )
    // The identity that makes the desktop flight land flush: the card travels the
    // column's full width, so its right edge leaves nothing behind. `--gsb-column`
    // is a `calc()`, so it is the CASCADE STRING that is pinned (as the mockup
    // pinned it) plus the two numbers it is composed of — never a parsed `calc()`,
    // which is not a length.
    const column = desktopSidebarRules().find((b) => /--gsb-column/.test(b))!
    expect(declaration(column, '--gsb-column')).toBe('calc(260px + var(--gsb-inset))')
    expect(tokenPx(column, '--gsb-inset') + 260).toBe(276)
  })
})

describe('sidebar geometry · what the cascade cannot answer', () => {
  /*
   * The two mounted rows this describe used to hold live in
   * `sidebar geometry · the DOM a mount can answer`, above. What is left is the
   * receipt for every claim this file does NOT make: happy-dom computes no
   * layout, so no rect and no intersection is asserted anywhere.
   */
  it('happy-dom returns zero rects, which is why no box is asserted here', () => {
    mountView()
    const rect = sidebarEl().getBoundingClientRect()
    expect(rect.width).toBe(0)
    expect(rect.height).toBe(0)
  })
})
