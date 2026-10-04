import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import V2Sidebar, { resetV2SidebarCache } from '../mediavault/views/gallery-v2/V2Sidebar.vue'
import i18n from '../i18n'
import { useGallery, GALLERY_QUERY_DEBOUNCE_MS } from '../mediavault/stores/useGallery'
import type { GalleryItem } from '../mediavault/stores/useGallery'

/* V2Sidebar calls useI18n() — provide the real instance
 * (default locale en, so English assertions hold unchanged). */
config.global.plugins = [i18n]

const SFC_SOURCE = readFileSync(
  join(process.cwd(), 'src/mediavault/views/gallery-v2/V2Sidebar.vue'),
  'utf8',
)

const mockFetch = vi.hoisted(() => vi.fn())

function categoriesPayload(): unknown {
  return {
    categories: [
      { name: 'general', color: '#22aaff' },
      { name: 'artist', color: '#ff7700' },
    ],
    members: {
      general: ['anime', 'girl'],
      artist: ['picasso'],
    },
    cat_colors: { general: '#22aaff', artist: '#ff7700' },
    cat_map: { anime: 'general', girl: 'general', picasso: 'artist' },
  }
}

function popularPayload(): unknown {
  return {
    tags: [
      { name: 'anime', count: 5 },
      { name: 'girl', count: 3 },
      { name: 'picasso', count: 7 },
    ],
  }
}

