import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, nextTick, ref } from 'vue'
import { useThemeWave } from '../shared/fx/themeWave'

/* ═══════════════════════════════════════════════════════════════
 * C5: Firefox-фолбэк useThemeWave — без document.startViewTransition
 * клик переключает тему напрямую (onWavePeak), без исключений и без
 * «залипшего» снапшота (снапшот-пропсы --x/--y не остаются на корне).
 * ═══════════════════════════════════════════════════════════════ */

function stubMatchMedia(matches: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    () =>
      ({
        matches,
        media: '',
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList,
  )
}

const peakSpy = vi.fn()

const Host = defineComponent({
  setup() {
    const btnRef = ref<HTMLElement | null>(null)
    useThemeWave(btnRef, peakSpy)
    return { btnRef }
  },
  template: '<button ref="btnRef" type="button">theme</button>',
})

async function mountHost(): Promise<VueWrapper> {
  peakSpy.mockClear()
  const wrapper = mount(Host, { attachTo: document.body })
  // watch(btnRef) во useThemeWave флашится 'pre' — дожидаемся биндинга листенера
  await nextTick()
  return wrapper
}

beforeEach(() => {
  stubMatchMedia(false)
})

afterEach(() => {
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('style')
  document.body.innerHTML = ''
})

describe('useThemeWave — Firefox-фолбэк', () => {
  it('startViewTransition отсутствует → onWavePeak() без исключений, без снапшот-пропсов', async () => {
    document.startViewTransition = undefined as unknown as Document['startViewTransition']
    const wrapper = await mountHost()
    expect(() => wrapper.find('button').trigger('click')).not.toThrow()
    expect(peakSpy).toHaveBeenCalledTimes(1)
    expect(document.documentElement.getAttribute('style')).toBeNull()
    wrapper.unmount()
  })

  it('startViewTransition есть → переход запущен, тема в колбэке, пропсы снимаются', async () => {
    let resolveFinished: () => void = () => {}
    const finished = new Promise<void>((resolve) => {
      resolveFinished = resolve
    })
    const startSpy = vi.fn((cb: () => void) => {
      cb()
      return { finished }
    })
    document.startViewTransition = startSpy as unknown as Document['startViewTransition']
    const wrapper = await mountHost()
    await wrapper.find('button').trigger('click', { clientX: 12, clientY: 34 })
    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(peakSpy).toHaveBeenCalledTimes(1)
    expect(document.documentElement.getAttribute('style')).toContain('--x')
    expect(document.documentElement.getAttribute('style')).toContain('--y')
    resolveFinished()
    await finished
    expect(document.documentElement.getAttribute('style')).toBeNull()
    wrapper.unmount()
  })

  it('startViewTransition бросает исключение → onWavePeak() всё равно, без «залипшего» снапшота', async () => {
    document.startViewTransition = vi.fn(() => {
      throw new Error('View Transitions unavailable')
    }) as unknown as Document['startViewTransition']
    const wrapper = await mountHost()
    expect(() => wrapper.find('button').trigger('click')).not.toThrow()
    expect(peakSpy).toHaveBeenCalledTimes(1)
    expect(document.documentElement.getAttribute('style')).toBeNull()
    wrapper.unmount()
  })
})
