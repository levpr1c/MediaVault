import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createMemoryHistory, type Router } from 'vue-router'
import ComicViewer from '../shared/viewer/ComicViewer.vue'
import ComicReaderView from '../mediavault/views/ComicReaderView.vue'
import { PHONE_VIEWPORT_QUERY } from '../shared/viewer/immersive'
import { createMediaVaultRouter } from '../mediavault/router'
import i18n from '../i18n'
import type { ComicPage } from '../shared/viewer/types'

/* ═══════════════════════════════════════════════════════════════
 * THE READER OWNS THE SCREEN ON A PHONE (2026-11-29)
 *
 * The owner, on his phone: «Тут вообще бы убрать панельку снизу, мб сделать так
 * ЧТОБЫ САЙТ ВООБЩЕ НА ВЕСЬ ЭКРАН ОТКРЫЛСЯ.» — and then, having found the
 * fullscreen control himself, he is NOT asking for a new affordance: he is
 * asking for the READING SURFACE to be the screen.
 *
 * So the four claims this file pins are:
 *
 *   1. on a phone the reader starts with NO chrome — the bottom bar is
 *      retracted and the site header is taken away;
 *   2. the bar comes back on the ONE gesture the reader teaches: an edge swipe
 *      (up from the bottom edge to summon it, down from the top edge to dismiss
 *      it) — and that gesture is vertical, so it cannot be confused with the
 *      horizontal page turn;
 *   3. the fullscreen control is still there, in its place, and still wired;
 *   4. the page area is `100dvh` and carries the safe-area insets.
 *
 * The CSS claims are asserted against the SOURCE: happy-dom has no layout
 * engine, so a computed style would prove nothing about the box.
 * ═══════════════════════════════════════════════════════════════ */

const VIEWER_PATH = join(process.cwd(), 'src/shared/viewer/ComicViewer.vue')
const VIEWER_SRC = readFileSync(VIEWER_PATH, 'utf8')
const READER_PATH = join(process.cwd(), 'src/mediavault/views/ComicReaderView.vue')
const READER_SRC = readFileSync(READER_PATH, 'utf8')

/** The declarations of one selector in an SFC's stylesheet. */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/**
 * The declarations of the RULE that carries the selector — for a selector that
 * shares a rule with others (`,` in the selector list), `cssBlock` cannot see
 * it, because the selector is not followed by `{`.
 */
function cssRuleFor(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp('([^{}]*' + esc + '[^{}]*)\\{([^}]*)\\}'))
  return m ? m[2]! : ''
}

const pages: ComicPage[] = [
  { id: 1, file_path: '/test/01.png', page_number: 1 },
  { id: 2, file_path: '/test/02.png', page_number: 2 },
]

/** Where the reader's phone gate starts in its stylesheet. */
function phoneGateIndex(): number {
  return VIEWER_SRC.indexOf('@media (max-width: 599.98px), (max-height: 599.98px)')
}

/* ─── The viewport, as the platform sees it ─── */
let originalMatchMedia: typeof window.matchMedia | null = null
let originalRect: typeof Element.prototype.getBoundingClientRect | null = null

/** A phone-sized viewport: 390x844, portrait. */
const PHONE_RECT = {
  x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844,
  toJSON: () => ({}),
} as DOMRect

/**
 * Drive the phone breakpoint. The reader and the route ask the SAME question
 * through `shared/viewer/immersive.ts`, and the answer has to be BOTH
 * orientations: a width-only question says «desktop» to a phone held in
 * landscape, and that is the case the owner photographed.
 */
