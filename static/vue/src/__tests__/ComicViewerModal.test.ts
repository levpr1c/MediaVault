import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'
import i18n from '../i18n'
import ComicViewerModal from '../mediavault/components/ComicViewerModal.vue'
import { createMediaVaultRouter } from '../mediavault/router'
import type { Comic } from '../mediavault/stores/useMediaVaultStore'

/* ═══════════════════════════════════════════════════════════════
 * ComicViewerModal — модальный ридер комикса (Фаза B, каталог).
 * Реальный Teleport (не стаб): контент уезжает в document.body —
 * ищем там, как в Lightbox.test.ts. Зум-оверлей в happy-dom не
 * открывается (нет drag/wheel), поэтому Esc-гвард не срабатывает.
 * ═══════════════════════════════════════════════════════════════ */

const comic: Comic = {
  id: 5,
  title: 'Test Comic',
  cover: '/thumbs/cover.png',
  created_at: '2026-01-01',
  source: 'test',
  page_count: 2,
}

const apiData = {
  title: 'Test Comic',
  pages: [
    { page_number: 1, path: '/test/01.png' },
    { page_number: 2, path: '/test/02.png' },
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

function mountModal(comicProp: Comic | null = comic): VueWrapper {
  const router = createMediaVaultRouter(createMemoryHistory())
  const wrapper = mount(ComicViewerModal, {
    props: { comic: comicProp },
    global: {
      plugins: [i18n, router],
    },
  })
  return wrapper
}

function $panel(): HTMLElement | null {
  return document.body.querySelector('.cmv-panel')
}

function $title(): string {
  return document.body.querySelector('.cmv-title')?.textContent ?? ''
}

function $img(): HTMLImageElement | null {
  return document.body.querySelector('.cv-page-img')
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

describe('ComicViewerModal', () => {
  it('loads pages via POST /api/comics/get and renders the reader', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(apiData))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountModal()
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledWith('/api/comics/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 5 }),
    })

    // Заголовок из ответа API
    expect($title()).toContain('Test Comic')
    // Ридер смонтирован: первая страница через /api/media?path=
    expect($img()?.getAttribute('src')).toBe('/api/media?path=%2Ftest%2F01.png')
    expect($img()?.getAttribute('alt')).toBe('Page 1')

    wrapper.unmount()
  })

  it('renders a not-found state on 404 without closing', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountModal()
    await flushPromises()

    expect($panel()?.textContent).toContain('Comic not found')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('renders an error state when the fetch fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))

    const wrapper = mountModal()
    await flushPromises()

    expect($panel()?.textContent).toContain('Failed to load comic')

    wrapper.unmount()
  })

  it('close button click emits close', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(apiData)))

    const wrapper = mountModal()
    await flushPromises()

    const closeBtn = document.body.querySelector('.cmv-close') as HTMLButtonElement | null
    expect(closeBtn).not.toBeNull()
    closeBtn?.click()
    await flushPromises()

    expect(wrapper.emitted('close')).toHaveLength(1)

    wrapper.unmount()
  })

  it('Escape key emits close (zoom overlay is closed → no guard)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(apiData)))

    const wrapper = mountModal()
    await flushPromises()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    expect(wrapper.emitted('close')).toHaveLength(1)

    wrapper.unmount()
  })

  /* ─── D3: «Open as page» сохраняет позицию чтения через ?page= ─── */

  it('openAsPage pushes /comics/{id}?page=1 (стартовая страница) и эмитит close', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(apiData)))

    const wrapper = mountModal()
    await flushPromises()
    const router = (wrapper.vm as unknown as { $router: Router }).$router
    await router.isReady()

    const openBtn = Array.from(document.body.querySelectorAll('.cmv-btn')).find(
      (b) => b.textContent?.includes('Open as page'),
    ) as HTMLButtonElement | undefined
    expect(openBtn).toBeTruthy()
    openBtn?.click()

    // router.push идёт через lazy-import ComicReaderView — ждём завершения навигации
    await vi.waitFor(() => {
      expect(router.currentRoute.value.fullPath).toBe('/comics/5?page=1')
    })
    expect(wrapper.emitted('close')).toHaveLength(1)

    wrapper.unmount()
  })

  it('page-change из ридера → currentPage → openAsPage пушит {path, query:{page}}', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(apiData)))

    const wrapper = mountModal()
    await flushPromises()
    const router = (wrapper.vm as unknown as { $router: Router }).$router
    await router.isReady()

    // листаем ридер на 2-ю страницу → page-change(2) → modal.currentPage=2
    const nextBtn = document.body.querySelector('.cv-nav-next') as HTMLButtonElement | null
    expect(nextBtn).not.toBeNull()
    nextBtn?.click()
    await flushPromises()
    expect(document.body.querySelector('.cv-counter')?.textContent).toBe('2 / 2')

    const openBtn = Array.from(document.body.querySelectorAll('.cmv-btn')).find(
      (b) => b.textContent?.includes('Open as page'),
    ) as HTMLButtonElement | undefined
    openBtn?.click()

    await vi.waitFor(() => {
      expect(router.currentRoute.value.fullPath).toBe('/comics/5?page=2')
    })
    expect(wrapper.emitted('close')).toHaveLength(1)

    wrapper.unmount()
  })
})
