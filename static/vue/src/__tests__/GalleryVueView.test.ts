import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import GalleryVueView from '../mediavault/views/GalleryVueView.vue'
import SearchBar from '../mediavault/components/gallery/SearchBar.vue'
import TagSidebar from '../mediavault/components/gallery/TagSidebar.vue'
import CategoryModal from '../mediavault/components/gallery/CategoryModal.vue'
import FlowGrid from '../mediavault/components/gallery/FlowGrid.vue'
import i18n from '../i18n'
import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'
import GalleryVueViewSource from '../mediavault/views/GalleryVueView.vue?raw'
import FlowGridSource from '../mediavault/components/gallery/FlowGrid.vue?raw'
import UseGallerySource from '../mediavault/stores/useGallery.ts?raw'

/* Gallery-vue components call useI18n() — provide the real instance
 * (default locale en, so English assertions hold unchanged). */
config.global.plugins = [i18n]

/* ═══════════════════════════════════════════════════════════════
 * GalleryVueView integration mount (W7-T29): flow/bento two-mode view
 * (T20: deck/list removed — DeckGrid/DeckTile/ListRows/FacetSidebar/
 * FilterSheet deleted, absent-asserts below). shellAuth is mocked
 * admin (CategoryModal gate + FlowTile retag use the REAL hasPerm);
 * fetch serves gallery/categories/popular_tags.
 * ═══════════════════════════════════════════════════════════════ */

const mockReadShellAuth = vi.hoisted(() => vi.fn())
vi.mock('../mediavault/utils/shellAuth', () => ({
  readShellAuth: mockReadShellAuth,
  canDownloadContentSearch: () => true,
}))

const mockFetch = vi.hoisted(() => vi.fn())

const ITEMS: GalleryItem[] = [
  { path: 'gallery/a.jpg', name: 'a.jpg', tags: 'cat, cute', type: 'image', width: 100, height: 200, mtime: 1700000001 },
  { path: 'gallery/b.mp4', name: 'b.mp4', tags: 'dog', type: 'video', width: 300, height: 150, mtime: 1700000002 },
]

