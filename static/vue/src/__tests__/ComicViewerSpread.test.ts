import { describe, it, expect, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ComicViewer from '../shared/viewer/ComicViewer.vue'
import { buildSpreadLayout } from '../shared/viewer/spreadLayout'
import i18n from '../i18n'
import type { ComicPage } from '../shared/viewer/types'

/* ═══════════════════════════════════════════════════════════════
 * ComicViewer — режим spread (D2).
 * Раскладка — чистая функция buildSpreadLayout: обложка (индекс 0)
 * отдельно, дальше пары (1,2)(3,4)…, последняя отдельно при нечётном
 * индексе. Проверяем: unit-тесты раскладки, 3 кнопки режимов,
 * рендер разворота, навигацию с page-change = первая страница разворота
 * и зум конкретной страницы разворота.
 * ═══════════════════════════════════════════════════════════════ */

const pages5: ComicPage[] = [
  { id: 1, file_path: '/test/01.png', page_number: 1 },
  { id: 2, file_path: '/test/02.png', page_number: 2 },
  { id: 3, file_path: '/test/03.png', page_number: 3 },
  { id: 4, file_path: '/test/04.png', page_number: 4 },
  { id: 5, file_path: '/test/05.png', page_number: 5 },
]

function mountViewer(pages: ComicPage[] = pages5, initialPage?: number): VueWrapper {
  return mount(ComicViewer, {
    props: { pages, initialPage },
    global: { plugins: [i18n] },
  })
}

function lastPageChange(wrapper: VueWrapper): number[] {
  const emits = wrapper.emitted('page-change') ?? []
  return (emits[emits.length - 1] ?? []) as number[]
}

afterEach(() => {
  document.body.style.overflow = ''
})

describe('buildSpreadLayout (D2, чистая функция)', () => {
  it('N=0 → пусто', () => {
    expect(buildSpreadLayout(0)).toEqual([])
  })

  it('N=1 → обложка одна', () => {
    expect(buildSpreadLayout(1)).toEqual([[0]])
  })

  it('N=2 → [0, 1] (2 файла — один разворот, обложка вместе со второй)', () => {
    expect(buildSpreadLayout(2)).toEqual([[0, 1]])
  })

  it('N=3 → [0, (1,2)]', () => {
    expect(buildSpreadLayout(3)).toEqual([[0], [1, 2]])
  })

  it('N=4 → [0, (1,2), 3] (последняя без пары)', () => {
    expect(buildSpreadLayout(4)).toEqual([[0], [1, 2], [3]])
  })

  it('N=5 → [0, (1,2), (3,4)]', () => {
    expect(buildSpreadLayout(5)).toEqual([[0], [1, 2], [3, 4]])
  })

  it('N=6 → [0, (1,2), (3,4), 5] (последняя без пары)', () => {
    expect(buildSpreadLayout(6)).toEqual([[0], [1, 2], [3, 4], [5]])
  })
})

describe('buildSpreadLayout — видео-страницы (F1, isSingle)', () => {
  it('видео в середине (индекс 2) никогда не попадает в пару', () => {
    expect(buildSpreadLayout(5, (i) => i === 2)).toEqual([[0], [1], [2], [3, 4]])
  })

  it('видео на месте второго в паре (индекс 1) — оба одиночные, дальше пары', () => {
    expect(buildSpreadLayout(5, (i) => i === 1)).toEqual([[0], [1], [2, 3], [4]])
  })

  it('видео подряд (индексы 1 и 2) — каждый одиночный', () => {
    expect(buildSpreadLayout(4, (i) => i === 1 || i === 2)).toEqual([[0], [1], [2], [3]])
  })

  it('2 страницы, вторая — видео: N=2 перекрывает F1 — оба на развороте', () => {
    expect(buildSpreadLayout(2, (i) => i === 1)).toEqual([[0, 1]])
  })

  it('2 страницы, первая — видео: N=2 перекрывает F1 — оба на развороте', () => {
    expect(buildSpreadLayout(2, (i) => i === 0)).toEqual([[0, 1]])
  })

  it('без предиката раскладка прежняя (регрессия картинок)', () => {
    expect(buildSpreadLayout(2)).toEqual([[0, 1]])
    expect(buildSpreadLayout(5)).toEqual([[0], [1, 2], [3, 4]])
    expect(buildSpreadLayout(6)).toEqual([[0], [1, 2], [3, 4], [5]])
  })
})

describe('ComicViewer.vue — режим spread', () => {
  it('тулбар: три кнопки режимов (Page/Spread/Scroll) и Full screen следом', async () => {
    const wrapper = mountViewer()
    await nextTick()

    // Порядок взят из шаблона `ComicViewer.vue:372-401`: Page, Spread, Full screen,
    // Scroll. Full screen — ДЕЙСТВИЕ, а не четвёртый режим, поэтому он стоит
    // между режимами и не участвует в проверке «активного режима» ниже.
    const toolButtons = wrapper.findAll('.cv-tool-group')[0]!.findAll('.cv-tool-btn')
    const labels = toolButtons.map((b) => b.attributes('aria-label'))
    expect(labels).toEqual(['Page mode', 'Spread mode', 'Full screen', 'Scroll mode'])

    const modeLabels = labels.filter((l) => l !== 'Full screen')
    expect(modeLabels).toEqual(['Page mode', 'Spread mode', 'Scroll mode'])
    const modeButtons = toolButtons.filter((b) => b.attributes('aria-label') !== 'Full screen')

    // по умолчанию активен постраничный режим
    expect(modeButtons[0]!.classes()).toContain('cv-tool-btn--active')
    expect(wrapper.find('.cv-page-img').exists()).toBe(true)
    wrapper.unmount()
  })

  it('spread: обложка отдельно, дальше пары; счётчик = первая страница разворота', async () => {
    const wrapper = mountViewer()
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()

    // N=5 → [[0],[1,2],[3,4]]: на старте обложка одна
    expect(wrapper.find('.cv-spread').exists()).toBe(true)
    const cover = wrapper.find('.cv-spread-img')
    expect(cover.attributes('src')).toBe('/api/media?path=%2Ftest%2F01.png')
    expect(cover.classes()).toContain('cv-spread-img--single')
    expect(wrapper.findAll('.cv-spread-img')).toHaveLength(1)
    expect(wrapper.find('.cv-counter').text()).toBe('1 / 5')
    wrapper.unmount()
  })

  it('spread: комикс из 2 страниц — обе на одном развороте, навигации нет', async () => {
    const pages2: ComicPage[] = [
      { id: 1, file_path: '/test/01.png', page_number: 1 },
      { id: 2, file_path: '/test/02.png', page_number: 2 },
    ]
    const wrapper = mountViewer(pages2)
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()

    // обе страницы рядом: обложка НЕ отдельно (спец-случай N=2)
    const imgs = wrapper.findAll('.cv-spread-img')
    expect(imgs).toHaveLength(2)
    expect(imgs[0]!.attributes('src')).toBe('/api/media?path=%2Ftest%2F01.png')
    expect(imgs[1]!.attributes('src')).toBe('/api/media?path=%2Ftest%2F02.png')
    // парный разворот → класс одиночной страницы не ставится
    expect(imgs[0]!.classes()).not.toContain('cv-spread-img--single')
    expect(imgs[1]!.classes()).not.toContain('cv-spread-img--single')
    // единственный разворот → навигация отсутствует, счётчик «1 / 2»
    expect(wrapper.find('.cv-nav-next').exists()).toBe(false)
    expect(wrapper.find('.cv-nav-prev').exists()).toBe(false)
    expect(wrapper.find('.cv-counter').text()).toBe('1 / 2')
    wrapper.unmount()
  })

  it('spread next/prev: page-change = первая страница разворота (2, затем 4)', async () => {
    const wrapper = mountViewer()
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()

    // → разворот (1,2): страницы 2 и 3, счётчик «2 / 5», эмит 2
    await wrapper.find('.cv-nav-next').trigger('click')
    await nextTick()
    const imgs = wrapper.findAll('.cv-spread-img')
    expect(imgs).toHaveLength(2)
    expect(imgs[0]!.attributes('src')).toBe('/api/media?path=%2Ftest%2F02.png')
    expect(imgs[1]!.attributes('src')).toBe('/api/media?path=%2Ftest%2F03.png')
    expect(wrapper.find('.cv-counter').text()).toBe('2 / 5')
    expect(lastPageChange(wrapper)).toEqual([2])

    // → разворот (3,4): страницы 4 и 5, счётчик «4 / 5», эмит 4
    await wrapper.find('.cv-nav-next').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.cv-spread-img')).toHaveLength(2)
    expect(wrapper.find('.cv-counter').text()).toBe('4 / 5')
    expect(lastPageChange(wrapper)).toEqual([4])

    // последний разворот: next скрыт
    expect(wrapper.find('.cv-nav-next').exists()).toBe(false)

    // ← назад → разворот (1,2), эмит 2
    await wrapper.find('.cv-nav-prev').trigger('click')
    await nextTick()
    expect(wrapper.find('.cv-counter').text()).toBe('2 / 5')
    expect(lastPageChange(wrapper)).toEqual([2])
    wrapper.unmount()
  })

  it('spread: зум берёт РАЗВОРОТ ЦЕЛИКОМ — обе страницы в одном объекте', async () => {
    const wrapper = mountViewer()
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()
    await wrapper.find('.cv-nav-next').trigger('click')
    await nextTick()

    // Клик по ЛЮБОЙ половине разворота открывает разворот, а не половину: панорама
    // и масштаб живут на одной рамке (`.cv-zoom-img`), поэтому линза двигает оба
    // листа вместе. Прежнее поведение — «зум одной страницы разворота» — это ровно
    // то, что чинилось: увеличенная страница теряла свою пару.
    const second = wrapper.findAll('.cv-spread-img')[1]!
    await second.trigger('click')
    await nextTick()

    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(true)
    const unit = wrapper.find('.cv-zoom-spread')
    expect(unit.exists()).toBe(true)
    // тот самый класс, на котором уже висят drag/scale и который меряет колесо
    expect(unit.classes()).toContain('cv-zoom-img')
    expect(unit.attributes('style')).toContain('scale(1)')

    const zoomed = unit.findAll('.cv-zoom-page')
    expect(zoomed.map((p) => p.attributes('src'))).toEqual([
      '/api/media?path=%2Ftest%2F02.png',
      '/api/media?path=%2Ftest%2F03.png',
    ])
    // и одиночной картинки в оверлее рядом с парой нет
    expect(wrapper.find('img.cv-zoom-img').exists()).toBe(false)

    await wrapper.find('.cv-zoom-close').trigger('click')
    await nextTick()
    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(false)
    wrapper.unmount()
  })

  it('spread: глубокий ?page=4 открывает разворот (3,4), а не среднюю страницу', async () => {
    const wrapper = mountViewer(pages5, 4)
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()

    // текущая страница 4 (0-based 3) лежит в группе [3,4] → обе страницы на экране
    expect(wrapper.findAll('.cv-spread-img')).toHaveLength(2)
    expect(wrapper.findAll('.cv-spread-img')[0]!.attributes('src')).toBe('/api/media?path=%2Ftest%2F04.png')
    expect(wrapper.find('.cv-counter').text()).toBe('4 / 5')
    wrapper.unmount()
  })

  it('spread: видео-страница рендерится ОДИНОЧНОЙ, никогда не в паре (F1, N>2)', async () => {
    const pagesVideo: ComicPage[] = [
      { id: 1, file_path: '/test/01.png', page_number: 1 },
      { id: 2, file_path: '/test/02.mp4', page_number: 2 },
      { id: 3, file_path: '/test/03.png', page_number: 3 },
    ]
    const wrapper = mountViewer(pagesVideo)
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()

    // разворот 1: обложка-картинка одна, видео нет
    expect(wrapper.findAll('.cv-spread-img')).toHaveLength(1)
    expect(wrapper.findAll('.cv-spread-video')).toHaveLength(0)

    // → разворот 2: ТОЛЬКО одиночное видео (не встаёт в пару)
    await wrapper.find('.cv-nav-next').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.cv-spread-video')).toHaveLength(1)
    expect(wrapper.findAll('.cv-spread-img')).toHaveLength(0)
    const video = wrapper.find('.cv-spread-video')
    expect(video.attributes('controls')).toBeDefined()
    expect(video.attributes('preload')).toBe('metadata')
    expect(video.attributes('src')).toBe('/api/media?path=%2Ftest%2F02.mp4')
    // одиночное видео — полная ширина (--single)
    expect(video.classes()).toContain('cv-spread-video--single')
    expect(wrapper.find('.cv-counter').text()).toBe('2 / 3')

    // → разворот 3: третья картинка отдельно, навигация кончилась
    await wrapper.find('.cv-nav-next').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.cv-spread-img')).toHaveLength(1)
    expect(wrapper.findAll('.cv-spread-video')).toHaveLength(0)
    expect(wrapper.find('.cv-counter').text()).toBe('3 / 3')
    expect(wrapper.find('.cv-nav-next').exists()).toBe(false)
    wrapper.unmount()
  })

  it('spread: 2 страницы (картинка + видео) — оба на одном развороте (N=2 перекрывает F1)', async () => {
    const pagesMix: ComicPage[] = [
      { id: 1, file_path: '/test/01.png', page_number: 1 },
      { id: 2, file_path: '/test/02.mp4', page_number: 2 },
    ]
    const wrapper = mountViewer(pagesMix)
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()

    // обе страницы рядом: картинка (половина) + видео (половина)
    expect(wrapper.findAll('.cv-spread-img')).toHaveLength(1)
    expect(wrapper.findAll('.cv-spread-video')).toHaveLength(1)
    const video = wrapper.find('.cv-spread-video')
    expect(video.attributes('src')).toBe('/api/media?path=%2Ftest%2F02.mp4')
    expect(video.attributes('controls')).toBeDefined()
    expect(video.classes()).not.toContain('cv-spread-video--single')
    expect(wrapper.find('.cv-spread-img').classes()).not.toContain('cv-spread-img--single')
    // единственный разворот → навигации нет, счётчик «1 / 2»
    expect(wrapper.find('.cv-nav-next').exists()).toBe(false)
    expect(wrapper.find('.cv-counter').text()).toBe('1 / 2')
    wrapper.unmount()
  })

  it('spread: комикс из 2 видео — оба на одном развороте', async () => {
    const pages2v: ComicPage[] = [
      { id: 1, file_path: '/test/01.mp4', page_number: 1 },
      { id: 2, file_path: '/test/02.webm', page_number: 2 },
    ]
    const wrapper = mountViewer(pages2v)
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()

    const videos = wrapper.findAll('.cv-spread-video')
    expect(videos).toHaveLength(2)
    expect(videos[0]!.attributes('src')).toBe('/api/media?path=%2Ftest%2F01.mp4')
    expect(videos[1]!.attributes('src')).toBe('/api/media?path=%2Ftest%2F02.webm')
    expect(videos[0]!.classes()).not.toContain('cv-spread-video--single')
    expect(videos[1]!.classes()).not.toContain('cv-spread-video--single')
    expect(wrapper.find('.cv-nav-next').exists()).toBe(false)
    expect(wrapper.find('.cv-counter').text()).toBe('1 / 2')
    wrapper.unmount()
  })

  it('scroll (webtoon): видео рендерится как одиночный блок <video>', async () => {
    const pagesVideo: ComicPage[] = [
      { id: 1, file_path: '/test/01.png', page_number: 1 },
      { id: 2, file_path: '/test/02.webm', page_number: 2 },
    ]
    const wrapper = mountViewer(pagesVideo)
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Scroll mode"]').trigger('click')
    await nextTick()

    const videos = wrapper.findAll('.cv-scroll-video')
    expect(videos).toHaveLength(1)
    expect(videos[0]!.attributes('controls')).toBeDefined()
    expect(videos[0]!.attributes('preload')).toBe('metadata')
    expect(videos[0]!.attributes('src')).toBe('/api/media?path=%2Ftest%2F02.webm')
    // картинка рядом — по-прежнему <img>
    expect(wrapper.findAll('.cv-scroll-img')).toHaveLength(1)
    wrapper.unmount()
  })
})
