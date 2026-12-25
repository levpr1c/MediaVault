import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

interface FakeControls {
  stop: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
}
interface AnimateRecord {
  target: Element
  keyframes: Record<string, unknown>
  options: Record<string, unknown>
  controls: FakeControls
}

const { records } = vi.hoisted(() => ({ records: [] as AnimateRecord[] }))

vi.mock('motion-v', async (importOriginal) => {
  const actual = await importOriginal<typeof import('motion-v')>()
  return {
    ...actual,
    animate: vi.fn(
      (target: Element, keyframes: Record<string, unknown>, options: Record<string, unknown>) => {
        const controls: FakeControls = { stop: vi.fn(), cancel: vi.fn() }
        records.push({ target, keyframes, options, controls })
        return controls
      },
    ),
  }
})

import Lightbox from '../components/Lightbox.vue'

const LIGHTBOX_SRC = readFileSync(join(process.cwd(), 'src/components/Lightbox.vue'), 'utf8')

function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = LIGHTBOX_SRC.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

let viewportSize = { width: 1280, height: 2000 }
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

const iconStubs = {
  PhXCircle: true,
  PhX: true,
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
  PhCaretLeft: true,
  PhCaretRight: true,
  PhDownload: true,
}

const A = { id: 'a', path: '/test/a.png', name: 'a.png', width: 800, height: 1200 }
const B = { id: 'b', path: '/test/b.png', name: 'b.png', width: 1200, height: 800 }
const C_UNKNOWN = { id: 'c', path: '/test/c.png', name: 'c.png' }
const D = { id: 'd', path: '/test/d.png', name: 'd.png', width: 900, height: 1600 }

function mountLb(props: Record<string, unknown> = {}): VueWrapper {
  return mount(Lightbox, {
    props: { isOpen: true, currentIndex: 0, data: [A, B], ...props },
    attachTo: document.body,
    global: {
      stubs: {
        Teleport: { template: '<slot />', props: ['to'] },
        ...iconStubs,
      },
    },
  })
}

function kf(record: AnimateRecord, prop: 'width' | 'height'): string[] | undefined {
  const value = record.keyframes[prop]
  return Array.isArray(value) ? value as string[] : undefined
}

function boxStyle(): { w: number; h: number; rawW: string; rawH: string } {
  const el = document.body.querySelector('.lightbox-content') as HTMLElement | null
  return {
    w: el ? parseFloat(el.style.width) : NaN,
    h: el ? parseFloat(el.style.height) : NaN,
    rawW: el?.style.width ?? '',
    rawH: el?.style.height ?? '',
  }
}

function stubMatchMedia(reduceMotion: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    const matches = reduceMotion && query.includes('prefers-reduced-motion')
    const mql = {
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }
    return mql as unknown as MediaQueryList
  })
}

