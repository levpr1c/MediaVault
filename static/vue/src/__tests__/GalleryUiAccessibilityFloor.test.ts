/**
 * PORTED 2026-10-11 from `gallery-mockup/src/ui/accessibility-floor.spec.ts`.
 *
 * The accessibility floor (todo 14) — the cheap implementation items, re-verified
 * as regression guards. NOT an audit: no screen-reader tree walk, no keyboard
 * shortcut design, no report.
 *
 * ── WHAT IS ASSERTED HERE AND WHAT IS NOT ────────────────────────────────────
 * Two tiers, and the titles say which (`README-gates.md`):
 *
 *  * `contract snapshot:` — a focus ring, the collapsed panel's delayed
 *    `visibility`, the floating card's geometry: chrome with no mountable
 *    behaviour, in a config where `getComputedStyle` is `''`. Every row keeps a
 *    numeric floor, an equality against a live sibling or an absence.
 *  * mounted — the ARIA contract. It used to be greps of `GallerySidebar.vue` and
 *    `GalleryPagination.vue`; it now mounts both and reads the tree, because the
 *    attribute a reader depends on is the one that reaches the DOM.
 *
 * happy-dom resolves no `:focus-visible` and computes no styles, so the runtime
 * half — that tabbing reaches each control with a non-zero `outline-width` —
 * belongs to a real engine and is not faked here.
 *
 * ── THE THREE MECHANISMS THIS FILE EXISTS TO PROTECT ─────────────────────────
 *  1. A focus ring on EVERY interactive control. A ring drawn as `box-shadow`
 *     rather than `outline` is legitimate, so the assertion accepts either, but it
 *     accepts NOTHING else: a control with neither is an unreachable control that
 *     looks focused nowhere.
 *  2. The collapsed sidebar's tab-order eviction. It is a DELAYED
 *     `visibility: hidden` flip, chosen over `display: none` precisely because
 *     `display` cannot be transitioned and would kill the collapse animation. The
 *     eviction must therefore never become `display`, or 47 chips come back into
 *     the tab order.
 *  3. The panel as a floating CARD: in flow, so toggling it cannot re-pack the
 *     wall — the failure mode being silent, because an in-flow panel that nobody
 *     notices regressing still "works".
 *
 * ── WHAT DID NOT SURVIVE THE PORT, AND WHY ───────────────────────────────────
 *  * **`AppHeader.css` / `.gv-theme` / `.gv-toggle` / the sidebar-toggle ARIA
 *    rows.** MediaVault's shell owns the only header and the mockup's was not
 *    ported (`ui/GalleryView.vue:71-90`). The gallery's own theme toggle lives in
 *    `shared/AppHeader.vue` and is already guarded by `AppHeader.test.ts`; the
 *    gallery's absence of a second header is guarded by `GalleryUiChromeControls`.
 *  * **`DemoLightboxOverlay.vue` / `.lb-btn`.** The demo lightbox was CUT — the
 *    real `window.Lb` lightbox replaces it — and `Lightbox.test.ts` /
 *    `LightboxShell.test.ts` (the latter owning the focus trap) already guard it.
 *    Re-asserting a mock overlay would have been a guard on nothing.
 *  * **`--focus-ring` in `tokens.css`.** That file was deliberately not copied.
 *    The token is declared VIEW-LOCALLY at `ui/GalleryView.vue:222`, and that is
 *    asserted here and in `GalleryPortTokensAndBackground.test.ts`.
 *  * **The `backdrop-filter: blur(12px)` row.** Banned in this build; the surface
 *    is carried by the 88% `color-mix`, and the both-theme token row below is what
 *    replaced it.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryPagination from '../mediavault/views/gallery/ui/GalleryPagination.vue'
import GallerySidebar from '../mediavault/views/gallery/ui/GallerySidebar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration, readUi, readUiDir, stripComments } from './galleryCss'

/** The live token layer for this build. */
function readUiStyleCss(): string {
  return readFileSync(join(import.meta.dirname, '..', 'mediavault', 'style.css'), 'utf8')
}

/** Every sheet and SFC the ported gallery ships. */
const SHEETS: Readonly<Record<string, string>> = Object.fromEntries(readUiDir())

/**
 * `selector → body` for every `:focus-visible` rule. A comma-separated selector
 * list contributes one entry PER PART: the sheets deliberately group
 * `.gv-pagination__step, .gv-pagination__num`, and a reader that only saw the last
 * would report two pager controls as having no ring.
 */
