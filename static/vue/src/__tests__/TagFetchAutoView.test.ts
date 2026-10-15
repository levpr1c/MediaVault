import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagFetchAutoView from '../content-mgmt/views/TagFetchAutoView.vue'

/* Тяжёлые дети стабятся на уровне модулей — детерминированно для
 * <script setup>-импортов (VTU name-stub matching тут не надёжен).
 * AutoScanProgress остаётся РЕАЛЬНЫМ — это и есть
 * «progress mechanism as implemented». */
vi.mock('../content-mgmt/components/tagfetch/AutoFolderPicker.vue', () => ({
  default: {
    name: 'AutoFolderPicker',
    props: ['modelValue', 'disabled', 'mediaDir'],
    emits: ['update:modelValue'],
    template: '<div class="afp-stub" />',
  },
}))
vi.mock('../content-mgmt/components/tagfetch/AutoResultsGrid.vue', () => ({
  default: {
    name: 'AutoResultsGrid',
    props: ['results', 'autoScroll'],
    template: '<div class="arg-stub" />',
  },
}))

/* ═══════════════════════════════════════════════════════════════
 * TagFetchAutoView — поток автоскана.
 * Логика скана живёт в useAutoScan (реальная), SSE-поток мокается
 * на уровне глобального fetch через ReadableStream — идиома
 * useAutoScanFolders.test.ts (vi.stubGlobal) + управляемый стрим.
 *
 * Тяжёлые дети-компоненты (папочный браузер / masonry-грид) стабятся
 * по имени; AutoScanProgress остаётся РЕАЛЬНЫМ — это и есть
 * «progress mechanism as implemented».
 * ═══════════════════════════════════════════════════════════════ */

type StreamController = ReadableStreamDefaultController<Uint8Array>

const encoder = new TextEncoder()

function sseChunk(event: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
}

/** SSE-ответ с захваченным контроллером: тест сам решает, что послать. */
function controlledSseResponse(): { response: Response; controller: StreamController } {
  let captured!: StreamController
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      captured = c
    },
  })
  return {
    response: new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    controller: captured,
  }
}

/** SSE-ответ, который висит до abort сигнала → потом роняет read() AbortError. */
function hangUntilAbort(signal: AbortSignal): Response {
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
      controller.error(new DOMException('The operation was aborted.', 'AbortError'))
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

interface CapturedCall {
  url: string
  method: string
  body?: string
  signal?: AbortSignal
}

let calls: CapturedCall[] = []
let wrapper: VueWrapper | null = null

async function settle(): Promise<void> {
  await flushPromises()
  await flushPromises()
}

function buttonByText(w: VueWrapper, text: string): ReturnType<VueWrapper['find']> {
  const btn = w.findAll('button').find((b) => b.text().includes(text))
  if (!btn) throw new Error(`button "${text}" not found`)
  return btn
}

function mountView(): VueWrapper {
  return mount(TagFetchAutoView, { global: { plugins: [i18n] } })
}

const INFO_FRAME = { type: 'info', total_filtered: 10, total_all: 10, filtered_out: 0, scan_type: 'gallery' }
const PROGRESS_MID = {
  type: 'progress',
  index: 3,
  total: 10,
  status: 'ok',
  path: 'a.jpg',
  name: 'a.jpg',
  found: 2,
  width: 800,
  height: 600,
  tag_colors: {},
  dan_artist: [],
  dan_character: [],
  dan_copyright: [],
  dan_meta: [],
  dan_general: ['tag1'],
  r34_tags: [],
  r34_tag_info: {},
}
const DONE_FRAME = { type: 'done', saved: 8, errors: 0, skipped: 2, total: 10 }

beforeEach(() => {
  calls = []
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('TagFetchAutoView — настройки media_dir', () => {
  it('грузит /api/settings; при валидном media_dir предупреждений нет', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      calls.push({ url, method: 'GET' })
      if (url === '/api/settings') return jsonResponse({ media_dir: '/media/library' })
      throw new Error(`unexpected fetch ${url}`)
    }))
    const w = mountView()
    await settle()

    expect(w.text()).not.toContain(i18n.global.t('cm.tagfetch.noMediaDir'))
    expect(w.text()).not.toContain(i18n.global.t('cm.tagfetch.loadFailed'))
  })

  it('ошибка /api/settings → баннер cm.tagfetch.loadFailed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })))
    const w = mountView()
    await settle()

    expect(w.text()).toContain(i18n.global.t('cm.tagfetch.loadFailed'))
  })
})

