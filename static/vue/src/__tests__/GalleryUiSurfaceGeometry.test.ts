/**
 * PORTED 2026-10-11 from `gallery-mockup/src/ui/surface-geometry.spec.ts`.
 *
 * Surface geometry — the chrome silhouette wears the card the other cards wear,
 * and the toolbar and the top pager wear NOTHING of their own.
 *
 * ── WHY EVERY COMPUTED-STYLE READ BECAME A SHEET READ ─────────────────────────
 * The mockup asserted a mix of computed values and authored text, and the file's
 * own header says which is which. That split collapses here, and it is worth
 * saying why rather than losing the distinction silently: this build's
 * `vitest.config.ts` does NOT enable `css: true`, so NO SFC stylesheet is injected
 * into the mounted tree and `getComputedStyle` returns `''` for every property —
 * including properties that ARE declared. `''` equals `''`, so each computed
 * equality would have passed while proving nothing at all.
 *
 * So every assertion below reads the AUTHORED SHEET, which is the only place the
 * declarations exist, and the comparison is still an EQUALITY with a live sibling
 * wherever the mockup had one. That is strictly stronger than the computed form
 * was in this environment, and it is the form the mockup itself used for the
 * values happy-dom cannot resolve.
 *
 * ── TIER (see `README-gates.md`) ──────────────────────────────────────────────
 * This suite is a CONTRACT SNAPSHOT by subject: a silhouette's fill, hairline,
 * filter and a pager's radius are stylesheet artefacts with no component
 * behaviour behind them. Every describe below therefore says
 * `contract snapshot:`. The rows that CAN be mounted are mounted: the shape
 * count, its `aria-hidden` / `focusable`, the toolbar's control order, and the
 * presence of the `below-wall` pager in the rendered tree.
 *
 * ── THE SIBLING CHANGED ───────────────────────────────────────────────────────
 * The mockup compared the silhouette against `.gv-header` in `AppHeader.css`.
 * That component was NOT ported: MediaVault's shell already renders the only
 * header (`MediaVaultApp.vue:30` → `shared/AppHeader.vue`), and the owner did not
 * ask for a second one — the seam is written down at `ui/GalleryView.vue:71-90`.
 * The ported sibling that inherited the role is `.gv-panel` in
 * `GallerySidebar.css`, and that is what the equalities below name.
 *
 * ── WHAT CHANGED ON PURPOSE, AND IS NOT A REGRESSION ─────────────────────────
 * Stage 2 DROPPED `backdrop-filter` everywhere in the gallery: it is banned
 * outright in this build (`static/vue/src/mediavault/AGENTS.md`), now that the
 * bento photo zone it belonged to died with gen2. The mockup asserted
 * `blur(12px)` in three places. Those rows were REWRITTEN, not deleted: the
 * surface is now carried by the 88% `color-mix` over `--v2c-surface`, which is
 * the one surface token with a light override in this build's layer, so the card
 * reads in BOTH themes. The blur rows now assert that.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration, readUi, stripComments } from './galleryCss'

const chromeCss = readUi('GalleryChrome.css')
const paginationCss = readUi('GalleryPagination.css')
const panelCss = readUi('GallerySidebar.css')
const toolbarCss = readUi('SettingsToolbar.css')
const styleCss = readFileSync(
  join(import.meta.dirname, '..', 'mediavault', 'style.css'),
  'utf8',
)

/**
 * `--v2c-surface` in BOTH theme blocks.
 *
 * The assertion every "reads in both themes" row rests on. It is checked here
 * once, against the LIVE token layer rather than a list copied into this file —
 * which is how a token can be renamed and leave a guard asserting a fiction.
 */
function surfaceInBothThemes(): boolean {
  return (
    /--v2c-surface\s*:/.test(cssBlock(styleCss, ':root')) &&
    /--v2c-surface\s*:/.test(cssBlock(styleCss, '[data-theme="light"]'))
  )
}

/**
 * Body of the rule whose SELECTOR LIST contains `selector` exactly.
 *
 * `cssBlock()` requires the whole selector list to equal its argument followed by `{`,
 * which cannot see a grouped rule — and the standalone pager glass is grouped since
 * 2026-11-29 (the foot bar and the phone's top bar wear ONE card). This walks rules
 * and splits each prelude on commas, the same shape `GalleryUiControlPanelTypography`
 * uses for the pager's paired `:focus-visible` rule.
 */
