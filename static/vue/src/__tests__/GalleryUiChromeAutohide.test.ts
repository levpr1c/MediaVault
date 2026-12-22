/**
 * GUARD — the auto-hide bar is wired: state on the root, motion in tokens, and no
 * new reduced-motion block in the stylesheet.
 *
 * The direction rule itself is pinned in `GalleryCoreChromeAutohide.test.ts`,
 * because it is pure. This file is about the THREE places that rule has to reach
 * before a reader can see it, and about the two contracts it must not break:
 *
 *   1. the state is one attribute on the chrome root (`data-hidden`), so the ONE
 *      silhouette is untouched — no second box joins the figure;
 *   2. the motion is two CSS tokens, never an inline duration on the component;
 *   3. the reduced-motion answer is an attribute, NOT a `@media` block, because
 *      `GalleryChrome.css` carries zero of them by contract
 *      (`GalleryUiFxMotionGates.test.ts` pins the per-file count, and its header
 *      is explicit that a new block means a locally re-implemented animation).
 */

import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import GalleryChrome from '../mediavault/views/gallery/ui/GalleryChrome.vue'
import { cssBlock, declaration, readUi, stripComments, stripSfcComments } from './galleryCss'

const CHROME_CSS = readUi('GalleryChrome.css')
const CHROME_VUE = readUi('GalleryChrome.vue')
const HOOK = readUi('use-gallery-chrome-autohide.ts')

describe('auto-hide · where the bar sits while the wall scrolls under it', () => {
  it('is STICKY, not fixed — the wall keeps the space the bar occupies', () => {
    const root = cssBlock(CHROME_CSS, '.gv-chrome')
    expect(declaration(root, 'position')).toBe('sticky')
    // 8px, was 0. The bar pinned flush to the app header, and the owner asked for
    // it «чуть ниже» (2026-11-25); `GalleryChrome.css`'s THE DROP carries the
    // arithmetic and the measurement. The assertion keeps its job — the bar is
    // pinned INSIDE the scroller rather than attached to the viewport.
    expect(declaration(root, 'top')).toBe('8px')
    // `fixed` is the answer that would move the wall: it leaves the flow, and the
    // first tile row would rise by the bar's own 101px + 16px the moment the page
    // stops being at the top.
    expect(root).not.toContain('position: fixed')
  })

  it('is lifted above the wall’s positioned layer, and stays under the sidebar drawer', () => {
    const z = Number(declaration(cssBlock(CHROME_CSS, '.gv-chrome'), 'z-index'))
    // Above `auto` (the wall) because the chrome comes FIRST in the DOM; far below
    // the drawer's 940/950 (`GallerySidebar.css`), which must still cover it.
    expect(z).toBeGreaterThan(0)
    expect(z).toBeLessThan(940)
  })
})

describe('auto-hide · the motion is the sheet’s, the state is one attribute', () => {
  it('declares the duration and the clearance in the rule that uses them', () => {
    // The house pattern for a component's own gesture (`GallerySidebar.css:82` is
    // `transition: width 0.16s var(--ease-out)`), and the reason it is not a token:
    // `GalleryUiStyleTokens.test.ts` pins the gallery's view-local block at exactly
    // three tokens so the gallery cannot grow a parallel token layer.
    const root = cssBlock(CHROME_CSS, '.gv-chrome')
    const transition = declaration(root, 'transition') ?? ''
    expect(transition).toContain('transform 200ms')
    // The curve IS the gallery's, read as a token with the literal fallback this
    // build's contract requires.
    expect(transition).toContain('var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1))')
  })

  it('keeps the numbers out of the component’s inline style', () => {
    // "Durations belong in the gallery's own config, not inline": the component
    // writes `--gv-chrome-height` / `--gv-chrome-panel` / `--gv-chrome-transition`
    // and nothing about this slide.
    expect(stripSfcComments(CHROME_VUE)).not.toContain('200ms')
    expect(stripSfcComments(CHROME_VUE)).not.toContain('transition-duration')
  })

  it('slides by its own height plus the shadow clearance, and leaves the tab order', () => {
    const away = cssBlock(CHROME_CSS, ".gv-chrome[data-hidden='true']")
    expect(declaration(away, 'visibility')).toBe('hidden')
    const transform = declaration(away, 'transform') ?? ''
    expect(transform).toContain('translateY')
    expect(transform).toContain('-100%')
    // The silhouette carries `0 4px 8px`, which reaches 12px below its box; stopping
    // at `-100%` would leave its lit edge on the scroller's top.
    expect(transform).toContain('- 16px')
    // Visibility flips at the END of the slide on the way out, so the bar stays whole
    // for the whole transition; the base rule's `0s` delays bring it back at once.
    expect(declaration(away, 'transition-delay')).toBe('0s, 200ms')
  })

  it('answers reduced motion with an attribute, and adds no @media block', () => {
    const clean = stripComments(CHROME_CSS)
    expect(clean).not.toContain('@media (prefers-reduced-motion')
    expect(declaration(cssBlock(CHROME_CSS, ".gv-chrome[data-motion='reduce']"), 'transition')).toBe(
      'none',
    )
  })
})

