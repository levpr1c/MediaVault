import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagCategoriesView from '../content-mgmt/views/TagCategoriesView.vue'

/* ═══════════════════════════════════════════════════════════════
 * /content-mgmt/tag-categories: preset segmented control
 * «All | Comics | Files» next to the search box.
 *
 * Contract:
 *  - default preset is 'all' → every category column renders;
 *  - «Comics» → only translator/general/copyright/character;
 *  - «Files» → artist/general/character/copyright/meta/uncategorized;
 *  - preset filter applies BEFORE the query filter (both compose);
 *  - no persistence: a fresh mount always starts at 'all'.
 * ═══════════════════════════════════════════════════════════════ */

const CATEGORIES = {
  categories: [
    { name: 'artist', color: '#ff4444' },
    { name: 'general', color: '#cccccc' },
    { name: 'translator', color: '#00aa88' },
    { name: 'copyright', color: '#aa44ff' },
    { name: 'character', color: '#44aaff' },
    { name: 'meta', color: '#ffaa44' },
  ],
  members: {
    artist: ['some_artist'],
    general: ['1girl', 'highres'],
    translator: ['tl_team'],
    copyright: ['vocaloid'],
    character: ['hatsune_miku'],
    meta: ['aspect_ratio:16:9'],
  },
}

const POPULAR = {
  tags: [
    { name: '1girl', count: 50 },
    { name: 'orphan_tag', count: 12 },
  ],
}

/** fetchJson-стиль view использует только resp.ok и resp.json(). */
function jsonResponse(data: unknown): Response {
  return { ok: true, json: async () => data } as unknown as Response
}

function installFetchMock(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (u.startsWith('/api/categories')) return jsonResponse(CATEGORIES)
    if (u.startsWith('/api/popular_tags')) return jsonResponse(POPULAR)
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

/** Column headers in DOM order (uncategorized is localized). */
function columnHeaders(): string[] {
  return wrapper!.findAll('.tc-card').map((c) => c.find('.tc-name').text())
}

async function clickPreset(label: string): Promise<void> {
  const btn = wrapper!.findAll('.tc-preset').find((b) => b.text() === label)!
  await btn.trigger('click')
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

describe('TagCategoriesView — presets (All | Comics | Files)', () => {
  it('defaults to «All»: every category column renders', async () => {
    wrapper = await mountCategoriesPage()
    expect(columnHeaders().sort()).toEqual(
      ['Uncategorized', 'artist', 'character', 'copyright', 'general', 'meta', 'translator'],
    )
  })

  it('«Comics» shows only translator/general/copyright/character', async () => {
    wrapper = await mountCategoriesPage()
    await clickPreset('Comics')
    expect(columnHeaders().sort()).toEqual(['character', 'copyright', 'general', 'translator'])
  })

  it('«Files» shows artist/general/character/copyright/meta/uncategorized', async () => {
    wrapper = await mountCategoriesPage()
    await clickPreset('Files')
    expect(columnHeaders().sort()).toEqual(
      ['Uncategorized', 'artist', 'character', 'copyright', 'general', 'meta'],
    )
  })

  it('preset composes with the query filter (both apply)', async () => {
    wrapper = await mountCategoriesPage()
    await clickPreset('Comics')
    await wrapper.find('.tc-search input').setValue('miku')
    expect(columnHeaders()).toEqual(['character'])
  })

  it('query alone (preset All) still filters members', async () => {
    wrapper = await mountCategoriesPage()
    await wrapper.find('.tc-search input').setValue('1girl')
    expect(columnHeaders()).toEqual(['general'])
  })
})