function focusRings(css: string): Record<string, string> {
  const found: Record<string, string> = {}
  const source = stripComments(css)
  let start = 0
  let depth = 0
  let open = 0
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '{') {
      if (depth === 0) open = i
      depth += 1
    } else if (source[i] === '}' && --depth === 0) {
      const prelude = source.slice(start, open).trim()
      const body = source.slice(open + 1, i)
      start = i + 1
      if (!prelude.includes(':focus-visible')) continue
      for (const part of prelude.split(',')) {
        const selector = part.trim().replace(/:focus-visible$/, '').trim()
        if (selector !== '') found[selector] = body
      }
    }
  }
  return found
}

const ALL_FOCUS_RULES: Record<string, [string, string]> = Object.fromEntries(
  Object.entries(SHEETS).flatMap(([file, css]) =>
    Object.entries(focusRings(css)).map(
      ([selector, body]) => [`${file} ${selector}`, [file, body] as [string, string]],
    ),
  ),
)

interface Control {
  readonly name: string
  readonly selector: string
  readonly file: string
}

/**
 * Every control the GALLERY renders and styles as interactive.
 *
 * The header's two controls are absent because the header is — see the file
 * header. The pager's page-size buttons are absent because the pager renders none:
 * the three size buttons are toolbar `.gv-btn`s, covered by the row above.
 */
const CONTROLS: readonly Control[] = [
  { name: 'tag chip', selector: '.gv-chip', file: 'GallerySidebar.css' },
  { name: 'search input', selector: '.gsb-input', file: 'GallerySidebarSearch.vue' },
  { name: 'search clear', selector: '.gsb-clear', file: 'GallerySidebarSearch.vue' },
  { name: 'reset-all tags', selector: '.gsb-reset', file: 'GallerySidebarSearch.vue' },
  { name: 'toolbar button', selector: '.gv-btn', file: 'SettingsToolbar.css' },
  { name: 'pager step', selector: '.gv-pagination__step', file: 'GalleryPagination.css' },
  { name: 'pager number', selector: '.gv-pagination__num', file: 'GalleryPagination.css' },
  { name: 'empty-state action', selector: '.gv-btn', file: 'GalleryEmptyState.css' },
]

describe('contract snapshot: a focus ring on every interactive control', () => {
  function ringOf(control: Control): string | undefined {
    const wanted = control.selector.replace(/^\./, '')
    for (const [, [file, body]] of Object.entries(ALL_FOCUS_RULES)) {
      if (file !== control.file) continue
      // Every ring in the file, matched by selector suffix: a grouped rule's parts
      // are stored individually, so an exact match is enough.
      for (const [selector, ringBody] of Object.entries(focusRings(SHEETS[file] ?? ''))) {
        if (selector.replace(/^\./, '') !== wanted) continue
        if (ringBody.includes('outline') || ringBody.includes('box-shadow')) return ringBody
      }
    }
    return undefined
  }

  it('every control has a :focus-visible rule that draws a ring', () => {
    const missing = CONTROLS.filter((control) => ringOf(control) === undefined).map(
      (control) => `${control.name} (${control.file})`,
    )
    expect(missing).toEqual([])
  })

  it('the ring is non-zero wherever an outline is used', () => {
    const zero: string[] = []
    for (const [rule, [, body]] of Object.entries(ALL_FOCUS_RULES)) {
      const outline = /outline(?:-width)?\s*:\s*([^;]+)/.exec(body)
      if (outline === null) continue
      const width = Number.parseFloat(outline[1] ?? '')
      if (!(width > 0)) zero.push(`${rule} → outline: ${outline[1]}`)
    }
    expect(zero).toEqual([])
  })

  it('the tile carries the view-declared --focus-ring, not an ad-hoc shadow', () => {
    // The ring is on the TILE, not on `button.gv-tile__hit` (2026-11-09): the
    // picture button's box is the tile's own box in `card` / `simple`, and
    // `.gv-tile`'s `overflow: hidden` clips every descendant's ink at that edge —
    // a 3px outer shadow there would have zero visible pixels. So the button's
    // focus is projected onto the container with `:has()`, whose shadow is the
    // element's own and which its own overflow never clips.
    const rings = Object.entries(ALL_FOCUS_RULES).filter(
      ([key]) =>
        key.startsWith('GalleryTile.vue') &&
        key.includes('.gv-tile:has(') &&
        key.includes('.gv-tile__hit:focus-visible'),
    )
    expect(
      rings.length,
      'GalleryTile.vue no longer projects the picture button\'s focus onto .gv-tile',
    ).toBeGreaterThan(0)
    expect(rings.some(([, pair]) => pair[1].includes('var(--focus-ring)'))).toBe(true)
    // And the button itself draws nothing: a ring there is clipped to nothing, so
    // declaring one would be a rule that reads like a floor and paints no pixel.
    expect(
      Object.keys(ALL_FOCUS_RULES).filter(
        (key) => key.startsWith('GalleryTile.vue') && key.endsWith('.gv-tile__hit'),
      ),
      'the picture button must not declare its own focus ring — it would be clipped',
    ).toEqual([])
  })

  it('--focus-ring is declared by the view it belongs to, and is not an empty ring', () => {
    // NOT in `tokens.css`: that file was deliberately not copied. It is declared
    // VIEW-LOCALLY at `ui/GalleryView.vue:222`, which is the sanctioned escape
    // hatch — the app token layer is frozen and never gains this name.
    const view = readUi('GalleryView.vue')
    const declared = /--focus-ring\s*:\s*([^;]+)/.exec(view)
    expect(declared).not.toBeNull()
    expect(declared![1]).toMatch(/0 0 0 3px/)
    // And it must not be in the app layer, or there would be two answers.
    expect(/--focus-ring\s*:/.test(readUiStyleCss())).toBe(false)
  })
})

