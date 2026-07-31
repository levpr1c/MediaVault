import { describe, it, expect } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import LightboxZoom from '../components/LightboxZoom.vue'
import { MEDIA_URL_FN_KEY } from '../composables/useMediaUrl'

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
    await wrapper.find('.manga-zoom-plus').trigger('click') // scale 1.5 → maxX = 250
    const area = wrapper.find('.manga-area')
    Object.defineProperty(area.element, 'clientWidth', { value: 1000, configurable: true })
    Object.defineProperty(area.element, 'clientHeight', { value: 600, configurable: true })
    await area.trigger('pointerdown', { clientX: 100, clientY: 100, button: 0 })
    await area.trigger('pointermove', { clientX: 300, clientY: 100 })
    expect(spreadTransform(wrapper)).toContain('translate(200px, 0px)')
    wrapper.unmount()
  })
})
