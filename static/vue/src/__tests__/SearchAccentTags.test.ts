import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import {
  CARD_TAG_LIMIT,
  selectAccentTags,
  type TagFrequencies,
} from '../mediavault/views/search/accentTags'
import {
  loadTagFrequencies,
  resetTagFrequenciesForTests,
} from '../mediavault/views/search/tagFrequencies'
import ContentSearchCard from '../mediavault/components/ContentSearchCard.vue'
import ContentSearch from '../mediavault/components/ContentSearch.vue'
import { clearSelection } from '../shared/tagSelect'
import { tagChipWash } from '../shared/tagChipStyle'

const NO_WINDOW_WIDTH = () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

function json(data: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => data }
}

beforeEach(() => {
  resetTagFrequenciesForTests()
  clearSelection()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  clearSelection()
})

describe('selectAccentTags — pure ranking helper', () => {
  it('leads with identity tags, then rare IDF accents, dropping generic filler and meta', () => {
    const frequencies: TagFrequencies = {
      total: 1000,
      counts: {
        '1girl': 990,
        solo: 950,
        looking_at_viewer: 900,
        common_general: 900,
        medium_rare: 50,
        rare_general: 5,
        famous_artist: 800,
        obscure_artist: 2,
      },
    }
    const picked = selectAccentTags(
      {
        general: ['1girl', 'solo', 'looking_at_viewer', 'common_general', 'rare_general', 'medium_rare'],
        artist: ['famous_artist', 'obscure_artist'],
        meta: ['highres'],
      },
      frequencies,
    )

    // identity first (artist tags by rarity), then general accents by IDF
    expect(picked.map(t => t.tag)).toEqual([
      'obscure_artist',
      'famous_artist',
      'rare_general',
      'medium_rare',
      'common_general',
    ])
    expect(picked.map(t => t.category)).toEqual(['artist', 'artist', 'general', 'general', 'general'])
    expect(picked.some(t => t.tag === '1girl' || t.tag === 'solo')).toBe(false)
    expect(picked.some(t => t.category === 'meta')).toBe(false)
    expect(picked).toHaveLength(CARD_TAG_LIMIT)
  })

  it('orders identity categories artist → copyright → character before general', () => {
    const frequencies: TagFrequencies = {
      total: 100,
      counts: { a_artist: 10, a_character: 10, a_copyright: 10, a_general: 10, second_general: 10 },
    }
    const picked = selectAccentTags(
      {
        general: ['a_general', 'second_general'],
        copyright: ['a_copyright'],
        character: ['a_character'],
        artist: ['a_artist'],
      },
      frequencies,
    )
    expect(picked.map(t => t.category)).toEqual([
      'artist',
      'copyright',
      'character',
      'general',
      'general',
    ])
    expect(picked.map(t => t.tag).slice(0, 3)).toEqual([
      'a_artist',
      'a_copyright',
      'a_character',
    ])
  })

  it('falls back to identity-first + payload order without a frequency map', () => {
    const picked = selectAccentTags({
      general: ['1girl', 'zeta', 'alpha'],
      character: ['bob'],
      copyright: ['cpr'],
      artist: ['amy'],
      meta: ['highres'],
    }, null)

    expect(picked.map(t => t.tag)).toEqual(['amy', 'cpr', 'bob', 'zeta', 'alpha'])
    expect(picked.map(t => t.category)).toEqual([
      'artist',
      'copyright',
      'character',
      'general',
      'general',
    ])
  })

  it('dedupes a tag across categories and keeps the stronger identity claim', () => {
    const picked = selectAccentTags(
      { artist: ['Same_Tag'], general: ['same_tag'] },
      { total: 100, counts: { same_tag: 50 } },
    )
    expect(picked).toHaveLength(1)
    expect(picked[0]!.category).toBe('artist')
  })

  it('keeps payload order deterministically without frequencies', () => {
    const a = selectAccentTags({ general: ['gamma', 'alpha', 'beta'] }, null)
    const b = selectAccentTags({ general: ['beta', 'gamma', 'alpha'] }, null)
    expect(a.map(t => t.tag)).toEqual(['gamma', 'alpha', 'beta'])
    expect(b.map(t => t.tag)).toEqual(['beta', 'gamma', 'alpha'])
    // same input → same output every time
    expect(selectAccentTags({ general: ['gamma', 'alpha', 'beta'] }, null).map(t => t.tag))
      .toEqual(['gamma', 'alpha', 'beta'])
  })

  it('returns an empty list when only meta/empty buckets exist', () => {
    expect(selectAccentTags({ meta: ['highres'] }, null)).toEqual([])
    expect(selectAccentTags(null, null)).toEqual([])
    expect(selectAccentTags({ general: ['solo'] }, { total: 10, counts: {} })).toEqual([])
  })
})

