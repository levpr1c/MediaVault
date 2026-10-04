import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import GalleryV2ViewSource from '../mediavault/views/gallery-v2/GalleryV2View.vue?raw'
import i18n from '../i18n'
import { useGallery, GALLERY_QUERY_DEBOUNCE_MS, type GalleryItem } from '../mediavault/stores/useGallery'
import { DENSITY_STORAGE_KEY, DENSITY_TARGET_H, targetHeightFor } from '../mediavault/components/gallery/density'
import { normalizeDensity as densityTargetHeightFor } from '../mediavault/components/gallery/density'
import { resetGalleryTags } from '../mediavault/composables/useGalleryTags'

/* Правила оболочки вынесены в gv2Shell.css и подключены нативным
 * <style scoped src>, поэтому cssBlock()-проверки смотрят туда, а отрицательные
 * литералы — в оба файла. Vitest обнуляет css-импорт, читаем через fs. */
const ShellCss = readFileSync(
  join(process.cwd(), 'src/mediavault/views/gallery-v2/gv2Shell.css'),
  'utf8',
)
const BOTH_SOURCES: readonly string[] = [GalleryV2ViewSource, ShellCss]

/* GalleryV2View calls useI18n() — provide the real instance
 * (default locale en, so English assertions hold unchanged). */
config.global.plugins = [i18n]

const mockFetch = vi.hoisted(() => vi.fn())

const ITEM_A: GalleryItem = {
  path: 'gallery/a.jpg',
  name: 'a.jpg',
  tags: 'cat, photo',
  type: 'image',
  width: 100,
  height: 200,
  mtime: 1700000001,
}

/** Extract a CSS rule block body by selector (GalleryVueView.test.ts idiom). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/* Ширина контейнера: happy-dom не считает раскладку, а стена меряет себя
 * ResizeObserver'ом через clientWidth — подменяем его (идиома
 * GalleryV2Justified.test.ts). */
const realClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')

function stubLayoutWidth(width: number): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    get: () => width,
    configurable: true,
  })
}

function restoreLayoutWidth(): void {
  if (realClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', realClientWidth)
}

/** Ждём микроtask-очередь плюс debounce репака стены (200 мс). */
async function settle(): Promise<void> {
  await nextTick()
  await new Promise((r) => setTimeout(r, 260))
  await nextTick()
}

function stubFetch(): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

function mountView(): VueWrapper {
  return mount(GalleryV2View, { attachTo: document.body })
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  /* Кэш режима тегов модульный и живёт один GET на SPA — без сброса первый
   * кейс задал бы значение для всех остальных. */
  resetGalleryTags()
  mockFetch.mockReset()
  stubFetch()
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GalleryV2View scaffold (T3) — mount + slots', () => {
  it('mounts <main data-testid="gv2-root"> with toolbar/sidebar/grid slots', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-testid="gv2-root"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-root"]').element.tagName).toBe('MAIN')
    expect(w.find('[data-testid="gv2-toolbar-slot"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-sidebar-slot"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-grid-slot"]').exists()).toBe(true)
    w.unmount()
  })

  it('fetches a page on mount (server pagination, no fetch-all)', async () => {
    const w = mountView()
    await flushPromises()
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/gallery'),
      expect.anything(),
    )
    w.unmount()
  })

  it('honors ?layout= / ?q= bookmarks via readFromURL', async () => {
    window.history.replaceState({}, '', '/?layout=bento&q=hello')
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    expect(store.layout).toBe('bento')
    expect(store.query).toBe('hello')
    w.unmount()
  })

  it('renders no h1 and no app-header (shell owns them)', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('h1').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-root"]').html()).not.toContain('app-header')
    w.unmount()
  })
})