describe('TagFetchAutoView — запуск скана и прогресс', () => {
  it('Start → POST /api/auto_scan {}; SSE info рисует прогресс; done → Done! и Start доступен', async () => {
    let sse!: { response: Response; controller: StreamController }
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined })
      if (url === '/api/settings') return jsonResponse({ media_dir: '/media' })
      if (url === '/api/auto_scan') {
        sse = controlledSseResponse()
        return sse.response
      }
      throw new Error(`unexpected fetch ${url}`)
    }))

    const w = mountView()
    await settle()

    // Форма до старта: бейдж папок 0, автоскролл включён.
    expect(w.find('.tfa-folder-badge').text()).toBe('0')
    expect((w.find('.tfa-autoscroll input').element as HTMLInputElement).checked).toBe(true)

    // Старт.
    await buttonByText(w, i18n.global.t('cm.tagfetch.startScan')).trigger('click')
    await settle()

    const scanCall = calls.find((c) => c.url === '/api/auto_scan')
    expect(scanCall).toBeDefined()
    expect(scanCall!.method).toBe('POST')
    // scan_type travels with every scan: the toolbar toggle was a silent
    // no-op while the body was built from selectedFolders only.
    expect(JSON.parse(scanCall!.body!)).toEqual({ scan_type: 'gallery' })

    // Во время скана: Start скрыт, Cancel виден, переключатель типа задизейблен.
    expect(w.findAll('button').some((b) => b.text().includes(i18n.global.t('cm.tagfetch.startScan')))).toBe(false)
    expect(buttonByText(w, i18n.global.t('cm.tagfetch.cancel')).exists()).toBe(true)
    for (const toggle of w.findAll('[role="group"] button')) {
      expect(toggle.attributes('disabled')).toBeDefined()
    }

    // Прогресс: info-кадр инициализирует счётчики, progress-кадр двигает индекс.
    sse.controller.enqueue(sseChunk(INFO_FRAME))
    await settle()
    expect(w.find('.asp-progress-bar').exists()).toBe(true)
    sse.controller.enqueue(sseChunk(PROGRESS_MID))
    await settle()
    expect(w.text()).toContain('3/10')

    // Завершение: done-кадр + закрытие стрима.
    sse.controller.enqueue(sseChunk(DONE_FRAME))
    sse.controller.close()
    await settle()

    expect(w.text()).toContain(i18n.global.t('cm.tagfetch.done'))
    expect(buttonByText(w, i18n.global.t('cm.tagfetch.startScan')).attributes('disabled')).toBeUndefined()
    expect(w.findAll('button').some((b) => b.text().includes(i18n.global.t('cm.tagfetch.cancel')))).toBe(false)
  })

  it('Cancel во время скана → состояние сбрасывается в idle, повторных запросов нет', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      calls.push({ url, method, signal: init?.signal ?? undefined })
      if (url === '/api/settings') return jsonResponse({ media_dir: '/media' })
      if (url === '/api/auto_scan') return hangUntilAbort(init!.signal!)
      throw new Error(`unexpected fetch ${url}`)
    }))

    const w = mountView()
    await settle()

    await buttonByText(w, i18n.global.t('cm.tagfetch.startScan')).trigger('click')
    await settle()
    expect(calls.filter((c) => c.url === '/api/auto_scan')).toHaveLength(1)

    // Отмена.
    await buttonByText(w, i18n.global.t('cm.tagfetch.cancel')).trigger('click')
    await settle()

    // idle: Start снова виден и активен, Cancel исчез, прогресса нет.
    expect(buttonByText(w, i18n.global.t('cm.tagfetch.startScan')).attributes('disabled')).toBeUndefined()
    expect(w.findAll('button').some((b) => b.text().includes(i18n.global.t('cm.tagfetch.cancel')))).toBe(false)
    expect(w.find('.asp-progress-bar').exists()).toBe(false)

    // Abort дошёл до fetch; retry/reconnect НЕ понёс второй POST.
    expect(calls.filter((c) => c.url === '/api/auto_scan')).toHaveLength(1)
    expect(calls.find((c) => c.url === '/api/auto_scan')!.signal?.aborted).toBe(true)

    // Дать шанс retry-ветке отработать: aborted ⇒ тихий выход, без reconnect-запросов.
    await new Promise((r) => setTimeout(r, 0))
    await settle()
    expect(calls.filter((c) => c.url === '/api/auto_scan')).toHaveLength(1)
  })

  it('переключатель типа скана заблокирован только во время скана/сохранения', async () => {
    let sse!: { response: Response; controller: StreamController }
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/settings') return jsonResponse({ media_dir: '/media' })
      if (url === '/api/auto_scan') {
        sse = controlledSseResponse()
        return sse.response
      }
      throw new Error(`unexpected fetch ${url}`)
    }))

    const w = mountView()
    await settle()

    // В idle тумблеры активны.
    for (const toggle of w.findAll('[role="group"] button')) {
      expect(toggle.attributes('disabled')).toBeUndefined()
    }

    await buttonByText(w, i18n.global.t('cm.tagfetch.startScan')).trigger('click')
    await settle()
    for (const toggle of w.findAll('[role="group"] button')) {
      expect(toggle.attributes('disabled')).toBeDefined()
    }

    sse.controller.close()
    await settle()
    for (const toggle of w.findAll('[role="group"] button')) {
      expect(toggle.attributes('disabled')).toBeUndefined()
    }
  })

  it('REGRESSION: выбор comics уходит на сервер как scan_type:"comics"', async () => {
    let sse!: { response: Response; controller: StreamController }
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      calls.push({ url, method: (init?.method ?? 'GET').toUpperCase(), body: typeof init?.body === 'string' ? init.body : undefined })
      if (url === '/api/settings') return jsonResponse({ media_dir: '/media' })
      if (url === '/api/auto_scan') {
        sse = controlledSseResponse()
        return sse.response
      }
      throw new Error(`unexpected fetch ${url}`)
    }))

    const w = mountView()
    await settle()

    await buttonByText(w, i18n.global.t('cm.tagfetch.comics')).trigger('click')
    await buttonByText(w, i18n.global.t('cm.tagfetch.startScan')).trigger('click')
    await settle()

    const scanCall = calls.find((c) => c.url === '/api/auto_scan')
    expect(JSON.parse(scanCall!.body!)).toEqual({ scan_type: 'comics' })

    sse.controller.close()
    await settle()
  })
})