class IOMock {
  constructor(_cb: IntersectionObserverCallback, _opts?: IntersectionObserverInit) {}
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Extract a CSS rule block body by selector (FilterSheet.test.ts idiom). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

function stubFetch(): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    if (u.includes('/api/categories')) {
      return { ok: true, json: async () => ({ categories: [], members: {} }) }
    }
    if (u.includes('/api/popular_tags')) {
      return { ok: true, json: async () => ({ tags: [] }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

function mountView(): VueWrapper {
  return mount(GalleryVueView, { attachTo: document.body })
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockReadShellAuth.mockReturnValue({ role: 'admin', permissions: null })
  vi.stubGlobal('IntersectionObserver', IOMock)
  mockFetch.mockReset()
  stubFetch()
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GalleryVueView integration (T29) — flow mode (default)', () => {
  it('mounts FlowGrid + TagSidebar in the flow zone; toolbar owns groups, sidebar owns search', async () => {
    const w = mountView()
    await flushPromises()
    const flow = w.find('.gv-flow-zone')
    expect(flow.exists()).toBe(true)
    // T21: no standalone filter/boards blocks, no toolbar search.
    expect(flow.find('[data-testid="filter-bar"]').exists()).toBe(false)
    expect(flow.find('[data-testid="boards-bar"]').exists()).toBe(false)
    expect(w.find('.gv-toolbar').findComponent(SearchBar).exists()).toBe(false)
    // Sidebar hosts SearchBar at top via the side-search slot.
    expect(w.find('[data-testid="gv-tags"]').findComponent(SearchBar).exists()).toBe(true)
    expect(flow.findComponent(FlowGrid).exists()).toBe(true)
    expect(flow.findComponent(TagSidebar).exists()).toBe(true)
  })

  it('CategoryModal trigger renders bare-mounted in flow (admin-gated internally)', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('.gv-toolbar').findComponent(CategoryModal).exists()).toBe(true)
    expect(w.find('[data-testid="catm-trigger"]').exists()).toBe(true)
  })

  it('flow tiles render from the store; toggle selects via shared selectedPaths', async () => {
    const store = useGallery()
    store.items = [...ITEMS]
    store.total = 2
    store.pages = 1
    const w = mountView()
    await flushPromises()
    await nextTick()
    expect(w.findAll('.gv-flow-zone .flow-tile').length).toBe(2)
    await w.findAll('.gv-flow-zone .flow-tile')[0]!.trigger('click')
    await nextTick()
    // Click opens Lb (no Lb singleton in jsdom → no-op); select via toggle emit:
    w.findComponent(FlowGrid).vm.$emit('toggle', ITEMS[0]!)
    await nextTick()
    expect(w.findComponent(FlowGrid).props('selectedPaths')).toContain('gallery/a.jpg')
  })
})

describe('GalleryVueView (T20) — deck/list removed, Flow/Bento only', () => {
  it('deleted SFCs are absent from disk', () => {
    for (const f of [
      'src/mediavault/components/gallery/DeckGrid.vue',
      'src/mediavault/components/gallery/DeckTile.vue',
      'src/mediavault/components/gallery/ListRows.vue',
      'src/mediavault/components/gallery/FacetSidebar.vue',
      'src/mediavault/components/gallery/FilterSheet.vue',
    ]) {
      expect(existsSync(join(process.cwd(), f)), f).toBe(false)
    }
  })

  it('view source has no deck/list imports, state, zones, or mode buttons', () => {
    for (const s of [
      'DeckGrid',
      'DeckTile',
      'ListRows',
      'FacetSidebar',
      'FilterSheet',
      'gv-mode-deck',
      'gv-mode-list',
      'gv-deck-zone',
      'gv-list-zone',
      'isDeck',
      'isList',
      'deckItems',
      'deckRef',
      'listRoot',
      'ensureItemsForMode',
    ]) {
      expect(GalleryVueViewSource, s).not.toContain(s)
    }
    expect(GalleryVueViewSource).toContain("const TILE_SELECTOR = '.flow-tile'")
  })

  it('toolbar renders exactly Flow/Bento buttons, nothing else', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-testid="gv-mode-flow"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv-mode-bento"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv-mode-deck"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv-mode-list"]').exists()).toBe(false)
    expect(w.findAll('.gv-mode .gv-mode-btn').length).toBe(2)
  })

  it('layout seg owns exactly one aria-pressed of two (T5 contract, 1-of-2)', async () => {
    const w = mountView()
    await flushPromises()
    const pressedIds = ['gv-mode-flow', 'gv-mode-bento']
    const pressedIn = (): string[] =>
      pressedIds.filter((t) => w.find(`[data-testid="${t}"]`).attributes('aria-pressed') === 'true')
    expect(pressedIn()).toEqual(['gv-mode-flow'])
    expect(w.find('.gv-mode').attributes('role')).toBe('group')
    await w.find('[data-testid="gv-mode-bento"]').trigger('click')
    await nextTick()
    expect(pressedIn()).toEqual(['gv-mode-bento'])
    expect(w.find('.gv-flow-zone').exists()).toBe(true)
    await w.find('[data-testid="gv-mode-flow"]').trigger('click')
    await nextTick()
    expect(pressedIn()).toEqual(['gv-mode-flow'])
  })

  it('no deck/list zones in DOM, search lives in the sidebar slot', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('.gv-deck-zone').exists()).toBe(false)
    expect(w.find('.gv-list-zone').exists()).toBe(false)
    expect(w.find('.gv-flow-zone').exists()).toBe(true)
    expect(w.find('.gv-toolbar').findComponent(SearchBar).exists()).toBe(false)
    expect(w.find('[data-testid="gv-tags"]').findComponent(SearchBar).exists()).toBe(true)
  })
})

