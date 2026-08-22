import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagCategoriesView from '../content-mgmt/views/TagCategoriesView.vue'

/* ═══════════════════════════════════════════════════════════════
 * /content-mgmt/tag-categories: legacy «Uncategorized» pseudo-category.
 *
 * The vanilla-JS page always rendered an «Uncategorized» card FIRST
 * (#cmTagsUncategorized), filled client-side from popular tags that are
 * not members of any category. The Vue port dropped it. Contract:
 *  - computed purely client-side (popular_tags minus category members),
 *    zero DB writes;
 *  - section ALWAYS renders first — when there are no orphans it shows
 *    its empty-state text instead of disappearing.
 * ═══════════════════════════════════════════════════════════════ */

const CATEGORIES = {
  categories: [
    { name: 'artist', color: '#ff4444' },
    { name: 'general', color: '#cccccc' },
  ],
  members: {
    artist: ['some_artist'],
    general: ['1girl', 'highres'],
  },
}

const POPULAR = {
  tags: [
    { name: '1girl', count: 50 },
    { name: 'orphan_tag', count: 12 },
    { name: 'some_artist', count: 8 },
    { name: 'lonely_orphan', count: 3 },
  ],
}

/** fetchJson-стиль view использует только resp.ok и resp.json(). */
function jsonResponse(data: unknown): Response {
  return { ok: true, json: async () => data } as unknown as Response
}

function installFetchMock(popular = POPULAR): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (u.startsWith('/api/categories')) return jsonResponse(CATEGORIES)
    if (u.startsWith('/api/popular_tags')) return jsonResponse(popular)
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

let wrapper: VueWrapper | null = null

async function mountCategoriesPage(): Promise<VueWrapper> {
  const w = mount(TagCategoriesView, {
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  await flushPromises()
  return w
}

beforeEach(() => {
  installFetchMock()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('TagCategoriesView — uncategorized pseudo-category', () => {
  it('renders Uncategorized FIRST with orphan chips (popular minus categorized)', async () => {
    wrapper = await mountCategoriesPage()
    const cards = wrapper.findAll('.tc-card')
    expect(cards.length).toBeGreaterThan(0)
    // First section is the localized uncategorized label, not a real category.
    expect(cards[0].find('.tc-name').text()).toBe('Uncategorized')
    // Orphans only: popular tags absent from every category's members.
    const chips = cards[0].findAll('.tc-chip').map(c => c.text())
    expect(chips).toContain('orphan_tag')
    expect(chips).toContain('lonely_orphan')
    expect(chips).not.toContain('1girl')
    expect(chips).not.toContain('some_artist')
    // Real categories still render after it.
    expect(cards[1].find('.tc-name').text()).toBe('artist')
  })

  it('section stays visible when zero orphans (empty-state text inside)', async () => {
    installFetchMock({ tags: [{ name: '1girl', count: 50 }, { name: 'some_artist', count: 8 }] })
    wrapper = await mountCategoriesPage()
    const cards = wrapper.findAll('.tc-card')
    expect(cards.length).toBeGreaterThan(0)
    expect(cards[0].find('.tc-name').text()).toBe('Uncategorized')
    expect(cards[0].find('.tc-chip').exists()).toBe(false)
    expect(cards[0].find('.tc-nomembers').text()).toBe('No tags')
  })
})
