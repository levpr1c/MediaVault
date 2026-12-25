import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Lightbox from '../components/Lightbox.vue'
import {
  clearToolbarFlip,
  consumeToolbarFlip,
  rememberToolbarRect,
} from '../shared/viewer/toolbarFlip'

const LIGHTBOX_SRC = readFileSync(join(process.cwd(), 'src/components/Lightbox.vue'), 'utf8')
const TOOLBAR_SRC = readFileSync(join(process.cwd(), 'src/components/LightboxToolbar.vue'), 'utf8')

function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = LIGHTBOX_SRC.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

function reducedMotionGate(): string {
  const at = LIGHTBOX_SRC.indexOf('@media (prefers-reduced-motion: reduce)')
  if (at < 0) return ''
  let depth = 0
  let i = LIGHTBOX_SRC.indexOf('{', at)
  const start = i
  for (; i < LIGHTBOX_SRC.length; i++) {
    if (LIGHTBOX_SRC[i] === '{') depth++
    else if (LIGHTBOX_SRC[i] === '}') {
      depth--
      if (depth === 0) break
    }
  }
  return LIGHTBOX_SRC.slice(start + 1, i)
}

/* ───── ResizeObserver mock (viewport composable) ───── */
let viewportSize = { width: 1280, height: 800 }
class ResizeObserverMock {
  observe(): void { this.fire() }
  unobserve(): void {}
  disconnect(): void {}
  private cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) { this.cb = cb }
  fire(): void {
    this.cb(
      [{ contentRect: { width: viewportSize.width, height: viewportSize.height } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    )
  }
}

const FILES = [
  { id: '1', path: '/test/one.png', name: 'one.png', type: 'image', tags: 'a' },
  { id: '2', path: '/test/two.png', name: 'two.png', type: 'image', tags: 'b' },
  { id: '3', path: '/test/three.png', name: 'three.png', type: 'image', tags: '' },
]

const iconStubs = {
  PhX: true,
  PhCaretLeft: true,
  PhCaretRight: true,
  PhDownload: true,
  PhMagnifyingGlassPlus: true,
  PhMinus: true,
  PhPlus: true,
  PhRectangle: true,
  PhArrowSquareOut: true,
  PhSpeakerSimpleHigh: true,
  PhSpeakerSimpleSlash: true,
  PhCornersIn: true,
  PhCornersOut: true,
  PhPause: true,
  PhPlay: true,
}

function mountLb(props: Record<string, unknown> = {}): VueWrapper {
  return mount(Lightbox, {
    props: { isOpen: true, currentIndex: 0, data: FILES, ...props },
    attachTo: document.body,
    global: {
      stubs: {
        Teleport: { template: '<slot />', props: ['to'] },
        ...iconStubs,
      },
    },
  })
}

type Pt = { x: number; y: number }

/** A TouchEvent happy-dom accepts: touches as plain point-bearing objects. */
function touchEvent(type: string, points: Pt[]): TouchEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent
  const touches = points.map((p, i) => ({
    identifier: i,
    clientX: p.x,
    clientY: p.y,
    pageX: p.x,
    pageY: p.y,
    screenX: p.x,
    screenY: p.y,
  }))
  Object.defineProperty(ev, 'touches', { value: touches, configurable: true })
  Object.defineProperty(ev, 'targetTouches', { value: touches, configurable: true })
  Object.defineProperty(ev, 'changedTouches', { value: touches, configurable: true })
  return ev
}

function dispatchTouch(el: Element, type: string, points: Pt[]): TouchEvent {
  const ev = touchEvent(type, points)
  el.dispatchEvent(ev)
  return ev
}

function canvasStyle(wrapper: VueWrapper): string {
  return wrapper.find('.zoom-overlay-canvas').attributes('style') || ''
}

beforeEach(() => {
  viewportSize = { width: 1280, height: 800 }
  ;(globalThis as any).ResizeObserver = ResizeObserverMock
  vi.spyOn(window.history, 'pushState').mockImplementation(() => {})
  clearToolbarFlip()
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearToolbarFlip()
})

