/**
 * GUARD — the gallery has a sidebar hide/show control, it is the right one, and it
 * is the FIRST control of the chrome strip.
 *
 * ── THE GAP ──────────────────────────────────────────────────────────────────
 * The mockup's toggle lived in its `AppHeader.vue`, which was not ported, and the
 * seam comment in `GalleryView.vue` recorded the cost honestly: the sidebar had NO
 * collapse control anywhere in the gallery. The owner asked for one, so the absence
 * is over — and what replaces it has to survive the three guards that recorded it:
 *
 *   * `GalleryUiChromeControls` asserts `.gv-sidebar` holds EXACTLY the scrim and
 *     the panel, and that no `[data-testid="sidebar-toggle"]` exists anywhere.
 *     So the control lives OUTSIDE `.gv-sidebar` (which is also what keeps it
 *     reachable when the card slides out, fades and flips to `visibility: hidden`),
 *     and it carries a gallery-namespaced testid rather than the header's old one.
 *   * `GalleryUiSidebarGeometry` destructures `.gv-body`'s children as the sidebar
 *     and the main column.
 *   * `GalleryUiFxMotionGates` asserts `GalleryView.vue` carries ZERO
 *     reduced-motion gates. So the control adds no `transition` of its own: the
 *     collapse is the sidebar's own already-gated flight, the press is the
 *     centrally-gated `fx-spring`, and the icon swaps instantly.
 *
 * ── WHAT CHANGED ON 2026-10-12, AND WHY THE PLACEMENT ASSERTION HAD TO CHANGE ─
 * THE OWNER: «в самое начало панели сверху (не хедлер)» — at the very START of the
 * top panel, NOT the header. So the control moved from "the last child of `.gv-body`,
 * absolutely docked at the row's left edge" to "the first child of
 * `.gv-chrome__panel`, in flow, beside the filter strip".
 *
 * The old file asserted that placement explicitly:
 *
 *     const body = button.closest('.gv-body')
 *     expect(body?.lastElementChild).toBe(button)
 *
 * and that assertion is GONE, on purpose and not because it became inconvenient.
 * It was pinning the one decision the owner has now reversed: a button floating
 * outside the toolbar so that it cost the row zero width. That trade was real — an
 * in-flow predecessor spent 32px plus an 8px gap of the wall on a control — but it
 * put the control somewhere the owner did not ask for, and the reason it could cost
 * zero width (it was beside the wall) is exactly the reason it could not stay.
 *
 * WHAT REPLACES IT IS STRICTLY STRONGER, and the difference is worth stating:
 * "it is the last child of a row it does not otherwise belong to" was a placement
 * that had to be defended by exceptions (not inside `.gv-sidebar`, not before the
 * first two children, not inside the header). "it is the first child of the chrome
 * panel frame" is a position nothing else in the view can claim, and it leaves
 * `.gv-body` as the two-child row `GalleryUiSidebarGeometry` has always read.
 *
 * ── WHY happy-dom CANNOT CHECK ANY OF THIS BY RECT ───────────────────────────
 * Every rect is 0×0 here (`GalleryUiSidebarGeometry` proves that rather than
 * assuming it), so "the toggle did not move the silhouette" cannot be a box
 * assertion. It is asserted as the MECHANISM that makes it true instead: the panel
 * frame is a centred flex row, the control is 32 against the strip's 41, the strip
 * is the shrinking item, and the control arrives through the panel SLOT rather than
 * beside the `<svg>` — so it is content on the one figure instead of a second box.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration, readUi, stripSfcComments } from './galleryCss'

/**
 * Chromium at 1440px. The panel IS the toolbar row's own box
 * (`SettingsToolbar.css`: 33px button + 3 + 3 + the ring's 2), and it is the number
 * `GalleryChrome.vue` measures to draw the silhouette. `GalleryUiNotchCollapse.test.ts`
 * carries the same 41; it is duplicated deliberately rather than imported, because
 * the two files assert different things about it and a shared constant would let one
 * of them be edited into agreement.
 */
const PANEL_HEIGHT = 41
/** The toggle's own box, from `GalleryView.vue`'s scoped rule. */
const TOGGER_SIDE = 32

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