/*
  The tile chip is the one place the gallery deliberately DIVERGES from legacy.
  Legacy paints a chip in the raw category hex (`tags.js:37`) and leans on
  `-webkit-text-stroke` to keep it legible. The gallery paints a 50%-toward-white
  tint of that same hex over a near-opaque plate. These rows exist so a future
  "make it match legacy exactly" pass cannot quietly delete the transform.
*/
describe('contract snapshot: the tile chip keeps its measured legibility transform', () => {
  function chipRule(): string {
    const found = /\.gv-chip\s*\{([^}]*)\}/.exec(stripComments(SHEETS['GalleryTile.vue'] ?? ''))
    if (found === null) throw new Error('.gv-chip rule not found in GalleryTile.vue')
    return found[1] as string
  }

  it('ink is the 50%-toward-white transform, never the raw category hex', () => {
    expect(chipRule()).toMatch(/color:\s*color-mix\(in srgb, var\(--gv-meta-colour, white\) 50%, white\)/)
  })

  it('the legacy half-pixel stroke rides the same variable and is not the ink source', () => {
    expect(chipRule()).toMatch(/-webkit-text-stroke:\s*0/)
  })

  it('the fill is the legacy 12% tint, taken from the chip\'s own ink', () => {
    expect(chipRule()).toMatch(
      /background:\s*color-mix\(in srgb, currentColor 12%, rgba\(6, 8, 12, 0\.88\)\)/,
    )
  })
})

describe('contract snapshot: the collapsed sidebar leaves the tab order', () => {
  const sidebarCss = readUi('GallerySidebar.css')

  it('evicts the chips with `visibility`, never `display`', () => {
    const panel = cssBlock(sidebarCss, '.gv-panel')
    expect(panel).not.toBe('')
    expect(panel).toMatch(/visibility\s*:\s*hidden/)
    expect(declaration(panel, 'display')).toBeNull()
    expect(panel).toMatch(/visibility\s+0s\s+linear\s+0\.16s/)
  })

  it('the open state flips it back to visible with no delay', () => {
    const open =
      /:not\(\.gv-sidebar--collapsed\)\s+\.gv-panel\s*\{([^}]*)\}/.exec(stripComments(sidebarCss))
    expect(open).not.toBeNull()
    expect(open![1]).toMatch(/visibility\s*:\s*visible/)
    expect(open![1]).toMatch(/transition-delay\s*:\s*0s/)
  })
})

