import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import V2Toolbar from '../mediavault/views/gallery-v2/V2Toolbar.vue'
import i18n from '../i18n'
import { useGallery } from '../mediavault/stores/useGallery'
import V2ToolbarSource from '../mediavault/views/gallery-v2/V2Toolbar.vue?raw'

/* V2Toolbar mounts with the real i18n instance (labels come from the
 * mv.galleryV2 block landed in T2) and a fresh gallery store per case. */

config.global.plugins = [i18n]

const mockFetch = vi.hoisted(() => vi.fn())

/** Extract a CSS rule block body by selector (GalleryVueView.test.ts idiom). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

function mountBar(): VueWrapper {
  return mount(V2Toolbar, { attachTo: document.body })
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockFetch.mockReset()
  mockFetch.mockImplementation(async (url: string) => {
    if (String(url).includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GalleryV2Toolbar — six mockup groups', () => {
  it('renders the toolbar root plus all six groups with gv2 testids', async () => {
    const w = mountBar()
    await flushPromises()
    expect(w.find('[data-testid="gv2-toolbar"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-group-layout"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-mode-masonry"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-mode-bento"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-fetched-pill"]').exists()).toBe(true)
    expect(w.findAll('[data-testid="gv2-perpage"]').length).toBe(4)
    expect(w.findAll('[data-testid="gv2-density"]').length).toBe(3)
    expect(w.findAll('[data-testid="gv2-sort"]').length).toBe(3)
    expect(w.findAll('[data-testid="gv2-folder"]').length).toBe(4)
  })

  it('layout seg owns exactly one aria-pressed of two; click flips store + URL + fetch', async () => {
    const store = useGallery()
    const w = mountBar()
    await flushPromises()
    const pressed = ['gv2-mode-masonry', 'gv2-mode-bento'].map(
      (t) => w.find(`[data-testid="${t}"]`).attributes('aria-pressed'),
    )
    expect(pressed.filter((p) => p === 'true').length).toBe(1)
    expect(w.find('[data-testid="gv2-mode-masonry"]').attributes('aria-pressed')).toBe('true')
    const callsBefore = mockFetch.mock.calls.length
    await w.find('[data-testid="gv2-mode-bento"]').trigger('click')
    await nextTick()
    await flushPromises()
    expect(store.layout).toBe('bento')
    expect(window.location.search).toContain('layout=bento')
    expect(w.find('[data-testid="gv2-mode-bento"]').attributes('aria-pressed')).toBe('true')
    expect(w.find('[data-testid="gv2-mode-masonry"]').attributes('aria-pressed')).toBe('false')
    expect(mockFetch.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('tags pill toggles fetchedOnly with fetched=1 URL sync + fetch', async () => {
    const store = useGallery()
    const w = mountBar()
    await flushPromises()
    const pill = w.find('[data-testid="gv2-fetched-pill"]')
    expect(pill.attributes('aria-checked')).toBe('false')
    await pill.trigger('click')
    await nextTick()
    await flushPromises()
    expect(store.fetchedOnly).toBe(true)
    expect(window.location.search).toContain('fetched=1')
    expect(mockFetch).toHaveBeenCalled()
    await w.find('[data-testid="gv2-fetched-pill"]').trigger('click')
    await nextTick()
    expect(store.fetchedOnly).toBe(false)
    expect(window.location.search).not.toContain('fetched=1')
  })

  it('perPage seg drives pics= URL sync + fetch (D2: All = 200)', async () => {
    const store = useGallery()
    const w = mountBar()
    await flushPromises()
    const bar = w.find('[data-testid="gv2-toolbar"]')
    await bar.find('[data-perpage="60"]').trigger('click')
    await nextTick()
    await flushPromises()
    expect(store.perPage).toBe(60)
    expect(window.location.search).toContain('pics=60')
    expect(mockFetch).toHaveBeenCalled()
    await bar.find('[data-perpage="all"]').trigger('click')
    await nextTick()
    expect(store.perPage).toBe(200)
    expect(window.location.search).toContain('pics=200')
  })

  it('sort seg carries D4 verbatim values with sort= URL sync + fetch', async () => {
    const store = useGallery()
    const w = mountBar()
    await flushPromises()
    const bar = w.find('[data-testid="gv2-toolbar"]')
    const values = bar
      .findAll('[data-testid="gv2-sort"]')
      .map((b) => b.attributes('data-sort'))
    expect(values).toEqual(['name', 'newest', 'oldest'])
    await bar.find('[data-sort="newest"]').trigger('click')
    await nextTick()
    await flushPromises()
    expect(store.sort).toBe('newest')
    expect(window.location.search).toContain('sort=newest')
    expect(mockFetch).toHaveBeenCalled()
  })

  it('folder seg is folder-only with store folders + fetch', async () => {
    const store = useGallery()
    const w = mountBar()
    await flushPromises()
    const bar = w.find('[data-testid="gv2-toolbar"]')
    const ids = bar
      .findAll('[data-testid="gv2-folder"]')
      .map((b) => b.attributes('data-folder'))
    expect(ids).toEqual(['all', 'gallery', 'comics', 'downloads'])
    await bar.find('[data-folder="comics"]').trigger('click')
    await nextTick()
    await flushPromises()
    expect(store.folders).toContain('comics')
    expect(mockFetch).toHaveBeenCalled()
  })

  it('preview seg emits update:density only + pressed state follows the prop', async () => {
    const w = mount(V2Toolbar, { props: { density: 'M' }, attachTo: document.body })
    await flushPromises()
    const bar = w.find('[data-testid="gv2-toolbar"]')
    expect(bar.find('[data-density="M"]').attributes('aria-pressed')).toBe('true')
    await bar.find('[data-density="L"]').trigger('click')
    await nextTick()
    expect(w.emitted('update:density')?.[0]).toEqual(['L'])
    await w.setProps({ density: 'L' })
    await nextTick()
    expect(bar.find('[data-density="L"]').attributes('aria-pressed')).toBe('true')
    expect(bar.find('[data-density="M"]').attributes('aria-pressed')).toBe('false')
    w.unmount()
  })

  it('toolbar owns a board seg row (W2-2 OVERRIDES D5) and still no search input', async () => {
    /* D5 said "no pills of any other kind" — W2-2 overrides it per Q1=B:
     * the toolbar now carries the v1 board row (All+total + live sites).
     * Sidebar keeps owning the single search input (B-01 untouched). */
    const w = mountBar()
    await flushPromises()
    const bar = w.find('[data-testid="gv2-toolbar"]')
    expect(bar.find('[data-testid="gv2-group-board"]').exists()).toBe(true)
    expect(bar.find('[data-board="all"]').exists()).toBe(true)
    expect(bar.find('input').exists()).toBe(false)
    expect(V2ToolbarSource).not.toContain('BoardsBar')
    expect(V2ToolbarSource).not.toContain('FilterBar')
    expect(V2ToolbarSource).not.toContain('<input')
    expect(V2ToolbarSource).not.toContain('SearchBar')
  })

  it('groups wrap onto new rows (never scroll)', () => {
    const block = cssBlock(V2ToolbarSource, '.gv2-toolbar-groups')
    expect(block).toContain('display: flex')
    expect(block).toMatch(/flex-wrap\s*:\s*wrap/)
    expect(block).not.toMatch(/overflow-x\s*:\s*auto/)
    expect(block).not.toMatch(/flex-wrap\s*:\s*nowrap/)
  })

  /* W2-2 board row (v1 GalleryVueView boardPills verbatim logic): All+total
   * first, live sites alphabetical, zero-count hidden. Discriminator is the
   * data-board attr (testid gv2-board repeats per pill, same wart as the
   * gv2-sort/gv2-folder segs). */
  it('board row renders All+total first, live sites alphabetical, zero-count hidden', async () => {
    const store = useGallery()
    store.total = 10
    store.siteCounts = { rule34: 5, danbooru: 3, empty: 0 }
    const w = mountBar()
    await flushPromises()
    const pills = w.findAll('[data-testid="gv2-board"]')
    expect(pills.map((p) => p.attributes('data-board'))).toEqual([
      'all',
      'danbooru',
      'rule34',
    ])
    expect(w.find('[data-board="all"]').text()).toContain('10')
    expect(w.find('[data-board="danbooru"]').text()).toContain('3')
    expect(w.find('[data-board="rule34"]').text()).toContain('5')
    w.unmount()
  })

  it('board row shows only the All pill when site_counts is empty (defensive {})', async () => {
    const store = useGallery()
    store.total = 7
    store.siteCounts = {}
    const w = mountBar()
    await flushPromises()
    const pills = w.findAll('[data-testid="gv2-board"]')
    expect(pills.map((p) => p.attributes('data-board'))).toEqual(['all'])
    expect(w.find('[data-board="all"]').text()).toContain('7')
    w.unmount()
  })

  it('board click sets board + refetch with site=, All click drops board= from URL', async () => {
    const store = useGallery()
    store.total = 8
    store.siteCounts = { danbooru: 3 }
    const w = mountBar()
    await flushPromises()
    expect(w.find('[data-board="all"]').attributes('aria-pressed')).toBe('true')
    await w.find('[data-board="danbooru"]').trigger('click')
    await nextTick()
    await flushPromises()
    expect(store.board).toBe('danbooru')
    expect(window.location.search).toContain('board=danbooru')
    expect(mockFetch).toHaveBeenCalled()
    const siteCall = mockFetch.mock.calls.find((c) => String(c[0]).includes('site=danbooru'))
    expect(siteCall).toBeTruthy()
    /* fetchPage resolves the stubbed empty gallery (no site_counts), so the
     * danbooru pill unmounts — reseed counts (W2-1 trap idiom) to pin pressed. */
    store.siteCounts = { danbooru: 3 }
    await nextTick()
    expect(w.find('[data-board="danbooru"]').attributes('aria-pressed')).toBe('true')
    expect(w.find('[data-board="all"]').attributes('aria-pressed')).toBe('false')
    await w.find('[data-board="all"]').trigger('click')
    await nextTick()
    await flushPromises()
    expect(store.board).toBe('all')
    expect(window.location.search).not.toContain('board=')
    w.unmount()
  })

  it('board seg wraps like the other segs (no h-scroll)', () => {
    const group = cssBlock(V2ToolbarSource, '.gv2-seg')
    expect(group).toMatch(/flex-wrap\s*:\s*wrap/)
    expect(group).not.toMatch(/overflow-x\s*:\s*auto/)
  })

  /* D-FOLDER-ICON: the folder GROUP label carries a real phosphor folder
   * icon beside the FOLDER text. Group label only — no per-pill icons
   * (Preview seg stays icon-free per the D-ICONS-CUT spirit). */
  it('folder group label renders a PhFolder phosphor icon, pills and preview stay icon-free', async () => {
    const w = mountBar()
    await flushPromises()
    const bar = w.find('[data-testid="gv2-toolbar"]')
    const folderLabel = bar.find('[data-testid="gv2-group-folder"] .gv2-tlabel')
    expect(folderLabel.find('svg').exists()).toBe(true)
    expect(V2ToolbarSource).toContain('PhFolder')
    expect(V2ToolbarSource).toContain("from '@phosphor-icons/vue'")
    /* No per-pill icons: the four folder buttons render text only. */
    for (const pill of bar.findAll('[data-testid="gv2-folder"]')) {
      expect(pill.find('svg').exists()).toBe(false)
    }
    /* Preview seg stays icon-free. */
    expect(bar.find('[data-testid="gv2-group-preview"] svg').exists()).toBe(false)
    w.unmount()
  })

  /* W5-5 (D-ICONS): Preview seg template block carries no icon node at the
   * source level either — guards against a future icon added inside the
   * gv2-group-preview div (label + seg buttons render text only). */
  it('W5-5 preview seg source block has no icon node', () => {
    const start = V2ToolbarSource.indexOf('gv2-group-preview')
    const end = V2ToolbarSource.indexOf('gv2-group-sort')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const block = V2ToolbarSource.slice(start, end)
    expect(block).not.toContain('<svg')
    expect(block).not.toContain('Ph')
    expect(block).not.toContain('<component')
  })
})

