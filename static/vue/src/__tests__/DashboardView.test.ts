import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n from '../i18n'
import DashboardView from '../admin/views/DashboardView.vue'

const echartsMocks = vi.hoisted(() => ({
  init: vi.fn(),
}))

/* `useECharts` imports the TREE-SHAKEABLE entry (`echarts/core`) plus one
   registrar call for the charts/components the dashboard uses, so the mock has
   to answer `echarts/core` — mocking the root `'echarts'` package no longer
   intercepts anything (that import is types-only now, and erased). `use` must
   exist because the module registers its parts at import time. */
vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: (dom: unknown) => {
    echartsMocks.init(dom)
    return { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }
  },
}))

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const now = Math.floor(Date.now() / 1000)

const snapshot = {
  files_total: 120,
  comics_total: 7,
  db_size_bytes: 13.1 * 1024 * 1024,
  untagged_files_total: 30,
  users_total: 3,
  source_status: { rule34: 1, danbooru: 0 },
  logins_by_device: { desktop: 5, mobile: 2 },
  downloads_by_site: { rule34: 8, danbooru: 3 },
  latency_buckets: [
    { le: '0.005', count: 10 },
    { le: '0.01', count: 15 },
    { le: '0.025', count: 20 },
  ],
}

const history = {
  points: [
    { ts: now - 3600, name: 'http_requests_total', value: 100, labels: {} },
    { ts: now, name: 'http_requests_total', value: 160, labels: {} },
    { ts: now - 3600, name: 'http_errors_total', value: 2, labels: {} },
    { ts: now, name: 'http_errors_total', value: 3, labels: {} },
  ],
}

const activity = [
  {
    id: 1,
    filename: 'pic1.jpg',
    path: '/media/pic1.jpg',
    filetype: 'jpg',
    file_mtime: '2026-01-01 10:00',
    width: 800,
    height: 600,
    added_at: '2026-01-01 12:00',
  },
  {
    id: 2,
    filename: 'vid2.mp4',
    path: '/media/vid2.mp4',
    filetype: 'mp4',
    file_mtime: '2026-01-01 11:00',
    width: 1920,
    height: 1080,
    added_at: '2026-01-01 12:30',
  },
]

function mockDashboardFetch(overrides?: {
  snapshot?: unknown
  history?: unknown
  activity?: unknown
}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string) => {
    if (url.startsWith('/api/admin/metrics/history')) {
      return Promise.resolve(okJson(overrides?.history ?? history))
    }
    if (url === '/api/admin/metrics') {
      return Promise.resolve(okJson(overrides?.snapshot ?? snapshot))
    }
    if (url === '/api/admin/dashboard') {
      return Promise.resolve(okJson({ recent_activity: overrides?.activity ?? activity }))
    }
    return Promise.resolve(okJson({}))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** happy-dom defines IntersectionObserver, но колбэки никогда не вызывает —
 *  стаб доставляет пересекающую запись сразу в конструкторе.
 *
 *  Счётчик (`useCountUp`) теперь тикает через motion-v, а не через собственный
 *  rAF: кадры планирует frameloop движка и берёт время из `performance.now()`,
 *  а не из аргумента колбэка. Поэтому одного синхронного вызова мало — нужен
 *  идущий вперёд клок: каждый кадр шагает на 2 с (motion всё равно клампит dt
 *  до 40 мс, так что твин 1200 мс укладывается примерно в 30 кадров и
 *  завершается синхронно). */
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

function mountView() {
  return mount(DashboardView, {
    global: {
      plugins: [createPinia(), i18n],
    },
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  echartsMocks.init.mockClear()
  stubVisibilityApis()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DashboardView', () => {
  it('(a) renders 6 KPI blocks + 6 charts from mocked endpoints', async () => {
    mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.findAll('.dash-kpi')).toHaveLength(6)
    expect(wrapper.findAll('.dash-chart')).toHaveLength(6)
    expect(echartsMocks.init).toHaveBeenCalledTimes(6)
    // KPI значения из снапшота
    expect(wrapper.find('.dash-kpi').text()).toContain('120')
    expect(wrapper.text()).toContain('13.1 MB')
    // recent_activity из /api/admin/dashboard
    expect(wrapper.text()).toContain('pic1.jpg')
    expect(wrapper.text()).toContain('vid2.mp4')
    // грид recent files: карточки + фиксированный бокс превью + дата добавления
    expect(wrapper.findAll('.dash-recent-item')).toHaveLength(2)
    // бокс превью больше не зависит от width/height из БД (aspect-ratio в CSS, 4:3)
    expect(wrapper.find('.dash-recent-thumb').attributes('style')).toBeUndefined()
    // видео (/api/thumbnail для видео = 404) не рендерит <img> — только плейсхолдер
    expect(wrapper.findAll('.dash-recent-thumb img')).toHaveLength(1)
    expect(wrapper.find('.dash-recent-video-icon').exists()).toBe(true)
    expect(wrapper.text()).toContain('2026-01-01 12:00')
  })

  it('(b) empty history renders empty states without crash', async () => {
    mockDashboardFetch({ snapshot: {}, history: { points: [] }, activity: [] })
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.findAll('.dash-kpi')).toHaveLength(6)
    expect(wrapper.findAll('.dash-chart-empty').length).toBeGreaterThanOrEqual(6)
    expect(wrapper.findAll('.dash-chart')).toHaveLength(0)
    expect(echartsMocks.init).not.toHaveBeenCalled()
  })

  it('(c) fetches the 3 dashboard endpoints', async () => {
    const fetchMock = mockDashboardFetch()
    const wrapper = mountView()
    await flushPromises()

    const urls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(urls).toContain('/api/admin/metrics')
    expect(urls.some((u) => u.startsWith('/api/admin/metrics/history'))).toBe(true)
    expect(urls).toContain('/api/admin/dashboard')
  })
})