describe('GalleryV2View scaffold (T3) — layout CSS', () => {
  it('gv2-layout is mockup grid: 264px minmax(0,1fr), gap 20, max 2000', () => {
    expect(cssBlock(ShellCss, '.gv2-layout')).toContain(
      'grid-template-columns: 264px minmax(0, 1fr)',
    )
    expect(cssBlock(ShellCss, '.gv2-layout')).toContain('display: grid')
    expect(cssBlock(ShellCss, '.gv2-layout')).toContain('gap: 20px')
    expect(cssBlock(ShellCss, '.gv2-layout')).toContain('max-width: 2000px')
  })

  it('≤900px single column, sidebar hides — the ONLY breakpoint', () => {
    const idx = ShellCss.indexOf('@media (max-width: 900px)')
    expect(idx).toBeGreaterThan(-1)
    const tail = ShellCss.slice(idx, idx + 400)
    expect(tail).toContain('grid-template-columns: 1fr')
    expect(tail).toContain('display: none')
    /* T9 added a prefers-reduced-motion gate (not a breakpoint), so count
     * width breakpoints only — 900px stays the single layout breakpoint. */
    expect(ShellCss.split('@media (max-width').length - 1).toBe(1)
  })

  it('statusbar + sidebar shell selectors exist (footnote deleted W4-5)', () => {
    expect(ShellCss).toContain('.gv2-statusbar')
    expect(ShellCss).not.toContain('.gv2-footnote')
    expect(ShellCss).toContain('.gv2-sidebar')
    // W1-1 (B-01): shell owns no search box — the single canonical
    // gv2-side-search lives in V2Sidebar (only the reduce-gate naming
    // remains here per the Motion contract, no input node or CSS rule).
    expect(GalleryV2ViewSource).not.toContain('.gv2-side-search {')
    expect(GalleryV2ViewSource).not.toContain('.gv2-search-wrap')
    expect(ShellCss).toContain('.gv2-empty')
  })
})

describe('GalleryV2View scaffold (T3) — statusbar/footnote/empty', () => {
  it('statusbar mirrors the D12 formula with live counts', async () => {
    const w = mountView()
    await flushPromises()
    const bar = w.find('[data-testid="gv2-statusbar"]')
    expect(bar.exists()).toBe(true)
    expect(bar.attributes('role')).toBe('status')
    expect(bar.text()).toContain('Shown 0–0 of 0')
    w.unmount()
  })

  it('W4-5 footnote-cut: no footnote block renders', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-testid="gv2-footnote"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-meta-note"]').exists()).toBe(false)
    w.unmount()
  })

  it('W4-5 footnote-cut: demo strings and keys are gone from the view source', () => {
    for (const id of [
      'gv2-footnote',
      'gv2-meta-note',
      'gv2-footnote-rules',
      'gv2-footnote-meta',
      'folderRules',
      'metaNote',
      'Folder rules',
      'Card tag button',
    ]) {
      expect(GalleryV2ViewSource).not.toContain(id)
    }
  })

  it('empty state with CTA to /content-mgmt/tagfetch when 0 files', async () => {
    const w = mountView()
    await flushPromises()
    const empty = w.find('[data-testid="gv2-empty"]')
    expect(empty.exists()).toBe(true)
    expect(empty.attributes('role')).toBe('status')
    const cta = w.find('[data-testid="gv2-empty-cta"]')
    expect(cta.exists()).toBe(true)
    expect(cta.attributes('href')).toBe('/content-mgmt/tagfetch')
    w.unmount()
  })

  it('empty state hides once items arrive (grid slot owns the list)', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-testid="gv2-empty"]').exists()).toBe(true)
    const store = useGallery()
    store.items = [{ ...ITEM_A }]
    store.total = 1
    await nextTick()
    expect(w.find('[data-testid="gv2-empty"]').exists()).toBe(false)
    w.unmount()
  })
})

describe('GalleryV2View scaffold (T3) — focus-preserving side search', () => {
  it('canonical side-search input keeps element identity + focus across keystrokes', async () => {
    const w = mountView()
    await flushPromises()
    // W1-1 (B-01): exactly one input — V2Sidebar's canonical default.
    expect(w.findAll('[data-testid="gv2-side-search"]')).toHaveLength(1)
    const input = w.find('[data-testid="gv2-side-search"]')
    expect(input.exists()).toBe(true)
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
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/gallery'),
      expect.anything(),
    )
    w.unmount()
  })
})

describe('GalleryV2View (W1-1) — B-01 one search + B-02 one footnote', () => {
  it('renders exactly ONE gv2-side-search (V2Sidebar canonical, shell owns none)', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.findAll('[data-testid="gv2-side-search"]')).toHaveLength(1)
    w.unmount()
  })

  it('W4-5 footnote-cut: zero meta-note nodes anywhere', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.findAll('[data-testid="gv2-meta-note"]')).toHaveLength(0)
    expect(w.find('[data-testid="gv2-footnote"]').exists()).toBe(false)
    w.unmount()
  })

  it('shell owns no search node or state (node deleted, not hidden)', () => {
    expect(GalleryV2ViewSource).not.toContain('sideQuery')
    expect(GalleryV2ViewSource).not.toContain('gv2-search-wrap')
    expect(GalleryV2ViewSource).not.toContain('data-testid="gv2-side-search"')
  })
})