function stubViewport(phone: boolean): void {
  originalMatchMedia = window.matchMedia
  window.matchMedia = ((query: string) => ({
    matches: phone && query === PHONE_VIEWPORT_QUERY,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia

  originalRect = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function rect(): DOMRect {
    return PHONE_RECT
  }
}

function restoreViewport(): void {
  if (originalMatchMedia !== null) {
    window.matchMedia = originalMatchMedia
    originalMatchMedia = null
  }
  if (originalRect !== null) {
    Element.prototype.getBoundingClientRect = originalRect
    originalRect = null
  }
}

beforeEach(() => {
  localStorage.clear()
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  restoreViewport()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  delete document.documentElement.dataset.cvReader
})

function mountViewer(): VueWrapper {
  return mount(ComicViewer, {
    props: { pages },
    global: { plugins: [i18n] },
  })
}

/** The edge swipe: press near an edge of the reader, release past the threshold. */
async function edgeSwipe(wrapper: VueWrapper, from: 'top' | 'bottom', dy: number): Promise<void> {
  const root = wrapper.find('.cv-root').element
  const startY = from === 'bottom' ? 830 : 14
  root.dispatchEvent(new PointerEvent('pointerdown', {
    clientX: 195, clientY: startY, bubbles: true, cancelable: true,
  }))
  window.dispatchEvent(new PointerEvent('pointerup', {
    clientX: 195, clientY: startY + dy, bubbles: true, cancelable: true,
  }))
  await nextTick()
}

describe('the phone is a phone in EITHER orientation', () => {
  it('the query asks for the width breakpoint OR a viewport too short to be a desktop', () => {
    // A width-only question answers «no» to a phone in landscape (844x390).
    expect(PHONE_VIEWPORT_QUERY).toContain('max-width: 599.98px')
    expect(PHONE_VIEWPORT_QUERY).toContain('max-height: 599.98px')
  })

  it('the CSS gate asks the SAME question as the JS one', () => {
    // The defect this pins: the reader's JS said «phone» (immersive, bar
    // retracted) while its CSS said «desktop» (30px controls) — measured at
    // 844x390, where the strip came out 463x44 with 30px buttons. One question,
    // asked twice, with the same answer.
    expect(phoneGateIndex()).toBeGreaterThan(-1)
    expect(READER_SRC).toContain('@media (max-width: 599.98px), (max-height: 599.98px)')
  })
})

describe('on a phone the reader starts with no chrome', () => {
  it('the bottom bar is RETRACTED, not deleted, and the reader says so', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()

    const root = wrapper.find('.cv-root')
    expect(root.attributes('data-cv-immersive')).toBe('true')
    expect(root.attributes('data-cv-chrome')).toBe('hidden')

    // Retracted, not removed: the strip is still in the DOM (the first-frame
    // suite pins that too) and it is moved out of the way and out of reach.
    expect(wrapper.find('.cv-toolbar').exists()).toBe(true)
    const hidden = cssBlock(VIEWER_SRC, ".cv-root[data-cv-chrome='hidden'] .cv-toolbar")
    expect(hidden).toMatch(/opacity:\s*0/)
    expect(hidden).toMatch(/pointer-events:\s*none/)
    expect(hidden).toMatch(/translate\(-50%/)

    wrapper.unmount()
  })

  it('the site header is taken away and the route column owns the screen', async () => {
    stubViewport(true)
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ title: 'Test Comic', pages: [{ page_number: 1, path: '/test/01.png' }] }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const router: Router = createMediaVaultRouter(createMemoryHistory())
    await router.push('/comics/5')
    await router.isReady()
    const wrapper = mount(ComicReaderView, { global: { plugins: [i18n, router] } })
    await flushPromises()
    await nextTick()

    // The seam: while the reader route is open on a phone, `<html>` says so.
    expect(document.documentElement.dataset.cvReader).toBe('open')

    // The site header goes, and the shell's box follows the DYNAMIC viewport.
    const headerRule = cssBlock(READER_SRC, "html[data-cv-reader='open'] .app-header")
    expect(headerRule).toMatch(/display:\s*none/)
    const shellRule = cssBlock(READER_SRC, "html[data-cv-reader='open'] .mv-shell")
    expect(shellRule).toMatch(/height:\s*100dvh/)

    // The reader inside is retracted too.
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('hidden')

    wrapper.unmount()
    expect(document.documentElement.dataset.cvReader).toBeUndefined()
  })

  it('a desktop keeps the bar exactly where it was', async () => {
    stubViewport(false)
    const wrapper = mountViewer()
    await nextTick()

    expect(wrapper.find('.cv-root').attributes('data-cv-immersive')).toBe('false')
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('shown')
    // And the route does not take the site header away on a desktop.
    expect(document.documentElement.dataset.cvReader).toBeUndefined()

    wrapper.unmount()
  })
})

describe('the bar comes back on the edge swipe', () => {
  it('swipe UP from the bottom edge summons the bar', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('hidden')

    await edgeSwipe(wrapper, 'bottom', -60)
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('shown')

    wrapper.unmount()
  })

  it('swipe DOWN from the top edge dismisses it again', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()
    await edgeSwipe(wrapper, 'bottom', -60)
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('shown')

    await edgeSwipe(wrapper, 'top', 60)
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('hidden')

    wrapper.unmount()
  })

  it('a HORIZONTAL flick is a page turn, never the gesture', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()

    const root = wrapper.find('.cv-root').element
    root.dispatchEvent(new PointerEvent('pointerdown', {
      clientX: 195, clientY: 830, bubbles: true, cancelable: true,
    }))
    // 60px across, 30px up: a sideways flick off the bottom edge.
    window.dispatchEvent(new PointerEvent('pointerup', {
      clientX: 255, clientY: 800, bubbles: true, cancelable: true,
    }))
    await nextTick()

    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('hidden')
    wrapper.unmount()
  })

  it('a short drag is not a swipe', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()

    await edgeSwipe(wrapper, 'bottom', -20)
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('hidden')
    wrapper.unmount()
  })

  it('the swipe never opens the lens, and the tap right after still does', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()

    await edgeSwipe(wrapper, 'bottom', -60)
    // A mouse drag leaves a `click` behind on whatever was under it, and that
    // click would open the magnifier — the gesture fighting the tap.
    await wrapper.find('.cv-page-img').trigger('click')
    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(false)

    // The next PRESS clears the swipe's claim, so a genuine tap still zooms.
    wrapper.find('.cv-root').element.dispatchEvent(new PointerEvent('pointerdown', {
      clientX: 195, clientY: 400, bubbles: true, cancelable: true,
    }))
    await wrapper.find('.cv-page-img').trigger('click')
    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(true)

    wrapper.unmount()
  })

  it('the column keeps its bar: the column owns vertical gestures', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Scroll mode"]').trigger('click')
    await nextTick()

    // The bar is the only way OUT of the column (the mode switcher lives in it),
    // so it stays up there even though it is retracted everywhere else.
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('shown')
    wrapper.unmount()
  })
})