describe('tag frequencies cache', () => {
  it('fetches /api/tags/frequencies once per session and handles failures quietly', async () => {
    const fetchMock = vi.fn(async () => json({ counts: { rare: 1 }, total: 50 }))
    vi.stubGlobal('fetch', fetchMock)

    const [first, second] = await Promise.all([loadTagFrequencies(), loadTagFrequencies()])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(first).toEqual({ counts: { rare: 1 }, total: 50 })
    expect(second).toBe(first)
    await loadTagFrequencies()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('caches an unavailable endpoint as null without throwing', async () => {
    const fetchMock = vi.fn(async () => json({ error: 'no' }, 500))
    vi.stubGlobal('fetch', fetchMock)
    expect(await loadTagFrequencies()).toBeNull()
    expect(await loadTagFrequencies()).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('ContentSearchCard accent rendering', () => {
  const ITEM = {
    _source: 'r34',
    id: 42,
    preview_url: 'https://example.com/42.jpg',
    tags_by_category: {
      general: ['1girl', 'solo', 'common_general', 'rare_general'],
      artist: ['famous_artist', 'obscure_artist'],
      meta: ['highres'],
    },
  }

  function mountCard(frequencies?: TagFrequencies | null): VueWrapper {
    return mount(ContentSearchCard, {
      props: {
        item: ITEM,
        catColors: { artist: '#ff4444', general: '#3366ff' },
        sourceLabels: { r34: 'Rule34' },
        loaded: true,
        frequencies,
      },
    })
  }

  it('renders up to 5 chips (identity first) with category paint, titles and no labels/+N', () => {
    const w = mountCard({
      total: 1000,
      counts: { common_general: 900, rare_general: 5, famous_artist: 800, obscure_artist: 2 },
    })
    const chips = w.findAll('button.cs-tag-chip')
    expect(chips).toHaveLength(4)
    expect(chips.map(c => c.text())).toEqual([
      'obscure_artist',
      'famous_artist',
      'rare_general',
      'common_general',
    ])
    expect(chips.map(c => c.attributes('title'))).toEqual([
      'obscure_artist',
      'famous_artist',
      'rare_general',
      'common_general',
    ])
    expect(chips[0]!.attributes('data-category')).toBe('artist')
    expect(chips[1]!.attributes('data-category')).toBe('artist')
    expect(chips[2]!.attributes('data-category')).toBe('general')
    expect(w.find('.cs-tag-group').exists()).toBe(false)
    expect(w.find('.cs-tag-group-label').exists()).toBe(false)
    expect(w.find('.cs-tag-more').exists()).toBe(false)

    const artistPaint = tagChipWash('#ff4444', false, 0.08)
    expect((chips[0]!.element as HTMLElement).style.cssText).toBeTruthy()
    const vnodeStyle = (chips[0]!.element as unknown as { __vnode?: { props?: { style?: Record<string, string> } } })
      .__vnode?.props?.style
    expect(vnodeStyle?.background).toBe(artistPaint.background)
    expect(vnodeStyle?.WebkitTextStroke).toBe(artistPaint.WebkitTextStroke)
  })

  it('falls back to identity + payload-order chips when frequencies are absent', () => {
    const w = mountCard(null)
    const chips = w.findAll('button.cs-tag-chip')
    expect(chips).toHaveLength(4)
    expect(chips.map(c => c.text())).toEqual([
      'famous_artist',
      'obscure_artist',
      'common_general',
      'rare_general',
    ])
    expect(chips[0]!.attributes('data-category')).toBe('artist')
    expect(chips.map(c => c.text())).not.toContain('1girl')
    expect(chips.map(c => c.text())).not.toContain('solo')
    expect(chips.map(c => c.text())).not.toContain('highres')
  })
})

describe('ContentSearch fetches frequencies once and passes them to cards', () => {
  function installShell(): void {
    document.body.innerHTML = ''
    const el = document.createElement('div')
    el.id = 'app'
    el.dataset.role = 'admin'
    document.body.appendChild(el)
  }

  function mountCs(): VueWrapper {
    return mount(ContentSearch, {
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
  }

  it('loads frequencies on mount, ranks chips by rarity, and does not refetch on remount', async () => {
    installShell()
    NO_WINDOW_WIDTH()
    class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    ;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverMock
    ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn(), close: vi.fn() }

    const searchPayload = {
      results: {
        rule34: {
          results: [
            {
              id: 77,
              preview_url: 'https://example.com/77.jpg',
              tags_by_category: {
                general: ['common_general', 'rare_general'],
                artist: ['famous_artist'],
              },
            },
          ],
          total: 1,
        },
      },
      cat_colors: { artist: '#ff4444', general: '#3366ff' },
    }
    let frequencyCalls = 0
    const fetchMock = vi.fn((url: string | URL | Request) => {
      const u = String(url)
      if (u.includes('/api/tags/frequencies')) {
        frequencyCalls++
        return Promise.resolve(json({
          counts: { common_general: 900, rare_general: 3, famous_artist: 2 },
          total: 1000,
        }))
      }
      if (u.includes('/api/settings')) return Promise.resolve(json({}))
      if (u.includes('/api/tags/autocomplete')) return Promise.resolve(json([]))
      if (u.includes('/api/content-mgmt/search')) return Promise.resolve(json(searchPayload))
      return Promise.resolve(json({}, 404))
    })
    vi.stubGlobal('fetch', fetchMock)

    const first = mountCs()
    await flushPromises()
    await first.find('.cs-input').setValue('test')
    await first.find('.cs-search-btn').trigger('click')
    await flushPromises()

    const chipTexts = first.findAll('button.cs-tag-chip').map(c => c.text())
    expect(chipTexts).toEqual(['famous_artist', 'rare_general', 'common_general'])
    expect(frequencyCalls).toBe(1)
    first.unmount()

    const second = mountCs()
    await flushPromises()
    expect(frequencyCalls).toBe(1)
    second.unmount()
  })
})
