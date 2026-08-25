import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import ComicsEditorView from '../content-mgmt/views/ComicsEditorView.vue'

/* ═══════════════════════════════════════════════════════════════
 * ComicsEditorView — превью комиксов (masonry-грид карточек).
 * comicThumb() (обложки карточек, класс .cm-comic-img) строит
 * /api/thumbnail?path= вместо /thumbs/ (проверяем через DOM img в
 * карточке). openPageViewer() кладёт в viewerPageUrl /api/thumbnail?path=
 * — ComicPageViewer (обёртка) извлекает path и передаёт в shared
 * ComicViewer, который строит src=/api/media?path=… (полное разрешение;
 * видео-страницы рендерит как <video>). Проверяем через defineExpose +
 * рендер ComicPageViewer (Teleport → body).
 * ═══════════════════════════════════════════════════════════════ */

const comics = [
  {
    id: 1,
    title: 'Comic One',
    cover: 'Comics/Comic One/001.png',
    created_at: '2026-01-01',
    source: 'local',
    page_count: 2,
  },
  {
    id: 2,
    title: 'Comic Two',
    cover: null,
    created_at: '2026-01-02',
    source: 'local',
    page_count: 1,
  },
]

interface MockResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, status: 200, json: async () => data }
}

function mountEditor(fetchMock: ReturnType<typeof vi.fn>): VueWrapper {
  vi.stubGlobal('fetch', fetchMock)
  return mount(ComicsEditorView, {
    global: {
      plugins: [i18n, createPinia()],
    },
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

describe('ComicsEditorView', () => {
  it('comicThumb() builds /api/thumbnail?path= for card covers', async () => {
    const wrapper = mountEditor(vi.fn().mockResolvedValue(okJson(comics)))
    await flushPromises()

    const img = wrapper.find('.cm-comic-img')
    expect(img.exists()).toBe(true)
    const src = img.attributes('src') ?? ''
    expect(src).toMatch(/^\/api\/thumbnail\?path=/)
    expect(new URLSearchParams(src.split('?')[1]).get('path')).toBe(comics[0].cover)

    wrapper.unmount()
  })

  it('comicThumb() returns null for a missing cover → fallback icon', async () => {
    const wrapper = mountEditor(vi.fn().mockResolvedValue(okJson(comics)))
    await flushPromises()

    const cards = wrapper.findAll('.cm-comic-card')
    expect(cards).toHaveLength(2)
    const noCoverCard = cards[1]
    expect(noCoverCard.find('img').exists()).toBe(false)
    expect(noCoverCard.find('.cm-comic-fallback').exists()).toBe(true)

    wrapper.unmount()
  })

  it('openPageViewer() passes the thumbnail URL; viewer renders /api/media?path=', async () => {
    const wrapper = mountEditor(vi.fn().mockResolvedValue(okJson(comics)))
    await flushPromises()

    const vm = wrapper.vm as unknown as { openPageViewer: (path: string) => void }
    vm.openPageViewer('Comics/Comic One/002.png')
    await nextTick()
    await flushPromises()

    // Обёртка F3 извлекла path из /api/thumbnail?path= и передала в shared
    // ComicViewer, который рендерит полноразмерную страницу через /api/media.
    const img = document.body.querySelector('.cv-page-img')
    expect(img).not.toBeNull()
    const src = img?.getAttribute('src') ?? ''
    expect(src).toMatch(/^\/api\/media\?path=/)
    expect(new URLSearchParams(src.split('?')[1]).get('path')).toBe('Comics/Comic One/002.png')

    wrapper.unmount()
  })
})
