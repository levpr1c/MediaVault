/**
 * The pager's two seams — the top one, drawn on the chrome silhouette, and the card
 * below the wall.
 *
 * ── WHAT CHANGED, AND WHAT THIS FILE IS FOR ───────────────────────────────────
 * Both pagers were the last chrome with no surface, then both were given the glass the
 * rest of the chrome wears — in two DIFFERENT shapes:
 *
 *   * `pagination-below` is a fourth floating card, so it is the same card: the same
 *     surface, hairline, blur and shadow as the header pill and the panel — but NOT
 *     the same radius. Its own is `13px`, the owner's number for this bar, and the
 *     pill's 28 and the sidebar card's 14 are both untouched beside it.
 *   * `pagination-above` had been an "island" — a 20px pill straddling the toolbar
 *     card's bottom edge on a 2px negative margin, with the toolbar card's own 1px
 *     bottom border crossing the seam above it. It is now part of the SILHOUETTE
 *     (`GalleryChrome.vue`): one filled outline whose concave bezier notch is the
 *     lower part of the toolbar's own shape. It has no surface of its own to be a
 *     fourth treatment of, because the toolbar's own path IS its surface.
 *
 * That is why the shape assertions here moved rather than changed value. There is no
 * radius to derive from a height any more, no overlap token to spend once and no
 * negative margin to tune backwards: the outline is one closed path, and
 * `chrome-shape.spec.ts` owns its anatomy.
 *
 * One component still fills both seams from one store. Nothing here forks a second
 * pager, and the `data-slot` names the geometry script and the other specs probe by
 * are still published.
 *
 * ── WHAT happy-dom CAN AND CANNOT ANSWER, AND HOW THE FILE IS SPLIT ───────────
 * Measured, not assumed:
 *
 *   * It DOES evaluate `@media` against its own 1024×768 window. That is the opposite
 *     of what `sidebar-geometry.spec.ts` records for the drawer block, and it is not a
 *     contradiction: the drawer gate is `max-width: 599.98px` and 1024 is outside it,
 *     while this file's gate is `min-width: 860px` and 1024 is inside it. So the
 *     MOUNTED tree is the EXPANDED cascade — `.gv-pagination__numbers` computes
 *     `display: flex` and the step label computes `position: static` here. Those two
 *     are asserted computed, because they are the expanded state's real answers.
 *   * It does NOT resolve `color-mix()`. `background` and `border` come back as the
 *     empty string on the card below, so an equality between them would compare `""`
 *     to `""` and pass for the wrong reason. Those are compared AS TEXT in the authored
 *     sheet, which is the only place they exist.
 *
 * The COMPACT state is therefore asserted from the sheet and not from the DOM: at
 * 1024px wide the compact block is simply not the cascade here, and a mounted assertion
 * for it would be a test of happy-dom's default window rather than of the stylesheet.
 *
 * ── AND THE BOXES ─────────────────────────────────────────────────────────────
 * Nothing in this file asserts a rectangle. `happy-dom` computes no layout, and
 * `sidebar-geometry.spec.ts` pins that every rect here is 0×0 — so an overlap or a fit
 * asserted against them would pass no matter what the CSS said. The measured figures are
 * recorded in `MEASURED` below and were read in a real engine (Chromium, at the five
 * widths the geometry script uses). `scripts/verify-overlay-geometry.mjs` is the
 * runnable half of this contract and still exits non-zero on a regression.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, readUi, stripComments } from './galleryCss'

const paginationCss = readUi('GalleryPagination.css')
const paginationVue = readUi('GalleryPagination.vue')

/**
 * Flow and box figures read in Chromium against the running dev server. Each is a real
 * value from a real engine; this project's rule is that a comment may only assert what
 * a test or a recorded measurement covers, so they are recorded HERE rather than
 * asserted from 0×0 rects.
 */