describe('the first-use hint teaches the gesture once', () => {
  it('shows on the first phone visit and never again', async () => {
    stubViewport(true)
    const first = mountViewer()
    await nextTick()
    expect(first.find('[data-testid="cv-hint"]').exists()).toBe(true)
    first.unmount()

    const second = mountViewer()
    await nextTick()
    expect(second.find('[data-testid="cv-hint"]').exists()).toBe(false)
    second.unmount()
  })

  it('leaves as soon as the bar it teaches is on screen', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()
    expect(wrapper.find('[data-testid="cv-hint"]').exists()).toBe(true)

    await edgeSwipe(wrapper, 'bottom', -60)
    expect(wrapper.find('[data-testid="cv-hint"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('never appears on a desktop', async () => {
    stubViewport(false)
    const wrapper = mountViewer()
    await nextTick()
    expect(wrapper.find('[data-testid="cv-hint"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('the fullscreen control is untouched', () => {
  it('it exists, it is in the strip, and it is wired to the reader', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()

    const btn = wrapper.find('.cv-tool-btn[aria-label="Full screen"]')
    expect(btn.exists()).toBe(true)

    // The reader's own root is the fullscreen element — the same contract as
    // before this change; the control was never moved.
    const root = wrapper.find('.cv-root').element as HTMLElement & { requestFullscreen?: () => Promise<void> }
    const request = vi.fn().mockResolvedValue(undefined)
    root.requestFullscreen = request

    await btn.trigger('click')
    await nextTick()

    expect(request).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

describe('the bar carries its own way back down', () => {
  it('the dismiss tab exists while the bar is shown and is ABSENT while it is hidden', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()

    // Hidden: no tab — a handle to dismiss something that is not there would be
    // a lie, and the whole strip is off-screen anyway.
    expect(wrapper.find('[data-testid="cv-hide"]').exists()).toBe(false)

    await edgeSwipe(wrapper, 'bottom', -60)
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('shown')
    expect(wrapper.find('[data-testid="cv-hide"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('it is a 44x44 control with a localised name and a visible focus ring', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()
    await edgeSwipe(wrapper, 'bottom', -60)

    const tab = wrapper.find('[data-testid="cv-hide"]')
    // The name comes from the locale (both files carry `mv.viewer.hideChrome`).
    expect(tab.attributes('aria-label')).toBe('Hide controls')
    expect(tab.attributes('title')).toBe('Hide controls')

    const css = cssBlock(VIEWER_SRC, '.cv-hide')
    expect(css).toMatch(/width:\s*44px/)
    expect(css).toMatch(/height:\s*44px/)
    expect(cssBlock(VIEWER_SRC, '.cv-hide:focus-visible')).toMatch(/outline:\s*2px/)
    // It rides on the strip's own edge, not in a corner of the screen.
    expect(css).toMatch(/bottom:\s*100%/)

    wrapper.unmount()
  })

  it('pressing it hides the bar — the action the owner could not find', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()
    await edgeSwipe(wrapper, 'bottom', -60)
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('shown')

    await wrapper.find('[data-testid="cv-hide"]').trigger('click')
    await nextTick()

    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('hidden')
    expect(wrapper.find('[data-testid="cv-hide"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('the swipe down from the top edge still works — the tab did not replace it', async () => {
    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()
    await edgeSwipe(wrapper, 'bottom', -60)
    await edgeSwipe(wrapper, 'top', 60)
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('hidden')
    expect(wrapper.find('[data-testid="cv-hide"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('no tab where it would be a dead control: a desktop, and the webtoon column', async () => {
    stubViewport(false)
    const desktop = mountViewer()
    await nextTick()
    expect(desktop.find('[data-testid="cv-hide"]').exists()).toBe(false)
    desktop.unmount()

    stubViewport(true)
    const wrapper = mountViewer()
    await nextTick()
    // The column keeps its bar and owns vertical gestures, so a dismiss tab
    // there would either do nothing or strand the only way out of the column.
    await wrapper.find('.cv-tool-btn[aria-label="Scroll mode"]').trigger('click')
    await nextTick()
    expect(wrapper.find('.cv-root').attributes('data-cv-chrome')).toBe('shown')
    expect(wrapper.find('[data-testid="cv-hide"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('the page area is the screen', () => {
  it('the route column is 100dvh on a phone', () => {
    const rule = cssBlock(READER_SRC, ".cr-root[data-cv-immersive='true']")
    expect(rule).toMatch(/height:\s*100dvh/)
  })

  it('the plate carries the safe-area insets on every edge', () => {
    const phoneBlock = VIEWER_SRC.slice(phoneGateIndex())
    const plate = phoneBlock.slice(0, phoneBlock.indexOf('.cv-zoom-close'))
    expect(plate).toMatch(/env\(safe-area-inset-top, 0px\)/)
    expect(plate).toMatch(/env\(safe-area-inset-bottom, 0px\)/)
    expect(plate).toMatch(/env\(safe-area-inset-left, 0px\)/)
    expect(plate).toMatch(/env\(safe-area-inset-right, 0px\)/)
  })

  it('the reader traps the scroll instead of chaining it to the page behind', () => {
    expect(cssBlock(VIEWER_SRC, '.cv-root')).toMatch(/overscroll-behavior:\s*contain/)
    expect(cssBlock(VIEWER_SRC, '.cv-stage')).toMatch(/overscroll-behavior:\s*contain/)
    expect(cssBlock(READER_SRC, '.cr-root')).toMatch(/overscroll-behavior:\s*contain/)
  })

  it('the bar\'s footprint is released when the bar is retracted', () => {
    // Without this the page would still be 66px short of the screen, and
    // "the reader owns the screen" would be a claim rather than a measurement.
    const rule = cssRuleFor(VIEWER_SRC, ".cv-root[data-cv-chrome='hidden'] .cv-lightbox")
    expect(rule).toMatch(/padding-bottom:/)
    expect(rule).not.toMatch(/66px/)
  })

  it('the reduced-motion gate is ONE block, and it covers the new motion', () => {
    const gates = VIEWER_SRC.match(/@media \(prefers-reduced-motion: reduce\)/g) ?? []
    expect(gates).toHaveLength(1)
    const block = VIEWER_SRC.slice(VIEWER_SRC.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(block).toMatch(/\.cv-hint/)
    expect(block).toMatch(/\.cv-hide/)
    expect(block).toMatch(/\.cv-toolbar/)
  })
})