beforeEach(() => {
  viewportSize = { width: 1280, height: 2000 }
  ;(globalThis as any).ResizeObserver = ResizeObserverMock
  stubMatchMedia(false)
  records.length = 0
  vi.spyOn(window.history, 'pushState').mockImplementation(() => {})
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('loading frame · 16:9 placeholder before dimensions are known', () => {
  it('reserves a stable, large 16:9 frame when the file has no width/height', async () => {
    const wrapper = mountLb({ data: [C_UNKNOWN], currentIndex: 0 })
    await nextTick()
    const box = boxStyle()
    expect(box.w).toBeGreaterThan(400)
    expect(box.h).toBeGreaterThan(200)
    expect(box.w / box.h).toBeCloseTo(16 / 9, 3)
    expect(records, 'initial placeholder is not animated from empty size').toHaveLength(0)
    wrapper.unmount()
  })

  it('keeps data width/height pre-size immediate (no placeholder)', async () => {
    const wrapper = mountLb({ data: [A], currentIndex: 0 })
    await nextTick()
    const box = boxStyle()
    expect(box.w / box.h).toBeCloseTo(2 / 3, 2)
    expect(records).toHaveLength(0)
    wrapper.unmount()
  })

  it('morphs from the 16:9 placeholder to the real aspect when the image loads', async () => {
    const wrapper = mountLb({ data: [C_UNKNOWN], currentIndex: 0 })
    await nextTick()
    const placeholder = boxStyle()
    expect(placeholder.w / placeholder.h).toBeCloseTo(16 / 9, 3)

    const img = wrapper.find('.lb-img-wrap img').element as HTMLImageElement
    Object.defineProperty(img, 'naturalWidth', { value: 800, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 1200, configurable: true })
    img.dispatchEvent(new Event('load'))
    await nextTick()

    const after = boxStyle()
    expect(after.w / after.h).toBeCloseTo(2 / 3, 2)
    expect(records).toHaveLength(1)
    expect(records[0]!.keyframes.width).toEqual([`${placeholder.w}px`, after.rawW])
    expect(records[0]!.keyframes.height).toEqual([`${placeholder.h}px`, after.rawH])
    wrapper.unmount()
  })
})

describe('frame morph · motion-v animation between photo aspects', () => {
  it('animates the frame between photos with 240ms ease-out and keeps final inline target', async () => {
    const wrapper = mountLb({ data: [A, B], currentIndex: 0 })
    await nextTick()
    const first = boxStyle()
    expect(first.w / first.h).toBeCloseTo(2 / 3, 2)

    await wrapper.setProps({ currentIndex: 1 })
    await nextTick()
    const second = boxStyle()
    expect(second.w / second.h).toBeCloseTo(3 / 2, 2)
    // Final inline style reflects the target immediately.
    expect(second.rawW).toBe(parseFloat(second.rawW) + 'px')
    expect(records.length).toBeGreaterThanOrEqual(1)
    const last = records[records.length - 1]!
    expect(last.target.classList.contains('lightbox-content')).toBe(true)
    expect(last.keyframes.width).toEqual([`${first.w}px`, second.rawW])
    expect(last.keyframes.height).toEqual([`${first.h}px`, second.rawH])
    expect(last.options.duration).toBe(0.24)
    expect(last.options.ease).toEqual([0.22, 1, 0.36, 1])
    wrapper.unmount()
  })

  it('rapid switching cancels the in-flight morph, retargets from the current visual size and lands on final photo size', async () => {
    const wrapper = mountLb({ data: [A, B, C_UNKNOWN, D], currentIndex: 0 })
    await nextTick()
    await wrapper.setProps({ currentIndex: 1 }) // A -> B
    await nextTick()
    expect(records).toHaveLength(1)
    const firstControls = records[0]!.controls

    // Pretend B's animation is mid-flight at a specific visual size.
    const content = document.body.querySelector('.lightbox-content') as HTMLElement
    Object.defineProperty(content, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ width: 1300, height: 900, left: 0, top: 0, right: 1300, bottom: 900, x: 0, y: 0, toJSON: () => ({}) }),
    })

    await wrapper.setProps({ currentIndex: 2 }) // B -> unknown C (16:9 anchor)
    await nextTick()
    expect(firstControls.stop, 'previous morph cancelled').toHaveBeenCalled()
    expect(records).toHaveLength(2)
    expect(kf(records[1]!, 'width')?.[0]).toBe('1300px')
    expect(kf(records[1]!, 'height')?.[0]).toBe('900px')
    const placeholderBox = boxStyle()
    expect(placeholderBox.w / placeholderBox.h).toBeCloseTo(16 / 9, 3)

    // Interrupt again immediately -> D's known aspect must win.
    await wrapper.setProps({ currentIndex: 3 }) // C -> D
    await nextTick()
    expect(records[1]!.controls.stop).toHaveBeenCalled()
    expect(records).toHaveLength(3)
    const finalBox = boxStyle()
    expect(finalBox.w).toBeGreaterThan(0)
    expect(finalBox.h).toBeGreaterThan(0)
    expect(finalBox.w).toBeLessThan(2000)
    expect(finalBox.h).toBeLessThan(2000)
    const last = records[records.length - 1]!
    expect(kf(last, 'width')?.[1]).toBe(finalBox.rawW)
    expect(kf(last, 'height')?.[1]).toBe(finalBox.rawH)
    // D 900x1600, viewport 1280x2000: height-fit box capped at 90vh.
    expect(finalBox.w).toBeCloseTo(900 * 1.28, 1)
    expect(finalBox.h).toBeCloseTo(2000 * 0.9, 1)
    wrapper.unmount()
  })

  it('prefers-reduced-motion skips the morph (instant final size)', async () => {
    stubMatchMedia(true)
    const wrapper = mountLb({ data: [A, B], currentIndex: 0 })
    await nextTick()
    const first = boxStyle()
    await wrapper.setProps({ currentIndex: 1 })
    await nextTick()
    const second = boxStyle()
    expect(second.w / second.h).toBeCloseTo(3 / 2, 2)
    expect(second.w).not.toBeCloseTo(first.w, 1)
    expect(records, 'no animation under reduced motion').toHaveLength(0)
    wrapper.unmount()
  })

  it('CSS/motion contract: motion-v animate used, CSS width/height transition removed', () => {
    expect(LIGHTBOX_SRC).toContain("from 'motion-v'")
    expect(LIGHTBOX_SRC).toContain('animate(')
    expect(LIGHTBOX_SRC).toContain('BOX_MORPH_DURATION = 0.24')
    expect(LIGHTBOX_SRC).not.toContain('transition:width .25s ease,height .25s ease')
    expect(cssBlock('.shared-lightbox .lightbox-content')).not.toContain('transition:width')
    expect(LIGHTBOX_SRC).toContain('boxMorph')
    expect(LIGHTBOX_SRC).toContain('stopBoxMorph')
  })
})