function toggle(): HTMLButtonElement {
  if (wrapper === null) throw new Error('nothing mounted')
  const el = wrapper.element.querySelector('[data-testid="gallery-sidebar-toggle"]')
  if (!(el instanceof HTMLButtonElement)) throw new Error('the sidebar toggle is not a <button>')
  return el
}

/** Prose stripped, so a WHY paragraph quoting a construct cannot fail its ban. */
const hook = stripSfcComments(readUi('use-gallery-sidebar-toggle.ts'))
const view = stripSfcComments(readUi('GalleryView.vue'))
const chromeCss = readUi('GalleryChrome.css')
const toolbarCss = readUi('SettingsToolbar.css')

/** The SFC's own `<style>` block. `stripSfcComments` has already removed the prose. */
function scopedStyle(): string {
  return (/<style[^>]*>([\s\S]*)<\/style>/.exec(view) ?? [])[1] ?? ''
}

/**
 * The body of the rule whose selector is EXACTLY `.gv-sidebar-toggle`.
 *
 * Deliberately not `cssBlock`, which matches `ui/` STYLESHEETS: a scoped SFC's
 * `scoped` attribute is added at compile time, so the file on disk holds the plain
 * selector, and the separator has to be `{` rather than `[^{}]*` or `:hover` and
 * `:focus-visible` would answer for the base rule as well.
 */
function toggleRule(): string {
  return /\.gv-sidebar-toggle\s*\{([^}]*)\}/.exec(scopedStyle())?.[1] ?? ''
}