function ruleBody(selector: string, sheet = paginationCss): string {
  const out: string[] = []
  for (const match of stripComments(sheet).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const parts = (match[1] as string)
      .split(',')
      .map((part) => part.trim())
    if (parts.includes(selector)) out.push(match[2] as string)
  }
  return out.join('\n')
}

let wrapper: VueWrapper | null = null

/**
 * 60 rows so both pagers render: `GalleryPagination` is
 * `v-if="store.paginationVisible"` and the demo seed is cut here, so an unseeded
 * store would render no pager and every assertion about it would pass on nothing.
 */
function seed(items = 60): void {
  useGalleryStore().$patch({
    items: Array.from({ length: items }, (_, i) => ({
      path: `row-${i}.jpg`,
      name: `row-${i}.jpg`,
      tags: 'landscape',
      type: 'image' as const,
      width: 1000,
      height: 1500,
      mtime: 1_700_000_000 + i,
      source_site: null,
      fetched: true,
    })),
  })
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

function mountView(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  seed()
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

describe('contract snapshot: surface geometry · the silhouette wears the card the other two wear', () => {
  it('carries the same fill and hairline as the sidebar card, in the SVG\'s own words', () => {
    mountView()
    const fill = cssBlock(chromeCss, '.gv-chrome__fill')
    const edge = cssBlock(chromeCss, '.gv-chrome__edge')
    const panel = cssBlock(panelCss, '.gv-panel')

    // Compared against a live sibling, not a literal, so the day one of them is
    // edited and this is not, the suite fails instead of letting a fourth
    // treatment appear.
    expect(declaration(fill, 'fill')).toBe(declaration(panel, 'background'))
    expect(declaration(fill, 'fill')).toBe('color-mix(in srgb, var(--v2c-surface) 88%, transparent)')
    // `stroke`, not `border`, for the same value: a path has no border, and the two
    // are different words for the same hairline.
    expect(declaration(edge, 'stroke')).toBe('color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent)')
    expect(declaration(edge, 'stroke-width')).toBe('1')
    // And the hairline is the PANEL's — the same colour with the box-only `1px
    // solid` width prefix stripped, because a path has a `stroke` and no border
    // and the two words are otherwise identical values.
    expect(declaration(edge, 'stroke')).toBe(
      (declaration(panel, 'border') ?? '').replace(/^1px solid /, ''),
    )
  })

  it('carries no backdrop-filter: the 88% mix is what holds the surface, in both themes', () => {
    // REWRITTEN from the mockup's `blur(12px)` assertion. The blur is banned in
    // this build; what replaced it is the mix, and the mix only reads in the light
    // theme because `--v2c-surface` is one of the ten M3 tokens that HAS a light
    // override. So the row asserts the property is absent AND the token is
    // present in both blocks — absence plus a working replacement, never absence
    // alone.
    const shape = cssBlock(chromeCss, '.gv-chrome__shape')
    expect(declaration(shape, 'backdrop-filter')).toBeNull()
    expect(stripComments(chromeCss)).not.toMatch(/backdrop-filter/)
    expect(surfaceInBothThemes()).toBe(true)
  })

  it('the shadow is a `filter` and not a `box-shadow`, both layers', () => {
    // Only a filter follows the painted alpha — a `box-shadow` would cast the
    // RECTANGLE's shadow and leave the notch hanging in the dark.
    const shadow = cssBlock(chromeCss, '.gv-chrome__shape')
    expect(declaration(shadow, 'filter')).toContain('drop-shadow(0 1px 2px var(--v2c-shadow))')
    expect(declaration(shadow, 'filter')).toContain('drop-shadow(0 4px 8px var(--v2c-shadow))')
    expect(declaration(shadow, 'box-shadow')).toBeNull()
  })

  it('is ONE outline and one hairline over it, never a second box', () => {
    mountView()
    // The path's own anatomy is asserted in `GalleryCoreChromeShape`-style suites
    // against the pure function. It cannot be asserted HERE: the outline is built
    // from measured boxes, and happy-dom returns 0×0 for every rect. What IS
    // assertable is that there is exactly one silhouette drawn with two paths.
    const shapes = [...root().querySelectorAll('.gv-chrome__shape')]
    expect(shapes).toHaveLength(1)
    expect(root().querySelectorAll('[data-slot="chrome"]')).toHaveLength(1)
    // A fill and its hairline. A third path would be another box.
    expect(shapes[0]!.querySelectorAll('path')).toHaveLength(2)
    expect([...shapes[0]!.querySelectorAll('path')].map((p) => p.getAttribute('class'))).toEqual([
      'gv-chrome__fill',
      'gv-chrome__edge',
    ])
  })

  it('is `aria-hidden`, unfocusable, and cannot take a press', () => {
    mountView()
    const svg = root().querySelector('.gv-chrome__shape')!

    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('focusable')).toBe('false')
    // If the outline won a press it would cover every toolbar control and every
    // pager button. Read from the sheet: `pointer-events` on the SVG is a
    // declaration, and this build resolves no computed style (file header).
    expect(declaration(cssBlock(chromeCss, '.gv-chrome__shape'), 'pointer-events')).toBe('none')
    // …and the rows it sits under are `auto`.
    expect(declaration(cssBlock(toolbarCss, '.gv-toolbar'), 'pointer-events')).toBe('auto')
    expect(declaration(cssBlock(paginationCss, '.gv-pagination'), 'pointer-events')).toBe('auto')
  })

  it('the toolbar row carries NO surface of its own any more', () => {
    const toolbar = cssBlock(toolbarCss, '.gv-toolbar')

    // The five values moved to the silhouette. What is left on the row is the
    // `1px solid transparent` RING — not an edge to be seen, but the pixel the
    // hairline is painted in.
    expect(declaration(toolbar, 'background')).toBe('transparent')
    expect(declaration(toolbar, 'border')).toBe('1px solid transparent')
    expect(declaration(toolbar, 'border-radius')).toBeNull()
    expect(declaration(toolbar, 'box-shadow')).toBeNull()
    expect(declaration(toolbar, 'backdrop-filter')).toBeNull()
  })

  it('is still a static strip in flow, not a floating overlay', () => {
    const toolbar = cssBlock(toolbarCss, '.gv-toolbar')
    // `position` and `z-index` are absent on purpose, so the row computes to the
    // initial values and still holds above a position-relative FRAME.
    expect(declaration(toolbar, 'position')).toBeNull()
    expect(declaration(toolbar, 'z-index')).toBeNull()
  })

  it('keeps `overflow-x: auto`, so the card scrolls instead of the page', () => {
    const toolbar = cssBlock(toolbarCss, '.gv-toolbar')
    expect(declaration(toolbar, 'overflow-x')).toBe('auto')
    // And the padding that gives the row its inset, which the height arithmetic in
    // `GalleryUiSidebarGeometry` depends on.
    expect(declaration(toolbar, 'padding')).toBe('3px 10px')
  })
})

describe('contract snapshot: surface geometry · the pager joined the chrome, and did not fork it', () => {
  /**
   * The top seam has no surface at all now, and that is the contract rather than an
   * exception to it: it is drawn on the silhouette, in the same path as the toolbar,
   * and a second glass rectangle there would be a second outline — which is exactly
   * the seam-crossing line the change exists to delete.
   */
  it('the top pager paints nothing of its own — it is drawn on the silhouette', () => {
    mountView()
    const card = root().querySelector<HTMLElement>('[data-placement="above-wall"] > .gv-pagination__card')
    expect(card).not.toBeNull()

    const islandRule = cssBlock(
      paginationCss,
      ".gv-pagination[data-placement='above-wall'] > .gv-pagination__card",
    )
    expect(islandRule).not.toBe('')
    for (const property of ['background', 'border', 'box-shadow', 'backdrop-filter', 'border-radius'] as const) {
      expect(declaration(islandRule, property), property).toBeNull()
    }
    // What it DOES declare is the inset the silhouette is measured around, and
    // nothing else — a `padding` that moved would be a second answer to "how wide
    // is the notch".
    expect(declaration(islandRule, 'padding')).toBe('3px 10px')
  })

  it('the standalone pagers are still the floating card, on its own 13px radius', () => {
    mountView()
    // Mounted half: the pager is really rendered in its `below-wall` slot, so the
    // sheet rows below describe a card the DOM actually contains.
    expect(root().querySelector('.gv-pagination[data-placement="below-wall"]')).not.toBeNull()
    // TWO SEAMS WEAR THIS CARD since 2026-11-29: the bar below the wall and the
    // phone's bar above it (`above-wall-phone` — below 600px the chrome and its notch
    // do not exist). They share ONE grouped rule, so this reads the sheet's rule by
    // its first selector; `cssBlock` requires an exact selector followed by `{` and
    // cannot see a list.
    const below = ruleBody(".gv-pagination[data-placement='below-wall']")
    const panel = cssBlock(panelCss, '.gv-panel')
    expect(below, 'the grouped glass rule is not in the sheet').not.toBe('')

    // 13 is the OWNER's number for this card and is deliberately not the siblings':
    // the sidebar card is 14. Asserted as its OWN value, because the list in the
    // next row leaves `border-radius` out on purpose.
    expect(declaration(below, 'border-radius')).toBe('13px')
    // The material is the panel's, word for word.
    expect(declaration(below, 'background')).toBe(declaration(panel, 'background'))
    expect(declaration(below, 'box-shadow')).toBe(declaration(panel, 'box-shadow'))
    // Non-empty, or the two equalities above compare two empty strings.
    expect(declaration(below, 'box-shadow')).toContain('0 1px 2px var(--v2c-shadow)')
  })

  it('the standalone pagers carry the panel\'s material in ONE copy, and no blur', () => {
    const carriers = [
      ...stripComments(paginationCss).matchAll(/([^{}]+)\{([^{}]*v2c-surface\) 88%[^{}]*)\}/g),
    ]
    expect(carriers).toHaveLength(1)

    const selector = (carriers[0] as RegExpMatchArray)[1] as string
    // The LIST, both members: a copy of the glass that grew a third seam would be a
    // second answer to "what is a floating pager made of".
    expect(selector.split(',').map((part) => part.trim())).toEqual([
      ".gv-pagination[data-placement='below-wall']",
      ".gv-pagination[data-placement='above-wall-phone']",
    ])

    const body = (carriers[0] as RegExpMatchArray)[2] as string
    const panel = cssBlock(panelCss, '.gv-panel')
    for (const property of ['background', 'border', 'box-shadow'] as const) {
      expect({ property, got: declaration(body, property) }).toEqual({
        property,
        got: declaration(panel, property),
      })
    }
    // The mockup also compared `backdrop-filter` / `-webkit-backdrop-filter` here.
    // Both are GONE in this build, and the row is rewritten rather than dropped:
    // the blur must appear NOWHERE in the pager sheet, and the surface it replaced
    // must read in both themes.
    expect(declaration(body, 'backdrop-filter')).toBeNull()
    expect(stripComments(paginationCss)).not.toMatch(/backdrop-filter/)
    expect(surfaceInBothThemes()).toBe(true)
    // The shadow stack, token for token, as two declared layers rather than one string.
    expect(body).toContain('0 1px 2px var(--v2c-shadow)')
    expect(body).toContain('0 4px 8px var(--v2c-shadow)')
  })
})