/* ═══════════════════════════════════════════════════════════════
 * 1 · DESKTOP TOUCH PINCH → ENTER ZOOM OVERLAY + FOCAL SCALE
 * ═══════════════════════════════════════════════════════════════ */
describe('desktop lightbox · two-finger pinch on the unzoomed photo', () => {
  it('enters the zoom overlay, applies the pinch ratio and scales around the focal point', async () => {
    const wrapper = mountLb()
    await nextTick()
    const media = wrapper.find('.lightbox-media').element

    // Two fingers 100px apart, midpoint (550, 300) → focal (-90, -100) from viewport centre (640, 400).
    const start = dispatchTouch(media, 'touchstart', [{ x: 500, y: 300 }, { x: 600, y: 300 }])
    expect(start.defaultPrevented, 'multi-touch must not fall through to the browser page zoom').toBe(true)
    expect(wrapper.find('.zoom-overlay').exists()).toBe(false)

    // Spread to 200px → ratio 2.
    const move = dispatchTouch(media, 'touchmove', [{ x: 450, y: 300 }, { x: 650, y: 300 }])
    expect(move.defaultPrevented).toBe(true)
    await nextTick()

    expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
    expect((wrapper.vm as any).isZoomed).toBe(true)
    expect((wrapper.vm as any).overlayScale).toBeCloseTo(2, 5)
    expect(wrapper.find('.zoom-level').text()).toBe('200%')
    // focal * (1 - scale) = (-90,-100) * (1 - 2) = (90, 100)
    const style = canvasStyle(wrapper)
    expect(style).toContain('calc(-50% + 90px)')
    expect(style).toContain('calc(-50% + 100px)')
    expect(style).toContain('scale(2)')
    wrapper.unmount()
  })

  it('keeps updating the same anchored pinch after the overlay mounts (no jump)', async () => {
    const wrapper = mountLb()
    await nextTick()
    const media = wrapper.find('.lightbox-media').element

    dispatchTouch(media, 'touchstart', [{ x: 500, y: 300 }, { x: 600, y: 300 }])
    dispatchTouch(media, 'touchmove', [{ x: 450, y: 300 }, { x: 650, y: 300 }])
    await nextTick()
    expect((wrapper.vm as any).overlayScale).toBeCloseTo(2, 5)

    // Spread to 300px (ratio 3), midpoint unchanged.
    dispatchTouch(media, 'touchmove', [{ x: 400, y: 300 }, { x: 700, y: 300 }])
    await nextTick()
    expect((wrapper.vm as any).overlayScale).toBeCloseTo(3, 5)
    expect(canvasStyle(wrapper)).toContain('calc(-50% + 180px)')
    expect(canvasStyle(wrapper)).toContain('calc(-50% + 200px)')
    expect(wrapper.find('.zoom-overlay-canvas').classes()).toContain('pinch-active')
    wrapper.unmount()
  })

  it('trackpad ctrl+wheel pinch opens zoom around the cursor and prevents page zoom; plain wheel is untouched', async () => {
    const wrapper = mountLb()
    await nextTick()
    const media = wrapper.find('.lightbox-media').element

    const plain = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    media.dispatchEvent(plain)
    expect(plain.defaultPrevented, 'plain wheel is not the trackpad pinch').toBe(false)
    expect(wrapper.find('.zoom-overlay').exists()).toBe(false)

    // Ctrl+wheel over another part of the desktop overlay is still page zoom:
    // the root guard prevents it (without opening the photo zoom).
    const backdropPinch = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    for (const [k, v] of Object.entries({ ctrlKey: true })) {
      Object.defineProperty(backdropPinch, k, { value: v, configurable: true })
    }
    wrapper.find('.sl-overlay-bg').element.dispatchEvent(backdropPinch)
    expect(backdropPinch.defaultPrevented).toBe(true)
    expect(wrapper.find('.zoom-overlay').exists()).toBe(false)

    const pinch = new WheelEvent('wheel', {
      deltaY: -100,
      bubbles: true,
      cancelable: true,
    })
    // happy-dom's WheelEvent extends UIEvent (not MouseEvent): attach the
    // mouse-like fields a real browser supplies.
    for (const [k, v] of Object.entries({ ctrlKey: true, clientX: 640, clientY: 400 })) {
      Object.defineProperty(pinch, k, { value: v, configurable: true })
    }
    media.dispatchEvent(pinch)
    expect(pinch.defaultPrevented).toBe(true)
    await nextTick()
    expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
    expect((wrapper.vm as any).overlayScale).toBeCloseTo(1.1, 5)
    expect(wrapper.find('.zoom-level').text()).toBe('110%')
    wrapper.unmount()
  })

  it('CSS contract: page pinch is blocked on the desktop overlay/media, pan-y kept for tall media and tag panel', () => {
    expect(cssBlock('.shared-lightbox:not(.lb-mobile)')).toContain('touch-action:pan-y')
    expect(cssBlock('.shared-lightbox .lightbox-media')).toContain('touch-action:pan-y')
    expect(cssBlock('.shared-lightbox .lb-metadata')).toContain('touch-action:pan-y')
    expect(cssBlock('.zoom-overlay')).toContain('touch-action:none')
    expect(cssBlock('.shared-lightbox .lightbox-media')).not.toContain('touch-action:none')
  })
})