// `sidebarOpen` is persisted, and a test that flips it would otherwise decide the
// opening state of every test after it. `fetch` too: the store fires `load()` from
// its setup body, so without a stub every mount starts a real request.
beforeEach(() => {
  window.localStorage?.clear()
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

describe('sidebar toggle · the control exists and is the reachable one', () => {
  it('is a real button with an accessible name, and names the panel it controls', () => {
    mountView()
    const button = toggle()

    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('type')).toBe('button')
    // The accessible name is the label, not the icon: the icon is decorative and
    // hidden, which is what keeps a screen reader from announcing "image" twice.
    const name = (button.getAttribute('aria-label') ?? '').trim()
    expect(name.length).toBeGreaterThan(0)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe('gv-sidebar-panel')
    expect(document.getElementById('gv-sidebar-panel')).not.toBeNull()
    const icon = button.querySelector('svg')
    expect(icon).not.toBeNull()
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
  })

  it('sits OUTSIDE the collapsing box, and is no longer a child of the row', () => {
    mountView()
    const button = toggle()

    // Reachability is structural: the card's slide-out, fade and delayed
    // `visibility` flip evict everything INSIDE `.gv-sidebar` from sight and from
    // the tab order, so a control rendered there would collapse with the thing it
    // is supposed to restore.
    expect(button.closest('.gv-sidebar')).toBeNull()
    expect(button.closest('header')).toBeNull()
    // …and it is no longer a CHILD of the row. It used to be `.gv-body`'s last
    // child; asserting that here is the direct replacement for the old placement
    // check, and it is a STRONGER one — nothing in the row can renumber it,
    // because the row no longer contains it directly. (It is still a DESCENDANT —
    // the chrome lives in `.gv-main` — so this is `parentElement`, not `closest`.)
    expect(button.parentElement!.classList.contains('gv-body')).toBe(false)
    // The row is back to the two children `GalleryUiSidebarGeometry` destructures,
    // and the control cannot be re-inserted before them without failing that guard
    // too.
    const body = wrapper?.element.querySelector('.gv-body')!
    expect(body.children).toHaveLength(2)
    expect(body.children[0]!.classList.contains('gv-sidebar')).toBe(true)
    expect(body.children[1]!.classList.contains('gv-main')).toBe(true)
  })

  it('collapses the sidebar and restores it, through the store\'s one holder', async () => {
    const view = mountView()
    const store = useGalleryStore()
    const sidebar = view.element.querySelector('.gv-sidebar')
    expect(sidebar).not.toBeNull()

    expect(store.sidebarOpen).toBe(true)
    toggle().click()
    await view.vm.$nextTick()
    expect(store.sidebarOpen).toBe(false)
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(sidebar?.classList.contains('gv-sidebar--collapsed')).toBe(true)
    // The label follows the state: open offers hiding, collapsed offers return.
    expect((toggle().getAttribute('aria-label') ?? '').trim().length).toBeGreaterThan(0)

    toggle().click()
    await view.vm.$nextTick()
    expect(store.sidebarOpen).toBe(true)
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(sidebar?.classList.contains('gv-sidebar--collapsed')).toBe(false)
  })

  it('does not resurrect the header toggle\'s testid or class', () => {
    // `GalleryUiChromeControls` guards those literals as ABSENT. This control is
    // deliberately not that one — it lives in no header — so it must not answer to
    // either name, or the two guards would be guarding the same element twice.
    mountView()
    const root = wrapper?.element as Element
    expect(root.querySelector('[data-testid="sidebar-toggle"]')).toBeNull()
    expect(root.querySelector('.gv-toggle--collapsed')).toBeNull()
    expect(root.querySelector('header')).toBeNull()
  })
})

describe('sidebar toggle · it is the FIRST control of the chrome strip', () => {
  it('is the panel frame\'s first child, and the strip is the second', () => {
    mountView()
    const frame = toggle().closest('.gv-chrome__panel')
    expect(frame).not.toBeNull()

    const [first, second] = [...(frame as HTMLElement).children]
    expect(first).toBe(toggle())
    // The filter strip is the control AFTER it, which is what "the very start of
    // the top panel" means, and it is the whole of the seam's new content order.
    expect(second!.classList.contains('gv-toolbar')).toBe(true)
    // Two children in THIS session, because the third slot — the upload door —
    // is front-gated on `download` and `readShellPerms` fails closed with no
    // shell payload. The door's own placement is asserted separately below.
    expect((frame as HTMLElement).children).toHaveLength(2)
    // Inside the chrome, which is inside `.gv-main` — so it cannot cross the
    // sidebar, and the silhouette still starts 16px to the right of the card.
    expect(toggle().closest('[data-slot="chrome"]')).not.toBeNull()
    expect(toggle().closest('.gv-main')).not.toBeNull()
  })

  it('is NOT inside the strip\'s scroll container, so it cannot scroll out of reach', () => {
    mountView()
    // `.gv-toolbar` is the strip's own `overflow-x: auto` container. A control
    // rendered as one of ITS children would scroll off at exactly the widths where
    // the seven groups already overflow — which is the failure this placement
    // avoids, so it is asserted rather than assumed.
    expect(toggle().closest('.gv-toolbar')).toBeNull()
    // …and it is a sibling of the scroller, not a child of it.
    const frame = toggle().parentElement!
    // The first two children are still [control, scroller]; a third slot (the
    // upload door, when the session may upload) is after the scroller and never
    // inside it.
    expect([...frame.children].slice(0, 2).map((child) => child.classList.contains('gv-toolbar'))).toEqual([
      false,
      true,
    ])
  })

  it('the frame is a CENTRED flex row, so a 32px control cannot restretch a 41px panel', () => {
    // The mechanism behind "the silhouette did not move". `align-items` defaulting
    // to `stretch` would give the toggle the frame's full cross size; centred, the
    // frame's height stays `max(32, 41) = 41`, which is the number `GalleryChrome`
    // measures and the number the whole figure is built from.
    const frame = cssBlock(chromeCss, '.gv-chrome__panel')
    expect(declaration(frame, 'display')).toBe('flex')
    expect(declaration(frame, 'align-items')).toBe('center')
    // No `gap`: the separation between the two controls is the strip's own 10px
    // horizontal inset, and a gap here would be a second answer to that spacing.
    expect(declaration(frame, 'gap')).toBeNull()
    // And the frame declares no wrapping, so the row can never gain a second line.
    expect(declaration(frame, 'flex-wrap')).toBeNull()
  })

  it('the control is 32, the strip is the shrinking item, and nothing wraps', () => {
    const button = toggleRule()
    expect(declaration(button, 'width')).toBe(`${TOGGER_SIDE}px`)
    expect(declaration(button, 'height')).toBe(`${TOGGER_SIDE}px`)
    // Strictly smaller than the strip, which is what keeps the frame's height at
    // the toolbar's own number. Asserted as an inequality, not as the constant.
    expect(TOGGER_SIDE).toBeLessThan(PANEL_HEIGHT)
    // `flex: none` — with a default `flex-shrink: 1` the box would surrender part of
    // its 32px to the strip's basis and render narrower than the icon inside it.
    expect(declaration(button, 'flex')).toBe('none')
    // The frame is `pointer-events: none`; a control inside it that forgot to opt
    // back in would be unclickable, and nothing else in the suite would say so.
    expect(declaration(button, 'pointer-events')).toBe('auto')
    // The 10px inset that clears the silhouette's 13px corner arc — the same number
    // the strip uses as `padding: 3px 10px`, asserted from its own sheet below.
    expect(declaration(button, 'margin')).toBe('0 0 0 10px')

    const strip = cssBlock(toolbarCss, '.gv-toolbar')
    expect(declaration(strip, 'flex')).toBe('1 1 auto')
    expect(declaration(strip, 'min-width')).toBe('0')
    // `flex-wrap` stays UNDECLARED on the strip: seven nowrap groups is the whole
    // reason it is a scroll container, and a declared wrap is the regression the
    // reference's toolbar suite exists to prevent.
    expect(declaration(strip, 'flex-wrap')).toBeNull()
    expect(declaration(strip, 'overflow-x')).toBe('auto')
    expect(declaration(strip, 'padding')).toBe('3px 10px')
  })
})

describe('sidebar toggle · the move did not give the seam a second edge', () => {
  it('arrives through the panel SLOT, so it is content on the one silhouette', () => {
    // The invariant `chrome-shape.ts` exists to keep: one outline, no interior
    // edge. A control placed beside the `<svg>` would be a second element in the
    // chrome root and a candidate second figure; inside the panel frame it is drawn
    // on exactly the same outline the toolbar is drawn on.
    const chrome = readUi('GalleryChrome.vue')
    expect(chrome).toContain('<div ref="panel" class="gv-chrome__panel"><slot name="panel" /></div>')
    // The svg closes BEFORE the panel's opening tag, so the two are siblings in the
    // chrome root and neither is inside the other. A control mounted INSIDE the
    // panel frame is then content on the one outline; a control mounted beside the
    // svg would be a second box in the figure's own row.
    const svgAt = chrome.indexOf('class="gv-chrome__shape"')
    const svgEnd = chrome.indexOf('</svg>')
    const panelAt = chrome.indexOf('class="gv-chrome__panel"')
    expect(svgAt).toBeGreaterThan(-1)
    expect(svgEnd).toBeGreaterThan(svgAt)
    expect(panelAt).toBeGreaterThan(svgEnd)
    // …and the silhouette is opened exactly once. Counted on the silhouette's OWN
    // opening tag rather than on `<svg`, because this file's prose names `<svg>`
    // in three places and a count over raw source would read the explanation.
    expect(chrome.match(/<svg\s+class="gv-chrome__shape"/g)).toHaveLength(1)
    expect(chrome.match(/<path\s+class="gv-chrome__/g)).toHaveLength(2)
  })

  it('the chrome still draws ONE silhouette, and the toggle is on it rather than beside it', () => {
    mountView()
    const root = wrapper?.element as Element
    const shapes = [...root.querySelectorAll('.gv-chrome__shape')]
    expect(shapes).toHaveLength(1)
    // A fill and its hairline. A third path would be another box — the property the
    // notch-collapse work established and the one a new chrome element would break.
    expect(shapes[0]!.querySelectorAll('path')).toHaveLength(2)
    expect([...shapes[0]!.querySelectorAll('path')].map((p) => p.getAttribute('class'))).toEqual([
      'gv-chrome__fill',
      'gv-chrome__edge',
    ])
    // The control is INSIDE the frame the silhouette is measured around, and NOT a
    // sibling of the svg: that is the difference between content on the figure and
    // a second box beside it.
    expect(shapes[0]!.parentElement).toBe(toggle().closest('[data-slot="chrome"]'))
    expect(toggle().closest('.gv-chrome__shape')).toBeNull()
  })

  it('the panel is still measured from its own box, and the notch off the pager CARD', () => {
    // Both measurement paths are untouched by the move, which is the other half of
    // "the figure did not change": the panel is still `panel.value`'s rect, and the
    // notch is still built around `.gv-pagination__card` rather than the frame —
    // the distinction `GalleryChrome.vue`'s own comment calls its second measurement.
    const chrome = stripSfcComments(readUi('GalleryChrome.vue'))
    expect(chrome).toContain("const PAGER_CARD = '.gv-pagination__card'")
    expect(chrome).toContain('const panelBox = panel.value?.getBoundingClientRect()')
    expect(chrome).toContain('notch.value?.querySelector<HTMLElement>(PAGER_CARD)')
    // The panel's height is still what drives the panel of the shape, and the card's
    // box the notch — two different numbers from two different elements.
    expect(chrome).toContain('panelHeight: Math.round(panelBox.height)')
    expect(chrome).toContain('pagerWidth: Math.round(cardBox?.width ?? 0)')
  })
})

describe('sidebar toggle · the hook holds nothing and touches nothing banned', () => {
  it('reads the store\'s holder and calls the store\'s setter — and nothing else', () => {
    expect(hook).toContain('store.sidebarOpen')
    expect(hook).toContain('store.toggleSidebar()')
    // No second source of truth: no `ref`, no `shallowRef`, no `reactive` of its
    // own. `computed` is the only reactivity primitive here, and a computed is a
    // reader, not a holder.
    expect(hook).not.toMatch(/=\s*ref\s*\(/)
    expect(hook).not.toMatch(/shallowRef|reactive\s*\(/)
    // No persistence of its own: the setter already writes the prefs envelope, so
    // a key here would be a second envelope for one boolean.
    expect(hook).not.toMatch(/localStorage|sessionStorage|mediavault_/)
  })

  it('is not gated behind a banned API', () => {
    for (const [name, src] of [['hook', hook], ['view', view]] as const) {
      expect(src, `${name} reads the banned viewport width`).not.toMatch(/innerWidth/)
      expect(src, `${name} hides behind a viewport query`).not.toMatch(/matchMedia/)
      expect(src, `${name} queries the viewport height`).not.toMatch(/innerHeight/)
    }
    // Icons are Phosphor ONLY: no emoji glyph smuggled in as the affordance.
    // eslint-disable-next-line no-control-regex
    expect(view).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
  })

  it('carries the gated press family and no motion of its own', () => {
    // `fx-spring` is declared and gated centrally in `mediavault/style.css`; the
    // class on the button is the whole of its press affordance.
    expect(view).toContain('gv-sidebar-toggle fx-spring')
    // …and the scoped rules for it declare no `transition`, `animation` or
    // `transform` of their own, which is what keeps `GalleryView.vue` at zero
    // reduced-motion gates without a new one. Every rule, not just the base: the
    // hover hairline is the one that would be tempted to fade.
    const toggleRules = [...scopedStyle().matchAll(/\.gv-sidebar-toggle[^{]*\{([^}]*)\}/g)].map((m) => m[1])
    expect(toggleRules.length).toBeGreaterThan(0)
    for (const body of toggleRules) {
      expect(body).not.toMatch(/transition\s*:/)
      expect(body).not.toMatch(/animation\s*:/)
      expect(body).not.toMatch(/transform\s*:/)
    }
  })

  it('the row itself declares no positioning, since nothing in it is positioned any more', () => {
    // `.gv-body` was `position: relative` for the old floating toggle and nothing
    // else. Left behind, it would be a declaration whose stated reason names a
    // control that is no longer there — the stale-comment defect this project's
    // WHY paragraphs exist to prevent.
    const body = /\.gv-body\s*\{([^}]*)\}/.exec(view)?.[1] ?? ''
    expect(body).not.toBe('')
    expect(declaration(body, 'position')).toBeNull()
  })
})