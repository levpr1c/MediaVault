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
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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
    // Resolved by TITLE, never by index: the default ordering is `newest first`, so
    // the position of a row is a fact about its date, not about the fixture's order.
    const noCoverCard = cards.find((card) => card.text().includes('No Cover'))!
    expect(noCoverCard).toBeDefined()
    expect(noCoverCard.find('img.cc-cover-img').exists()).toBe(false)
    expect(noCoverCard.find('.cc-cover-placeholder').exists()).toBe(true)
    expect(wrapper.findAll('img.cc-cover-img')).toHaveLength(1)

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════
 * C2 — Кнопка Scan (admin-only): POST /api/comics/auto-fetch +
 * polling GET /api/admin/scan-progress. Роль читается из
 * data-role на #app (templates/mediavault.html:11-12) через
 * mediavault/utils/shellAuth.readShellAuth(). Если #app/роль
 * отсутствуют — кнопка скрыта (безопасный дефолт).
 * ═══════════════════════════════════════════════════════════════ */
describe('ComicsCatalogView — C2 Scan button', () => {
  function mockRole(role: string | null): void {
    const el = { dataset: { role } } as unknown as HTMLElement
    vi.spyOn(document, 'getElementById').mockReturnValue(el)
  }

  it('shows the Scan button for admin role', async () => {
    mockRole('admin')
    const wrapper = mountCatalog(vi.fn().mockResolvedValue(okJson(comics)))
    await flushPromises()

    const scan = wrapper.find('.cc-scan')
    expect(scan.exists()).toBe(true)
    expect(scan.attributes('title')).toBe('Scan')

    wrapper.unmount()
  })

  it('hides the Scan button for user role', async () => {
    mockRole('user')
    const wrapper = mountCatalog(vi.fn().mockResolvedValue(okJson(comics)))
    await flushPromises()

    expect(wrapper.find('.cc-scan').exists()).toBe(false)

    wrapper.unmount()
  })

  it('hides the Scan button when #app/data-role is missing (safe default)', async () => {
    mockRole(null)
    const wrapper = mountCatalog(vi.fn().mockResolvedValue(okJson(comics)))
    await flushPromises()

    expect(wrapper.find('.cc-scan').exists()).toBe(false)

    wrapper.unmount()
  })

  it('clicking Scan POSTs to /api/comics/auto-fetch and shows busy state', async () => {
    mockRole('admin')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/comics/list') return okJson(comics)
      if (url === '/api/comics/auto-fetch') return okJson({ ok: true, async: true })
      if (url === '/api/admin/scan-progress') return okJson({ status: 'done' })
      return okJson({})
    })
    const wrapper = mountCatalog(fetchMock)
    await flushPromises()

    const scan = wrapper.find('.cc-scan')
    expect(scan.exists()).toBe(true)
    await scan.trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledWith('/api/comics/auto-fetch', { method: 'POST' })
    expect(scan.attributes('disabled')).toBeDefined()
    expect(wrapper.find('.cc-scan-status').exists()).toBe(true)

    wrapper.unmount()
  })

  it('skipped scan_in_progress starts polling (busy state) without a new scan', async () => {
    mockRole('admin')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/comics/list') return okJson(comics)
      if (url === '/api/comics/auto-fetch') return okJson({ ok: true, async: true, skipped: 'scan_in_progress' })
      return okJson({})
    })
    const wrapper = mountCatalog(fetchMock)
    await flushPromises()

    await wrapper.find('.cc-scan').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledWith('/api/comics/auto-fetch', { method: 'POST' })
    expect(wrapper.find('.cc-scan').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.cc-scan-status').exists()).toBe(true)

    wrapper.unmount()
  })
})