describe('contract snapshot: the sidebar is a column beside the wall, and the card is still a card', () => {
  const sidebarCss = readUi('GallerySidebar.css')
  const css = stripComments(sidebarCss)
  const GATE = '@media (max-width: 599.98px)'

  function rule(selector: string): string {
    const body = cssBlock(sidebarCss, selector)
    if (body === '') throw new Error(`${selector} rule not found in GallerySidebar.css`)
    return body
  }

  it('the box is in flow on desktop, so no tile can ever be under it', () => {
    const beforeGate = css.slice(0, css.indexOf(GATE))
    const sidebar = new RegExp(`\\.gv-sidebar\\s*(?![\\w-])[^{}]*\\{([^}]*)\\}`).exec(beforeGate)?.[1] ?? ''
    expect(sidebar).not.toBe('')
    // NOT `position: fixed`, and not `top`/`left`/`bottom`: the sidebar is the left
    // flex item of `.gv-body` and the wall is measured AROUND it. The overlay that
    // made `position: fixed` true covered the first column of tiles.
    expect(sidebar).not.toMatch(/position:\s*fixed/)
    expect(sidebar).not.toMatch(/\btop:/)
    expect(sidebar).not.toMatch(/\bbottom:/)
    expect(sidebar).toMatch(/width:\s*var\(--gsb-column\)/)
    expect(sidebar).toMatch(/flex:\s*0 0 auto/)
    // `pointer-events: none` on the box, `auto` on the card: the column is the full
    // row height and the card hugs its content, so the empty box below the card
    // would swallow every click that landed in it.
    expect(sidebar).toMatch(/pointer-events:\s*none/)
    expect(rule('.gv-panel')).toMatch(/pointer-events:\s*auto/)
  })

  it('the panel carries the floating treatment, token for token, with no blur', () => {
    // The owner asked the panel to stop overlaying, not to stop being a card. The
    // blur the mockup asserted is GONE — banned in this build — and what carries the
    // surface instead is the 88% mix over a token that exists in BOTH themes. That
    // is the rewritten form of the dropped blur assertion.
    const panel = rule('.gv-panel')
    expect(panel).toMatch(/background:\s*color-mix\(in srgb, var\(--v2c-surface\) 88%, transparent\)/)
    expect(panel).toMatch(/border:\s*1px solid color-mix\(in srgb, var\(--v2c-primary, #6366f1\) 8%, transparent\)/)
    expect(panel).toMatch(/border-radius:\s*14px/)
    expect(declaration(panel, 'backdrop-filter')).toBeNull()
    expect(panel).toMatch(/0 1px 2px var\(--v2c-shadow\)/)
    expect(panel).toMatch(/0 4px 8px var\(--v2c-shadow\)/)

    const style = readUiStyleCss()
    for (const block of [cssBlock(style, ':root'), cssBlock(style, '[data-theme="light"]')]) {
      expect(block, '--v2c-surface must exist in BOTH themes').toMatch(/--v2c-surface\s*:/)
    }

    // …and it keeps its own width whatever the column does, so it is never crushed
    // through every radius on the way out.
    expect(panel).toMatch(/width:\s*var\(--gsb-panel-width\)/)
    expect(panel).toMatch(/flex:\s*none/)
  })

  it('the card floats inside its column: inset, capped, and stuck at its rest position', () => {
    const panel = rule('.gv-panel')
    // The inset the owner asked for, on both axes, as a margin. A margin and not
    // padding on the COLUMN because `width: 0` when collapsed cannot shrink away a
    // padding, and a padded column would leave the wall a dead 16px strip.
    expect(declaration(panel, 'margin')).toBe('16px 0 0 16px')
    // …and NOTHING after the phone gate restates it: the drawer that used to zero
    // this margin is gone (2026-12-08), so the one margin above is the only answer.
    expect(css.slice(css.indexOf(GATE))).not.toMatch(/\.gv-panel\s*\{[^}]*margin:/)
    // Capped against the SCROLLPORT. Was `calc(100vh - 92px - 32px)`: leaving the
    // 92 would cap the card 92px shorter than the space it has. `dvh` because
    // `.mv-main` is the scroll container and a mobile URL bar makes `vh` taller than
    // what is visible.
    expect(declaration(panel, 'max-height')).toBe('min(100%, calc(100dvh - 32px))')
    // In flow and STUCK, not scrolling away.
    expect(declaration(panel, 'position')).toBe('sticky')
    // `--gsb-flow-top` is 0 — the header that offset it is a SIBLING of `.mv-main`
    // and never offset this flow — and the threshold is the card's own rest position.
    expect(declaration(panel, '--gsb-flow-top')).toBe('0px')
    expect(declaration(panel, 'top')).toBe('calc(var(--gsb-flow-top) + var(--gsb-inset))')
    expect(declaration(panel, 'z-index')).toBeNull()
    // The inset is spent INSIDE the column, so the card's right edge still lands on
    // the column's right edge and `.gv-main`'s 16px gutter survives intact.
    expect(rule('.gv-sidebar')).toMatch(/--gsb-column:\s*calc\(260px \+ var\(--gsb-inset\)\)/)
  })

  it('the collapse is a COLUMN width plus a card translate — two halves of one gesture', () => {
    // The card's own transition list still never mentions `width`: the card is
    // translated, never resized. The width is on the COLUMN, and it is supposed to
    // be there — that is what hands the wall its 260px back.
    const column = rule('.gv-sidebar')
    expect(declaration(column, 'transition')).toMatch(/width\s+0\.16s/)

    const motion = declaration(rule('.gv-panel'), 'transition')
    expect(motion).toMatch(/transform\s+0\.16s\s+var\(--ease-out\)/)
    expect(motion).toMatch(/opacity\s+0\.16s\s+var\(--ease-out\)/)
    // The regression this row is here for: an animating width ON THE CARD is what
    // squeezes a 14px-radius card through zero. Asserted on the TRANSITION VALUE,
    // not on the whole rule — the panel legitimately has a 20px padding, and a
    // rule-level `not.toMatch(/padding/)` would be checking the wrong thing.
    expect(motion).not.toMatch(/(^|[;{\s])width\s*:/)
    expect(motion).not.toMatch(/padding/)
    expect(css).not.toMatch(/--gsb-width/)

    const collapsed = rule('.gv-sidebar--collapsed .gv-panel')
    // Three terms, and the third is load-bearing: the card starts 16px inside the
    // column, so `--gsb-column - --gsb-panel-width` is only the inset, not the
    // travel. Without the `- 16px` a collapsed card parks 16px inside a 0px column
    // and the wall's first column of tiles shows through its left edge.
    expect(declaration(collapsed, 'transform')).toBe(
      'translateX(calc(var(--gsb-column) - var(--gsb-panel-width) - 16px))',
    )
    expect(declaration(collapsed, 'opacity')).toBe('0')
    // A `width:` DECLARATION, which is the thing that would crush the card.
    expect(declaration(collapsed, 'width')).toBeNull()
    // …and the column's own closed state is the ONE declaration that moves it.
    expect(declaration(rule('.gv-sidebar--collapsed'), '--gsb-column')).toBe('0px')
  })

  it('the wall keeps its 16px gutter, and that gutter is the clearance', () => {
    const view = stripComments(readUi('GalleryView.vue'))
    const main = /\.gv-main\s*\{([^}]*)\}/.exec(view)
    expect(main).not.toBeNull()
    expect(main![1]).toMatch(/padding:\s*16px/)
    // An inset here would be a second, competing source of the clearance between
    // the column's right edge and the toolbar's left edge — and it would be
    // invisible in a screenshot.
    expect(declaration(main![1], 'padding-left')).toBeNull()
    expect(declaration(main![1], 'padding-inline')).toBeNull()
    expect(declaration(main![1], 'margin-left')).toBeNull()
  })

  it('the phone gate hides the PANEL and carries no overlay of its own', () => {
    // 2026-12-08: the phone sidebar and its scrim are deleted, not hidden behind a
    // breakpoint. The gate has exactly one job — take the box out of the drawing —
    // and any `position: fixed`, `inset` or scrim rule inside it would be the
    // drawer growing back.
    const gate = css.slice(css.indexOf(GATE))
    expect(gate).toMatch(/\.gv-sidebar\s*\{\s*display:\s*none;/)
    expect(gate).not.toMatch(/gv-scrim/)
    expect(gate).not.toMatch(/position:\s*fixed/)
  })
})

/* ── the mounted half: the attributes a reader actually receives ───────────── */

let mounted: VueWrapper | null = null

beforeEach(() => {
  // The mounted components reach for the catalogue / collection on setup; a live
  // server is not a test dependency.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: [],
        total: 0,
        pages: 1,
        page: 1,
        per_page: 200,
        categories: {},
        folder_counts: {},
        site_counts: {},
        media_dir_set: true,
        current_folder: 'all',
        current_site: 'all',
      }),
    })),
  )
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function rows(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    path: `row-${String(i).padStart(3, '0')}.jpg`,
    name: `row-${i}.jpg`,
    tags: 'landscape',
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + i,
    source_site: null,
    fetched: true,
    rating: null,
    content_kind: null,
  }))
}

