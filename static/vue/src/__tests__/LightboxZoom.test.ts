import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount, type VueWrapper } from '@vue/test-utils'
import LightboxZoom from '../components/LightboxZoom.vue'
import { MEDIA_URL_FN_KEY } from '../composables/useMediaUrl'

/* ───── CSS source contract (happy-dom не инжектит <style scoped> и не
        резолвит getComputedStyle — тот же паттерн, что в ContentSearch.test.ts) ───── */
const SFC_PATH = join(process.cwd(), 'src/components/LightboxZoom.vue')
const SFC_SOURCE = readFileSync(SFC_PATH, 'utf8')

function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SFC_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/* ───── Minimal spread data ───── */
const spreads = [
  { pages: [{ url: '/p1.png', type: 'image' }, { url: '/p2.png', type: 'image' }] },
  { pages: [{ url: '/p3.png', type: 'image' }] },
]

function mountZoom(): VueWrapper {
  return mount(LightboxZoom, {
    props: {
      spreads,
      currentSpread: 0,
      onNavigate: () => {},
    },
    global: {
      provide: {
        [MEDIA_URL_FN_KEY]: (p: string) => p,
      },
    },
  })
}

function spreadTransform(wrapper: VueWrapper): string {
  return wrapper.find('.manga-spread').attributes('style') || ''
}

/* ═══════════════════════════════════════════════ */