describe('contract snapshot: surface geometry · the card changed, the controls did not', () => {
  it('keeps every control, in the reference\'s own order', () => {
    mountView()
    const groups = [...root().querySelectorAll('[data-slot="toolbar"] [data-group]')].map(
      (group) => group.getAttribute('data-group'),
    )
    // De-duplicated: every control in a group repeats the group's own key.
    const order = [...new Set(groups)]

    // `density` USED TO BE FIRST and is now last of the three geometry controls:
    // the owner reordered the strip on 2026-11-14 («Densité, Per page, Sort, Grid
    // я бы в самый конец убрал»). What this test is for — every control still
    // rides the strip, none moved to the settings page — is what it still asserts;
    // the first element is asserted as the new head of the content run instead of
    // as the old `density`, which would have frozen a decision that has changed.
    expect(order[0]).toBe('folder')
    expect(order).toContain('density')
    expect(order).toContain('sort')
    expect(order).toContain('grid')
    expect(order).toContain('site')
    expect(order[order.length - 1]).toBe('per-page')
  })

  it('leaves the controls\' own box model untouched', () => {
    const btn = cssBlock(toolbarCss, '.gv-btn')
    // The ONE thing that moved is the type, and the owner asked for it: 12px → 14px.
    // Its padding, radius and flex behaviour are still the reference's own, which is
    // what this row is actually about — the font bump was a request about SIZE and
    // must not have dragged the box model along with it.
    expect(declaration(btn, 'padding')).toBe('5px 8px')
    expect(declaration(btn, 'font-size')).toBe('14px')
    expect(declaration(btn, 'border-radius')).toBe('8px')
    expect(declaration(btn, 'flex')).toBe('none')
    expect(declaration(btn, 'flex-grow')).toBeNull()
  })
})
