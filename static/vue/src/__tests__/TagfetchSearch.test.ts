/**
 * TagFetchSearchMode — mode 01 wiring: the request this screen builds and the
 * download body its cards send.
 *
 * The three wire names are different and all three matter (`useTagfetchSearch`
 * header): the request speaks `sites=` tokens, the answer is bucketed by SITE
 * name, and the download endpoint wants the short token again. A card that sent a
 * bucket where a token belongs would 400 on one site and silently misfile the
 * file on the other, so the body is asserted literally.
 *
 * Also pinned: a source that failed is named on screen. An empty wall that cannot
 * tell "nothing matched" from "the site refused" is the defect this mode had to
 * stop repeating.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import i18n from '../i18n'
import en from '../i18n/locales/en.json'
import TagFetchSearchMode from '../content-mgmt/components/tagfetch/portal/TagFetchSearchMode.vue'
import { resetTagfetchJobsForTests } from '../content-mgmt/composables/useTagfetchJobs'
import { resetSfwForTests } from '../shared/sfw'

type Call = { url: string; init?: RequestInit }

let wrapper: VueWrapper | null = null
let calls: Call[] = []

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response
}

const SEARCH_PAYLOAD = {
  results: {
    rule34: {
      results: [
        {
          id: 4821936,
          tags: ['1girl', 'solo', 'long_hair', 'shrine', 'kimono'],
          preview_url: 'https://rule34.xxx/thumb.jpg',
          file_url: 'https://rule34.xxx/full.jpg',
          width: 1080,
          height: 1635,
          created_at: '2026-02-03T00:00:00',
        },
      ],
      total: 1240,
    },
    danbooru: { results: [], total: 0, error: 'unreachable' },
  },
  total: 1240,
}

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).startsWith('/api/content-mgmt/search/download-async')) {
        return jsonResponse({ task_id: 'dl-1' })
      }
      if (String(url).startsWith('/api/content-mgmt/search/task/')) {
        return jsonResponse({ status: 'completed', result: { count: 1 } })
      }
      if (String(url).startsWith('/api/content-mgmt/search')) return jsonResponse(SEARCH_PAYLOAD)
      return jsonResponse({})
    }),
  )
}

async function mountMode(): Promise<VueWrapper> {
  const w = mount(TagFetchSearchMode, { global: { plugins: [i18n] } })
  wrapper = w
  await flushPromises()
  return w
}

async function addTag(w: VueWrapper, tag: string): Promise<void> {
  const input = w.find('.tsm-input')
  await input.setValue(tag)
  await input.trigger('keydown', { key: 'Enter' })
  await flushPromises()
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  calls = []
  resetSfwForTests()
  resetTagfetchJobsForTests()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TagFetchSearchMode — the request', () => {
  it('sends every ticked source as its sites= token and the tags as q', async () => {
    stubFetch()
    const w = await mountMode()

    await addTag(w, 'solo')
    await addTag(w, '1girl')
    expect(w.findAll('.tsm-chip')).toHaveLength(2)

    await w.find('.tsm-primary').trigger('click')
    await flushPromises()

    const req = calls.find((c) => c.url.startsWith('/api/content-mgmt/search?'))
    expect(req).toBeTruthy()
    const url = new URL(req!.url, 'http://localhost')
    expect(url.searchParams.get('q')).toBe('solo 1girl')
    expect(url.searchParams.get('sites')).toBe('r34,dan,yandere,realbooru,gelbooru,e621')
    expect(url.searchParams.get('filter_ai')).toBe('0')
    expect(url.searchParams.get('page')).toBe('1')
  })

  it('drops a source the owner unticks', async () => {
    stubFetch()
    const w = await mountMode()
    await addTag(w, 'solo')

    const dan = w.findAll('.tsm-src').find((b) => b.text() === 'Danbooru')
    await dan!.trigger('click')
    await flushPromises()

    await w.find('.tsm-primary').trigger('click')
    await flushPromises()

    const req = calls.find((c) => c.url.startsWith('/api/content-mgmt/search?'))
    expect(new URL(req!.url, 'http://localhost').searchParams.get('sites')).toBe(
      'r34,yandere,realbooru,gelbooru,e621',
    )
  })

  it('keeps the run button disabled until there is something to ask', async () => {
    stubFetch()
    const w = await mountMode()

    // With no tags the control is disabled, so an empty request cannot be made at
    // all — the `errorKey === 'empty'` branch is the belt to this braces.
    expect(w.find('.tsm-primary').attributes('disabled')).toBeDefined()

    await w.find('.tsm-primary').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.url.startsWith('/api/content-mgmt/search?'))).toBe(false)
  })
})

describe('TagFetchSearchMode — results', () => {
  it('renders the wall, names a source that refused, and downloads with the short token', async () => {
    stubFetch()
    const w = await mountMode()
    await addTag(w, 'solo')
    await w.find('.tsm-primary').trigger('click')
    await flushPromises()

    expect(w.findAll('.tsm-card')).toHaveLength(1)
    expect(w.text()).toContain('#4821936')
    // 1240 is the sites' own total, not the number of rendered cards.
    expect(w.text()).toContain('1240')
    expect(w.text()).toContain('Danbooru: unreachable')

    await w.find('.tsm-act').trigger('click')
    await flushPromises()

    const post = calls.find((c) => c.url.startsWith('/api/content-mgmt/search/download-async'))
    expect(post).toBeTruthy()
    const body = JSON.parse(String(post!.init?.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      url: 'https://rule34.xxx/full.jpg',
      source: 'r34',
      tags: '1girl,solo,long_hair,shrine,kimono',
      post_id: '4821936',
    })
  })

  it('turns the download button into «already in the library» when the task completes', async () => {
    stubFetch()
    const w = await mountMode()
    await addTag(w, 'solo')
    await w.find('.tsm-primary').trigger('click')
    await flushPromises()

    await w.find('.tsm-act').trigger('click')
    await flushPromises()

    expect(w.find('.tsm-act--ok').exists()).toBe(true)
    expect(w.find('.tsm-act--ok').attributes('title')).toBe(en.cm.tagfetch.portal.search.downloaded)
  })
})