describe('LightboxZoom.vue zoom/pan', () => {
  it('renders the active spread with pages and counter', () => {
    const wrapper = mountZoom()
    expect(wrapper.find('.manga-area').exists()).toBe(true)
    expect(wrapper.findAll('.manga-page').length).toBe(2)
    expect(wrapper.find('.manga-counter').text()).toBe('1 / 2')
    wrapper.unmount()
  })

  it('wheel up zooms in — .manga-spread transform scale > 1', async () => {
    const wrapper = mountZoom()
    await wrapper.find('.manga-area').trigger('wheel', { deltaY: -100 })
    expect(spreadTransform(wrapper)).toContain('scale(1.1)')
    wrapper.unmount()
  })

  it('dblclick resets transform after zooming', async () => {
    const wrapper = mountZoom()
    const area = wrapper.find('.manga-area')
    await area.trigger('wheel', { deltaY: -100 })
    expect(spreadTransform(wrapper)).toContain('scale(1.1)')

    await area.trigger('dblclick')
    expect(spreadTransform(wrapper)).toContain('translate(0px, 0px)')
    expect(spreadTransform(wrapper)).toContain('scale(1)')
    wrapper.unmount()
  })

  it('toolbar +/- buttons change the transform scale in 0.25 steps', async () => {
    const wrapper = mountZoom()
    await wrapper.find('.manga-zoom-plus').trigger('click')
    expect(spreadTransform(wrapper)).toContain('scale(1.25)')

    await wrapper.find('.manga-zoom-plus').trigger('click')
    expect(spreadTransform(wrapper)).toContain('scale(1.5)')

    await wrapper.find('.manga-zoom-minus').trigger('click')
    expect(spreadTransform(wrapper)).toContain('scale(1.25)')

    await wrapper.find('.manga-zoom-reset').trigger('click')
    expect(spreadTransform(wrapper)).toContain('scale(1)')
    wrapper.unmount()
  })

  it('drag pans the spread (pointerdown → pointermove changes translate)', async () => {
    const wrapper = mountZoom()
    await wrapper.find('.manga-zoom-plus').trigger('click')
    await wrapper.find('.manga-zoom-plus').trigger('click') // scale 1.5
    const area = wrapper.find('.manga-area')
    const spread = wrapper.find('.manga-spread')
    // Container 1000×600, natural-size spread 1200×800 → maxPan X =
    // (1.5*1200-1000)/2 = 400 → a +200px drag stays inside the bounds.
    Object.defineProperty(area.element, 'clientWidth', { value: 1000, configurable: true })
    Object.defineProperty(area.element, 'clientHeight', { value: 600, configurable: true })
    Object.defineProperty(spread.element, 'clientWidth', { value: 1200, configurable: true })
    Object.defineProperty(spread.element, 'clientHeight', { value: 800, configurable: true })
    await area.trigger('pointerdown', { clientX: 100, clientY: 100, button: 0 })
    await area.trigger('pointermove', { clientX: 300, clientY: 100 })
    expect(spreadTransform(wrapper)).toContain('translate(200px, 0px)')
    wrapper.unmount()
  })

  /* ─── B4 rewrite: natural-size spread + reset on spread change ─── */

  it('.manga-spread is natural-size (width: max-content), NOT 100%', () => {
    const wrapper = mountZoom()
    expect(wrapper.find('.manga-spread').exists()).toBe(true)
    const block = cssBlock('.manga-spread')
    expect(block).toContain('width: max-content')
    expect(block).not.toContain('width: 100%')
    expect(block).not.toContain('height: 100%')
    wrapper.unmount()
  })

  it('.manga-page sizes per page (88vh / 46vw), not stretched to the overlay', () => {
    const block = cssBlock('.manga-page')
    expect(block).toContain('max-height: 88vh')
    expect(block).toContain('max-width: 46vw')
    expect(block).toContain('height: auto')
  })

  it('prev/next nav calls onNavigate and a spread change resets the transform', async () => {
    const onNavigate = vi.fn()
    const wrapper = mount(LightboxZoom, {
      props: { spreads, currentSpread: 0, onNavigate },
      global: { provide: { [MEDIA_URL_FN_KEY]: (p: string) => p } },
    })

    // Zoom in first, so the reset is observable.
    await wrapper.find('.manga-area').trigger('wheel', { deltaY: -100 })
    expect(spreadTransform(wrapper)).toContain('scale(1.1)')

    await wrapper.find('.manga-next').trigger('click')
    expect(onNavigate).toHaveBeenCalledWith(1)

    // Parent moves to the next spread → prop change → zoom resets, counter
    // follows, and the next spread's pages render.
    await wrapper.setProps({ currentSpread: 1 })
    expect(wrapper.find('.manga-counter').text()).toBe('2 / 2')
    expect(spreadTransform(wrapper)).toContain('translate(0px, 0px)')
    expect(spreadTransform(wrapper)).toContain('scale(1)')
    expect(wrapper.findAll('.manga-page').length).toBe(1)

    await wrapper.find('.manga-prev').trigger('click')
    expect(onNavigate).toHaveBeenCalledWith(-1)
    wrapper.unmount()
  })

  it('zoom state is independent per spread change (no carry-over pan)', async () => {
    const onNavigate = vi.fn()
    const wrapper = mount(LightboxZoom, {
      props: { spreads, currentSpread: 0, onNavigate },
      global: { provide: { [MEDIA_URL_FN_KEY]: (p: string) => p } },
    })
    const area = wrapper.find('.manga-area')
    const spread = wrapper.find('.manga-spread')
    Object.defineProperty(area.element, 'clientWidth', { value: 1000, configurable: true })
    Object.defineProperty(area.element, 'clientHeight', { value: 600, configurable: true })
    Object.defineProperty(spread.element, 'clientWidth', { value: 1200, configurable: true })
    Object.defineProperty(spread.element, 'clientHeight', { value: 800, configurable: true })

    // Zoom to 1.5 and pan right by 200px.
    await wrapper.find('.manga-zoom-plus').trigger('click')
    await wrapper.find('.manga-zoom-plus').trigger('click')
    await area.trigger('pointerdown', { clientX: 100, clientY: 100, button: 0 })
    await area.trigger('pointermove', { clientX: 300, clientY: 100 })
    expect(spreadTransform(wrapper)).toContain('translate(200px, 0px)')
    expect(spreadTransform(wrapper)).toContain('scale(1.5)')

    // Next spread → transform must be back to identity.
    await wrapper.find('.manga-next').trigger('click')
    await wrapper.setProps({ currentSpread: 1 })
    expect(spreadTransform(wrapper)).toContain('translate(0px, 0px)')
    expect(spreadTransform(wrapper)).toContain('scale(1)')
    wrapper.unmount()
  })
})