/* Скачиваний в галерее нет (пользовательское решение: «Скачиваний нет нигде в
 * галерее, только в лайтбоксе»). Группа W5-7 вырезана из тулбара вместе с
 * useV2Downloads; лайтбокс и ContentSearch скачивание сохраняют. */
describe('GalleryV2Toolbar — no downloads anywhere', () => {
  it('renders no download group, button or hint', async () => {
    const w = mountBar()
    await flushPromises()
    for (const id of [
      'gv2-group-download',
      'gv2-dl-device',
      'gv2-dl-server',
      'gv2-dl-hint',
    ]) {
      expect(w.find(`[data-testid="${id}"]`).exists(), id).toBe(false)
    }
    expect(V2ToolbarSource).not.toContain('download-device')
    expect(V2ToolbarSource).not.toContain('download-server')
    w.unmount()
  })
})

/* Режим тегов: выбор внутри тулбара вместо переключателя в настройках. Тулбар
 * показывает и эмитит (идиома update:density), запись — в composable
 * useGalleryTags, поэтому здесь нет ни fetch, ни store. */
describe('GalleryV2Toolbar — tag display mode seg', () => {
  async function mountTags(props: Record<string, boolean> = {}): Promise<VueWrapper> {
    const w = mount(V2Toolbar, { props: { density: 'M', ...props }, attachTo: document.body })
    await flushPromises()
    return w
  }

  it('defaults to «On hover» when the prop is absent', async () => {
    const w = await mountTags()
    const bar = w.find('[data-testid="gv2-toolbar"]')
    expect(bar.find('[data-testid="gv2-group-tagmode"]').exists()).toBe(true)
    expect(bar.findAll('[data-testid="gv2-tagmode"]').map((b) => b.attributes('data-tagmode')))
      .toEqual(['tile', 'hover'])
    expect(bar.find('[data-tagmode="hover"]').attributes('aria-pressed')).toBe('true')
    expect(bar.find('[data-tagmode="tile"]').attributes('aria-pressed')).toBe('false')
    w.unmount()
  })

  it('labels are i18n, unambiguous in both locales, never hardcoded', async () => {
    const w = await mountTags()
    const seg = w.find('[data-testid="gv2-group-tagmode"]')
    expect(seg.find('.gv2-tlabel').text()).toBe(i18n.global.t('mv.galleryV2.tagModeLabel'))
    expect(seg.find('[data-tagmode="tile"]').text())
      .toBe(i18n.global.t('mv.galleryV2.tagModeTile'))
    expect(seg.find('[data-tagmode="hover"]').text())
      .toBe(i18n.global.t('mv.galleryV2.tagModeHover'))
    /* Подписи обязаны читаться без словаря: полные слова, не «Фото»/«Ховер». */
    expect(i18n.global.t('mv.galleryV2.tagModeTile')).toBe('On tile')
    expect(i18n.global.t('mv.galleryV2.tagModeHover')).toBe('On hover')
    expect(i18n.global.t('mv.galleryV2.tagModeLabel')).toBe('Tags')
    i18n.global.locale.value = 'ru'
    await nextTick()
    expect(seg.find('[data-tagmode="tile"]').text()).toBe('На плитке')
    expect(seg.find('[data-tagmode="hover"]').text()).toBe('По наведении')
    i18n.global.locale.value = 'en'
    w.unmount()
  })

  it('both options emit update:tags-visible; pressed state follows the prop', async () => {
    const w = await mountTags({ tagsVisible: true })
    const bar = w.find('[data-testid="gv2-toolbar"]')
    expect(bar.find('[data-tagmode="tile"]').attributes('aria-pressed')).toBe('true')
    expect(bar.find('[data-tagmode="hover"]').attributes('aria-pressed')).toBe('false')

    await bar.find('[data-tagmode="hover"]').trigger('click')
    await nextTick()
    expect(w.emitted('update:tags-visible')).toEqual([[false]])
    await w.setProps({ tagsVisible: false })
    await nextTick()
    expect(bar.find('[data-tagmode="hover"]').attributes('aria-pressed')).toBe('true')
    expect(bar.find('[data-tagmode="tile"]').attributes('aria-pressed')).toBe('false')

    await bar.find('[data-tagmode="tile"]').trigger('click')
    await nextTick()
    expect(w.emitted('update:tags-visible')).toEqual([[false], [true]])
    /* Повтор по активной кнопке молчит — но только когда родитель уже отдал
     * новое значение пропом: тулбар emit-only и сверяется с props, как
     * density и папки (иначе он не знает, что запись доехала). */
    await w.setProps({ tagsVisible: true })
    await nextTick()
    await bar.find('[data-tagmode="tile"]').trigger('click')
    await nextTick()
    expect(w.emitted('update:tags-visible')).toHaveLength(2)
    w.unmount()
  })

  it('the seg reuses the shared .gv2-seg strip (same visual language as S/M/L)', () => {
    const start = V2ToolbarSource.indexOf('gv2-group-tagmode')
    const end = V2ToolbarSource.indexOf('gv2-group-folder')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const block = V2ToolbarSource.slice(start, end)
    expect(block).toContain('class="gv2-seg"')
    expect(block).toContain('role="group"')
    expect(block).toContain('gv2-tlabel')
    /* Позже по файлу, чем SORT, — рядом с существующими группами выбора. */
    expect(V2ToolbarSource.indexOf('gv2-group-sort')).toBeLessThan(start)
  })
})
