import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import DashboardView from '../admin/views/DashboardView.vue'

/* ═══════════════════════════════════════════════════════════════
 * F2: клик по recent-item открывает вьюер-модалку (FileViewerModal →
 * shared/viewer/ComicViewer), а НЕ window.open. Реальный Teleport (не стаб):
 * контент модалки уезжает в document.body — ищем там, как в
 * ComicViewerModal.test.ts / Lightbox.test.ts.
 * ═══════════════════════════════════════════════════════════════ */

const echartsMocks = vi.hoisted(() => ({
  init: vi.fn(),
}))

vi.mock('echarts', () => ({
  init: (dom: unknown) => {
    echartsMocks.init(dom)
    return { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }
  },
}))

interface MockResponse {
  ok: boolean
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const now = Math.floor(Date.now() / 1000)

const snapshot = {
  files_total: 10,
  comics_total: 1,
  db_size_bytes: 1024 * 1024,
  untagged_files_total: 2,
  users_total: 1,
  source_status: {},
  logins_by_device: {},
  downloads_by_site: {},
  latency_buckets: [],
}

const history = { points: [] }

const activity = [
  {
    id: 1,
    filename: 'pic1.jpg',
    path: '/media/pic1.jpg',
    filetype: 'image/jpeg',
    file_mtime: '2026-01-01 10:00',
    width: 800,
    height: 600,
    added_at: '2026-01-01 12:00',
  },
  {
    id: 2,
    filename: 'vid2.mp4',
    path: '/media/vid2.mp4',
    filetype: 'video/mp4',
    file_mtime: '2026-01-01 11:00',
    width: 1920,
    height: 1080,
    added_at: '2026-01-01 12:30',
  },
]

function mockDashboardFetch(activityOverride?: unknown[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string) => {
    if (url.startsWith('/api/admin/metrics/history')) return Promise.resolve(okJson(history))
    if (url === '/api/admin/metrics') return Promise.resolve(okJson(snapshot))
    if (url === '/api/admin/dashboard') return Promise.resolve(okJson({ recent_activity: activityOverride ?? activity }))
    return Promise.resolve(okJson({}))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** rAF + IntersectionObserver: счётчики KPI добегают (паттерн DashboardView.test.ts).
 *  Счётчик тикает через motion-v, чей frameloop берёт время из `performance.now()`,
 *  а не из аргумента колбэка, — поэтому клок тоже обязан идти вперёд. */
function stubVisibilityApis(): void {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: (entries: Array<{ isIntersecting: boolean; target: null }>) => void) {
        cb([{ isIntersecting: true, target: null }])
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  )
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(performance.now() + 2000)
    return 1
  })
  // Счётчик KPI (`useCountUp`) тикает твином motion-v, а кадры движок планирует
  // своим frameloop'ом, который ЗАХВАТИЛ настоящий requestAnimationFrame при
  // импорте модуля, — стаб выше его не двигает, и в happy-dom кадров нет вовсе.
  // Поэтому детерминированный путь здесь — reduced-motion-ветка счётчика: она
  // ставит финальное число синхронно. Пружины tilt'а тем же гейтом выключают
  // слушатели. Сама анимация проверяется в браузере, не в happy-dom.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

let openMock: ReturnType<typeof vi.fn>

function mountView() {
  return mount(DashboardView, {
    global: {
      plugins: [createPinia(), i18n],
    },
  })
}

/* ─── DOM-хелперы: модалка телепортится в body ─── */
function $panel(): HTMLElement | null {
  return document.body.querySelector('.fvm-panel')
}

function $img(): HTMLImageElement | null {
  return document.body.querySelector('.cv-page-img')
}

function $video(): HTMLVideoElement | null {
  return document.body.querySelector('.cv-page-video')
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  echartsMocks.init.mockClear()
  openMock = vi.fn()
  vi.stubGlobal('open', openMock)
  stubVisibilityApis()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

describe('DashboardView file viewer (F2)', () => {
  it('(a) клик по recent-item открывает модалку с ридером и НЕ вызывает window.open', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.findAll('.dash-recent-item')).toHaveLength(2)
    expect($panel()).toBeNull()

    // картинка: клик → модалка с единственной страницей ридера
    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()

    expect(openMock).not.toHaveBeenCalled()
    expect($panel()).not.toBeNull()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('pic1.jpg')
    // ComicViewer смонтирован: <img> через /api/media?path= (lightbox-стиль)
    expect($img()?.getAttribute('src')).toBe('/api/media?path=%2Fmedia%2Fpic1.jpg')
    // scroll-lock на время просмотра
    expect(document.body.style.overflow).toBe('hidden')

    wrapper.unmount()
  })

  it('(b) видео-файл рендерится как <video controls preload="metadata">', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.dash-recent-item')[1]!.trigger('click')
    await flushPromises()

    expect(openMock).not.toHaveBeenCalled()
    expect($img()).toBeNull()
    expect($video()).not.toBeNull()
    expect($video()?.getAttribute('controls')).toBeDefined()
    expect($video()?.getAttribute('preload')).toBe('metadata')
    expect($video()?.getAttribute('src')).toBe('/api/media?path=%2Fmedia%2Fvid2.mp4')

    wrapper.unmount()
  })