const MEASURED = {
  /**
   * The pager's own card, at both states of `--gv-pager-wide`. The compact pill was
   * 163px with a 1px border and the expanded one 490px with one; the border is now the
   * silhouette's hairline rather than the card's, so each is 2px narrower and its
   * interior box is unchanged.
   *
   * `widest` is the same card on the worst window — pages 6 and 7 of 42, the only two
   * carrying both ellipses. It is recorded because the notch has to fit THAT, not the
   * resting one: at page 1 the window is 268px and the card 442, and on page 6 it is
   * 314 and the card 488.
   */
  card: { compact: 161, expanded: 442, widest: 488, height: 38, numbers: 314, row: 468 },
  /**
   * The BELOW seam's own glass card, which the owner asked to be shrunk to the size of
   * the switcher rather than left spanning the wall. Measured in Chromium at 1920 with
   * the sidebar open: 1612 × 72 before, 444 × 40 after, against the above seam's
   * 442 × 38 — the 2px on each axis is the below card's own 1px hairline, which the
   * silhouette carries for the other one.
   */
  belowCard: { before: { width: 1612, height: 72 }, after: { width: 444, height: 40 } },
  /** The glass either side of that box, which `GalleryChrome.vue` adds as `NOTCH_MARGIN`. */
  notchMargin: 32,
  /**
   * The notch, and the chrome around it. 54 = `SHOULDER_DROP 10 + the pager's own 38 +
   * NOTCH_PAD_BOTTOM 6`, and 95 = the 41px panel plus that. Width-independent,
   * because the pager's HEIGHT is the same at 320px as at 1920px.
   *
   * Re-derived for the owner's third pass, which is why `CORNER` is here but NOT in the
   * sum any more: a corner radius does not need height of its own, since the arc curves
   * inward inside the depth the pager already occupies. `notchMargin` below is what buys
   * it instead — the pager sits that far inside each wall, so the arcs never reach it —
   * and the cross-check is the last row of this block rather than the depth arithmetic.
   */
  notch: {
    transition: 26,
    shoulderDrop: 10,
    depth: 54,
    chrome: 95,
    panel: 41,
    corner: 14,
    pad: 6,
  },
  /** Both sides of the breakpoint, with the page at the worst-case window. */
  below: { viewport: 859, state: 'compact', cardWidth: 161, wall: 551 },
  above: { viewport: 860, state: 'expanded', cardWidth: 442, wall: 552 },
  /** The wall's width above the drawer gate, which the line is derived from. */
  sidebarColumn: 276,
  mainPadding: 32,
} as const

/** Comments carry braces in this project's prose, so they go before any brace scan. */
const sheet = paginationCss.replace(/\/\*[\s\S]*?\*\//g, '')

interface Rule {
  readonly selector: string
  readonly body: string
  /** The enclosing at-rule's prelude, or `''` for a top-level rule. */
  readonly media: string
}

/**
 * Every `selector { body }` pair, flattened, each tagged with the at-rule it sits in
 * (so `''` for the base cascade). DESCENDS into `@media`, because the compact and
 * expanded halves of this file are entirely a question of WHICH BLOCK a declaration
 * is in, and a flat scan that does not descend hands back the whole `@media` as one
 * opaque rule whose selector is `@media (min-width: 860px)` and whose body is every
 * rule inside it — which reads as "the block contains no `.gv-pagination__numbers`"
 * and is exactly the bug this parser shape was rewritten for.
 *
 * `@keyframes` bodies are skipped: their prelude starts with `@` and they declare
 * nothing this file reads.
 */
function parse(from: number, stop: number, media: string, out: Rule[]): void {
  let start = from
  for (let i = from; i < stop; i += 1) {
    if (sheet[i] !== '{') continue
    const prelude = sheet.slice(start, i).trim()
    // Walk to this block's own closing brace rather than counting globally, so a
    // nested block cannot close it early.
    let depth = 1
    let j = i + 1
    while (j < stop && depth > 0) {
      if (sheet[j] === '{') depth += 1
      else if (sheet[j] === '}') depth -= 1
      j += 1
    }
    const end = j - 1
    if (prelude.startsWith('@media')) parse(i + 1, end, prelude, out)
    else if (!prelude.startsWith('@')) {
      out.push({ selector: prelude, body: sheet.slice(i + 1, end), media })
    }
    start = j
    i = j - 1
  }
}

const PARSED: readonly Rule[] = (() => {
  const out: Rule[] = []
  parse(0, sheet.length, '', out)
  return out
})()

/** The base cascade — every rule outside an at-rule. */
const baseRules: readonly Rule[] = PARSED.filter((rule) => rule.media === '')

/** The expanded state's rules: those inside `@media (min-width: <width>px)`. */
function expandedRules(width = 860): readonly Rule[] {
  return PARSED.filter((rule) => rule.media === `@media (min-width: ${width}px)`)
}

/** The base-cascade body of every rule naming `selector`, joined. */
function base(selector: string): string {
  return baseRules
    .filter((rule) =>
      rule.selector
        .split(',')
        .map((part) => part.trim())
        .includes(selector),
    )
    .map((rule) => rule.body)
    .join('\n')
}

/** One declaration's value, whitespace-collapsed, or `null` when it is not declared. */
function declaration(body: string, property: string): string | null {
  const match = new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;]+)`).exec(body)
  return match === null ? null : (match[1] as string).replace(/\s+/g, ' ').trim()
}

/** The `@media (min-width: …)` widths this sheet declares, in order. */
function mediaWidths(): readonly string[] {
  return [...sheet.matchAll(/@media \(min-width: (\d+)px\)/g)].map((match) => match[1] as string)
}

/**
 * Prose stripped, for the ABSENCE rows only. This file's own comments quote the code
 * they forbid — "a `matchMedia` in this component would have been…" — so a raw scan
 * finds the banned API inside the sentence explaining its absence. `//` is matched
 * whole-line and leading-whitespace-only, never as a bare `//…`, so a `//` inside a
 * string is not eaten; this is the conservative direction, since a leftover comment
 * can only make an absence assertion stricter.
 */