/** Mount the pager with a collection big enough to emit gaps and both steps. */
async function mountPager(page = 1): Promise<VueWrapper> {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({ items: rows(360), page })
  mounted = mount(GalleryPagination, {
    attachTo: document.body,
    props: { placement: 'above-wall' },
    global: { plugins: [pinia] },
  })
  await mounted.vm.$nextTick()
  return mounted
}

describe('accessibility floor · the sidebar panel is addressable in the tree', () => {
  it('renders an <aside id="gv-sidebar-panel"> inside the seam root, with no dangling aria-controls', () => {
    // NOT a grep of `GallerySidebar.vue`: the claim is that the element a toggle
    // would target is the one in the DOM, and that the PANEL does not point
    // `aria-controls` at a control this build does not render. (The search field
    // legitimately owns `aria-controls` for its listbox — only the panel is asked.)
    const pinia = createPinia()
    setActivePinia(pinia)
    mounted = mount(GallerySidebar, { attachTo: document.body, global: { plugins: [pinia] } })

    const root = mounted.get('[data-slot="sidebar"]')
    expect(root.element.tagName).toBe('DIV')
    const panel = root.get('.gv-panel')
    expect(panel.element.tagName).toBe('ASIDE')
    expect(panel.attributes('id')).toBe('gv-sidebar-panel')
    expect(panel.attributes('aria-controls')).toBeUndefined()
    expect(root.attributes('aria-controls')).toBeUndefined()
  })
})

