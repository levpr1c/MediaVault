import { describe, it, expect } from 'vitest'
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
      ;(wrapper.vm as unknown as { nextSpread: () => void }).nextSpread()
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
      ;(wrapper.vm as unknown as { nextSpread: () => void }).nextSpread()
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
})
