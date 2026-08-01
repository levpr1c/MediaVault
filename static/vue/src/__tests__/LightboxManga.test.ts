import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import LightboxManga from '../components/LightboxManga.vue'
import { MEDIA_URL_FN_KEY } from '../composables/useMediaUrl'

/* ───── Mount helper (identity mediaUrlFn avoids injection warning) ───── */
function mountManga(pageUrls: string[], pageTypes?: string[]): VueWrapper {
  return mount(LightboxManga, {
    props: {
      pageUrls,
      ...(pageTypes ? { pageTypes } : {}),
    },
    global: {
      provide: {
        [MEDIA_URL_FN_KEY]: (p: string) => p,
      },
    },
  })
}

/* ───── window.Image mock (Б1: preloadSpread uses `new Image()`) ─────
   happy-dom's Image never fires load events, so we stub it with a
   controllable class:
   - autoFireImages=true  → assigning src fires onload synchronously
     (keeps the pre-Б1 navigation tests working);
   - autoFireImages=false → tests fire onload/onerror manually, or rely
     on the 10s race-protected timeout via vi.useFakeTimers().        */
interface MockImageEntry {
  onload: (() => void) | null
  onerror: (() => void) | null
  src: string
}

let mockImages: MockImageEntry[] = []
let autoFireImages = true

function installImageMock(): void {
  mockImages = []
  autoFireImages = true
  class MockImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    private _src = ''
    constructor() {
      mockImages.push(this)
    }
    get src(): string {
      return this._src
    }
    set src(value: string) {
      this._src = value
      if (autoFireImages) this.onload?.()
    }
  }
  vi.stubGlobal('Image', MockImage)
}