describe('GalleryVueView integration (T1) — layout masonry|bento URL sync', () => {
  it('layout setLayout bento persists layout=bento, masonry omits, flow zone stays mounted', async () => {
    const store = useGallery()
    const w = mountView()
    await flushPromises()
    expect(store.layout).toBe('masonry')
    expect(window.location.search).not.toContain('layout=')
    store.setLayout('bento')
    await nextTick()
    expect(store.layout).toBe('bento')
    expect(window.location.search).toContain('layout=bento')
    expect(w.find('.gv-flow-zone').exists()).toBe(true)
    store.setLayout('masonry')
    await nextTick()
    expect(store.layout).toBe('masonry')
    expect(window.location.search).not.toContain('layout=')
    expect(w.find('.gv-flow-zone').exists()).toBe(true)
  })

  it('layout invalid ?layout=zzz normalizes to masonry without crash, flow zone mounted', async () => {
    window.history.replaceState({}, '', '/?layout=zzz')
    const store = useGallery()
    store.readFromURL()
    const w = mountView()
    await flushPromises()
    await nextTick()
    expect(store.layout).toBe('masonry')
    expect(w.find('.gv-flow-zone').exists()).toBe(true)
  })

  it('layout SFC sources never use grid-strict naming', () => {
    expect(GalleryVueViewSource).not.toContain('grid-strict')
    expect(FlowGridSource).not.toContain('grid-strict')
    expect(UseGallerySource).not.toContain('grid-strict')
  })
})

describe('GalleryVueView integration (T5) — bento mode', () => {
  it('bento mode: click bento sets layout bento, flow zone stays mounted, exactly one pressed', async () => {
    const store = useGallery()
    const w = mountView()
    await flushPromises()
    await w.find('[data-testid="gv-mode-bento"]').trigger('click')
    await nextTick()
    expect(store.layout).toBe('bento')
    expect(window.location.search).toContain('layout=bento')
    expect(w.find('.gv-flow-zone').exists()).toBe(true)
    const pressed = ['gv-mode-flow', 'gv-mode-bento'].map(
      (t) => w.find(`[data-testid="${t}"]`).attributes('aria-pressed'),
    )
    expect(pressed.filter((p) => p === 'true').length).toBe(1)
    expect(w.find('[data-testid="gv-mode-bento"]').attributes('aria-pressed')).toBe('true')
    expect(w.find('[data-testid="gv-mode-flow"]').attributes('aria-pressed')).toBe('false')
    await w.find('[data-testid="gv-mode-flow"]').trigger('click')
    await nextTick()
    expect(store.layout).toBe('masonry')
    expect(window.location.search).not.toContain('layout=')
    expect(w.find('.gv-flow-zone').exists()).toBe(true)
  })

  it('bento mode: direct URL ?layout=bento mounts flow zone with bento pressed', async () => {
    window.history.replaceState({}, '', '/?layout=bento')
    const store = useGallery()
    store.readFromURL()
    const w = mountView()
    await flushPromises()
    await nextTick()
    expect(store.layout).toBe('bento')
    expect(w.find('.gv-flow-zone').exists()).toBe(true)
    expect(w.find('[data-testid="gv-mode-bento"]').attributes('aria-pressed')).toBe('true')
    expect(w.find('[data-testid="gv-mode-flow"]').attributes('aria-pressed')).toBe('false')
  })
})