/* ═══════════════════════════════════════════════════════════════
 * 2 · OVERLAY TOUCH: ONE-FINGER PAN + TWO-FINGER PINCH + WHEEL
 * ═══════════════════════════════════════════════════════════════ */
describe('zoom overlay · touch pan/pinch are separate from wheel and mouse', () => {
  it('one-finger drag pans the overlay', async () => {
    const wrapper = mountLb()
    await nextTick()
    await wrapper.find('#lbZoomInBtn').trigger('click')
    await nextTick()
    const overlay = wrapper.find('.zoom-overlay').element

    dispatchTouch(overlay, 'touchstart', [{ x: 100, y: 100 }])
    const move = dispatchTouch(overlay, 'touchmove', [{ x: 150, y: 130 }])
    expect(move.defaultPrevented).toBe(true)
    await nextTick()

    expect((wrapper.vm as any).overlayX).toBeCloseTo(50, 5)
    expect((wrapper.vm as any).overlayY).toBeCloseTo(30, 5)
    expect(canvasStyle(wrapper)).toContain('calc(-50% + 50px)')
    expect(canvasStyle(wrapper)).toContain('calc(-50% + 30px)')
    expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
    wrapper.unmount()
  })

  it('two-finger pinch scales around the midpoint and does not exit on release', async () => {
    const wrapper = mountLb()
    await nextTick()
    await wrapper.find('#lbZoomInBtn').trigger('click')
    await nextTick()
    const overlay = wrapper.find('.zoom-overlay').element

    const start = dispatchTouch(overlay, 'touchstart', [{ x: 500, y: 300 }, { x: 600, y: 300 }])
    expect(start.defaultPrevented).toBe(true)
    const move = dispatchTouch(overlay, 'touchmove', [{ x: 400, y: 300 }, { x: 700, y: 300 }])
    expect(move.defaultPrevented).toBe(true)
    await nextTick()

    expect((wrapper.vm as any).overlayScale).toBeCloseTo(3, 5)
    expect(wrapper.find('.zoom-level').text()).toBe('300%')
    expect(wrapper.find('.zoom-overlay-canvas').classes()).toContain('pinch-active')

    // Lift both fingers: a moved gesture must not be treated as a tap-to-exit.
    dispatchTouch(overlay, 'touchend', [])
    await nextTick()
    expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
    expect((wrapper.vm as any).overlayScale).toBeCloseTo(3, 5)
    wrapper.unmount()
  })

  it('wheel zoom and mouse drag still work; a touch gesture does not block wheel afterwards', async () => {
    const wrapper = mountLb()
    await nextTick()
    await wrapper.find('#lbZoomInBtn').trigger('click')
    await nextTick()
    const overlay = wrapper.find('.zoom-overlay').element

    // Touch pinch first…
    dispatchTouch(overlay, 'touchstart', [{ x: 500, y: 300 }, { x: 600, y: 300 }])
    dispatchTouch(overlay, 'touchmove', [{ x: 450, y: 300 }, { x: 650, y: 300 }])
    dispatchTouch(overlay, 'touchend', [])
    await nextTick()
    expect((wrapper.vm as any).overlayScale).toBeCloseTo(2, 5)

    // …then mouse wheel still zooms (no touch-related suppression).
    await wrapper.find('.zoom-overlay').trigger('wheel', { deltaY: -100 })
    await nextTick()
    expect((wrapper.vm as any).overlayScale).toBeCloseTo(2.2, 5)

    // …and a fresh mouse drag pans (no recent touch to suppress it in this mount).
    wrapper.unmount()

    const fresh = mountLb()
    await nextTick()
    await fresh.find('#lbZoomInBtn').trigger('click')
    await nextTick()
    const freshOverlay = fresh.find('.zoom-overlay').element
    const img = fresh.find('.zoom-overlay-img').element
    img.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }))
    freshOverlay.dispatchEvent(new MouseEvent('mousemove', { clientX: 130, clientY: 120, bubbles: true }))
    freshOverlay.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await nextTick()
    expect((fresh.vm as any).overlayX).toBeCloseTo(30, 5)
    expect((fresh.vm as any).overlayY).toBeCloseTo(20, 5)
    fresh.unmount()
  })

  it('CSS contract: active pinch/drag removes the transform transition so the photo follows fingers immediately', () => {
    expect(cssBlock('.zoom-overlay-canvas')).toContain('transition:transform .3s')
    expect(LIGHTBOX_SRC).toContain('.zoom-overlay-canvas.pinch-active')
    expect(LIGHTBOX_SRC).toContain('.zoom-overlay-canvas.drag-active')
  })
})