describe('GalleryV2View (W1-2) — density single source reactivity', () => {
  it('S→L flips the wall density + statusbar letter with no reload', async () => {
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    store.items = [{ ...ITEM_A }]
    store.total = 1
    await nextTick()
    await flushPromises()
    /* Плотность у стены — это ВЫСОТА РЯДА, поэтому носитель значения на стене
     * один: data-density (maps to targetHeightFor, rows/constants.ts). */
    const wall = (): string | undefined =>
      w.find('[data-wall="justified"]').attributes('data-density')
    const bar = (): string => w.find('[data-testid="gv2-statusbar"]').text()
    expect(wall()).toBe('M')
    expect(bar()).toContain('M')
    await w.find('[data-testid="gv2-toolbar"]').find('[data-density="S"]').trigger('click')
    await nextTick()
    expect(wall()).toBe('S')
    expect(bar()).toContain('S')
    await w.find('[data-testid="gv2-toolbar"]').find('[data-density="L"]').trigger('click')
    await nextTick()
    expect(wall()).toBe('L')
    expect(bar()).toContain('L')
    expect(localStorage.getItem(DENSITY_STORAGE_KEY)).toBe('300')
    w.unmount()
  })

  it('density map is NOT duplicated in the view: it comes from rows/constants', async () => {
    /* Карта «шаг плотности -> высота ряда» обязана иметь ровно одного владельца:
     * если вид начинает объявлять свою, значения разъедутся молча. */
    expect(DENSITY_TARGET_H).toEqual({ S: 160, M: 220, L: 300 })
    expect(targetHeightFor('S')).toBe(160)
    expect(targetHeightFor('M')).toBe(220)
    expect(targetHeightFor('L')).toBe(300)
    /* Ровно один ключ читает эту карту выбора шага — реэкспорт density.ts. */
    expect(densityTargetHeightFor(160)).toBe('S')
    expect(densityTargetHeightFor(300)).toBe('L')
    const w = mountView()
    await flushPromises()
    /* Оболочка НЕ ЗНАЕТ про карту высот: ни одного упоминания DENSITY_TARGET_H /
     * targetHeightFor и ни одной собственной строки высоты ряда. */
    for (const src of BOTH_SOURCES) {
      expect(src).not.toContain('DENSITY_TARGET_H')
      expect(src).not.toContain('targetHeightFor')
      expect(src).not.toContain('--gv2-row-h')
      expect(src).not.toMatch(/grid-auto-rows/)
    }
    w.unmount()
  })
})