describe('GalleryVueView (T11) — toolbar single sticky row of mockup groups', () => {
  it('toolbar groups: layout seg + tags pill + perpage + preview + sort + folder (boards inside)', async () => {
    const w = mountView()
    await flushPromises()
    const bar = w.find('[data-testid="gv-toolbar"]')
    expect(bar.exists()).toBe(true)
    // Layout seg keeps the exact T5 wiring inside its group.
    const layout = bar.find('[data-testid="gv-group-layout"]')
    expect(layout.exists()).toBe(true)
    for (const t of ['gv-mode-flow', 'gv-mode-bento']) {
      expect(layout.find(`[data-testid="${t}"]`).exists()).toBe(true)
    }
    // One row of groups: tags pill, perpage seg, preview seg, sort seg, folder seg.
    expect(bar.find('[data-testid="gv-fetched-pill"]').exists()).toBe(true)
    expect(bar.findAll('[data-testid="gv-perpage"]').length).toBe(4)
    expect(bar.findAll('[data-testid="gv-density"]').length).toBe(3)
    expect(bar.findAll('[data-testid="gv-sort"]').length).toBe(3)
    expect(bar.findAll('[data-testid="gv-folder"]').length).toBe(4)
    // Folder group owns the merged board pills (T21: no standalone block).
    const folder = bar.find('[data-testid="gv-group-folder"]')
    expect(folder.exists()).toBe(true)
    expect(folder.find('[data-testid="boards-bar"]').exists()).toBe(false)
    expect(folder.find('[data-testid="board-all"]').exists()).toBe(true)
    // SearchBar moved to the sidebar side-search slot; CategoryModal trigger inline (no orphan row).
    expect(bar.findComponent(SearchBar).exists()).toBe(false)
    expect(bar.find('[data-testid="catm-trigger"]').exists()).toBe(true)
    expect(bar.find('[data-testid="catm-trigger"]').element.parentElement?.closest('[data-testid="gv-toolbar"]')).not.toBe(null)
  })

  it('toolbar is sticky at top:56px and WRAPS (never scrolls — rows stack)', () => {
    const block = cssBlock(GalleryVueViewSource, '.gv-toolbar')
    expect(block).toContain('position: sticky')
    expect(block).toContain('top: 56px')
    // T26b: groups wrap onto new rows (sticky as one block); the
    // nowrap+overflow-x scroll row is rejected — nothing clips, nothing scrolls.
    expect(block).toMatch(/flex-wrap\s*:\s*wrap/)
    expect(block).not.toMatch(/overflow-x\s*:\s*auto/)
    expect(block).not.toMatch(/flex-wrap\s*:\s*nowrap/)
  })

  it('toolbar wiring: fetched pill + sort seg + perpage seg hit the store with URL sync', async () => {
    const store = useGallery()
    const w = mountView()
    await flushPromises()
    const bar = w.find('[data-testid="gv-toolbar"]')
    await bar.find('[data-testid="gv-fetched-pill"]').trigger('click')
    await nextTick()
    expect(store.fetchedOnly).toBe(true)
    expect(window.location.search).toContain('fetched=1')
    await bar.find('[data-sort="newest"]').trigger('click')
    await nextTick()
    expect(store.sort).toBe('newest')
    expect(window.location.search).toContain('sort=newest')
    await bar.find('[data-perpage="60"]').trigger('click')
    await nextTick()
    expect(store.perPage).toBe(60)
    expect(window.location.search).toContain('pics=60')
    // Layout seg still owns exactly one aria-pressed of two (T20 contract, regrouped).
    const pressed = ['gv-mode-flow', 'gv-mode-bento'].map(
      (t) => w.find(`[data-testid="${t}"]`).attributes('aria-pressed'),
    )
    expect(pressed.filter((p) => p === 'true').length).toBe(1)
  })

  it('toolbar wiring: preview seg drives density storage + folder seg toggles store folders', async () => {
    const store = useGallery()
    const w = mountView()
    await flushPromises()
    const bar = w.find('[data-testid="gv-toolbar"]')
    await bar.find('[data-density="L"]').trigger('click')
    await nextTick()
    expect(localStorage.getItem('mediavault_thumb_size')).toBe('300')
    expect(bar.find('[data-density="L"]').attributes('aria-pressed')).toBe('true')
    expect(bar.find('[data-density="M"]').attributes('aria-pressed')).toBe('false')
    await bar.find('[data-folder="comics"]').trigger('click')
    await nextTick()
    expect(store.folders).toContain('comics')
    expect(mockFetch).toHaveBeenCalled()
  })
})