function stripProse(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/[^\n]*$/gm, '')
}

let wrapper: VueWrapper | null = null

// The store fires `load()` from its setup body; without a stub every `mountView`
// starts a real request that outlives the test.
beforeEach(() => {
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
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

/**
 * 1260 rows, so `pageCount` is 42 and every "7 of 42" row below has something to
 * read. The mockup got this from its seed; the demo seed is CUT here and the
 * store starts EMPTY (`load()` is stubbed), and `GalleryPagination` is
 * `v-if="store.paginationVisible"` — so without a seeded store both pagers render
 * NOTHING and every assertion below would pass on an empty tree.
 */
const TOTAL = 1260
const PER_PAGE = 30
const PAGES = TOTAL / PER_PAGE

function seed(items = TOTAL): void {
  useGalleryStore().$patch({
    items: Array.from({ length: items }, (_, i) => ({
      path: `row-${i}.jpg`,
      name: `row-${String(i).padStart(4, '0')}.jpg`,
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

function nav(placement: 'above-wall' | 'below-wall'): Element {
  return root().querySelector(`[data-placement="${placement}"]`)!
}

/** The pager's own surface box on a seam — what the silhouette is measured around. */
function card(placement: 'above-wall' | 'below-wall'): Element {
  return nav(placement).querySelector('.gv-pagination__card')!
}

/**
 * `7 / 42` — the compact form's position, as a reader sees it.
 *
 * The `7` stopped being a `<b>` on 2026-11-29: it is a `<select>` of every page (the
 * owner's «место под КОНКРЕТНЫЙ ВЫБОР СТРАНИЦЫ»), so the visible value is the
 * control's own `value` and the `/ 42` beside it is the sibling span. Reading the
 * cluster's `textContent` would collect all forty-two `<option>` labels instead — which
 * is exactly what a live region on that cluster must NOT do, and why the announcement
 * has its own clipped span.
 */
function position(placement: 'above-wall' | 'below-wall'): string {
  const bar = nav(placement)
  const picker = bar.querySelector<HTMLSelectElement>('[data-testid="gallery-page-picker"]')!
  const total = (bar.querySelector('.gv-pagination__compact-total')?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return `${picker.value} ${total}`
}

/* ── 1 · the surface, which is the chrome's and not a fourth treatment ──────── */

describe('pager surface · the below seam wears the glass, the above seam is the glass', () => {
  it('the below seam declares the SAME surface and hairline as the sidebar card', () => {
    // EQUALITY with a live sibling, not a literal. The mockup compared against its
    // `AppHeader.css`, which was not ported; the ported sibling that inherited the
    // role is `.gv-panel` in `GallerySidebar.css`. Comparing declarations rather
    // than restating them is what makes "the same glass" an enforced invariant
    // instead of a claim two files can drift on.
    //
    // The hairline's token moved with the port: `--v2c-accent` was REMOVED from the
    // gallery on 2026-10-11 (it is a token this build's layer does not own — see
    // `GalleryPortTokensAndBackground.test.ts`) and every read now names
    // `--v2c-primary` directly, with the fallback literal the project's contract
    // requires. That is why the expected value below differs from the mockup's.
    const body = base(".gv-pagination[data-placement='below-wall']")
    const panel = cssBlock(readUi('GallerySidebar.css'), '.gv-panel')
    for (const property of ['background', 'border', 'box-shadow'] as const) {
      expect(declaration(body, property), property).toBe(declaration(panel, property))
    }
    expect(declaration(body, 'background')).toBe('color-mix(in srgb, var(--v2c-surface) 88%, transparent)')
    expect(declaration(body, 'border')).toBe(
      '1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent)',
    )
  })

  it('computes no blur at all — the blur was dropped with the ban, and the surface is carried by the 88% mix', () => {
    // REWRITTEN, NOT DELETED. The mockup asserted `backdrop-filter: blur(12px)`
    // here and matched it against `.gv-header`'s. Both halves are gone in this
    // build: `static/vue/src/mediavault/AGENTS.md` bans `backdrop-filter` in the
    // gallery outright, and the mockup's `AppHeader.vue` was not ported — so the
    // equality had nothing to compare against on EITHER side.
    //
    // What replaced it is the SURFACE ITSELF: an 88% `color-mix` over
    // `--v2c-surface`, which is the only one of the ten M3 tokens with a light
    // override in this build's layer (`mediavault/style.css:151-171`), so the card
    // reads in both themes without a fallback literal that would fork the two.
    // That is the assertion now: the mix exists, its token has BOTH theme values,
    // and the property is absent rather than present-and-different.
    const body = base(".gv-pagination[data-placement='below-wall']")
    expect(declaration(body, 'background')).toBe(
      'color-mix(in srgb, var(--v2c-surface) 88%, transparent)',
    )
    expect(declaration(body, 'backdrop-filter')).toBeNull()
    expect(stripComments(paginationCss)).not.toMatch(/backdrop-filter/)

    const style = readFileSync(join(import.meta.dirname, '..', 'mediavault', 'style.css'), 'utf8')
    for (const block of [cssBlock(style, ':root'), cssBlock(style, '[data-theme="light"]')]) {
      expect(block, '--v2c-surface must exist in BOTH themes').toMatch(/--v2c-surface\s*:/)
    }
  })

  it('names the standalone seams by ONE rule, so the glass has a single copy in the file', () => {
    // REWRITTEN 2026-11-29. There are two STANDALONE seams now: the bar below the
    // wall and the phone's bar above it (`above-wall-phone`, mounted by
    // `GalleryView.vue` because below 600px the chrome — and its notch — does not
    // exist). They wear the SAME card, from one grouped selector list, and that is
    // what this row still defends: one copy of the glass, whichever seams wear it.
    const carriers = baseRules.filter(
      (rule) => /background\s*:/.test(rule.body) && /v2c-surface\) 88%/.test(rule.body),
    )
    expect(carriers).toHaveLength(1)
    expect((carriers[0] as Rule).selector.split(',').map((part) => part.trim())).toEqual([
      ".gv-pagination[data-placement='below-wall']",
      ".gv-pagination[data-placement='above-wall-phone']",
    ])
  })

  it('is the ONLY surface in the file, and it carries no backdrop-filter', () => {
    // The mockup's row was "this is the one rule in the file allowed a blur".
    // Rewritten rather than dropped: the property is now BANNED here, so the
    // stronger and still-executable form is one carrier of the 88% mix and zero
    // carriers of the blur. A future edit that re-adds either fails here.
    const carriers = baseRules.filter((rule) => /background\s*:/.test(rule.body) && /v2c-surface\) 88%/.test(rule.body))
    expect(carriers).toHaveLength(1)
    expect((carriers[0] as Rule).selector).toMatch(/data-placement='below-wall'/)
    expect((carriers[0] as Rule).selector).toMatch(/data-placement='above-wall-phone'/)
    expect(baseRules.filter((rule) => /backdrop-filter\s*:/.test(rule.body))).toHaveLength(0)
  })

  it('is the SIZE of the switcher, not the width of the wall — both declarations, not one', () => {
    // `width: auto` alone does nothing here: the nav is a flex ITEM of `.gv-main`, so
    // it is stretched by that column's `align-items` and a `width` declaration is
    // redundant under `stretch`. `align-self: center` alone does nothing either,
    // because the base rule's `width: 100%` still wins the intrinsic sizing. Both are
    // load-bearing, and dropping either puts a 1612px card back on a 1612px wall.
    const body = base(".gv-pagination[data-placement='below-wall']")
    expect(declaration(body, 'width')).toBe('auto')
    expect(declaration(body, 'align-self')).toBe('center')
    // The switcher's own inset, so the two bars are the same box rather than similar.
    // `3px 10px` is what the ABOVE seam's card declares; it was `6px 10px` here.
    expect(declaration(body, 'padding')).toBe(
      declaration(base(".gv-pagination[data-placement='above-wall'] > .gv-pagination__card"), 'padding'),
    )
    // …and the radius is NOT copied from the switcher, because the switcher has none:
    // its corners are the silhouette's 13px top and the notch's 14px bottom. Nor is
    // it copied from a sibling card: 13 is the OWNER's number for this bar, chosen
    // while the header pill is 28 and the sidebar card is 14, and it is asserted as
    // its OWN value here rather than as an equality with either of them.
    expect(declaration(body, 'border-radius')).toBe('13px')
  })

  it('is not 9999px: the README records a standing ban on it over gallery surfaces', () => {
    // Scanned on the COMMENT-STRIPPED sheet: the file's own prose explains the ban, so a
    // raw-text scan would find it quoted inside the sentence explaining it — the exact
    // trap `accessibility-floor.spec.ts` documents.
    expect(sheet).not.toMatch(/9999px/)
  })
})

/* ── 2 · the top seam is the silhouette's notch, and not a box ──────────────── */

describe('pager surface · the above seam has no surface at all', () => {
  it('paints nothing: no fill, no border, no radius, no shadow, no blur', () => {
    mountView()
    // SHEET ONLY. The mockup also read `getComputedStyle` here and accepted `''` as
    // "nothing painted". This build's vitest config does NOT enable `css: true`, so
    // no SFC stylesheet is injected at all and EVERY computed property is `''` —
    // the assertion would compare `''` to `''` and pass on any stylesheet, or on
    // none. The sheet is the only place the declarations exist, so it is the only
    // place the absence can be proven.
    const islandRule = base(".gv-pagination[data-placement='above-wall'] > .gv-pagination__card")
    expect(islandRule).not.toBe('')
    for (const property of ['background', 'border', 'box-shadow', 'backdrop-filter', 'border-radius'] as const) {
      expect(declaration(islandRule, property), property).toBeNull()
    }
  })

  it('keeps only the inset the silhouette is measured around', () => {
    // `GalleryChrome.vue` reads `.gv-pagination__card`'s own box to size the notch. A
    // padding that moved would be a second, independent answer to "how wide is the notch".
    expect(declaration(base(".gv-pagination[data-placement='above-wall'] > .gv-pagination__card"), 'padding')).toBe(
      '3px 10px',
    )
    expect(MEASURED.card.height).toBe(32 + 3 + 3)
  })

  it('sits inside the silhouette, and the silhouette sits inside the toolbar row\'s column', () => {
    mountView()
    // The arrangement that replaced the straddle: the chrome wrapper is their common
    // parent, and NEITHER row is inside the other. `chrome-controls.spec.ts:81` asserts
    // the toolbar is not a descendant of `.gv-pagination`, and this is the same claim
    // from the other side — the top pager is not a descendant of the toolbar either.
    const chrome = root().querySelector('[data-slot="chrome"]')!
    expect(root().querySelectorAll('[data-slot="chrome"]')).toHaveLength(1)
    expect(chrome.querySelector('.gv-toolbar')).not.toBeNull()
    expect(chrome.querySelector('[data-placement="above-wall"]')).not.toBeNull()
    expect(card('above-wall').closest('.gv-toolbar')).toBeNull()
    expect(root().querySelector('.gv-toolbar')!.closest('.gv-pagination')).toBeNull()
  })

  it('the silhouette, not the pager, is what takes the press: the notch never swallows a button', () => {
    mountView()
    // Decoration is `pointer-events: none`, content is `auto`. If the outline won a
    // press every pager button would be dead — the failure a real browser reports
    // as "unreachable" at each control's own centre, at five widths. Read from the
    // SHEET, because this build injects no stylesheets (see the row above); the
    // mockup's `getComputedStyle` read here returned `''` for both sides and could
    // not have distinguished `none` from `auto` in this environment.
    const chromeCss = readUi('GalleryChrome.css')
    expect(cssBlock(chromeCss, '.gv-chrome__shape')).toMatch(/pointer-events:\s*none/)
    expect(cssBlock(paginationCss, '.gv-pagination')).toMatch(/pointer-events:\s*auto/)
  })
})

/* ── 3 · the notch is the shape, and it is sized from the content ───────────── */

describe('pager notch · one silhouette, derived from the pager\'s own box', () => {
  it('the chrome publishes its own seam, and it is the wrapper rather than either row', () => {
    mountView()
    expect(root().querySelectorAll('[data-slot="chrome"]')).toHaveLength(1)
    expect(root().querySelector('[data-slot="chrome"]')!.getAttribute('data-slot')).toBe('chrome')
  })

  it('the notch is the pager\'s measured width plus its margin, and its depth the anatomy', () => {
    // `MEASURED` is the Chromium record; these are the identities `GalleryChrome.vue`
    // builds the shape from, asserted so a number cannot drift from its own derivation.
    // The depth is stated as the three terms it IS rather than as a literal, because the
    // owner's third pass removed `CORNER` from the sum — a test that only pinned 54
    // would pass with the corner quietly back in it.
    const { notch, card } = MEASURED
    expect(notch.depth).toBe(notch.shoulderDrop + card.height + notch.pad)
    expect(notch.depth).toBe(54)
    expect(notch.chrome).toBe(notch.panel + notch.depth)
    expect(notch.chrome).toBe(95)
    expect(card.expanded).toBe(442)
    expect(card.compact).toBe(161)
  })

  it('the top seam spends NO extra gap below the pager, and the token it needed is gone', () => {
    // The gap used to be `calc(8px + var(--gv-chrome-below))` — `CORNER + NOTCH_SLACK`,
    // there to hold the READOUT clear of the notch's bottom corners. The owner removed
    // the readout, so the gap, the token and the seam's own `gap` declaration all go
    // with it: a token nothing reads is a second answer to a question with no consumer.
    expect(declaration(base(".gv-pagination[data-placement='above-wall']"), 'gap')).toBeNull()
    // Scanned on the COMMENT-STRIPPED sheet, for the reason the 9999px row above records:
    // this file's own tombstone names the token in the sentence explaining its removal,
    // and a raw scan would find it quoted inside that sentence.
    expect(sheet).not.toMatch(/--gv-chrome-below/)
    expect(stripProse(paginationVue)).not.toMatch(/gv-chrome-below/)
    // What replaced the gap is the anatomy itself, stated as the two terms it is. The
    // card's bottom edge is `pad` above the notch's bottom edge, and nothing else in the
    // seam is sized from the silhouette.
    expect(MEASURED.notch.depth - MEASURED.notch.shoulderDrop - MEASURED.notch.pad).toBe(
      MEASURED.card.height,
    )
    // …and the below seam keeps the plain ladder value, so the two are not one answer.
    expect(declaration(base('.gv-pagination'), 'gap')).toBe('8px')
  })

  it('the card clears the bottom corners HORIZONTALLY, which is the whole of the change', () => {
    // `CORNER` left the depth sum, so the card's bottom edge is 6px above the notch's
    // bottom — and the corner arcs now BEGIN 14px above it, 8px up INSIDE the card's own
    // last row. Vertically they overlap; nothing about the slack keeps them apart any
    // more, and the old claim ("`CORNER` above it is where the curves begin") is exactly
    // inverted. What separates them is X: the card is `notchMargin/2` inside each wall
    // and the arcs reach `corner` in, so the two x-ranges are disjoint while
    // `corner <= notchMargin/2`. That is why `GalleryChrome.vue` writes the clamp rather
    // than the literal 14, and this is the row that says so from the recorded numbers.
    const { notch, notchMargin } = MEASURED
    expect(notch.pad).toBe(6)
    // The arcs' vertical band really does reach up past the card's own bottom edge…
    expect(notch.corner).toBeGreaterThan(notch.pad)
    // …so the separation has to be horizontal, and it is, by 2px.
    expect(notch.corner).toBeLessThanOrEqual(notchMargin / 2)
    expect(notchMargin / 2 - notch.corner).toBe(2)
  })

  it('there is no overlap token left to spend, and nothing is declared twice', () => {
    // The 2px negative margin is gone because there is no longer a second box to tuck
    // under: the notch is part of the same outline. A leftover token would be a second
    // answer to a question that no longer exists.
    expect(paginationCss).not.toMatch(/--gv-island-overlap/)
    expect(paginationCss).not.toMatch(/margin-top:\s*calc\(0px -/)
  })
})

/* ── 4 · compact at rest, expanded on a wide viewport, and CSS-only ──────────── */

describe('pager states · compact `⟨ 7 / 42 ⟩` at rest, the full row when there is room', () => {
  it('declares the breakpoint once and the `@media` literal agrees with it', () => {
    // A custom property is NOT resolved in an `@media` condition, so the line is
    // written out. This is the assertion that stops the two copies drifting — and it
    // is still ONE line: the strip's page field arrives with the numbers, because the
    // notch's measured worst case leaves 30px of slack at 860 (see
    // `GalleryPaginationJump.test.ts`). A second line here would be a band with a
    // number row and no field.
    const declared = declaration(base('.gv-pagination'), '--gv-pager-wide')
    expect(declared).toBe('860px')
    expect(mediaWidths()).toEqual(['860'])
    expect(expandedRules(860).length).toBeGreaterThan(0)
  })

  it('COMPACT is the base cascade: the numbers off, the shorthand on', () => {
    expect(declaration(base('.gv-pagination__numbers'), 'display')).toBe('none')
    expect(declaration(base('.gv-pagination__compact'), 'display')).toBe('flex')
  })

  it('EXPANDED is the block: the numbers on, the shorthand off', () => {
    const block = expandedRules(860)
    const bodyOf = (selector: string): string =>
      block
        .filter((rule) =>
          rule.selector
            .split(',')
            .map((part) => part.trim())
            .includes(selector),
        )
        .map((rule) => rule.body)
        .join('\n')

    // Non-empty first, or the declarations below are read out of an absent rule.
    expect(bodyOf('.gv-pagination__numbers')).not.toBe('')
    expect(declaration(bodyOf('.gv-pagination__numbers'), 'display')).toBe('flex')
    expect(declaration(bodyOf('.gv-pagination__compact'), 'display')).toBe('none')
    // The step label comes back into flow, which is what restores `Prev` and `Next`.
    expect(declaration(bodyOf('.gv-pagination__step-label'), 'position')).toBe('static')
    expect(declaration(bodyOf('.gv-pagination__step-label'), 'clip-path')).toBe('none')
  })

  it('hides the numbers with `display: none`, so they leave the tab order too', () => {
    // `visibility` would leave 18 buttons reachable and invisible; `opacity` would
    // leave them clickable through the notch. Only `display` takes them out of both.
    const numbers = base('.gv-pagination__numbers')
    expect(declaration(numbers, 'visibility')).toBeNull()
    expect(declaration(numbers, 'opacity')).toBeNull()
    expect(declaration(numbers, 'position')).toBeNull()
  })

  it('is CSS-ONLY: no JS media query anywhere in the component', () => {
    // The build permits exactly one JS media query, `(hover: hover) and (pointer: fine)`.
    // A `matchMedia` here would put a viewport listener on the click path of every
    // pager control for a difference one container's `display` already makes — and
    // the SFC is where it would have to live, which is what this scans.
    expect(stripProse(paginationVue)).not.toMatch(/matchMedia/)
    expect(stripProse(paginationVue)).not.toMatch(/innerWidth|resize/)
    // The markup is unconditional: both forms exist at every width and CSS picks one.
    const view = mountView()
    expect(view.find('.gv-pagination__compact').exists()).toBe(true)
    expect(view.find('.gv-pagination__numbers').exists()).toBe(true)
  })

  it('keeps the word `Prev`/`Next` in the ACCESSIBILITY TREE while hiding it visually', () => {
    // The `<svg>` is `aria-hidden`, so this span is the button's entire accessible
    // name. `display: none` would have left two buttons announcing nothing; the
    // clip keeps the name and drops the glyph.
    const label = base('.gv-pagination__step-label')
    expect(declaration(label, 'position')).toBe('absolute')
    expect(declaration(label, 'overflow')).toBe('hidden')
    expect(declaration(label, 'clip-path')).toBe('inset(50%)')
    expect(declaration(label, 'display')).toBeNull()
  })

  it('the shorthand is NOT hidden from assistive tech, because nothing else says it', () => {
    mountView()
    // It USED to be `aria-hidden="true"`, on the recorded ground that the
    // `Page 7 of 42 · 1260 items` readout beneath the row announced the same sentence
    // at every width. The owner removed that readout, so the duplicate and the
    // justification went together: this span is now the only place a reader is told
    // the page position at the narrow width.
    expect(nav('above-wall').querySelector('.gv-pagination__compact')!.getAttribute('aria-hidden')).toBeNull()
    expect(stripProse(paginationVue)).not.toMatch(/aria-hidden="true"\s*[^>]*gv-pagination__compact/)
    // And there is no readout left to have replaced it — in EITHER seam, since one
    // component fills both and deleting one copy is not deleting it.
    for (const placement of ['above-wall', 'below-wall'] as const) {
      expect(nav(placement).querySelector('[data-testid="gallery-pagination-readout"]')).toBeNull()
      expect(nav(placement).querySelector('.gv-pagination__meta')).toBeNull()
    }
    // Above `--gv-pager-wide` the shorthand computes `display: none` and leaves the
    // accessibility tree with it, and the number row carries the position there through
    // `aria-current="page"` — so neither state is left without one.
    expect(declaration(expandedRules(860).filter((r) => r.selector.includes('.gv-pagination__compact')).map((r) => r.body).join(''), 'display')).toBe(
      'none',
    )
  })

  it('is still ONE component filling two seams, with both `data-slot` names published', () => {
    mountView()
    const slots = [...root().querySelectorAll('.gv-pagination')].map((el) => el.getAttribute('data-slot'))
    expect(slots).toEqual(['pagination-above', 'pagination-below'])
    expect(root().querySelectorAll('[data-placement="above-wall"]')).toHaveLength(1)
    expect(root().querySelectorAll('[data-placement="below-wall"]')).toHaveLength(1)
  })
})

/* ── 5 · what did NOT change: the navigation and the store ───────────────────────
   The owner's retune deleted the readout, and this section is the record that it
   deleted nothing else: both seams still fill from one store, a number still sets the
   page, and Prev/Next are still natively disabled at the ends. */
describe('pager · the restyle changed nothing a click does', () => {
  it('still renders both controls and the numbers in each seam', () => {
    mountView()
    for (const placement of ['above-wall', 'below-wall'] as const) {
      const bar = nav(placement)
      expect(bar.querySelector('[data-testid="gallery-page-prev"]')).not.toBeNull()
      expect(bar.querySelector('[data-testid="gallery-page-next"]')).not.toBeNull()
      expect(bar.querySelectorAll('.gv-pagination__num').length).toBeGreaterThan(0)
    }
  })

  it('a number still sets the page, and BOTH seams report the same one', async () => {
    const view = mountView()
    const store = useGalleryStore()
    store.setPage(7)
    await view.vm.$nextTick()

    expect(position('above-wall')).toBe('7 / 42')
    expect(position('below-wall')).toBe(position('above-wall'))

    // Exactly one accent per seam, which is the contract the compact chip inherits.
    expect(nav('above-wall').querySelectorAll('[aria-current="page"]')).toHaveLength(1)
    expect(nav('below-wall').querySelectorAll('[aria-current="page"]')).toHaveLength(1)
    expect(nav('above-wall').querySelector('[aria-current="page"]')!.textContent!.trim()).toBe('7')
  })

  it('the compact picker tracks the page it is showing, so it cannot go stale', async () => {
    const view = mountView()
    const store = useGalleryStore()

    store.setPage(1)
    await view.vm.$nextTick()
    expect(position('above-wall')).toBe('1 / 42')

    store.setPage(7)
    await view.vm.$nextTick()
    expect(position('above-wall')).toBe('7 / 42')
  })

  it('Prev and Next still step the store, and are still natively disabled at the ends', async () => {
    const view = mountView()
    const store = useGalleryStore()
    const prev = nav('above-wall').querySelector<HTMLButtonElement>('[data-testid="gallery-page-prev"]')!
    const next = nav('above-wall').querySelector<HTMLButtonElement>('[data-testid="gallery-page-next"]')!

    store.setPage(1)
    await view.vm.$nextTick()
    expect(prev.disabled).toBe(true)

    next.click()
    await view.vm.$nextTick()
    expect(store.page).toBe(2)
    expect(prev.disabled).toBe(false)

    prev.click()
    await view.vm.$nextTick()
    expect(store.page).toBe(1)
    expect(next.disabled).toBe(false)
  })

  it('the MEASURED figures this file relies on are the ones a browser returned', () => {
    // Not decoration: these are the numbers the notch's width and the breakpoint
    // arithmetic in `GalleryChrome.vue` are built from, and the ones
    // `scripts/verify-overlay-geometry.mjs` re-measures at five widths.
    const { card, below, above, notchMargin } = MEASURED

    // The notch carries the pager's box plus its margin on BOTH sides, which is why a
    // button's hover fill never runs onto the silhouette's wall.
    expect(card.expanded + notchMargin).toBe(474)
    expect(card.compact + notchMargin).toBe(193)
    // The card's box is its 32px row plus the padding that keeps it off the walls.
    expect(card.height).toBe(32 + 3 + 3)
    // The worst window: the number row plus the two UNEQUAL steps and the two gaps —
    // `Next` is a character wider than `Prev`, so a symmetric sum is 2px short.
    expect(card.row).toBe(card.numbers + 70 + 72 + 6 * 2)
    expect(card.widest).toBe(card.row + 10 + 10)

    // Both sides of the line. The binding case is the WORST window, not the resting
    // one: at 860px the wall is 552 and the widest notch is 520, which still leaves 32.
    expect(above.wall - (card.widest + notchMargin)).toBe(32)
    expect(above.wall - above.cardWidth).toBe(110)
    expect(below.wall - below.cardWidth).toBe(390)
    expect(card.widest + notchMargin).toBeLessThan(above.wall)
    expect(card.compact).toBeLessThan(320 - MEASURED.mainPadding)
  })

  it('the MEASURED figures this file relies on are the ones a browser returned', () => {
    // Not decoration: these are the numbers the notch's width and the breakpoint
    // arithmetic in `GalleryChrome.vue` are built from, and the ones
    // `scripts/verify-overlay-geometry.mjs` re-measures at five widths.
    const { card, below, above, notchMargin } = MEASURED

    // The notch carries the pager's box plus its margin on BOTH sides, which is why a
    // button's hover fill never runs onto the silhouette's wall.
    expect(card.expanded + notchMargin).toBe(474)
    expect(card.compact + notchMargin).toBe(193)
    // The card's box is its 32px row plus the padding that keeps it off the walls.
    expect(card.height).toBe(32 + 3 + 3)
    // The worst window: the number row plus the two UNEQUAL steps and the two gaps —
    // `Next` is a character wider than `Prev`, so a symmetric sum is 2px short.
    expect(card.row).toBe(card.numbers + 70 + 72 + 6 * 2)
    expect(card.widest).toBe(card.row + 10 + 10)

    // Both sides of the line. The binding case is the WORST window, not the resting
    // one: at 860px the wall is 552 and the widest notch is 520, which still leaves 32.
    expect(above.wall - (card.widest + notchMargin)).toBe(32)
    expect(above.wall - above.cardWidth).toBe(110)
    expect(below.wall - below.cardWidth).toBe(390)
    expect(card.widest + notchMargin).toBeLessThan(above.wall)
    expect(card.compact).toBeLessThan(320 - MEASURED.mainPadding)
  })
})
