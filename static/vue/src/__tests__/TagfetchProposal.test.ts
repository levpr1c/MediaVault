/**
 * Mode 03's honesty contract: the queue is real, the proposal half is not, and
 * the screen says which is which.
 *
 * There is no inference endpoint in this build (see `TagFetchProposalNote`), so
 * the rule this suite protects is simple: the disabled action must stay disabled
 * and the reason must stay on screen. A future proposal pipeline will have to
 * delete these assertions on purpose — it cannot slip in behind an enabled
 * button that lies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import i18n from '../i18n'
import en from '../i18n/locales/en.json'
import TagFetchProposalNote from '../content-mgmt/components/tagfetch/portal/TagFetchProposalNote.vue'
import TagFetchQueueMode from '../content-mgmt/components/tagfetch/portal/TagFetchQueueMode.vue'
import { resetUntaggedForTests } from '../content-mgmt/composables/useUntagged'
import { resetIncludeComicsForTests } from '../content-mgmt/components/tagfetch/includeComics'
import { resetSfwForTests } from '../shared/sfw'

let wrapper: VueWrapper | null = null

function jsonResponse(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/tagfetch/untagged')) {
        return jsonResponse({
          items: [],
          page: 1,
          per_page: 24,
          pages: 1,
          total: 0,
          state: 'all',
          folder: '',
          counts: { all: 12, never_fetched: 8, no_match: 4 },
          folders: [{ folder: 'Downloads', count: 12, never_fetched: 8, no_match: 4 }],
        })
      }
      if (String(url).startsWith('/api/tagfetch/retry/status')) return jsonResponse({ active: null, jobs: [] })
      return jsonResponse({})
    }),
  )
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  resetSfwForTests()
  resetIncludeComicsForTests()
  resetUntaggedForTests()
  stubFetch()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TagFetchProposalNote', () => {
  it('keeps «propose tags» disabled and names what is missing', async () => {
    wrapper = mount(TagFetchProposalNote, { global: { plugins: [i18n] } })
    await flushPromises()

    const button = wrapper.find('.tpn-btn')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.text()).toContain(en.cm.tagfetch.portal.proposal.action)
    expect(wrapper.text()).toContain(en.cm.tagfetch.portal.proposal.disabledHint)
    // The reason is spelled out, not implied.
    expect(wrapper.text()).toContain(en.cm.tagfetch.portal.proposal.pointModel)
  })
})

describe('TagFetchQueueMode', () => {
  it('puts the honest note above the real queue and its server counts', async () => {
    wrapper = mount(TagFetchQueueMode, { global: { plugins: [i18n] } })
    await flushPromises()

    expect(wrapper.find('.tpn').exists()).toBe(true)
    expect(wrapper.find('.tu').exists()).toBe(true)
    expect(wrapper.text()).toContain('12')
    expect(wrapper.text()).toContain('8')
  })
})