describe('GalleryVueView (T21) — single-row toolbar, search in sidebar, no standalone blocks', () => {
  it('FilterBar.vue + BoardsBar.vue are absent from disk', () => {
    for (const f of [
      'src/mediavault/components/gallery/FilterBar.vue',
      'src/mediavault/components/gallery/BoardsBar.vue',
    ]) {
      expect(existsSync(join(process.cwd(), f)), f).toBe(false)
    }
  })

  it('view source has no FilterBar/BoardsBar imports or standalone mounts', () => {
    for (const s of ['FilterBar', 'BoardsBar', '<FilterBar', '<BoardsBar']) {
      expect(GalleryVueViewSource, s).not.toContain(s)
    }
  })

  it('no standalone filter/boards blocks in DOM (behavior lives in toolbar groups)', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-testid="filter-bar"]').exists()).toBe(false)
    expect(w.find('[data-testid="boards-bar"]').exists()).toBe(false)
  })

  it('toolbar owns no SearchBar; sidebar hosts it at top (side-search slot)', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('.gv-toolbar').findComponent(SearchBar).exists()).toBe(false)
    const side = w.find('[data-testid="gv-tags"]')
    expect(side.exists()).toBe(true)
    expect(side.findComponent(SearchBar).exists()).toBe(true)
  })

  it('sidebar search types into the store (search via sidebar)', async () => {
    const store = useGallery()
    const w = mountView()
    await flushPromises()
    const input = w.find('[data-testid="gv-tags"]').find('[data-testid="gv-search-input"]')
    expect(input.exists()).toBe(true)
    await input.setValue('sunset')
    await input.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect(store.query).toBe('sunset')
  })

  it('folder group owns merged board pills: All + live sites alpha, counts, single-select URL sync', async () => {
    const store = useGallery()
    const w = mountView()
    await flushPromises()
    // Mount fetch resolves without site_counts and resets them — feed live
    // data after the mount so the pills render from real store state.
    store.siteCounts = { rule34: 5, danbooru: 3 }
    store.total = 8
    await nextTick()
    const folder = w.find('[data-testid="gv-group-folder"]')
    expect(folder.exists()).toBe(true)
    const pills = folder.findAll('[data-testid^="board-"]')
    expect(pills.map((p) => p.attributes('data-testid'))).toEqual([
      'board-all',
      'board-danbooru',
      'board-rule34',
    ])
    expect(folder.find('[data-testid="board-all"]').text()).toContain('8')
    expect(folder.find('[data-testid="board-danbooru"]').text()).toContain('3')
    expect(folder.find('[data-testid="board-rule34"]').text()).toContain('5')
    const pressed = (): string[] =>
      pills
        .filter((p) => p.attributes('aria-pressed') === 'true')
        .map((p) => p.attributes('data-testid')!)
    expect(pressed()).toEqual(['board-all'])
    await folder.find('[data-testid="board-danbooru"]').trigger('click')
    await nextTick()
    expect(store.board).toBe('danbooru')
    expect(window.location.search).toContain('board=danbooru')
    expect(mockFetch).toHaveBeenCalled()
    expect(pressed()).toEqual(['board-danbooru'])
  })

  it('CategoryModal trigger sits at row end (last toolbar child)', async () => {
    const w = mountView()
    await flushPromises()
    const bar = w.find('[data-testid="gv-toolbar"]')
    const last = bar.element.lastElementChild
    expect(last?.querySelector('[data-testid="catm-trigger"]') !== null).toBe(true)
  })
})

describe('GalleryVueView (T26) — 1:1 polish: full-bleed, no view h1', () => {
  it('gv-main is full-bleed: full width, max 2000px, no 1060px cap, no ultrawide steps', () => {
    const block = cssBlock(GalleryVueViewSource, '.gv-main')
    // Mockup .layout (gallery-v3.html:85): full width with gutters, one cap.
    expect(block).toMatch(/width\s*:\s*min\(2000px,\s*100% - 40px\)/)
    expect(GalleryVueViewSource).not.toContain('min(1060px')
    expect(GalleryVueViewSource).not.toContain('1500px')
    expect(GalleryVueViewSource).not.toContain('2100px')
  })

  it('no stray view h1: mockup has no view title (rewritten pin, coverage kept)', async () => {
    // Source: no h1 markup, no gv-title rule or override.
    expect(GalleryVueViewSource).not.toContain('gv-title')
    expect(GalleryVueViewSource).not.toMatch(/<h1/)
    // DOM: full mount renders no h1 anywhere in the view.
    const w = mountView()
    await flushPromises()
    expect(w.find('h1').exists()).toBe(false)
    // Container contract kept: footer still mounts in-flow inside gv-main.
    expect(w.find('.gv-main').exists()).toBe(true)
  })
})