/* ═══════════════════════════════════════════════════════════════
 * 3 · RESET ZOOM SEMANTICS
 * ═══════════════════════════════════════════════════════════════ */
describe('reset zoom · button and 0 key return pan to 0,0 and scale to 1 with a clean transition', () => {
  it('Reset Zoom button resets a panned + zoomed overlay to scale 1 / pan 0,0 without exiting', async () => {
    const wrapper = mountLb()
    await nextTick()
    await wrapper.find('#lbZoomInBtn').trigger('click')
    await nextTick()
    await wrapper.find('#lbZoomInBtn').trigger('click')
    await nextTick()
    expect((wrapper.vm as any).overlayScale).toBeCloseTo(1.4, 5)

    // Pan via touch.
    const overlay = wrapper.find('.zoom-overlay').element
    dispatchTouch(overlay, 'touchstart', [{ x: 100, y: 100 }])
    dispatchTouch(overlay, 'touchmove', [{ x: 160, y: 140 }])
    dispatchTouch(overlay, 'touchend', [])
    await nextTick()
    expect((wrapper.vm as any).overlayX).not.toBe(0)
    expect((wrapper.vm as any).overlayY).not.toBe(0)

    await wrapper.find('#lbZoomResetBtn').trigger('click')
    await nextTick()
    expect((wrapper.vm as any).overlayScale).toBe(1)
    expect((wrapper.vm as any).overlayX).toBe(0)
    expect((wrapper.vm as any).overlayY).toBe(0)
    expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
    expect(wrapper.find('.zoom-level').text()).toBe('100%')
    expect(canvasStyle(wrapper)).toContain('translate(calc(-50% + 0px), calc(-50% + 0px)) scale(1)')
    // Gesture classes cleared → the CSS 0.3s transform transition animates the reset.
    const classes = wrapper.find('.zoom-overlay-canvas').classes()
    expect(classes).not.toContain('pinch-active')
    expect(classes).not.toContain('drag-active')
    expect(classes).not.toContain('flip-no-transition')
    wrapper.unmount()
  })

  it('0 key resets scale/pan the same way while zoomed', async () => {
    const wrapper = mountLb()
    await nextTick()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }))
    await nextTick()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }))
    await nextTick()
    const overlay = wrapper.find('.zoom-overlay').element
    dispatchTouch(overlay, 'touchstart', [{ x: 100, y: 100 }])
    dispatchTouch(overlay, 'touchmove', [{ x: 140, y: 120 }])
    dispatchTouch(overlay, 'touchend', [])
    await nextTick()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: '0', cancelable: true }))
    await nextTick()
    expect((wrapper.vm as any).overlayScale).toBe(1)
    expect((wrapper.vm as any).overlayX).toBe(0)
    expect((wrapper.vm as any).overlayY).toBe(0)
    expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════
 * 4 · PHOTO SWAP DIRECTION + TOOLBAR MOTION
 * ═══════════════════════════════════════════════════════════════ */
