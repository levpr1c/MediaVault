import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import LightboxManga from '../components/LightboxManga.vue'
import { MEDIA_URL_FN_KEY } from '../composables/useMediaUrl'

/* ───── CSS source contract (happy-dom не инжектит <style> из SFC) ───── */
const MANGA_SFC_PATH = join(process.cwd(), 'src/components/LightboxManga.vue')
const MANGA_SFC_SOURCE = readFileSync(MANGA_SFC_PATH, 'utf8')

function mangaCssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = MANGA_SFC_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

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
     (instant nav tests keep working; preload settles at mount);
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

  /* ─── Б1: навигация мгновенная, префетч следующего разворота в фоне ─── */
  describe('Б1: instant navigation + background prefetch', () => {
    it('(a) nextSpread changes currentSpread IMMEDIATELY (no onload wait)', async () => {
      autoFireImages = false
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()

      // mount: currentSpread watch prefetched spread 1 in the background
      expect(mockImages.map(i => i.src)).toEqual(['/p3.jpg', '/p4.jpg'])

      const nav = wrapper.vm as unknown as { nextSpread: () => Promise<void> }
      const p = nav.nextSpread()
      await nextTick()

      // navigation is instant — it never waits for the photos' onload
      expect(wrapper.find('.manga-counter').text()).toBe('3-4 / 4')
      expect(wrapper.emitted('update:current-spread')![0][0]).toBe(1)
      // target spread is not ready yet → shimmer is shown as a fallback
      expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(true)

      // photos finish loading → shimmer removed
      mockImages.forEach(i => i.onload?.())
      await p
      await vi.waitFor(() => {
        expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(false)
      })
      wrapper.unmount()
    })

    it('(b) fast double-flip: both transitions instant, no race/hang', async () => {
      autoFireImages = false
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg', '/p5.jpg', '/p6.jpg'])
      await nextTick()
      const nav = wrapper.vm as unknown as { nextSpread: () => Promise<void> }

      // two flips back-to-back before ANY onload fires
      const p1 = nav.nextSpread()
      const p2 = nav.nextSpread()
      await nextTick()

      expect(wrapper.find('.manga-counter').text()).toBe('5-6 / 6')
      expect(wrapper.emitted('update:current-spread')!.map(e => e[0])).toEqual([1, 2])
      // spread 2 preload started from the direct call (spread 3 does not exist)
      expect(mockImages.map(i => i.src)).toEqual(['/p3.jpg', '/p4.jpg', '/p5.jpg', '/p6.jpg'])
      // still on an unloaded spread → shimmer as fallback
      expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(true)

      // settle all preloads → current spread (2) ready → shimmer removed
      mockImages.forEach(i => i.onload?.())
      await Promise.all([p1, p2])
      await vi.waitFor(() => {
        expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(false)
      })
      wrapper.unmount()
    })

    it('(c) preload onerror is swallowed — no unhandled rejection', async () => {
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
      process.on('unhandledRejection', onUnhandled)
      try {
        autoFireImages = false
        const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
        await nextTick()
        const nav = wrapper.vm as unknown as { nextSpread: () => Promise<void> }
        await nav.nextSpread()
        await nextTick()

        // all pending images error out → preload settles via allSettled
        mockImages.forEach(i => i.onerror?.())
        await vi.waitFor(() => {
          expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(false)
        })

        expect(wrapper.find('.manga-counter').text()).toBe('3-4 / 4')
        expect(unhandled).toEqual([])
        wrapper.unmount()
      } finally {
        process.off('unhandledRejection', onUnhandled)
      }
    })

    it('(d) watch prefetches the NEXT spread after currentSpread changes', async () => {
      autoFireImages = false
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg', '/p5.jpg', '/p6.jpg'])
      await nextTick()

      // mount prefetch: spread 1
      expect(mockImages.map(i => i.src)).toEqual(['/p3.jpg', '/p4.jpg'])

      const nav = wrapper.vm as unknown as { nextSpread: () => Promise<void> }
      nav.nextSpread()
      await nextTick()

      // watch fired → spread 2 prefetched in the background
      expect(mockImages.map(i => i.src)).toEqual(['/p3.jpg', '/p4.jpg', '/p5.jpg', '/p6.jpg'])
      wrapper.unmount()
    })

    it('(e) broken URL: 10s timeout unlocks the prefetch, shimmer is fallback only', async () => {
      autoFireImages = false
      vi.useFakeTimers()
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      const nav = wrapper.vm as unknown as { nextSpread: () => Promise<void> }
      nav.nextSpread()
      await nextTick()

      // navigation never hangs even though onload never fires
      expect(wrapper.find('.manga-counter').text()).toBe('3-4 / 4')
      expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(true)

      // 10s race-protected timeout fires → prefetch settles → shimmer removed
      vi.advanceTimersByTime(10_000)
      await vi.waitFor(() => {
        expect(wrapper.find('.manga-spread.manga-loading').exists()).toBe(false)
      })
      wrapper.unmount()
    })
  })

  /* ─── Волна C: glow-фон области манги во время manga-loading ─── */
  describe('glow during manga-loading (wave C)', () => {
    it('.manga-area:has(.manga-loading) uses --accent-glow (CSS source contract)', () => {
      const rule = mangaCssBlock('.manga-area:has(.manga-loading)')
      expect(rule).toContain('--accent-glow')
      expect(rule).toMatch(/box-shadow:/)
    })

    it('.manga-area base rule transitions background/box-shadow so the glow fades out', () => {
      const base = mangaCssBlock('.manga-area')
      expect(base).toMatch(/transition:\s*background \.4s ease, box-shadow \.4s ease/)
    })
  })

  /* ─── Волна B: media-loaded/media-error эмиты + spreadMedia счётчик ─── */
  describe('Wave B: media-loaded/media-error + spreadMedia counter', () => {
    it('emits media-loaded once ALL current spread imgs load', async () => {
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg'])
      await nextTick()
      const imgs = wrapper.findAll('.manga-page')
      expect(imgs).toHaveLength(2)
      // счётчик инициализирован до load-событий: ещё ничего не эмитится
      expect(wrapper.emitted('media-loaded')).toBeFalsy()
      await imgs[0].trigger('load')
      await imgs[1].trigger('load')
      await nextTick()
      expect(wrapper.emitted('media-loaded')).toHaveLength(1)
      expect(wrapper.emitted('media-error')).toBeFalsy()
      wrapper.unmount()
    })

    it('emits media-error when a page img errors (spread settled)', async () => {
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg'])
      await nextTick()
      const imgs = wrapper.findAll('.manga-page')
      await imgs[0].trigger('error')
      await imgs[1].trigger('load')
      await nextTick()
      expect(wrapper.emitted('media-error')).toHaveLength(1)
      expect(wrapper.emitted('media-loaded')).toBeFalsy()
      wrapper.unmount()
    })

    it('spreadMedia counter is {total, settled, errored}; video pages settle at mount (preload=none)', async () => {
      const wrapper = mountManga(['/p1.jpg', '/v1.mp4'], ['image', 'video'])
      await nextTick()
      // видео пре-сетлится на mount, картинка ещё висит
      expect((wrapper.vm as any).spreadMedia).toEqual({ total: 2, settled: 1, errored: 0 })
      await wrapper.find('img.manga-page').trigger('load')
      await nextTick()
      expect((wrapper.vm as any).spreadMedia).toEqual({ total: 2, settled: 2, errored: 0 })
      expect(wrapper.emitted('media-loaded')).toHaveLength(1)
      wrapper.unmount()
    })

    it('video-only spread emits media-loaded at mount without any loadeddata', async () => {
      const wrapper = mountManga(['/v1.mp4'], ['video'])
      await nextTick()
      expect((wrapper.vm as any).spreadMedia).toEqual({ total: 1, settled: 1, errored: 0 })
      expect(wrapper.emitted('media-loaded')).toHaveLength(1)
      wrapper.unmount()
    })

    it('re-emits media-loaded after navigating to the next spread (counter resets)', async () => {
      const wrapper = mountManga(['/p1.jpg', '/p2.jpg', '/p3.jpg', '/p4.jpg'])
      await nextTick()
      let imgs = wrapper.findAll('.manga-page')
      await imgs[0].trigger('load')
      await imgs[1].trigger('load')
      await nextTick()
      expect(wrapper.emitted('media-loaded')).toHaveLength(1)

      await (wrapper.vm as unknown as { nextSpread: () => Promise<void> }).nextSpread()
      await nextTick()
      imgs = wrapper.findAll('.manga-page')
      await imgs[0].trigger('load')
      await imgs[1].trigger('load')
      await nextTick()
      expect(wrapper.emitted('media-loaded')).toHaveLength(2)
      wrapper.unmount()
    })
  })
})
