import { describe, it, expect, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ComicViewer from '../mediavault/components/ComicViewer.vue'
import { buildSpreadLayout } from '../mediavault/utils/spreadLayout'
import i18n from '../i18n'
import type { ComicPage } from '../mediavault/stores/useMediaVaultStore'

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

  it('N=2 → [0, 1] (вторая без пары)', () => {
    expect(buildSpreadLayout(2)).toEqual([[0], [1]])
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

describe('ComicViewer.vue — режим spread', () => {
  it('тулбар: ровно 3 кнопки режимов (Page/Spread/Scroll)', async () => {
    const wrapper = mountViewer()
    await nextTick()

    const modeButtons = wrapper.findAll('.cv-tool-group')[0]!.findAll('.cv-tool-btn')
    const labels = modeButtons.map((b) => b.attributes('aria-label'))
    expect(labels).toEqual(['Page mode', 'Spread mode', 'Scroll mode'])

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

  it('spread: зум открывает конкретную страницу разворота (вторая картинка)', async () => {
    const wrapper = mountViewer()
    await nextTick()

    await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
    await nextTick()
    await wrapper.find('.cv-nav-next').trigger('click')
    await nextTick()

    const second = wrapper.findAll('.cv-spread-img')[1]!
    await second.trigger('click')
    await nextTick()

    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(true)
    expect(wrapper.find('.cv-zoom-img').attributes('src')).toBe('/api/media?path=%2Ftest%2F03.png')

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
})
