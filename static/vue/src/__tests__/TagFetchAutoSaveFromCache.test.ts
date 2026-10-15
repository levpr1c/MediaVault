import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import i18n from '../i18n'
import TagFetchAutoView from '../content-mgmt/views/TagFetchAutoView.vue'

/* The auto view's "save all from cache" button, end to end through the
 * real AutoScanProgress (only the heavy folder picker / results grid are
 * stubbed, same idiom as TagFetchAutoView.test.ts).
 *
 * Scope must come from the auto_scan marker table, NOT from the current
 * run's streamed results — the point is to also cover files scanned in
 * earlier sessions. */

vi.mock('../content-mgmt/components/tagfetch/AutoFolderPicker.vue', () => ({
  default: {
    name: 'AutoFolderPicker',
    props: ['modelValue', 'disabled', 'mediaDir'],
    emits: ['update:modelValue'],
    template: '<div />',
  },
}))
vi.mock('../content-mgmt/components/tagfetch/AutoResultsGrid.vue', () => ({
  default: {
    name: 'AutoResultsGrid',
    props: ['results', 'autoScroll'],
    template: '<div />',
  },
}))

interface Call { url: string; method: string; body?: string }

let calls: Call[]

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  calls = []
  i18n.global.locale.value = 'en'
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    calls.push({
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      body: typeof init?.body === 'string' ? init.body : undefined,
    })
    if (url === '/api/settings') return jsonResponse({ media_dir: '/media' })
    if (url === '/api/auto_scanned_paths') return jsonResponse({ paths: ['z/9.jpg', 'z/8.jpg'] })
    if (url === '/api/save_all_fetched') return jsonResponse({ results: [], saved: 2, total: 2 })
    throw new Error(`unexpected fetch ${url}`)
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function settle(): Promise<void> {
  await flushPromises()
  await flushPromises()
}

describe('TagFetchAutoView — save all from cache button', () => {
  it('is reachable from idle and drives both requests', async () => {
    const w = mount(TagFetchAutoView, { global: { plugins: [i18n] } })
    await settle()

    const btn = w.findAll('button').find(b =>
      b.text().includes(i18n.global.t('cm.tagfetch.saveFromCache')),
    )
    expect(btn).toBeDefined()

    await btn!.trigger('click')
    await settle()

    expect(calls.find(c => c.url === '/api/auto_scanned_paths')).toBeDefined()
    const saveCall = calls.find(c => c.url === '/api/save_all_fetched')
    expect(JSON.parse(saveCall!.body!).paths).toEqual(['z/9.jpg', 'z/8.jpg'])
    expect(w.text()).toContain(`${i18n.global.t('cm.tagfetch.savedFromCache')}: 2/2`)
    w.unmount()
  })

  it('carries the api_cache caveat so a post-restart 0/N is not read as a bug', async () => {
    const w = mount(TagFetchAutoView, { global: { plugins: [i18n] } })
    await settle()

    const btn = w.findAll('button').find(b =>
      b.text().includes(i18n.global.t('cm.tagfetch.saveFromCache')),
    )
    expect(btn!.attributes('title')).toBe(i18n.global.t('cm.tagfetch.cacheHint'))
    w.unmount()
  })
})