function stubFetch(mode: 'live' | 'offline'): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (mode === 'offline' && (u.includes('/api/categories') || u.includes('/api/popular_tags'))) {
      throw new Error('offline')
    }
    if (u.includes('/api/categories')) {
      return { ok: true, json: async () => categoriesPayload() }
    }
    if (u.includes('/api/popular_tags')) {
      return { ok: true, json: async () => popularPayload() }
    }
    if (u.includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

function mountSidebar(): VueWrapper {
  return mount(V2Sidebar, { attachTo: document.body })
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  resetV2SidebarCache()
  mockFetch.mockReset()
  stubFetch('live')
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('V2Sidebar (T7) — source contract', () => {
  it('never imports the v1 TagSidebar (D11: same endpoints, own anatomy)', () => {
    expect(SFC_SOURCE).not.toMatch(/^\s*import\b.*TagSidebar/m)
    expect(SFC_SOURCE).not.toMatch(/from\s+['"][^'"]*TagSidebar/)
    expect(SFC_SOURCE).not.toContain('grid-strict')
    expect(SFC_SOURCE).not.toContain('window.innerWidth')
  })

  it('hides nothing behind v-if on the side-search input (focus safety)', () => {
    expect(SFC_SOURCE).toContain('data-testid="gv2-side-search"')
  })

  it('carries a reduced-motion gate over its transitions', () => {
    expect(SFC_SOURCE).toContain('@media (prefers-reduced-motion: reduce)')
  })

  it('uses type-only imports for type positions', () => {
    expect(SFC_SOURCE).toContain('import type')
  })

  it('all testids carry the gv2- prefix', () => {
    const testids = [...SFC_SOURCE.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]!)
    expect(testids.length).toBeGreaterThan(0)
    for (const id of testids) {
      // Dynamic ids render via :data-testid="`gv2-…`" (backtick template).
      expect(id.replace(/^`/, '').startsWith('gv2-')).toBe(true)
    }
  })
})

describe('V2Sidebar (T7) — live sidebar data', () => {
  it('renders flat cat-name sections with tagrow rows and raw .n counts', async () => {
    useGallery().items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    const w = mountSidebar()
    await flushPromises()
    const root = w.find('[data-testid="gv2-tags"]')
    expect(root.exists()).toBe(true)
    expect(root.text()).toContain('general')
    expect(root.text()).toContain('artist')
    const rows = w.findAll('[data-testid="gv2-tagrow"]')
    expect(rows.map((r) => r.attributes('data-tag')).sort()).toEqual(['anime', 'girl', 'picasso'])
    const byTag = new Map(rows.map((r) => [r.attributes('data-tag'), r.text()]))
    expect(byTag.get('anime')).toContain('5')
    expect(byTag.get('girl')).toContain('3')
    expect(byTag.get('picasso')).toContain('7')
    // Raw API counts land in .n spans.
    expect(root.find('.gv2-tagrow .n').exists()).toBe(true)
    // W1-1 (B-02): sidebar owns NO meta-note — the single canonical one
    // lives in GalleryV2View's footnote slot.
    expect(w.find('[data-testid="gv2-meta-note"]').exists()).toBe(false)
    w.unmount()
  })

  it('renders legacy-style chip groups: colored headers with inline totals, wrapping chips, count inside', async () => {
    useGallery().items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    const w = mountSidebar()
    await flushPromises()
    // Header: name + section total inline in parens (legacy tags.js:164).
    const general = w.find('[data-testid="gv2-tags-group-general"]')
    expect(general.exists()).toBe(true)
    expect(general.find('.gv2-cat-name').text()).toContain('general')
    expect(general.find('.gv2-cat-name').text()).toContain('(2)')
    expect(general.find('.gv2-cat-total').exists()).toBe(true)
    // Chips wrap (legacy tags.js:166 flex-wrap flow), count inside each chip.
    expect(general.find('.gv2-chips').exists()).toBe(true)
    const anime = w.find('[data-testid="gv2-tagrow"][data-tag="anime"]')
    expect(anime.text()).toContain('anime')
    expect(anime.text()).toContain('(5)')
    expect(anime.find('.n').exists()).toBe(true)
    // Category color rides the chip inline (12% wash, v1 TagSidebar idiom).
    expect(anime.attributes('style')).toContain('#22aaff')
    // Chips stay keyboard-focusable buttons with pressed state.
    expect(anime.attributes('aria-pressed')).toBe('false')
    await anime.trigger('click')
    await flushPromises()
    // Click refetches the page (stub returns zero files), so reseed.
    useGallery().items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    await nextTick()
    expect(w.find('[data-testid="gv2-tagrow"][data-tag="anime"]').attributes('aria-pressed')).toBe('true')
    w.unmount()
  })

  it('filter input sits first in the sidebar column with hide docked beside it', async () => {
    const w = mountSidebar()
    await flushPromises()
    const root = w.find('[data-testid="gv2-tags"]')
    const topRow = w.find('[data-testid="gv2-top-row"]')
    expect(topRow.exists()).toBe(true)
    // No dead space above the filter: top row is the first child.
    expect(root.element.firstElementChild).toBe(topRow.element)
    expect(topRow.find('[data-testid="gv2-side-search"]').exists()).toBe(true)
    expect(topRow.find('[data-testid="gv2-sidebar-hide"]').exists()).toBe(true)
    w.unmount()
  })
  it('shows page tags with no show-more affordance (3 page tags, all rows)', async () => {
    useGallery().items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    const w = mountSidebar()
    await flushPromises()
    // 3 page tags in, 3 tagrows out — under the 20-cap, no "+N more".
    expect(w.findAll('[data-testid="gv2-tagrow"]')).toHaveLength(3)
    expect(w.html()).not.toContain('more')
    w.unmount()
  })

  it('tagrow click sets the store query and refetches the page', async () => {
    const store = useGallery()
    store.items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    const w = mountSidebar()
    await flushPromises()
    mockFetch.mockClear()
    const row = w.find('[data-testid="gv2-tagrow"][data-tag="anime"]')
    expect(row.exists()).toBe(true)
    await row.trigger('click')
    await flushPromises()
    expect(store.query).toBe('anime')
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/gallery'),
      expect.anything(),
    )
    expect(row.classes()).toContain('on')
    w.unmount()
  })

  it('re-click on the active tagrow resets the query filter', async () => {
    const store = useGallery()
    store.items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    const w = mountSidebar()
    await flushPromises()
    const row = w.find('[data-testid="gv2-tagrow"][data-tag="girl"]')
    await row.trigger('click')
    await flushPromises()
    expect(store.query).toBe('girl')
    store.items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    await nextTick()
    const rowAgain = w.find('[data-testid="gv2-tagrow"][data-tag="girl"]')
    await rowAgain.trigger('click')
    await flushPromises()
    expect(store.query).toBe('')
    store.items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    await nextTick()
    expect(w.find('[data-testid="gv2-tagrow"][data-tag="girl"]').classes()).not.toContain('on')
    w.unmount()
  })

  it('offline APIs leave the sidebar empty but the view alive', async () => {
    stubFetch('offline')
    resetV2SidebarCache()
    const w = mountSidebar()
    await flushPromises()
    expect(w.find('[data-testid="gv2-tags"]').exists()).toBe(true)
    expect(w.findAll('[data-testid="gv2-tagrow"]')).toHaveLength(0)
    expect(w.find('[data-testid="gv2-side-search"]').exists()).toBe(true)
    w.unmount()
  })
})

describe('V2Sidebar (T7) — side-search slot ownership + focus preservation', () => {
  it('owns a side-search slot with a default input bound to the store query', async () => {
    expect(SFC_SOURCE).toContain('name="side-search"')
    const w = mountSidebar()
    await flushPromises()
    const input = w.find('[data-testid="gv2-side-search"]')
    expect(input.exists()).toBe(true)
    expect(input.attributes('type')).toBe('search')
    w.unmount()
  })

  it('typing in side-search keeps document.activeElement on the input', async () => {
    const w = mountSidebar()
    await flushPromises()
    const input = w.find('[data-testid="gv2-side-search"]')
    const el = input.element as HTMLInputElement
    el.focus()
    expect(document.activeElement).toBe(el)
    await input.setValue('cat')
    await new Promise((r) => setTimeout(r, GALLERY_QUERY_DEBOUNCE_MS + 100))
    await flushPromises()
    const again = w.find('[data-testid="gv2-side-search"]')
    expect(again.exists()).toBe(true)
    expect(again.element).toBe(el)
    expect(document.activeElement).toBe(el)
    expect(useGallery().query).toBe('cat')
    w.unmount()
  })

  it('late sidebar data arrival never steals focus from the input', async () => {
    useGallery().items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    const w = mountSidebar()
    const input = w.find('[data-testid="gv2-side-search"]')
    const el = input.element as HTMLInputElement
    el.focus()
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(el)
    expect(w.findAll('[data-testid="gv2-tagrow"]')).toHaveLength(3)
    w.unmount()
  })

  it('mounts into the T3 gv2-sidebar-slot with rows alive', async () => {
    const w = mount(GalleryV2View, {
      attachTo: document.body,
      slots: { sidebar: V2Sidebar },
    })
    await flushPromises()
    useGallery().items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    await nextTick()
    await flushPromises()
    const slot = w.find('[data-testid="gv2-sidebar-slot"]')
    expect(slot.exists()).toBe(true)
    const tags = slot.find('[data-testid="gv2-tags"]')
    expect(tags.exists()).toBe(true)
    expect(slot.findAll('[data-testid="gv2-tagrow"]')).toHaveLength(3)
    w.unmount()
  })
})

describe('V2Sidebar (W2-1) — search autocomplete (v1 SearchBar logic, v2 tokens)', () => {
  function seedItems(): GalleryItem[] {
    return [
      { path: 'a.jpg', name: 'a.jpg', tags: 'red cat, photo', type: 'image', width: 100, height: 100, mtime: 1 },
      { path: 'b.jpg', name: 'b.jpg', tags: 'red cat, catalog, dog', type: 'image', width: 100, height: 100, mtime: 2 },
      { path: 'c.jpg', name: 'c.jpg', tags: 'bird', type: 'image', width: 100, height: 100, mtime: 3 },
    ]
  }

  function itemNames(w: VueWrapper): string[] {
    return w.findAll('[data-testid="gv2-side-item"]').map((r) => r.text())
  }

  it('local substring scan suggests count-desc matches (top-10 cap)', async () => {
    const store = useGallery()
    store.items = seedItems()
    const w = mountSidebar()
    await flushPromises()
    const input = w.find('[data-testid="gv2-side-search"]')
    await input.setValue('cat')
    await nextTick()
    expect(w.find('[data-testid="gv2-side-list"]').exists()).toBe(true)
    const names = itemNames(w)
    expect(names).toHaveLength(2)
    // 'red cat' (count 2) sorts before 'catalog' (count 1).
    expect(names[0]).toContain('red cat')
    expect(names[1]).toContain('catalog')
    w.unmount()
  })

  it('mousedown pick fills the query and closes the dropdown', async () => {
    const store = useGallery()
    store.items = seedItems()
    const w = mountSidebar()
    await flushPromises()
    const input = w.find('[data-testid="gv2-side-search"]')
    await input.setValue('cat')
    await nextTick()
    const first = w.findAll('[data-testid="gv2-side-item"]')[0]!
    await first.trigger('mousedown')
    await flushPromises()
    expect(store.query).toBe('red cat')
    expect((w.find('[data-testid="gv2-side-search"]').element as HTMLInputElement).value).toBe('red cat')
    expect(w.find('[data-testid="gv2-side-list"]').exists()).toBe(false)
    w.unmount()
  })

  it('clear-X mousedown resets the query and the input', async () => {
    const store = useGallery()
    store.items = seedItems()
    const w = mountSidebar()
    await flushPromises()
    const input = w.find('[data-testid="gv2-side-search"]')
    await input.setValue('cat')
    await nextTick()
    const clear = w.find('[data-testid="gv2-side-clear"]')
    expect(clear.exists()).toBe(true)
    await clear.trigger('mousedown')
    await flushPromises()
    expect(store.query).toBe('')
    expect((w.find('[data-testid="gv2-side-search"]').element as HTMLInputElement).value).toBe('')
    w.unmount()
  })

  it('ARIA combobox wiring (expanded, activedescendant, listbox/option)', async () => {
    const store = useGallery()
    store.items = seedItems()
    const w = mountSidebar()
    await flushPromises()
    const input = w.find('[data-testid="gv2-side-search"]')
    await input.setValue('cat')
    await nextTick()
    expect(input.attributes('role')).toBe('combobox')
    expect(input.attributes('aria-expanded')).toBe('true')
    expect(input.attributes('aria-controls')).toBe('gv2-side-list')
    expect(w.find('[data-testid="gv2-side-list"]').attributes('role')).toBe('listbox')
    const options = w.findAll('[data-testid="gv2-side-item"]')
    expect(options.length).toBeGreaterThan(0)
    for (const o of options) {
      expect(o.attributes('role')).toBe('option')
    }
    await input.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    expect(input.attributes('aria-activedescendant')).toBe('gv2-side-opt-0')
    w.unmount()
  })

  it('keyboard wraps on arrows, Enter picks, Esc closes and refocuses', async () => {
    const store = useGallery()
    store.items = seedItems()
    const w = mountSidebar()
    await flushPromises()
    const input = w.find('[data-testid="gv2-side-search"]')
    await input.setValue('cat')
    await nextTick()
    // Two suggestions: ArrowUp from -1 lands 0, again wraps to last (1).
    await input.trigger('keydown', { key: 'ArrowUp' })
    await nextTick()
    expect(input.attributes('aria-activedescendant')).toBe('gv2-side-opt-0')
    await input.trigger('keydown', { key: 'ArrowUp' })
    await nextTick()
    expect(input.attributes('aria-activedescendant')).toBe('gv2-side-opt-1')
    await input.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    expect(input.attributes('aria-activedescendant')).toBe('gv2-side-opt-0')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(store.query).toBe('red cat')
    expect(w.find('[data-testid="gv2-side-list"]').exists()).toBe(false)
    // Reopen, then Esc closes and returns focus to the input.
    // commit() refetched the page (stub returns zero files), so reseed.
    store.items = seedItems()
    await input.setValue('cat')
    await nextTick()
    expect(w.find('[data-testid="gv2-side-list"]').exists()).toBe(true)
    await input.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(w.find('[data-testid="gv2-side-list"]').exists()).toBe(false)
    expect(document.activeElement).toBe(input.element)
    w.unmount()
  })

  it('no-match hint appears when neither local nor popular matches', async () => {
    const store = useGallery()
    store.items = seedItems()
    const w = mountSidebar()
    await flushPromises()
    const input = w.find('[data-testid="gv2-side-search"]')
    await input.setValue('zzz-no-such-tag')
    await nextTick()
    const hint = w.find('[data-testid="gv2-side-empty"]')
    expect(hint.exists()).toBe(true)
    expect(hint.text()).toContain('No matching tags')
    w.unmount()
  })

  it('popular_tags fallback feeds suggestions with zero per-keystroke fetch', async () => {
    const store = useGallery()
    store.items = []
    const w = mountSidebar()
    await flushPromises()
    // Mount fetch already settled; typing must not issue new popular GETs.
    mockFetch.mockClear()
    const input = w.find('[data-testid="gv2-side-search"]')
    await input.setValue('a')
    await nextTick()
    await input.setValue('an')
    await nextTick()
    const names = itemNames(w)
    // popular stub: anime(5), girl(3), picasso(7) — 'an' matches anime only.
    expect(names).toHaveLength(1)
    expect(names[0]).toContain('anime')
    const popularCalls = mockFetch.mock.calls.filter((c: unknown[]) =>
      String(c[0]).includes('/api/popular_tags'),
    )
    expect(popularCalls).toHaveLength(0)
    w.unmount()
  })

  it('offline popular payload degrades to silent item-tags mode (sidebar alive)', async () => {
    stubFetch('offline')
    resetV2SidebarCache()
    const store = useGallery()
    store.items = []
    const w = mountSidebar()
    await flushPromises()
    expect(w.find('[data-testid="gv2-tags"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-side-search"]').exists()).toBe(true)
    const input = w.find('[data-testid="gv2-side-search"]')
    await input.setValue('zzz')
    await nextTick()
    expect(w.find('[data-testid="gv2-side-empty"]').exists()).toBe(true)
    w.unmount()
  })

  it('tagrow click syncs the input value via the store watch', async () => {
    const store = useGallery()
    store.items = [
      { path: 'a.jpg', name: 'a.jpg', tags: 'anime, girl, picasso', type: 'image', width: 100, height: 100, mtime: 1 },
    ]
    const w = mountSidebar()
    await flushPromises()
    const row = w.find('[data-testid="gv2-tagrow"][data-tag="anime"]')
    await row.trigger('click')
    await flushPromises()
    expect(useGallery().query).toBe('anime')
    expect((w.find('[data-testid="gv2-side-search"]').element as HTMLInputElement).value).toBe('anime')
    w.unmount()
  })
})

describe('V2Sidebar (W5-1) — top-20 page-rank + global counts', () => {
  function pageItemsGirlTop(): GalleryItem[] {
    return [
      { path: 'a.jpg', name: 'a.jpg', tags: 'girl, anime', type: 'image', width: 100, height: 100, mtime: 1 },
      { path: 'b.jpg', name: 'b.jpg', tags: 'girl', type: 'image', width: 100, height: 100, mtime: 2 },
      { path: 'c.jpg', name: 'c.jpg', tags: 'girl, picasso', type: 'image', width: 100, height: 100, mtime: 3 },
    ]
  }

  function groupTagOrder(w: VueWrapper, group: string): string[] {
    const section = w.find(`[data-testid="gv2-tags-group-${group}"]`)
    expect(section.exists()).toBe(true)
    return section.findAll('[data-testid="gv2-tagrow"]').map((r) => r.attributes('data-tag')!)
  }

  it('ranks from page items in memory, counts from popular payload', async () => {
    const store = useGallery()
    // Page frequency: girl x3 > anime x1 (page-top = girl).
    // Global payload: anime 5 > girl 3 (global-top = anime). Order must follow PAGE.
    store.items = pageItemsGirlTop()
    const w = mountSidebar()
    await flushPromises()
    expect(groupTagOrder(w, 'general')).toEqual(['girl', 'anime'])
    const rows = w.findAll('[data-testid="gv2-tagrow"]')
    const byTag = new Map(rows.map((r) => [r.attributes('data-tag'), r.text()]))
    // Counts pinned from popular payload (global), NOT local page counts (2 vs 5, 3 vs 3).
    expect(byTag.get('anime')).toContain('5')
    expect(byTag.get('girl')).toContain('3')
    expect(byTag.get('picasso')).toContain('7')
    w.unmount()
  })

  it('falls back to local page counts when popular payload is empty', async () => {
    mockFetch.mockImplementation(async (url: string) => {
      const u = String(url)
      if (u.includes('/api/categories')) {
        return { ok: true, json: async () => categoriesPayload() }
      }
      if (u.includes('/api/popular_tags')) {
        return { ok: true, json: async () => ({ tags: [] }) }
      }
      if (u.includes('/api/gallery')) {
        return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })
    resetV2SidebarCache()
    const store = useGallery()
    store.items = pageItemsGirlTop()
    const w = mountSidebar()
    await flushPromises()
    // Local page counts: girl x3, anime x1, picasso x1.
    expect(groupTagOrder(w, 'general')).toEqual(['girl', 'anime'])
    const rows = w.findAll('[data-testid="gv2-tagrow"]')
    const byTag = new Map(rows.map((r) => [r.attributes('data-tag'), r.text()]))
    expect(byTag.get('girl')).toContain('3')
    expect(byTag.get('anime')).toContain('1')
    w.unmount()
  })

  it('caps each group at 20 with a +N more expander and zero extra fetches', async () => {
    const many = Array.from({ length: 25 }, (_, i) => `gtag${String(i).padStart(2, '0')}`)
    const members: Record<string, string[]> = { general: many, artist: ['picasso'] }
    mockFetch.mockImplementation(async (url: string) => {
      const u = String(url)
      if (u.includes('/api/categories')) {
        return {
          ok: true,
          json: async () => ({
            categories: [
              { name: 'general', color: '#22aaff' },
              { name: 'artist', color: '#ff7700' },
            ],
            members,
            cat_colors: { general: '#22aaff', artist: '#ff7700' },
            cat_map: Object.fromEntries([...many.map((t) => [t, 'general']), ['picasso', 'artist']]),
          }),
        }
      }
      if (u.includes('/api/popular_tags')) {
        return {
          ok: true,
          json: async () => ({
            tags: [...many.map((t) => ({ name: t, count: 100 })), { name: 'picasso', count: 7 }],
          }),
        }
      }
      if (u.includes('/api/gallery')) {
        return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })
    resetV2SidebarCache()
    const store = useGallery()
    // Page frequency desc: gtag00 x25 ... gtag24 x1 (rank = page order).
    store.items = many.flatMap((t, i) =>
      Array.from({ length: 25 - i }, (_, k) => ({
        path: `${t}-${k}.jpg`,
        name: `${t}-${k}.jpg`,
        tags: t,
        type: 'image',
        width: 100,
        height: 100,
        mtime: k,
      })),
    )
    store.items.push({ path: 'p.jpg', name: 'p.jpg', tags: 'picasso', type: 'image', width: 100, height: 100, mtime: 99 })
    const w = mountSidebar()
    await flushPromises()
    const generalRows = w.find('[data-testid="gv2-tags-group-general"]').findAll('[data-testid="gv2-tagrow"]')
    expect(generalRows).toHaveLength(20)
    expect(generalRows.map((r) => r.attributes('data-tag'))).toEqual(many.slice(0, 20))
    // Header total covers the full ranked list, expander reveals the rest.
    expect(w.find('[data-testid="gv2-tags-group-general"] .gv2-cat-name').text()).toContain('(25)')
    const more = w.find('[data-testid="gv2-tags-more-general"]')
    expect(more.exists()).toBe(true)
    expect(more.text()).toContain('+5 more')
    expect(more.attributes('aria-expanded')).toBe('false')
    await more.trigger('click')
    await nextTick()
    expect(w.find('[data-testid="gv2-tags-group-general"]').findAll('[data-testid="gv2-tagrow"]')).toHaveLength(25)
    expect(w.find('[data-testid="gv2-tags-more-general"]').attributes('aria-expanded')).toBe('true')
    await w.find('[data-testid="gv2-tags-more-general"]').trigger('click')
    await nextTick()
    expect(w.find('[data-testid="gv2-tags-group-general"]').findAll('[data-testid="gv2-tagrow"]')).toHaveLength(20)
    // Single mount GET per payload, zero per-row/per-card requests.
    const popularCalls = mockFetch.mock.calls.filter((c: unknown[]) => String(c[0]).includes('/api/popular_tags'))
    const catsCalls = mockFetch.mock.calls.filter((c: unknown[]) => String(c[0]).includes('/api/categories'))
    expect(catsCalls).toHaveLength(1)
    expect(popularCalls).toHaveLength(1)
    w.unmount()
  })
})
