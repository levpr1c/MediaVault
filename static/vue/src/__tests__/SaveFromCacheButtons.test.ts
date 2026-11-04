import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagFetchManualView from '../content-mgmt/views/TagFetchManualView.vue'
import { useDbTools } from '../admin/composables/useDbTools'

/* ═══════════════════════════════════════════════════════════════
 * "Save all from cache" — the two entry points that are NOT the
 * auto view, plus the manual view's visible-file scope.
 *
 * Manual scope: FileBrowser owns the list and exposes
 * visibleFilePaths (post search/sort/filter) — the button posts THAT,
 * not the selected file, which is what the existing Save All does.
 * ═══════════════════════════════════════════════════════════════ */

interface Call { url: string; method: string; body?: string }

let calls: Call[]

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

function record(input: unknown, init?: RequestInit): Call {
  const url = String(input)
  const call: Call = {
    url,
    method: (init?.method ?? 'GET').toUpperCase(),
    body: typeof init?.body === 'string' ? init.body : undefined,
  }
  calls.push(call)
  return call
}

beforeEach(() => {
  calls = []
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const t = (k: string) => i18n.global.t(k)

async function settle(): Promise<void> {
  await flushPromises()
  await flushPromises()
}

function buttonByText(w: VueWrapper, text: string) {
  const btn = w.findAll('button').find((b) => b.text().includes(text))
  if (!btn) throw new Error(`button "${text}" not found`)
  return btn
}

// ── Manual view ────────────────────────────────────────────────

describe('TagFetchManualView — save all from cache', () => {
  it('posts the files visible in the list, not just the selected one', async () => {
    const listed = [
      { name: 'a.jpg', is_dir: false, rel_path: 'g/a.jpg' },
      { name: 'sub', is_dir: true, rel_path: 'g/sub' },
      { name: 'b.png', is_dir: false, rel_path: 'g/b.png' },
    ]
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const call = record(input, init)
      if (call.url === '/api/settings') return jsonResponse({ media_dir: '/media' })
      if (call.url.startsWith('/api/browse')) {
        return jsonResponse({ entries: listed, current_path: '/media', parent_path: null })
      }
      if (call.url === '/api/check_status') return jsonResponse({})
      if (call.url === '/api/save_all_fetched') {
        return jsonResponse({ results: [], saved: 2, total: 2 })
      }
      throw new Error(`unexpected fetch ${call.url}`)
    }))

    const w = mount(TagFetchManualView, { global: { plugins: [i18n] }, attachTo: document.body })
    await settle()

    await buttonByText(w, t('cm.tagfetch.saveFromCache')).trigger('click')
    await settle()

    const saveCall = calls.find(c => c.url === '/api/save_all_fetched')
    expect(saveCall).toBeDefined()
    // Directories are not files; both media files are in scope.
    expect(JSON.parse(saveCall!.body!).paths).toEqual(['g/a.jpg', 'g/b.png'])
    w.unmount()
  })

  it('does not POST when nothing is listed (endpoint 400s on empty paths)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const call = record(input, init)
      if (call.url === '/api/settings') return jsonResponse({ media_dir: '/media' })
      if (call.url.startsWith('/api/browse')) {
        return jsonResponse({ entries: [], current_path: '/media', parent_path: null })
      }
      if (call.url === '/api/check_status') return jsonResponse({})
      throw new Error(`unexpected fetch ${call.url}`)
    }))

    const w = mount(TagFetchManualView, { global: { plugins: [i18n] }, attachTo: document.body })
    await settle()

    await buttonByText(w, t('cm.tagfetch.saveFromCache')).trigger('click')
    await settle()

    expect(calls.filter(c => c.url === '/api/save_all_fetched')).toHaveLength(0)
    w.unmount()
  })
})

// ── Admin database tools ───────────────────────────────────────

describe('useDbTools — save fetched tags', () => {
  function buildTools() {
    return useDbTools({
      t: (k) => i18n.global.t(k),
      notify: () => 0,
      errorText: (e) => (e instanceof Error ? e.message : String(e)),
      readError: async (r) => `HTTP ${r.status}`,
      onStartRegen: () => {},
      onStartRehash: () => {},
      onOpenDuplicates: () => {},
      onOpenSamples: () => {},
    })
  }

  it('is declared in the grid as a tool of kind saveFetched', () => {
    const { tools } = buildTools()
    const tool = tools.find(x => x.id === 'save_fetched_tags')
    expect(tool).toBeDefined()
    expect(tool!.kind).toBe('saveFetched')
  })

  it('reads the auto_scan scope then saves it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const call = record(input, init)
      if (call.url === '/api/auto_scanned_paths') return jsonResponse({ paths: ['s/1.jpg', 's/2.jpg'] })
      if (call.url === '/api/save_all_fetched') return jsonResponse({ results: [], saved: 2, total: 2 })
      throw new Error(`unexpected fetch ${call.url}`)
    }))

    const { tools, executeTool } = buildTools()
    executeTool(tools.find(x => x.id === 'save_fetched_tags')!)
    await settle()

    expect(calls.map(c => c.url)).toEqual(['/api/auto_scanned_paths', '/api/save_all_fetched'])
    const saveCall = calls.find(c => c.url === '/api/save_all_fetched')
    expect(JSON.parse(saveCall!.body!).paths).toEqual(['s/1.jpg', 's/2.jpg'])
  })

  it('skips the write when the marker table is empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const call = record(input, init)
      if (call.url === '/api/auto_scanned_paths') return jsonResponse({ paths: [] })
      throw new Error(`unexpected fetch ${call.url}`)
    }))

    const { tools, executeTool } = buildTools()
    executeTool(tools.find(x => x.id === 'save_fetched_tags')!)
    await settle()

    expect(calls.filter(c => c.url === '/api/save_all_fetched')).toHaveLength(0)
  })
})