  it('(c) кнопка закрытия в шапке закрывает модалку (окно не открывалось)', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()
    expect($panel()).not.toBeNull()

    const closeBtn = document.body.querySelector('.fvm-close') as HTMLButtonElement | null
    expect(closeBtn).not.toBeNull()
    closeBtn?.click()
    await flushPromises()

    expect($panel()).toBeNull()
    expect(document.body.style.overflow).toBe('')
    expect(openMock).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('(d) Esc закрывает модалку (зум-оверлей не открыт — гвард не срабатывает)', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()
    expect($panel()).not.toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()

    expect($panel()).toBeNull()
    expect(document.body.style.overflow).toBe('')

    wrapper.unmount()
  })

  it('(e) клик по подложке (backdrop @click.self) закрывает модалку', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()
    expect($panel()).not.toBeNull()

    const backdrop = document.body.querySelector('.fvm-backdrop') as HTMLElement | null
    expect(backdrop).not.toBeNull()
    backdrop?.click() // target === backdrop → @click.self срабатывает
    await flushPromises()

    expect($panel()).toBeNull()
    expect(openMock).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('(f) ArrowRight открывает следующий файл (заголовок меняется)', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('pic1.jpg')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()

    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('vid2.mp4')
    expect($video()).not.toBeNull() // рендер переключился с img на video
    expect(openMock).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('(g) ArrowLeft открывает предыдущий файл', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.dash-recent-item')[1]!.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('vid2.mp4')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await flushPromises()

    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('pic1.jpg')
    expect($img()?.getAttribute('src')).toBe('/api/media?path=%2Fmedia%2Fpic1.jpg')
    expect(openMock).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('(h) стрелки клампятся на границах (НЕ wrap-around)', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    // первый файл: ArrowLeft → остаёмся на pic1.jpg (нижняя граница)
    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('pic1.jpg')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('pic1.jpg')

    // последний файл: дважды ArrowRight → клампимся на vid2.mp4 (НЕ wrap на pic1)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('vid2.mp4')

    wrapper.unmount()
  })

  it('(i) при открытом .cv-zoom-overlay стрелки НЕ переключают файл', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('pic1.jpg')

    // эмулируем открытый зум ComicViewer (стрелки идут мимо него к модалке)
    const overlay = document.createElement('div')
    overlay.className = 'cv-zoom-overlay'
    document.body.appendChild(overlay)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()

    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('pic1.jpg')
    overlay.remove()

    wrapper.unmount()
  })

  it('(j) рефреш дашборда (новый identity списка, initialIndex не менялся) НЕ сбрасывает позицию вьюера', async () => {
    // второй dashboard-запрос возвращает СВЕЖИЙ массив (другая ссылка, тот же контент)
    let dashboardCalls = 0
    const fetchMock = vi.fn((url: string) => {
      if (url.startsWith('/api/admin/metrics/history')) return Promise.resolve(okJson(history))
      if (url === '/api/admin/metrics') return Promise.resolve(okJson(snapshot))
      if (url === '/api/admin/dashboard') {
        dashboardCalls += 1
        return Promise.resolve(okJson({ recent_activity: [...activity] }))
      }
      return Promise.resolve(okJson({}))
    })
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountView()
    await flushPromises()

    // открыли pic1.jpg (index 0) и долистали до vid2.mp4 (index 1)
    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('pic1.jpg')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('vid2.mp4')

    // рефреш дашборда: files получает НОВЫЙ массив, initialIndex не меняется
    const refreshBtn = wrapper.findAll('.dash-btn')[0]
    expect(refreshBtn).toBeDefined()
    await refreshBtn.trigger('click')
    await flushPromises()
    expect(dashboardCalls).toBe(2)

    // позиция сохраняется: остаёмся на vid2.mp4, модалка открыта
    expect(document.body.querySelector('.fvm-title')?.textContent).toBe('vid2.mp4')
    expect($panel()).not.toBeNull()
    expect(document.body.style.overflow).toBe('hidden')

    wrapper.unmount()
  })
})