describe('GalleryVueView (T15) — drawer removed, click/Enter go to lightbox', () => {
  function pressKey(key: string): void {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  }

  async function mountWithTiles(): Promise<VueWrapper> {
    const store = useGallery()
    // Unique paths: stale wrappers from earlier describes keep their window
    // keydown listeners alive, so Lb.open assertions must pick OUR call out
    // of several (their stores still hold the shared ITEMS paths).
    store.items = [
      { path: 'gallery/t15-a.jpg', name: 't15-a.jpg', tags: 'cat', type: 'image', width: 100, height: 200, mtime: 1700000001 },
      { path: 'gallery/t15-b.mp4', name: 't15-b.mp4', tags: 'dog', type: 'video', width: 300, height: 150, mtime: 1700000002 },
    ]
    store.total = 2
    store.pages = 1
    const w = mountView()
    await flushPromises()
    await nextTick()
    expect(w.findAll('.gv-flow-zone .flow-tile').length).toBe(2)
    return w
  }

  it('view source has no drawer import/state/handlers/template', () => {
    expect(GalleryVueViewSource).not.toContain('DetailDrawer')
    expect(GalleryVueViewSource).not.toContain('drawerItem')
    expect(GalleryVueViewSource).not.toContain('drawerOpen')
    expect(GalleryVueViewSource).not.toContain('openDrawer')
    expect(GalleryVueViewSource).not.toContain('closeDrawer')
  })

  it('no gv-drawer node in DOM, even after x on a focused tile', async () => {
    const w = await mountWithTiles()
    pressKey('j')
    await nextTick()
    pressKey('x')
    await nextTick()
    expect(w.find('[data-testid="gv-drawer"]').exists()).toBe(false)
    w.unmount()
  })

  it('x selects the focused tile and opens nothing else', async () => {
    const store = useGallery()
    const w = await mountWithTiles()
    pressKey('j')
    await nextTick()
    pressKey('x')
    await nextTick()
    expect(store.items[0]).toBeDefined()
    expect(w.findComponent(FlowGrid).props('selectedPaths')).toContain('gallery/t15-a.jpg')
    expect(w.find('[data-testid="gv-drawer"]').exists()).toBe(false)
    w.unmount()
  })

  it('Enter opens the focused tile in the lightbox', async () => {
    const open = vi.fn()
    ;(window as unknown as { Lb?: unknown }).Lb = { open }
    try {
      const w = await mountWithTiles()
      expect(w.find('[data-testid="gv-drawer"]').exists()).toBe(false)
      pressKey('j')
      await nextTick()
      pressKey('Enter')
      await nextTick()
      // Stale wrappers from earlier describes share the window listener and
      // call Lb.open with THEIR stores — pick out our call by its unique path.
      const datas = open.mock.calls.map((c) => c[1] as Array<{ path?: string }>)
      expect(open).toHaveBeenCalled()
      expect(datas.some((d) => d.some((f) => f.path === 'gallery/t15-a.jpg'))).toBe(true)
      expect(w.find('[data-testid="gv-drawer"]').exists()).toBe(false)
      w.unmount()
    } finally {
      delete (window as unknown as { Lb?: unknown }).Lb
    }
  })

  it('Escape with no drawer leaves selection and grid focus alone', async () => {
    const w = await mountWithTiles()
    pressKey('j')
    await nextTick()
    pressKey('x')
    await nextTick()
    pressKey('Escape')
    await nextTick()
    expect(w.findComponent(FlowGrid).props('selectedPaths')).toContain('gallery/t15-a.jpg')
    expect(w.find('[data-testid="gv-drawer"]').exists()).toBe(false)
    w.unmount()
  })
})