describe('auto-hide · the component and its hook', () => {
  it('binds the state and the preference on the ONE chrome root', () => {
    expect(CHROME_VUE).toContain(':data-hidden="chromeHidden ? \'true\' : \'false\'"')
    expect(CHROME_VUE).toContain(':data-motion="reduceMotion ? \'reduce\' : undefined"')
    expect(CHROME_VUE).toContain('useGalleryChromeAutohide(root)')
    // The silhouette is still one `<svg>` and the state is still an attribute on
    // the same element — the invariant `chrome-shape.ts` exists to keep.
    expect(CHROME_VUE.match(/<svg\s+class="gv-chrome__shape"/g)).toHaveLength(1)
  })

  it('finds the scroller by reading computed overflow, and never by width or class name', () => {
    // Since 2026-12-08 the walk lives in `scroll-container.ts` and this hook asks
    // it one question (`scrollSourceOf`), so the phone's DOCUMENT scroller and the
    // desktop's element scroller are the same code path here.
    expect(HOOK).toContain('scrollSourceOf(')
    expect(HOOK).toContain('source.subscribe(onScroll)')
    expect(HOOK).toContain('unsubscribe?.()')
    // Naming the shell's container would hard-code a class the gallery does not own;
    // sniffing the viewport is banned project-wide and asserted absent by 12 suites.
    // Read as CODE: this file's prose names both in order to forbid them.
    const code = stripSfcComments(HOOK)
    expect(code).not.toContain('mv-main')
    expect(code).not.toContain('innerWidth')
    expect(code).not.toContain('innerHeight')
  })
})

describe('auto-hide · a page change still opens the new page from the top', () => {
  it('scrolls the container to its own top instead of asking scrollIntoView', () => {
    // Every "put the chrome at the top" call is poisoned by the sticky bar: a pinned
    // bar is already visible (so scrollIntoView is a no-op), its `offsetTop` reads as
    // the scrollport top, and a hidden one is measured through its transform.
    // `scrollTop = 0` is the one destination nothing can taint.
    const pagination = readUi('GalleryPagination.vue')
    const code = stripSfcComments(pagination)
    expect(code).not.toContain('scrollIntoView')
    expect(code).not.toContain('offsetTop')
    // `reset()` is `scrollTop = 0` (element) or `window.scrollTo` (the phone's
    // document scroller) behind one call — see `scroll-container.ts`.
    expect(code).toContain('scrollSourceOf(document.querySelector<HTMLElement>(CHROME_SELECTOR))')
    expect(code).toContain('?.reset()')
    // The receipts live in the file that changed, not only in this suite.
    expect(pagination).toContain('1437.5 → 1437.5')
    expect(pagination).toContain('1439, not 16')
  })

  it('finds the scroller by computed overflow and never by the shell’s class name', () => {
    const helper = stripSfcComments(readUi('scroll-container.ts'))
    expect(helper).toContain('overflowY')
    expect(helper).toContain('SCROLLS_Y')
    expect(helper).not.toContain('mv-main')
    expect(helper).not.toContain('innerWidth')
  })
})

describe('auto-hide · mounted, the root really carries the state', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mockMotion(reduce: boolean): void {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: reduce && query.includes('prefers-reduced-motion'),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    )
  }

  it('starts visible, and adds no motion attribute when motion is allowed', async () => {
    mockMotion(false)
    const wrapper = mount(GalleryChrome)
    await nextTick()
    const root = wrapper.get('[data-slot="chrome"]')
    expect(root.attributes('data-hidden')).toBe('false')
    expect(root.attributes('data-motion')).toBeUndefined()
    wrapper.unmount()
  })

  it('publishes the preference as data-motion="reduce" when the reader asked for it', async () => {
    mockMotion(true)
    const wrapper = mount(GalleryChrome)
    await nextTick()
    expect(wrapper.get('[data-slot="chrome"]').attributes('data-motion')).toBe('reduce')
    wrapper.unmount()
  })
})
