import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import i18n from '../i18n'
import ComicReaderView from '../mediavault/views/ComicReaderView.vue'
import { createMediaVaultRouter } from '../mediavault/router'

/* ═══════════════════════════════════════════════════════════════
 * ComicReaderView — регрессия модалки/ридера (D3).
 * 1) Гейт ready: ComicViewer рендерится ТОЛЬКО при state==='ready'
 *    (при idle/loading pages=[] и initialPage>1 ридер клампился к 1
 *    и затирал ?page= в URL — баг «Open as page со 2-й страницы»).
 * 2) Deep-link ?page=2: ридер стартует со 2-й страницы и НЕ трогает URL.
 * ═══════════════════════════════════════════════════════════════ */

const SFC_PATH = join(process.cwd(), 'src/mediavault/views/ComicReaderView.vue')
const SFC_SOURCE = readFileSync(SFC_PATH, 'utf8')

const apiPages = {
  title: 'Test Comic',
  pages: [
    { page_number: 1, path: '/test/01.png' },
    { page_number: 2, path: '/test/02.png' },
    { page_number: 3, path: '/test/03.png' },
    { page_number: 4, path: '/test/04.png' },
    { page_number: 5, path: '/test/05.png' },
  ],
}

interface MockResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, status: 200, json: async () => data }
}

async function mountReader(path: string, fetchMock: ReturnType<typeof vi.fn>): Promise<{ wrapper: VueWrapper; router: Router }> {
  vi.stubGlobal('fetch', fetchMock)
  const router = createMediaVaultRouter(createMemoryHistory())
  await router.push(path)
  await router.isReady()
  const wrapper = mount(ComicReaderView, {
    global: { plugins: [i18n, router] },
  })
  return { wrapper, router }
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('ComicReaderView — гейт ready (D3)', () => {
  it('исходник: ComicViewer защищён v-else-if="state === \'ready\'" (не idle)', () => {
    const readyIdx = SFC_SOURCE.indexOf(`v-else-if="state === 'ready'"`)
    const viewerIdx = SFC_SOURCE.indexOf('<ComicViewer')
    expect(readyIdx, 'должен быть v-else-if state === ready').toBeGreaterThan(-1)
    expect(viewerIdx, '<ComicViewer должен быть ПОСЛЕ гейта ready').toBeGreaterThan(readyIdx)
  })

  it('loading: ComicViewer не рендерится (только спиннер), пока fetch не завершился', async () => {
    // fetch, который никогда не резолвится → состояние loading остаётся навсегда
    const pending = new Promise<MockResponse>(() => {})
    const { wrapper } = await mountReader('/comics/5', vi.fn().mockReturnValue(pending))

    expect(wrapper.find('.cr-spin').exists()).toBe(true)
    expect(wrapper.find('.cv-root').exists()).toBe(false)
    expect(wrapper.find('.cv-counter').exists()).toBe(false)

    wrapper.unmount()
  })

  it('not-found: ComicViewer не рендерится', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) })
    const { wrapper } = await mountReader('/comics/999', fetchMock)
    await flushPromises()

    expect(wrapper.find('.cr-title').text()).toContain('Comic not found')
    expect(wrapper.find('.cv-root').exists()).toBe(false)

    wrapper.unmount()
  })

  it('error: ComicViewer не рендерится', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'))
    const { wrapper } = await mountReader('/comics/5', fetchMock)
    await flushPromises()

    expect(wrapper.find('.cr-title').text()).toContain('Failed to load comic')
    expect(wrapper.find('.cv-root').exists()).toBe(false)

    wrapper.unmount()
  })
})

describe('ComicReaderView — deep-link ?page= (D3)', () => {
  it('?page=2 → ридер стартует со 2-й страницы и не затирает query в URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(apiPages))
    const { wrapper, router } = await mountReader('/comics/5?page=2', fetchMock)
    await flushPromises()

    // гейт ready прошёл: ридер на месте, счётчик «2 / 5»
    expect(wrapper.find('.cv-root').exists()).toBe(true)
    expect(wrapper.find('.cv-counter').text()).toBe('2 / 5')
    const img = wrapper.find('.cv-page-img')
    expect(img.attributes('src')).toBe('/api/media?path=%2Ftest%2F02.png')
    expect(img.attributes('alt')).toBe('Page 2')

    // URL НЕ затёрт: query.page по-прежнему «2»
    expect(router.currentRoute.value.query.page).toBe('2')

    wrapper.unmount()
  })

  it('?page= (вне диапазона) → клампится к последней странице, URL синкается к ней', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(apiPages))
    const { wrapper, router } = await mountReader('/comics/5?page=99', fetchMock)
    await flushPromises()

    expect(wrapper.find('.cv-counter').text()).toBe('5 / 5')
    expect(router.currentRoute.value.query.page).toBe('5')

    wrapper.unmount()
  })
})