describe('GalleryV2View — show_gallery_tags (default = tags on HOVER, chosen in the toolbar)', () => {
  /** Бэкенд отдаёт ключ из settings.json (config.py:184, дефолт False). Пользователь
   *  выбрал «теги по наведению», и переключателя в настройках больше нет: режим
   *  выбирается seg-группой TAGS в тулбаре, поэтому отсутствие/мусор ключа обязано
   *  давать hover, а не «всегда видно». */
  function stubSettings(payload: unknown): void {
    mockFetch.mockImplementation(async (url: string) => {
      const u = String(url)
      if (u.includes('/api/settings')) return { ok: true, json: async () => payload }
      if (u.includes('/api/gallery')) {
        return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })
  }

  async function tagsModeAfterSettings(payload: unknown): Promise<string | undefined> {
    stubSettings(payload)
    stubLayoutWidth(1200)
    try {
      const w = mountView()
      await flushPromises()
      const store = useGallery()
      store.items = [{ ...ITEM_A, tags: 'cat, photo' }]
      store.total = 1
      await settle()
      const attr = w.findAll('[data-testid="gv3-tile"]')[0]?.attributes('data-tags')
      w.unmount()
      return attr
    } finally {
      restoreLayoutWidth()
    }
  }

  it('defaults to HOVER when the key is absent / non-boolean garbage', async () => {
    expect(await tagsModeAfterSettings({})).toBe('hover')
    expect(await tagsModeAfterSettings({ show_gallery_tags: null })).toBe('hover')
    expect(await tagsModeAfterSettings({ show_gallery_tags: false })).toBe('hover')
  })

  it('show_gallery_tags:true switches the tile to always-visible chips', async () => {
    expect(await tagsModeAfterSettings({ show_gallery_tags: true })).toBe('always')
  })

  it('a failed /api/settings falls back to HOVER, never to always-visible', async () => {
    mockFetch.mockImplementation(async (url: string) => {
      const u = String(url)
      if (u.includes('/api/settings')) throw new Error('offline')
      if (u.includes('/api/gallery')) {
        return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })
    stubLayoutWidth(1200)
    try {
      const w = mountView()
      await flushPromises()
      const store = useGallery()
      store.items = [{ ...ITEM_A, tags: 'cat, photo' }]
      store.total = 1
      await settle()
      expect(w.findAll('[data-testid="gv3-tile"]')[0]?.attributes('data-tags')).toBe('hover')
      w.unmount()
    } finally {
      restoreLayoutWidth()
    }
  })

  it('the toolbar seg flips the chips on the live page and persists the choice', async () => {
    /* Сквозной контракт пользователя: выбор в тулбаре переключает чипы на плитках
     * и переживает перезагрузку (значение уходит в settings.json). */
    stubSettings({})
    stubLayoutWidth(1200)
    try {
      const w = mountView()
      await flushPromises()
      const store = useGallery()
      store.items = [{ ...ITEM_A, tags: 'cat, photo' }]
      store.total = 1
      await settle()
      const chipMode = (): string | undefined =>
        w.findAll('[data-testid="gv3-tile"]')[0]?.attributes('data-tags')
      const segBtn = (id: string) => w.find(`[data-testid="gv2-toolbar"] [data-tagmode="${id}"]`)
      expect(chipMode()).toBe('hover')
      expect(segBtn('hover').attributes('aria-pressed')).toBe('true')

      await segBtn('tile').trigger('click')
      await flushPromises()
      await settle()
      expect(chipMode()).toBe('always')
      expect(segBtn('tile').attributes('aria-pressed')).toBe('true')

      const post = mockFetch.mock.calls.find(
        (c) => c[0] === '/api/settings' && (c[1] as { method?: string } | undefined)?.method === 'POST',
      )
      expect(post, 'режим тегов обязан уйти в settings.json').toBeDefined()
      expect(JSON.parse((post![1] as { body: string }).body))
        .toEqual({ show_gallery_tags: true })

      await segBtn('hover').trigger('click')
      await flushPromises()
      await settle()
      expect(chipMode()).toBe('hover')
      w.unmount()
    } finally {
      restoreLayoutWidth()
    }
  })

  it('META tags are filtered out of the chips (photo is not a content tag)', async () => {
    stubLayoutWidth(1200)
    try {
      const w = mountView()
      await flushPromises()
      const store = useGallery()
      store.items = [{ ...ITEM_A, tags: 'cat, photo' }]
      store.total = 1
      await settle()
      /* photo НЕ рисуется чипом: в живом корпусе 2728 из 2832 строк несут только
       * его, то есть чип photo — это «контентных тегов нет», а не тег. */
      const tile = w.findAll('[data-testid="gv3-tile"]')[0]!
      expect(tile.text()).toContain('cat')
      expect(tile.text()).not.toContain('photo')
      expect(tile.find('[data-testid="gv3-notags"]').exists()).toBe(false)
      w.unmount()
    } finally {
      restoreLayoutWidth()
    }
  })
})

describe('GalleryV2View — main grid is the JUSTIFIED WALL, row-major (D-ROWMAJOR)', () => {
  it('renders the wall and never the columnar masonry grid', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-wall="justified"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-grid-masonry"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv3-stage"]').exists()).toBe(true)
    /* Стена объявляет себя гридом, ряды — role=row, ячейки — role=gridcell. */
    const wall = w.find('[data-wall="justified"]')
    expect(wall.attributes('role')).toBe('grid')
    w.unmount()
  })

  it('DOM order equals items order (row-major), and no column tracks exist', async () => {
    const items: GalleryItem[] = Array.from({ length: 24 }, (_, i) => ({
      ...ITEM_A,
      path: `gallery/row-${i}.jpg`,
      name: `row-${i}.jpg`,
      width: 100 + i,
      height: 200,
    }))
    stubLayoutWidth(1200)
    try {
      const w = mountView()
      await flushPromises()
      const store = useGallery()
      store.items = items
      store.total = items.length
      await nextTick()
      await settle()

      const dom = Array.from(document.body.querySelectorAll('.gv3-cell')).map((el) =>
        el.getAttribute('data-path'),
      )
      expect(dom.length).toBeGreaterThan(4)
      /* РОВЕНСТВО, не «похоже на»: DOM-порядок == порядок items, иначе Tab и
       * j/k идут не по тому, что видно. */
      expect(dom).toEqual(items.map((it) => it.path))
      /* Никаких колоночных треков: предыдущие четыре поколения раскладывали
       * элементы по колонкам (`i % cols`) и этим ломали порядок. */
      expect(document.body.querySelectorAll('.gv2-masonry-col')).toHaveLength(0)
      expect(document.body.querySelectorAll('.gv3-row').length).toBeGreaterThan(1)
      w.unmount()
    } finally {
      restoreLayoutWidth()
    }
  })

  it('the wall owns exactly ONE tabindex=0 across all rows', async () => {
    stubLayoutWidth(1200)
    try {
      const w = mountView()
      await flushPromises()
      const store = useGallery()
      store.items = Array.from({ length: 24 }, (_, i) => ({
        ...ITEM_A,
        path: `gallery/tab-${i}.jpg`,
        name: `tab-${i}.jpg`,
      }))
      store.total = 24
      await nextTick()
      await settle()
      const hits = document.body.querySelectorAll('.gv3-hit')
      expect(hits.length).toBeGreaterThan(4)
      expect(Array.from(hits).filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1)
      /* Ячейки сетки остаются безымянными контейнерами: фокус несёт .gv3-hit. */
      expect(Array.from(document.body.querySelectorAll('.gv3-cell')).every(
        (el) => !el.hasAttribute('tabindex'),
      )).toBe(true)
      w.unmount()
    } finally {
      restoreLayoutWidth()
    }
  })
})

