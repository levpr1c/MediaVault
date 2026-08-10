import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import i18n from '../i18n'
import ComicsCatalogView from '../mediavault/views/ComicsCatalogView.vue'
import { createMediaVaultRouter } from '../mediavault/router'
import type { Comic } from '../mediavault/stores/useMediaVaultStore'

/* ═══════════════════════════════════════════════════════════════
 * ComicsCatalogView — обложки комиксов (C1: восстановление превью).
 * Обложки идут через ЖИВОЙ /api/thumbnail?path= (SSRF-защищённый
 * эндпоинт, AVIF on demand), а не через статический mount /thumbs,
 * который в проде не существует. Проверяем через DOM (src карточки),
 * декодируя path через URLSearchParams.
 * ═══════════════════════════════════════════════════════════════ */

const comics: Comic[] = [
  {
    id: 1,
    title: 'My Comic',
    cover: 'Comics/My Comic/001.png',
    created_at: '2026-01-01',
    source: 'local',
    page_count: 2,
  },
  {
    id: 2,
    title: 'No Cover',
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

function mountCatalog(fetchMock: ReturnType<typeof vi.fn>): VueWrapper {
  vi.stubGlobal('fetch', fetchMock)
  const router = createMediaVaultRouter(createMemoryHistory())
  return mount(ComicsCatalogView, {
    global: {
      plugins: [createPinia(), i18n, router],
    },
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('ComicsCatalogView', () => {
  it('coverUrl() builds /api/thumbnail?path= with the encoded cover', async () => {
    const wrapper = mountCatalog(vi.fn().mockResolvedValue(okJson(comics)))
    await flushPromises()

    const img = wrapper.find('.cc-cover-img')
    expect(img.exists()).toBe(true)
    const src = img.attributes('src') ?? ''
    expect(src).toMatch(/^\/api\/thumbnail\?path=/)
    expect(new URLSearchParams(src.split('?')[1]).get('path')).toBe(comics[0].cover)

    wrapper.unmount()
  })

  it('renders a placeholder instead of a broken /thumbs URL when cover is null', async () => {
    const wrapper = mountCatalog(vi.fn().mockResolvedValue(okJson(comics)))
    await flushPromises()

    const cards = wrapper.findAll('.cc-card')
    expect(cards).toHaveLength(2)
    const noCoverCard = cards[1]
    expect(noCoverCard.find('img.cc-cover-img').exists()).toBe(false)
    expect(noCoverCard.find('.cc-cover-placeholder').exists()).toBe(true)
    expect(wrapper.findAll('img.cc-cover-img')).toHaveLength(1)

    wrapper.unmount()
  })
})