describe('photo swap · direction-aware transition for prev/next, keyboard and slideshow', () => {
  it('arrow next sets nav-next + nav-fading; arrow prev sets nav-prev', async () => {
    const next = mountLb({ arrowNav: true, currentIndex: 0 })
    await nextTick()
    await next.find('#lbArrowRight').trigger('click')
    await nextTick()
    expect(next.find('.lightbox-media').classes()).toContain('nav-next')
    expect(next.find('.lightbox-media').classes()).toContain('nav-fading')
    next.unmount()

    const prev = mountLb({ arrowNav: true, currentIndex: 1 })
    await nextTick()
    await prev.find('#lbArrowLeft').trigger('click')
    await nextTick()
    expect(prev.find('.lightbox-media').classes()).toContain('nav-prev')
    expect(prev.find('.lightbox-media').classes()).toContain('nav-fading')
    prev.unmount()
  })

  it('keyboard PageDown/ArrowLeft drive the same direction classes', async () => {
    const next = mountLb({ currentIndex: 0 })
    await nextTick()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true }))
    await nextTick()
    expect(next.find('.lightbox-media').classes()).toContain('nav-next')
    expect(next.emitted('update:currentIndex')?.[0]).toEqual([1])
    next.unmount()

    const prev = mountLb({ currentIndex: 1 })
    await nextTick()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }))
    await nextTick()
    expect(prev.find('.lightbox-media').classes()).toContain('nav-prev')
    expect(prev.emitted('update:currentIndex')?.[0]).toEqual([0])
    prev.unmount()
  })

  it('slideshow advances with the forward swap direction', async () => {
    vi.useFakeTimers()
    const wrapper = mountLb({ currentIndex: 0, slideshowInterval: 100 })
    await nextTick()
    const btn = wrapper.find('.lightbox-toolbar button[title="Start Slideshow"]')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    await nextTick()
    vi.advanceTimersByTime(120)
    await nextTick()
    expect(wrapper.emitted('update:currentIndex')?.[0]).toEqual([1])
    expect(wrapper.find('.lightbox-media').classes()).toContain('nav-next')
    expect(wrapper.find('.lightbox-media').classes()).toContain('nav-fading')
    wrapper.unmount()
  })

  it('replays the incoming photo entrance and fades the outgoing one; reduced-motion neutralises the swap', async () => {
    const wrapper = mountLb({ currentIndex: 0 })
    await nextTick()
    const img = wrapper.find('.lb-img-wrap img')
    img.element.dispatchEvent(new Event('load'))
    await nextTick()
    expect(img.attributes('loaded')).not.toBeUndefined()

    await wrapper.find('#lbNavRight').trigger('click')
    await nextTick()
    await wrapper.setProps({ currentIndex: 1 })
    await nextTick()
    const media = wrapper.find('.lightbox-media')
    expect(media.classes()).toContain('nav-next')
    expect(media.classes()).toContain('nav-fading')
    // The old mark is cleared on navigation so the incoming photo's entrance can replay.
    expect(media.find('.lb-img-wrap img').attributes('loaded')).toBeUndefined()
    media.find('.lb-img-wrap img').element.dispatchEvent(new Event('load'))
    await nextTick()
    expect(media.find('.lb-img-wrap img').attributes('loaded')).not.toBeUndefined()
    expect(media.classes()).not.toContain('nav-fading')
    wrapper.unmount()

    // CSS contract: direction-aware crossfade/slide/scale, and the reduced-motion gate kills it.
    expect(LIGHTBOX_SRC).toContain('@keyframes lb-swap-in-next')
    expect(LIGHTBOX_SRC).toContain('@keyframes lb-swap-in-prev')
    expect(LIGHTBOX_SRC).toContain('@keyframes lb-swap-out-next')
    expect(LIGHTBOX_SRC).toContain('@keyframes lb-swap-out-prev')
    expect(LIGHTBOX_SRC).toMatch(/\.lightbox-media\.nav-next \.lb-img-wrap img\[loaded\]\s*\{\s*animation:lb-swap-in-next/)
    expect(LIGHTBOX_SRC).toMatch(/\.lightbox-media\.nav-prev \.lb-img-wrap img\[loaded\]\s*\{\s*animation:lb-swap-in-prev/)
    // Moving layer is the picture canvas, not the media column (toolbar/chrome stays put).
    expect(LIGHTBOX_SRC).toMatch(/\.lightbox-media\.nav-fading\.nav-next \.zoom-canvas\s*\{/)
    expect(LIGHTBOX_SRC).not.toMatch(/lightbox-media\.nav-fading[^{]*\{[^}]*translateX/)

    const gate = reducedMotionGate()
    expect(gate).toContain('.lightbox-media.nav-next .lb-img-wrap img[loaded]')
    expect(gate).toContain('.lightbox-media.nav-prev .lb-img-wrap img[loaded]')
    expect(gate).toContain('animation:none!important')
  })
})

describe('toolbar swap motion', () => {
  it('toolbarFlip helper maps old rect → new rect and drops stale/identity hand-offs', () => {
    clearToolbarFlip()
    rememberToolbarRect('lb', { left: 100, top: 700, width: 300, height: 44 })
    const flip = consumeToolbarFlip('lb', { left: 490, top: 740, width: 300, height: 44 }, Date.now())
    expect(flip).toEqual({ x: -390, y: -40, scaleX: 1, scaleY: 1 })

    // A second consume has nothing to hand off.
    expect(consumeToolbarFlip('lb', { left: 490, top: 740, width: 300, height: 44 })).toBeNull()

    // Same rect → no animation needed.
    rememberToolbarRect('lb', { left: 490, top: 740, width: 300, height: 44 })
    expect(consumeToolbarFlip('lb', { left: 490, top: 740, width: 300, height: 44 })).toBeNull()

    // Stale rect (e.g. closing the viewer then opening much later) is discarded.
    const t0 = 1_000
    rememberToolbarRect('lb', { left: 100, top: 700, width: 300, height: 44 }, t0)
    expect(consumeToolbarFlip('lb', { left: 490, top: 740, width: 300, height: 44 }, t0 + 500)).toBeNull()
  })

  it('toolbar is a motion-v motion root with FLIP + reduced-motion gate; layout transitions removed', () => {
    expect(TOOLBAR_SRC).toContain("from 'motion-v'")
    expect(TOOLBAR_SRC).toContain('<motion.div')
    expect(TOOLBAR_SRC).toContain('useReducedMotion')
    expect(TOOLBAR_SRC).toContain('consumeToolbarFlip')
    expect(TOOLBAR_SRC).toContain('rememberToolbarRect')
    expect(TOOLBAR_SRC).toContain(':animate="flipState"')
    expect(TOOLBAR_SRC).toContain(':transition="flipTransition"')
    // Both swap directions capture the outgoing rect before the v-if patch.
    expect(LIGHTBOX_SRC).toContain("document.getElementById(p.value + 'Toolbar')")
    expect(LIGHTBOX_SRC).toContain('rememberToolbarRect(p.value')
    // Reduced motion consumes/skips the hand-off and never animates.
    expect(TOOLBAR_SRC).toContain('if (reduceMotion.value || !flip) return')
    expect(TOOLBAR_SRC).toContain('if (!reduceMotion.value) {')
    // Only transform/opacity motion: toolbar no longer transitions width/padding.
    const toolbarCss = cssBlock('.shared-lightbox .lightbox-toolbar')
    expect(toolbarCss).toContain('transition:opacity .4s ease')
    expect(toolbarCss).not.toContain('width .3s')
    expect(toolbarCss).not.toContain('padding .3s')
    expect(toolbarCss).toContain('translate:-50% 0')
    expect(toolbarCss).not.toContain('transform:translateX')
  })
})