describe('GalleryV2View (W2-4) — loading skeletons + error Retry + empty gating', () => {
  it('loading + empty shows grid skeletons, hides the empty banner', async () => {
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    store.items = []
    store.total = 0
    store.loading = true
    await nextTick()
    expect(w.findAll('[data-testid="gv2-skeleton"]').length).toBeGreaterThan(0)
    expect(w.find('[data-testid="gv2-empty"]').exists()).toBe(false)
    w.unmount()
  })

  it('error shows the grid banner and hides the empty banner', async () => {
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    store.items = []
    store.total = 0
    store.loading = false
    store.error = 'HTTP 500'
    await nextTick()
    const banner = w.find('[data-testid="gv2-error"]')
    expect(banner.exists()).toBe(true)
    expect(banner.attributes('role')).toBe('alert')
    expect(banner.text()).toContain('HTTP 500')
    expect(w.find('[data-testid="gv2-empty"]').exists()).toBe(false)
    w.unmount()
  })

  it('Retry re-requests the SAME page (no bump)', async () => {
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    store.items = []
    store.total = 0
    store.loading = false
    store.error = 'HTTP 500'
    await nextTick()
    const callsBefore = mockFetch.mock.calls.filter((c: unknown[]) =>
      String(c[0]).includes('/api/gallery'),
    ).length
    const pageBefore = store.page
    await w.find('[data-testid="gv2-retry"]').trigger('click')
    await flushPromises()
    expect(store.page).toBe(pageBefore)
    const galleryCalls = mockFetch.mock.calls.filter((c: unknown[]) =>
      String(c[0]).includes('/api/gallery'),
    )
    expect(galleryCalls.length).toBe(callsBefore + 1)
    expect(String(galleryCalls[galleryCalls.length - 1]![0])).toContain(`page=${pageBefore}`)
    w.unmount()
  })

  it('empty banner carries icon + title + sub + CTA on the const href', async () => {
    const w = mountView()
    await flushPromises()
    const empty = w.find('[data-testid="gv2-empty"]')
    expect(empty.exists()).toBe(true)
    expect(empty.text()).toContain('No files found')
    expect(empty.text()).toContain('Try a different search')
    expect(w.find('[data-testid="gv2-empty-cta"]').attributes('href')).toBe('/content-mgmt/tagfetch')
    w.unmount()
  })

  it('W5-5 empty CTA carries no icon node (banner icon out of scope)', async () => {
    const w = mountView()
    await flushPromises()
    const cta = w.find('[data-testid="gv2-empty-cta"]')
    expect(cta.exists()).toBe(true)
    expect(cta.find('svg').exists()).toBe(false)
    const start = GalleryV2ViewSource.indexOf('gv2-empty-cta')
    expect(start).toBeGreaterThan(-1)
    const block = GalleryV2ViewSource.slice(start, start + 300)
    expect(block).not.toContain('<svg')
    expect(block).not.toContain('Ph')
    w.unmount()
  })
})