beforeEach(() => {
  installImageMock()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/* ═══════════════════════════════════════════════ */
describe('LightboxManga.vue', () => {
  /* ─── Single active spread instead of flex strip ─── */
  describe('single active spread', () => {
    it('renders exactly ONE .manga-spread with 2 .manga-page for 4 pageUrls', async () => {
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      const spreads = wrapper.findAll('.manga-spread')
      expect(spreads).toHaveLength(1)
      const pages = spreads[0].findAll('.manga-page')
      expect(pages).toHaveLength(2)
      expect(pages.map(p => p.attributes('src'))).toEqual(['/p1.jpg', '/p2.jpg'])
      wrapper.unmount()
    })

    it('recreates the spread element on change (key) with current URLs', async () => {
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      const before = wrapper.find('.manga-spread').element
      await (wrapper.vm as unknown as { nextSpread: () => Promise<void> }).nextSpread()
      await nextTick()
      const after = wrapper.find('.manga-spread').element
      expect(after).not.toBe(before)
      const srcs = Array.from(after.querySelectorAll('.manga-page')).map(i => i.getAttribute('src'))
      expect(srcs).toEqual(['/p3.jpg', '/p4.jpg'])
      wrapper.unmount()
    })
  })

  /* ─── Navigation ─── */
  describe('navigation', () => {
    it('nextSpread advances to spread 2 and updates counter to "3-4 / 4"', async () => {
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      await (wrapper.vm as unknown as { nextSpread: () => Promise<void> }).nextSpread()
      await nextTick()
      expect(wrapper.find('.manga-counter').text()).toBe('3-4 / 4')
      expect(wrapper.emitted('update:current-spread')).toBeTruthy()
      expect(wrapper.emitted('update:current-spread')![0][0]).toBe(1)
      const srcs = wrapper.findAll('.manga-page').map(p => p.attributes('src'))
      expect(srcs).toEqual(['/p3.jpg', '/p4.jpg'])
      wrapper.unmount()
    })

    it('prevSpread at 0 does not go below', async () => {
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      ;(wrapper.vm as unknown as { prevSpread: () => void }).prevSpread()
      await nextTick()
      expect(wrapper.find('.manga-counter').text()).toBe('1-2 / 4')
      expect(wrapper.emitted('update:current-spread')).toBeFalsy()
      wrapper.unmount()
    })
  })

  /* ─── Edge cases ─── */
  describe('edge cases', () => {
    it('odd page count: 1 page -> 1 spread, 1 page, counter "1 / 1"', async () => {
      const wrapper = mountManga(['/p1.jpg'])
      await nextTick()
      const spreads = wrapper.findAll('.manga-spread')
      expect(spreads).toHaveLength(1)
      expect(spreads[0].findAll('.manga-page')).toHaveLength(1)
      expect(wrapper.find('.manga-counter').text()).toBe('1 / 1')
      wrapper.unmount()
    })

    it('empty pageUrls -> no .manga-spread, navigation is a no-op, no errors', async () => {
      const wrapper = mountManga([])
      await nextTick()
      expect(wrapper.findAll('.manga-spread')).toHaveLength(0)
      expect(wrapper.find('.manga-counter').exists()).toBe(false)
      ;(wrapper.vm as unknown as { nextSpread: () => void }).nextSpread()
      ;(wrapper.vm as unknown as { prevSpread: () => void }).prevSpread()
      await nextTick()
      expect(wrapper.findAll('.manga-spread')).toHaveLength(0)
      wrapper.unmount()
    })

    it('renders video pages as <video> elements', async () => {
      const wrapper = mountManga(['/p1.jpg', '/v1.mp4'], ['image', 'video'])
      await nextTick()
      const pages = wrapper.findAll('.manga-page')
      expect(pages).toHaveLength(2)
      const video = wrapper.find('video.manga-page')
      expect(video.exists()).toBe(true)
      expect(video.attributes('src')).toBe('/v1.mp4')
      wrapper.unmount()
    })
  })

  /* ─── Б1: spread navigation waits for the target spread's photos ─── */
  describe('spread navigation waits for target spread image load', () => {
    it('(a) nextSpread does NOT switch until target images load, then switches', async () => {
      autoFireImages = false
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      const nav = wrapper.vm as unknown as { nextSpread: () => Promise<void> }
      const p = nav.nextSpread()
      await nextTick()

      // target images created, but onload not fired yet → still on spread 1
      expect(mockImages).toHaveLength(2)
      expect(mockImages.map(i => i.src)).toEqual(['/p3.jpg', '/p4.jpg'])
      expect(wrapper.find('.manga-counter').text()).toBe('1-2 / 4')
      expect(wrapper.emitted('update:current-spread')).toBeFalsy()
      // loading indicator visible while waiting
      expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(true)

      // now the photos finish loading → navigation proceeds
      mockImages.forEach(i => i.onload?.())
      await p
      await nextTick()

      expect(wrapper.find('.manga-counter').text()).toBe('3-4 / 4')
      expect(wrapper.emitted('update:current-spread')![0][0]).toBe(1)
      const srcs = wrapper.findAll('.manga-page').map(pg => pg.attributes('src'))
      expect(srcs).toEqual(['/p3.jpg', '/p4.jpg'])
      // loading indicator removed after navigation completes
      expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(false)
      wrapper.unmount()
    })

    it('(b) onerror also unlocks navigation (no hang)', async () => {
      autoFireImages = false
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      const nav = wrapper.vm as unknown as { nextSpread: () => Promise<void> }
      const p = nav.nextSpread()
      await nextTick()
      expect(wrapper.find('.manga-counter').text()).toBe('1-2 / 4')
      expect(wrapper.emitted('update:current-spread')).toBeFalsy()

      mockImages.forEach(i => i.onerror?.())
      await p
      await nextTick()

      expect(wrapper.find('.manga-counter').text()).toBe('3-4 / 4')
      expect(wrapper.emitted('update:current-spread')![0][0]).toBe(1)
      wrapper.unmount()
    })

    it('(c) 10s timeout unlocks navigation even if onload never fires', async () => {
      autoFireImages = false
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      vi.useFakeTimers()
      const nav = wrapper.vm as unknown as { nextSpread: () => Promise<void> }
      const p = nav.nextSpread()
      await nextTick()

      // photos never load → still on spread 1
      expect(wrapper.find('.manga-counter').text()).toBe('1-2 / 4')
      expect(wrapper.emitted('update:current-spread')).toBeFalsy()

      // 10s race-protected timeout fires → navigation must proceed
      vi.advanceTimersByTime(10_000)
      await p
      await nextTick()

      expect(wrapper.find('.manga-counter').text()).toBe('3-4 / 4')
      expect(wrapper.emitted('update:current-spread')![0][0]).toBe(1)
      wrapper.unmount()
    })

    it('(d) async navigation returns a Promise (preloadSpread is awaited)', async () => {
      autoFireImages = false
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      const vm = wrapper.vm as unknown as {
        nextSpread: () => Promise<void>
        prevSpread: () => Promise<void>
      }
      const nextP = vm.nextSpread()
      expect(nextP).toBeInstanceOf(Promise)
      const prevP = vm.prevSpread()
      expect(prevP).toBeInstanceOf(Promise)

      // resolve both pending navigation chains (prev target = spread 0, next target = spread 1)
      mockImages.forEach(i => {
        i.onload?.()
        i.onerror?.()
      })
      await nextTick()
      await nextP
      await prevP
      wrapper.unmount()
    })
  })
})
