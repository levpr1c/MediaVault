import { describe, it, expect, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ComicViewer from '../shared/viewer/ComicViewer.vue'
import i18n from '../i18n'
import type { ComicPage } from '../shared/viewer/types'

/* ───── CSS source contract (happy-dom не инжектит <style> из SFC) ───── */
const SFC_PATH = join(process.cwd(), 'src/shared/viewer/ComicViewer.vue')
const SFC_SOURCE = readFileSync(SFC_PATH, 'utf8')

function cvCssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SFC_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

function zIndex(selector: string): number {
  const block = cvCssBlock(selector)
  const m = block.match(/z-index:\s*(\d+)/)
  expect(m, `${selector} должен содержать z-index`).toBeTruthy()
  return Number(m![1])
}

/* ───── Mount helper (ComicViewer требует vue-i18n; страницы — как у модалки) ───── */
const pages: ComicPage[] = [
  { id: 1, file_path: '/test/01.png', page_number: 1 },
  { id: 2, file_path: '/test/02.png', page_number: 2 },
]

function mountViewer(): VueWrapper {
  return mount(ComicViewer, {
    props: { pages },
    global: { plugins: [i18n] },
  })
}

/** Инлайн-transform зум-картинки (стиль приходит из computed zoomStyle). */
function zoomTransform(wrapper: VueWrapper): string {
  return wrapper.find('.cv-zoom-img').attributes('style') ?? ''
}

/** Числовой scale из transform (JS: 1.4*1.4 = 1.9599999999999997 → сравниваем через toBeCloseTo). */
function zoomScale(wrapper: VueWrapper): number {
  const m = zoomTransform(wrapper).match(/scale\(([\d.]+)\)/)
  expect(m, 'transform должен содержать scale(...)').toBeTruthy()
  return Number(m![1])
}

afterEach(() => {
  document.body.style.overflow = ''
})

describe('ComicViewer.vue', () => {
  /* ─── Smoke: страница рендерится, next/prev работают ─── */
  describe('smoke', () => {
    it('renders the first page and the 1/N counter', async () => {
      const wrapper = mountViewer()
      await nextTick()

      const img = wrapper.find('.cv-page-img')
      expect(img.exists()).toBe(true)
      expect(img.attributes('src')).toBe('/api/media?path=%2Ftest%2F01.png')
      expect(wrapper.find('.cv-counter').text()).toBe('1 / 2')
      wrapper.unmount()
    })

    it('next/prev navigate through pages and hide the nav buttons at edges', async () => {
      const wrapper = mountViewer()
      await nextTick()

      // первая страница: prev скрыт, next виден
      expect(wrapper.find('.cv-nav-prev').exists()).toBe(false)
      expect(wrapper.find('.cv-nav-next').exists()).toBe(true)

      await wrapper.find('.cv-nav-next').trigger('click')
      await nextTick()
      expect(wrapper.find('.cv-counter').text()).toBe('2 / 2')
      expect(wrapper.find('.cv-page-img').attributes('src')).toBe('/api/media?path=%2Ftest%2F02.png')
      // последняя страница: next скрыт, prev виден
      expect(wrapper.find('.cv-nav-next').exists()).toBe(false)
      expect(wrapper.find('.cv-nav-prev').exists()).toBe(true)

      await wrapper.find('.cv-nav-prev').trigger('click')
      await nextTick()
      expect(wrapper.find('.cv-counter').text()).toBe('1 / 2')
      wrapper.unmount()
    })
  })

  /* ─── C4: позиционирование зум-оверлея + тулбар поверх ─── */
  describe('zoom overlay (C4)', () => {
    it('zoomStyle: flex-центр оверлея — без translate(-50%); scale работает', async () => {
      const wrapper = mountViewer()
      await nextTick()

      // открыть зум кликом по странице
      await wrapper.find('.cv-page-img').trigger('click')
      await nextTick()

      const overlay = wrapper.find('.cv-zoom-overlay')
      expect(overlay.exists()).toBe(true)
      expect(wrapper.find('.cv-zoom-img').exists()).toBe(true)

      // double-centering убран: transform = translate(drag) scale(...), без -50%
      expect(zoomTransform(wrapper)).toContain('translate(0px, 0px) scale(1)')
      expect(zoomTransform(wrapper)).not.toContain('-50%')

      // зум до scale ≈1.96 (два клика × 1.4) — -50% так и не возвращается
      await wrapper.find('.cv-tool-btn[aria-label="Zoom in"]').trigger('click')
      await nextTick()
      await wrapper.find('.cv-tool-btn[aria-label="Zoom in"]').trigger('click')
      await nextTick()
      expect(zoomScale(wrapper)).toBeCloseTo(1.96, 10)
      expect(zoomTransform(wrapper)).not.toContain('-50%')

      // зум вниз — прежний масштаб (1.96 / 1.4 = 1.4)
      await wrapper.find('.cv-tool-btn[aria-label="Zoom out"]').trigger('click')
      await nextTick()
      expect(zoomScale(wrapper)).toBeCloseTo(1.4, 10)
      expect(zoomTransform(wrapper)).not.toContain('-50%')
      wrapper.unmount()
    })

    it('toolbar zoom controls stay reachable while the overlay is open; close button closes', async () => {
      const wrapper = mountViewer()
      await nextTick()

      await wrapper.find('.cv-page-img').trigger('click')
      await nextTick()
      expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(true)
      expect(document.body.style.overflow).toBe('hidden')

      // тулбар (z-index 9999 > 9998) работает прямо при открытом оверлее
      const toolbar = wrapper.find('.cv-toolbar')
      expect(toolbar.exists()).toBe(true)
      await toolbar.find('.cv-tool-btn[aria-label="Zoom in"]').trigger('click')
      await nextTick()
      expect(zoomTransform(wrapper)).toContain('scale(1.4)')

      // кнопка закрытия в самом оверлее
      await wrapper.find('.cv-zoom-close').trigger('click')
      await nextTick()
      expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(false)
      expect(document.body.style.overflow).toBe('')
      wrapper.unmount()
    })
  })

  /* ─── CSS-контракт слоёв (C4): тулбар над зум-оверлеем ─── */
  describe('layer contract (C4)', () => {
    it('.cv-toolbar z-index выше .cv-zoom-overlay (9999 > 9998)', () => {
      const toolbar = zIndex('.cv-toolbar')
      const overlay = zIndex('.cv-zoom-overlay')
      expect(toolbar).toBeGreaterThan(overlay)
    })

    it('.cv-zoom-hint сдвинут вверх, чтобы не перекрываться тулбаром', () => {
      const hint = cvCssBlock('.cv-zoom-hint')
      const m = hint.match(/bottom:\s*(\d+)px/)
      expect(m, '.cv-zoom-hint должен иметь bottom в px').toBeTruthy()
      expect(Number(m![1])).toBeGreaterThan(64)
    })
  })

  /* ─── F1: видео-страницы (по расширению path — type/mime в API нет) ─── */
  describe('video pages (F1)', () => {
    it('lightbox: .mp4-страница рендерит <video controls preload="metadata"> с правильным src', async () => {
      const videoPages: ComicPage[] = [{ id: 1, file_path: '/test/01.mp4', page_number: 1 }]
      const wrapper = mount(ComicViewer, {
        props: { pages: videoPages },
        global: { plugins: [i18n] },
      })
      await nextTick()

      // <img> не рендерится — вместо него <video>
      expect(wrapper.find('.cv-page-img').exists()).toBe(false)
      const video = wrapper.find('.cv-page-video')
      expect(video.exists()).toBe(true)
      expect(video.attributes('controls')).toBeDefined()
      expect(video.attributes('preload')).toBe('metadata')
      expect(video.attributes('src')).toBe('/api/media?path=%2Ftest%2F01.mp4')

      // клик по видео не открывает зум-оверлей (у видео нативные controls)
      await video.trigger('click')
      await nextTick()
      expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(false)

      // счётчик и навигация работают как для картинок
      expect(wrapper.find('.cv-counter').text()).toBe('1 / 1')
      wrapper.unmount()
    })

    it('lightbox: обычная картинка по-прежнему <img>, видео не появляется', async () => {
      const wrapper = mountViewer() // pages = 2 PNG
      await nextTick()

      expect(wrapper.find('.cv-page-img').exists()).toBe(true)
      expect(wrapper.find('.cv-page-video').exists()).toBe(false)
      expect(wrapper.find('.cv-page-img').attributes('src')).toBe('/api/media?path=%2Ftest%2F01.png')
      wrapper.unmount()
    })

    it('расширение определяется нижним регистром: .MP4 тоже видео (без type/mime в API)', async () => {
      const upper: ComicPage[] = [{ id: 1, file_path: '/test/CLIP.MP4', page_number: 1 }]
      const wrapper = mount(ComicViewer, {
        props: { pages: upper },
        global: { plugins: [i18n] },
      })
      await nextTick()

      const video = wrapper.find('.cv-page-video')
      expect(video.exists()).toBe(true)
      expect(video.attributes('src')).toBe('/api/media?path=%2Ftest%2FCLIP.MP4')
      wrapper.unmount()
    })
  })
})
