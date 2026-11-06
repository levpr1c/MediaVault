import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import i18n from '../i18n'
import SamplesModal from '../admin/components/SamplesModal.vue'

/**
 * The modal's job on 2026-11-06: show EVERY preview the walk found (27 on the live
 * corpus, 3 before), name the reason a lookup produced nothing, and never let a failed
 * row disappear or a raw snake_case code reach the screen.
 */

const HASH_READY = 'a'.repeat(32)
const HASH_UNINDEXED = 'c'.repeat(32)
const HASH_SHA1 = 'b'.repeat(40)

interface Item {
  id: string
  path: string
  name: string
  hash: string
  state: 'ready' | 'unindexed' | 'unresolvable'
  size: number
  width: number
  height: number
  mtime: number
  tags: string
}

function item(state: Item['state'], hash: string, suffix = ''): Item {
  const name = `sample_${hash}${suffix}.jpg`
  return {
    id: `id-${hash.slice(0, 8)}-${state}${suffix}`,
    path: `Downloads/Rule34/${name}`,
    name,
    hash,
    state,
    size: 1024,
    width: 40,
    height: 40,
    mtime: 1,
    tags: 'photo',
  }
}

const ITEMS: Item[] = [
  item('ready', HASH_READY),
  item('unindexed', HASH_UNINDEXED),
  item('unresolvable', HASH_SHA1),
]

interface MockResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

function json(data: unknown, status = 200): MockResponse {
  return { ok: status < 400, status, json: async () => data }
}

interface Call {
  url: string
  init?: RequestInit
}

function stubApi(handlers: Record<string, (call: Call) => MockResponse | Promise<MockResponse>>): Call[] {
  const calls: Call[] = []
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const call = { url, init }
    calls.push(call)
    const handler = handlers[url]
    if (!handler) return Promise.resolve(json({ ok: true }))
    return Promise.resolve(handler(call))
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

async function openModal(): Promise<ReturnType<typeof mount>> {
  const wrapper = mount(SamplesModal, { global: { plugins: [i18n] } })
  ;(wrapper.vm as unknown as { open: () => void }).open()
  await flushPromises()
  return wrapper
}

const LIST_URL = '/api/samples?per_page=200'

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('SamplesModal · the list tells the truth', () => {
  it('renders all three states and never hides an unresolvable row', async () => {
    stubApi({
      [LIST_URL]: () => json({
        ok: true,
        samples: ITEMS,
        total: 3,
        unindexed: 1,
        unresolvable: 1,
        missing: 0,
      }),
    })

    const wrapper = await openModal()
    const rows = wrapper.findAll('.sm-row')

    expect(rows).toHaveLength(3)
    expect(rows.map((row) => row.attributes('data-sample-state'))).toEqual([
      'ready',
      'unindexed',
      'unresolvable',
    ])
    // the SHA-1 row carries the explanation, not a dead lookup button
    const sha1 = rows[2]!
    expect(sha1.text()).toContain('No MD5 to look up')
    expect(sha1.find('.sm-lookup').exists()).toBe(false)
    expect(sha1.find('.sm-manual-input').exists()).toBe(true)
  })

  it('keeps the row and offers the manual field when the lookup finds nothing', async () => {
    const ready = ITEMS[0]!
    const calls = stubApi({
      [LIST_URL]: () => json({
        ok: true, samples: ITEMS, total: 3, unindexed: 1, unresolvable: 1, missing: 0,
      }),
      [`/api/samples/${ready.id}/original`]: () =>
        json({ error: 'original_not_found', reason: 'not_on_site' }, 404),
    })

    const wrapper = await openModal()
    await wrapper.find('.sm-lookup').trigger('click')
    await flushPromises()

    const rows = wrapper.findAll('.sm-row')
    expect(rows).toHaveLength(3)

    const first = rows[0]!
    expect(first.text()).toContain('The site has no post with this MD5')
    expect(first.find('.sm-manual-input').exists()).toBe(true)
    // the retry stays available next to the manual field
    expect(first.text()).toContain('Try again')
    expect(calls.some((call) => call.url.endsWith('/original'))).toBe(true)
  })

  it('never prints a raw reason code and never looks up an unresolvable row', async () => {
    const calls = stubApi({
      [LIST_URL]: () => json({
        ok: true, samples: ITEMS, total: 3, unindexed: 1, unresolvable: 1, missing: 0,
      }),
    })

    const wrapper = await openModal()
    const sha1 = wrapper.findAll('.sm-row')[2]!

    expect(wrapper.text()).not.toContain('not_on_site')
    expect(sha1.text()).not.toContain('sample_not_found')
    expect(calls.some((call) => call.url.includes(ITEMS[2]!.id))).toBe(false)
  })
})

describe('SamplesModal · the manual fallback', () => {
  it('accepts a post id, then replaces with the same value', async () => {
    const unresolvable = ITEMS[2]!
    const calls = stubApi({
      [LIST_URL]: () => json({
        ok: true, samples: ITEMS, total: 3, unindexed: 1, unresolvable: 1, missing: 0,
      }),
      [`/api/samples/${unresolvable.id}/manual`]: () => json({
        ok: true,
        manual: true,
        original: {
          url: 'https://example.test/full.jpg',
          post_id: '18342447',
          tags: ['a', 'b'],
          width: 1720,
          height: 2400,
        },
      }),
      [`/api/samples/${unresolvable.id}/replace`]: () => json({ ok: true }),
    })

    const wrapper = await openModal()
    const row = () => wrapper.findAll('.sm-row')[2]!

    await row().find('.sm-manual-input').setValue('18342447')
    await row().find('.sm-manual button').trigger('click')
    await flushPromises()

    const manualCall = calls.find((call) => call.url.endsWith('/manual'))
    expect(manualCall?.init?.method).toBe('POST')
    expect(JSON.parse(String(manualCall?.init?.body))).toEqual({ manual: '18342447' })
    // resolved: the row behaves like a ready one
    expect(row().text()).toContain('1720 × 2400')

    const replace = row().find('.sm-replace')
    expect(replace.attributes('disabled')).toBeUndefined()
    await replace.trigger('click')
    await flushPromises()

    const replaceCall = calls.find((call) => call.url.endsWith('/replace'))
    expect(JSON.parse(String(replaceCall?.init?.body))).toEqual({ manual: '18342447' })
  })

  it('shows the refusal copy when the server rejects the value', async () => {
    const unresolvable = ITEMS[2]!
    stubApi({
      [LIST_URL]: () => json({
        ok: true, samples: ITEMS, total: 3, unindexed: 1, unresolvable: 1, missing: 0,
      }),
      [`/api/samples/${unresolvable.id}/manual`]: () =>
        json({ error: 'invalid_value', reason: 'invalid_value' }, 400),
    })

    const wrapper = await openModal()
    const row = () => wrapper.findAll('.sm-row')[2]!

    await row().find('.sm-manual-input').setValue('file:///etc/passwd')
    await row().find('.sm-manual button').trigger('click')
    await flushPromises()

    expect(row().text()).toContain('Enter an http(s) URL or a rule34 post id')
    expect(row().text()).not.toContain('invalid_value')
    expect(row().find('.sm-replace').attributes('disabled')).toBeDefined()
  })
})
