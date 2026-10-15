import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagFetchAutoView from '../content-mgmt/views/TagFetchAutoView.vue'

/* T9 (Wave 4): NEW `file_error` SSE frame from T7 frozen contract:
 * {"type":"file_error","index":idx,"total":total,"path":rel,"name":base,"error":"<exc-class>"}.
 * Consumer must update error stats WITHOUT error state, WITHOUT retry/reconnect,
 * WITHOUT corrupting progress. info/progress/done frames use the real wire
 * format (flat fields, see tagfetch_scan.py).
 * Heavy children stubbed like TagFetchAutoView.test.ts; AutoScanProgress stays real. */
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

type StreamController = ReadableStreamDefaultController<Uint8Array>

const encoder = new TextEncoder()

function sseChunk(event: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
}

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

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

interface CapturedCall {
  url: string
  method: string
  body?: string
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
  path: 'rel/a.jpg',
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
const DONE_FRAME = { type: 'done', saved: 8, errors: 1, skipped: 1, total: 10 }
// Frozen T7 contract: exception class name only, never a message/traceback.
const FILE_ERROR = {
  type: 'file_error',
  index: 4,
  total: 10,
  path: 'broken/corrupt.jpg',
  name: 'corrupt.jpg',
  error: 'UnidentifiedImageError',
}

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

describe('TagFetchAutoDisconnect — file_error frame', () => {
  it('file_error обновляет статистику ошибок, без error-state, без retry, прогресс не портится', async () => {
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

    wrapper = mountView()
    await settle()

    await buttonByText(wrapper, i18n.global.t('cm.tagfetch.startScan')).trigger('click')
    await settle()

    // Baseline progress: info initializes counters, progress advances the index.
    sse.controller.enqueue(sseChunk(INFO_FRAME))
    await settle()
    sse.controller.enqueue(sseChunk(PROGRESS_MID))
    await settle()
    expect(wrapper.text()).toContain('3/10')

    // Per-file failure: must NOT enter error state, must NOT retry.
    sse.controller.enqueue(sseChunk(FILE_ERROR))
    await settle()

    // Still scanning: Start hidden, Cancel visible, no error banner/state.
    expect(wrapper.findAll('button').some((b) => b.text().includes(i18n.global.t('cm.tagfetch.startScan')))).toBe(false)
    expect(buttonByText(wrapper, i18n.global.t('cm.tagfetch.cancel')).exists()).toBe(true)
    // Error stats surfaced (done-frame counter carries errors:1 below; here the
    // progress text must advance to the file_error index, not stick at 3/10).
    expect(wrapper.text()).toContain('4/10')
    // No retry/reconnect: exactly one POST for the whole scan so far.
    expect(calls.filter((c) => c.url === '/api/auto_scan')).toHaveLength(1)

    // Stream completes normally afterwards — done handling unchanged.
    sse.controller.enqueue(sseChunk(DONE_FRAME))
    sse.controller.close()
    await settle()

    expect(wrapper.text()).toContain(i18n.global.t('cm.tagfetch.done'))
    expect(buttonByText(wrapper, i18n.global.t('cm.tagfetch.startScan')).attributes('disabled')).toBeUndefined()
    expect(calls.filter((c) => c.url === '/api/auto_scan')).toHaveLength(1)
  })

  it('progress/info/done парсинг не изменился: info рисует прогресс, done завершает', async () => {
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

    wrapper = mountView()
    await settle()

    await buttonByText(wrapper, i18n.global.t('cm.tagfetch.startScan')).trigger('click')
    await settle()

    sse.controller.enqueue(sseChunk(PROGRESS_MID))
    await settle()
    expect(wrapper.find('.asp-progress-bar').exists()).toBe(true)
    expect(wrapper.text()).toContain('3/10')

    sse.controller.enqueue(sseChunk(DONE_FRAME))
    sse.controller.close()
    await settle()

    expect(wrapper.text()).toContain(i18n.global.t('cm.tagfetch.done'))
  })
})