describe('accessibility floor · the pager’s ARIA contract, in the mounted tree', () => {
  it('names itself, marks exactly one current page and hides the ellipses', async () => {
    const wrapper = await mountPager(2)
    const nav = wrapper.get('[data-testid="gallery-pagination"]')
    expect(nav.attributes('aria-label')).toBe('Pagination')
    expect(nav.attributes('role')).toBe('navigation')
    expect(nav.attributes('aria-busy')).toBeDefined()

    const current = wrapper.findAll('[aria-current="page"]')
    expect(current).toHaveLength(1)
    expect(current[0]!.attributes('data-page')).toBe('2')

    const gaps = wrapper.findAll('[data-testid="gallery-page-gap"]')
    expect(gaps.length).toBeGreaterThan(0)
    for (const gap of gaps) expect(gap.attributes('aria-hidden')).toBe('true')
    // The compact form is the narrow-width position readout — live, not hidden.
    expect(wrapper.find('[aria-live="polite"]').exists()).toBe(true)
  })

  it('disables the steps natively at the ends, and never renders a second page-size control', async () => {
    const wrapper = await mountPager(1)
    const store = useGalleryStore()
    const prev = wrapper.get('[data-testid="gallery-page-prev"]')
    const next = wrapper.get('[data-testid="gallery-page-next"]')
    expect(prev.attributes('disabled')).toBeDefined()
    expect(next.attributes('disabled')).toBeUndefined()

    store.setPage(store.pageCount)
    await wrapper.vm.$nextTick()
    expect(
      wrapper.get('[data-testid="gallery-page-next"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.get('[data-testid="gallery-page-prev"]').attributes('disabled'),
    ).toBeUndefined()

    // The absence, asserted where a duplicate would appear: this pager offers no
    // radio group, no size option and no `setPerPage` path. (`SettingsToolbar`'s
    // `per-page` group is mounted and pinned by `GalleryUiToolbarSegments`.)
    expect(wrapper.findAll('[role="radio"]')).toHaveLength(0)
    expect(wrapper.findAll('[role="radiogroup"]')).toHaveLength(0)
    const classes = wrapper.findAll('*').map((el) => el.attributes('class') ?? '')
    expect(classes.filter((c) => /pagination__size/.test(c))).toHaveLength(0)
    // …and the pager never mutates the page size: a click on a number moves the
    // page and leaves `perPage` exactly where it was.
    store.setPage(1)
    await wrapper.vm.$nextTick()
    const before = store.perPage
    await wrapper.get('[data-testid="gallery-page-num"][data-page="3"]').trigger('click')
    expect(store.page).toBe(3)
    expect(store.perPage).toBe(before)
  })
})