describe('GalleryV2View scaffold (T3) — source contract', () => {
  it('banned demo identifiers are absent from the scaffold source', () => {
    for (const src of BOTH_SOURCES) {
      expect(src).not.toContain('grid-strict')
      expect(src).not.toContain('window.innerWidth')
      expect(src).not.toContain('IntersectionObserver')
    }
    expect(GalleryV2ViewSource).not.toContain('<h1')
    expect(GalleryV2ViewSource).not.toContain('app-header')
    /* Колонок в основном виде больше нет: сцена рисует стену выровненных рядов
     * (имя V2MasonryGrid может жить только в комментаре-истории, не в коде). */
    expect(GalleryV2ViewSource).not.toMatch(/import V2MasonryGrid/)
    expect(GalleryV2ViewSource).not.toContain('<V2MasonryGrid')
    /* Round-robin раздачи в коде вида нет (в комментарии-истории — есть). */
    expect(GalleryV2ViewSource).not.toMatch(/masonryColumns|columnCount/)
  })

  it('all testids/classes carry the gv2- prefix (never gv-, never generic)', () => {
    const testids = [...GalleryV2ViewSource.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]!)
    expect(testids.length).toBeGreaterThan(0)
    for (const id of testids) {
      expect(id.startsWith('gv2-')).toBe(true)
    }
  })
})

describe('GalleryV2View (W5-sidebar-anim) — open/close animation + reduced-motion instant', () => {
  /** Base `.gv2-sidebar` rule body (skips the ≤900px media-query rule that
   *  cssBlock() would first-match — anchored on the sticky offset). */
  function sidebarBaseBlock(): string {
    const re = /\.gv2-sidebar\s*\{([^}]*)\}/g
    let m: RegExpExecArray | null
    while ((m = re.exec(ShellCss)) !== null) {
      if (m[1]!.includes('top: 140px')) return m[1]!
    }
    return ''
  }

  it('the sidebar panel carries a transform+opacity open/close transition', () => {
    const base = sidebarBaseBlock()
    expect(base).toContain('transition: opacity')
    expect(base).toContain('transform')
    expect(base).toContain('visibility')
    expect(base).toContain('visibility: visible')
  })

  it('the layout collapses the column with the panel (no sibling jump mid-animation)', () => {
    const layout = cssBlock(ShellCss, '.gv2-layout')
    expect(layout).toContain('transition: grid-template-columns')
    expect(layout).toContain('gap')
  })

  it('the ONE reduce gate names the layout + sidebar (instant toggle under reduced motion)', () => {
    const idx = ShellCss.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(idx).toBeGreaterThan(-1)
    const tail = ShellCss.slice(idx)
    expect(tail).toContain('.gv2-layout')
    expect(tail).toContain('.gv2-sidebar')
    expect(tail).toContain('transition: none')
  })

  it('hide/show toggles the animation classes (behavior, toolbar reopen flow intact)', async () => {
    const w = mountView()
    try {
      await flushPromises()
      const sb = w.find('[data-testid="gv2-sidebar-slot"]')
      const layout = w.find('.gv2-layout')
      expect(sb.classes()).not.toContain('is-hidden')
      await w.find('[data-testid="gv2-sidebar-hide"]').trigger('click')
      expect(sb.classes()).toContain('is-hidden')
      expect(layout.classes()).toContain('is-no-sidebar')
      const reopen = w.find('[data-testid="gv2-sidebar-reopen"]')
      expect(reopen.exists()).toBe(true)
      await reopen.trigger('click')
      expect(sb.classes()).not.toContain('is-hidden')
      expect(layout.classes()).not.toContain('is-no-sidebar')
      expect(w.find('[data-testid="gv2-sidebar-reopen"]').exists()).toBe(false)
    } finally {
      w.unmount()
    }
  })
})
