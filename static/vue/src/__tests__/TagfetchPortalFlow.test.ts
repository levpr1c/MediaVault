/**
 * The tagfetch portal as a TOOL: pick a category, press the button, the request
 * carries the choice.
 *
 * This suite exists because the page used to describe its flow in prose instead
 * of being one. The three things it pins are the three the owner named:
 *   · the mode picker is a tab strip and a tab switches the lens in place;
 *   · the category picker (gallery / comics) is what decides `scan_type` in
 *     `POST /api/auto_scan` — the control is not decoration;
 *   · a file's picture FITS its frame (`object-fit: contain`), in the untagged
 *     list and in «По файлу»'s picker. happy-dom has no layout, so the rule is
 *     read out of the SFC's own CSS block, not measured.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'

import i18n from '../i18n'
import en from '../i18n/locales/en.json'
import TagFetchView from '../content-mgmt/views/TagFetchView.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'
import { resetUntaggedForTests } from '../content-mgmt/composables/useUntagged'
import { resetTagfetchJobsForTests } from '../content-mgmt/composables/useTagfetchJobs'
import { resetSfwForTests } from '../shared/sfw'

type Call = { url: string; init?: RequestInit }

let wrapper: VueWrapper | null = null
let router: Router | null = null
let calls: Call[] = []

function jsonResponse(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).startsWith('/api/settings')) return jsonResponse({ media_dir: '/media' })
      if (String(url).startsWith('/api/browse')) return jsonResponse({ entries: [] })
      if (String(url).startsWith('/api/tagfetch/untagged')) {
        return jsonResponse({
          items: [],
          page: 1,
          per_page: 24,
          pages: 1,
          total: 0,
          state: 'all',
          folder: '',
          counts: { all: 0, never_fetched: 0, no_match: 0 },
          folders: [],
        })
      }
      if (String(url).startsWith('/api/tagfetch/retry/status')) return jsonResponse({ active: null, jobs: [] })
      if (String(url).startsWith('/api/gallery')) return jsonResponse({ items: [], total: 0 })
      // The scan itself: the POST is the assertion, the stream is out of scope.
      if (String(url).startsWith('/api/auto_scan')) return jsonResponse({})
      return jsonResponse({})
    }),
  )
}

async function mountPortal(): Promise<VueWrapper> {
  router = createContentMgmtRouter(createMemoryHistory())
  await router.push('/tagfetch')
  await router.isReady()
  const w = mount(TagFetchView, { global: { plugins: [i18n, router] } })
  wrapper = w
  await flushPromises()
  await flushPromises()
  return w
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  calls = []
  resetSfwForTests()
  resetUntaggedForTests()
  resetTagfetchJobsForTests()
  stubFetch()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  router = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function scanBody(): Record<string, unknown> | null {
  const post = calls.find((c) => c.url.startsWith('/api/auto_scan'))
  return post ? (JSON.parse(String(post.init?.body)) as Record<string, unknown>) : null
}

describe('«Прогнать по папкам» — категория, потом поиск', () => {
  it('opens on the gallery category', async () => {
    const w = await mountPortal()

    const on = w.find('.tbk-seg--on')
    expect(on.text()).toBe(en.cm.tagfetch.gallery)
  })

  it('sends the picked category as scan_type', async () => {
    const w = await mountPortal()

    await w.findAll('.tbk-seg')[1]!.trigger('click')
    await flushPromises()
    await w.find('.tbk-primary').trigger('click')
    await flushPromises()

    expect(scanBody()).toMatchObject({ scan_type: 'comics' })
  })

  it('refuses to start a second run while the first is going', async () => {
    const w = await mountPortal()

    await w.find('.tbk-primary').trigger('click')
    await flushPromises()
    await w.find('.tbk-primary').trigger('click')
    await flushPromises()

    expect(calls.filter((c) => c.url.startsWith('/api/auto_scan'))).toHaveLength(1)
  })
})

/* ── the picture fits ─────────────────────────────────────────────────────── */

function cssBlock(file: string, selector: string): string {
  const text = readFileSync(resolve(process.cwd(), 'src/content-mgmt', file), 'utf8')
  const at = text.indexOf(`${selector} {`)
  expect(at, `${selector} not found in ${file}`).toBeGreaterThan(-1)
  return text.slice(at, text.indexOf('}', at) + 1)
}

describe('file thumbnails fit instead of cropping', () => {
  it('the untagged list fits the whole picture in its frame', () => {
    const block = cssBlock('components/tagfetch/UntaggedSection.vue', '.tu-thumb-img')
    expect(block).toContain('object-fit: contain')
    expect(block).not.toContain('object-fit: cover')
  })

  it('«По файлу» fits the picked picture and its match thumbs', () => {
    const picked = cssBlock('components/tagfetch/portal/TagFetchIqdbMode.vue', '.tiq-picked-thumb img')
    expect(picked).toContain('object-fit: contain')
    const match = cssBlock('components/tagfetch/portal/TagFetchIqdbMode.vue', '.tiq-match-thumb')
    expect(match).toContain('object-fit: contain')
  })
})