describe('GalleryVueView body grid (T12)', () => {
  it('gv-cols is mockup grid: 264px minmax(0,1fr), gap 20, max 2000', () => {
    expect(GalleryVueViewSource).toContain('grid-template-columns: 264px minmax(0, 1fr)')
    expect(GalleryVueViewSource).toContain('gap: 20px')
    expect(GalleryVueViewSource).toContain('max-width: 2000px')
  })

  it('gv-cols base rule is grid, not flex', () => {
    const idx = GalleryVueViewSource.indexOf('.gv-cols {')
    expect(idx).toBeGreaterThan(-1)
    const block = GalleryVueViewSource.slice(idx, GalleryVueViewSource.indexOf('}', idx))
    expect(block).toContain('display: grid')
    expect(block).not.toContain('display: flex')
  })

  it('≤900px single column (sidebar hides in TagSidebar)', () => {
    const idx = GalleryVueViewSource.indexOf('@media (max-width: 900px)')
    expect(idx).toBeGreaterThan(-1)
    const tail = GalleryVueViewSource.slice(idx, idx + 400)
    expect(tail).toContain('grid-template-columns: 1fr')
    expect(tail).not.toContain('flex-direction')
  })
})

describe('GalleryVueView mobile CSS (W6-T26 source contract, kept via T20)', () => {
  it('≤700px: fixed 2-column grid on the mounted FlowGrid (masonry only, bento excluded)', () => {
    expect(GalleryVueViewSource).toContain('@media (max-width: 700px)')
    // T3 narrowed the masonry override with :not(.flow-grid--bento) so the
    // columns:2 rule never leaks onto the bento grid (display:grid stays).
    expect(cssBlock(GalleryVueViewSource, '.gv-grid-wrap :deep(.flow-grid:not(.flow-grid--bento))')).toContain('columns: 2')
  })

  it('§15.2: brand badge hidden ≤600px (gallery scope only)', () => {
    expect(GalleryVueViewSource).toContain('@media (max-width: 600px)')
    expect(cssBlock(GalleryVueViewSource, '.gv :deep(.brand-wordmark)')).toContain('display: none')
  })

  it('§15.2: banners wrap (white-space normal, no ellipsis cut)', () => {
    expect(GalleryVueViewSource).toContain('white-space: normal')
  })

  it('no horizontal scroll guard on the view root', () => {
    expect(cssBlock(GalleryVueViewSource, '.gv')).toContain('overflow-x: clip')
  })
})

/* T23 grill blocker (b): Folder-group board pills render LIVE
 * siteCounts (grill F4 permanent zeros are gone with FilterBar);
 * single-select board behavior untouched (T21). */
describe('GalleryVueView (T23) — folder/board live counts, no permanent zeros', () => {
  it('board pills re-render when siteCounts change (live, not frozen)', async () => {
    const store = useGallery()
    const w = mountView()
    await flushPromises()
    store.siteCounts = { rule34: 5 }
    store.total = 5
    await nextTick()
    const folder = w.find('[data-testid="gv-group-folder"]')
    expect(folder.find('[data-testid="board-rule34"] .cnt').text()).toBe('5')
    store.siteCounts = { rule34: 9, danbooru: 1 }
    store.total = 10
    await nextTick()
    expect(folder.find('[data-testid="board-rule34"] .cnt').text()).toBe('9')
    expect(folder.find('[data-testid="board-danbooru"] .cnt').text()).toBe('1')
    expect(folder.find('[data-testid="board-all"] .cnt').text()).toBe('10')
  })

  it('NEGATIVE: zero-count sites never render; empty counts leave only All', async () => {
    const store = useGallery()
    const w = mountView()
    await flushPromises()
    store.siteCounts = { rule34: 0, danbooru: 3 }
    store.total = 3
    await nextTick()
    const folder = w.find('[data-testid="gv-group-folder"]')
    expect(folder.find('[data-testid="board-rule34"]').exists()).toBe(false)
    expect(folder.find('[data-testid="board-danbooru"]').exists()).toBe(true)
    store.siteCounts = {}
    await nextTick()
    expect(
      folder.findAll('[data-testid^="board-"]').map((p) => p.attributes('data-testid')),
    ).toEqual(['board-all'])
  })
})
