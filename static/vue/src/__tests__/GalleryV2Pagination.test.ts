import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import V2Pagination from '../mediavault/views/gallery-v2/V2Pagination.vue'
import V2PaginationSource from '../mediavault/views/gallery-v2/V2Pagination.vue?raw'
import GalleryV2ViewSource from '../mediavault/views/gallery-v2/GalleryV2View.vue?raw'
import V2ToolbarSource from '../mediavault/views/gallery-v2/V2Toolbar.vue?raw'
import i18n from '../i18n'
import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'

/* W4-2 dual pagination (D-R2Q2/D-PAGER/D-PERPAGE/D-ALL):
 * 30/60/90 = classic prev/next pager (replace list); All = per_page=200
 * + explicit Load-more (page++ append, view-level Set<path> dedupe).
 * Sentinel + pager together FORBIDDEN (no IntersectionObserver). */

config.global.plugins = [i18n]

const mockFetch = vi.hoisted(() => vi.fn())

let TOTAL = 500

function pageItems(page: number, per: number): GalleryItem[] {
  const out: GalleryItem[] = []
  const start = (page - 1) * per
  for (let i = 0; i < per && start + i < TOTAL; i++) {
    const n = start + i
    out.push({
      path: `gallery/f${n}.jpg`,
      name: `f${n}.jpg`,
      tags: 'cat',
      type: 'image',
      width: 100,
      height: 100,
      mtime: 1700000000 + n,
    })
  }
  return out
}

function stubPaged(): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      const q = u.split('?')[1] ?? ''
      const p = new URLSearchParams(q)
      const page = Number.parseInt(p.get('page') ?? '1', 10) || 1
      const per = Number.parseInt(p.get('per_page') ?? '60', 10) || 60
      return {
        ok: true,
        json: async () => ({
          files: pageItems(page, per),
          total: TOTAL,
          pages: Math.max(1, Math.ceil(TOTAL / per)),
        }),
      }
    }
    return { ok: true, json: async () => ({ tags: [] }) }
  })
}

function mountView(): VueWrapper {
  return mount(GalleryV2View, { attachTo: document.body })
}

function vmOf(w: VueWrapper): {
  focusIdx: number
  appendPage: (files: GalleryItem[]) => number
  loadMore: () => Promise<void>
} {
  return w.vm as unknown as {
    focusIdx: number
    appendPage: (files: GalleryItem[]) => number
    loadMore: () => Promise<void>
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  TOTAL = 500
  mockFetch.mockReset()
  stubPaged()
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('W4-2 V2Pagination — prev/next + numbers', () => {
  it('renders prev/next + page info + number buttons', async () => {
    const w = mount(V2Pagination, {
      props: { page: 2, perPage: 60, total: 500 },
      attachTo: document.body,
    })
    expect(w.find('[data-testid="gv2-pager"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-page-prev"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-page-next"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-page-info"]').text()).toContain('2')
    expect(w.findAll('[data-testid="gv2-page-num"]').length).toBeGreaterThan(0)
    w.unmount()
  })

  it('prev/next emit update:page with page -/+ 1', async () => {
    const w = mount(V2Pagination, {
      props: { page: 2, perPage: 60, total: 500 },
      attachTo: document.body,
    })
    await w.find('[data-testid="gv2-page-prev"]').trigger('click')
    expect(w.emitted('update:page')?.[0]).toEqual([1])
    await w.find('[data-testid="gv2-page-next"]').trigger('click')
    expect(w.emitted('update:page')?.[1]).toEqual([3])
    w.unmount()
  })

  it('prev disabled on first page, next disabled on last', async () => {
    const first = mount(V2Pagination, {
      props: { page: 1, perPage: 60, total: 500 },
      attachTo: document.body,
    })
    expect(first.find('[data-testid="gv2-page-prev"]').attributes('disabled')).toBeDefined()
    expect(first.find('[data-testid="gv2-page-next"]').attributes('disabled')).toBeUndefined()
    first.unmount()
    const last = mount(V2Pagination, {
      props: { page: 9, perPage: 60, total: 500 },
      attachTo: document.body,
    })
    expect(last.find('[data-testid="gv2-page-next"]').attributes('disabled')).toBeDefined()
    last.unmount()
  })

  it('number button emits its exact page', async () => {
    const w = mount(V2Pagination, {
      props: { page: 1, perPage: 60, total: 500 },
      attachTo: document.body,
    })
    const btn = w
      .findAll('[data-testid="gv2-page-num"]')
      .find((b) => b.attributes('data-page') === '3')
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    expect(w.emitted('update:page')?.[0]).toEqual([3])
    w.unmount()
  })
})

describe('W4-2 view — paged modes (30/60/90)', () => {
  it('pager renders below the grid in paged mode, hidden in All', async () => {
    const w = mountView()
    await flushPromises()
    expect(useGallery().perPage).toBe(60)
    expect(w.find('[data-testid="gv2-pager"]').exists()).toBe(true)
    const store = useGallery()
    store.perPage = 200
    await nextTick()
    expect(w.find('[data-testid="gv2-pager"]').exists()).toBe(false)
    w.unmount()
  })

  it('next page replaces the list (page param, no append)', async () => {
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    expect(store.items.length).toBe(60)
    const firstPaths = store.items.map((it) => it.path)
    await w.find('[data-testid="gv2-page-next"]').trigger('click')
    await flushPromises()
    expect(store.page).toBe(2)
    expect(store.items.length).toBe(60)
    expect(store.items.map((it) => it.path)).not.toEqual(firstPaths)
    const lastCall = mockFetch.mock.calls
      .filter((c: unknown[]) => String(c[0]).includes('/api/gallery'))
      .pop()!
    expect(String(lastCall[0])).toContain('page=2')
    w.unmount()
  })

  it('switching perPage resets to page 1', async () => {
    window.history.replaceState({}, '', '/?pics=60&page=3')
    const w = mountView()
    await flushPromises()
    expect(useGallery().page).toBe(3)
    await w.find('[data-testid="gv2-toolbar"]').find('[data-perpage="30"]').trigger('click')
    await flushPromises()
    expect(useGallery().page).toBe(1)
    expect(useGallery().perPage).toBe(30)
    w.unmount()
  })

  it('?page= honored in paged mode, ignored in All', async () => {
    window.history.replaceState({}, '', '/?pics=60&page=3')
    const paged = mountView()
    await flushPromises()
    expect(useGallery().page).toBe(3)
    paged.unmount()

    setActivePinia(createPinia())
    window.history.replaceState({}, '', '/?pics=200&page=3')
    const all = mountView()
    await flushPromises()
    expect(useGallery().page).toBe(1)
    all.unmount()
  })

  it('statusbar shows the X–Y of Z range (text only, no buttons)', async () => {
    const w = mountView()
    await flushPromises()
    const bar = w.find('[data-testid="gv2-statusbar"]')
    expect(bar.text()).toContain('1–60 of 500')
    expect(bar.find('button').exists()).toBe(false)
    w.unmount()
  })
})

describe('W4-2 view — All mode (200-chunks + dedupe + Load-more)', () => {
  it('All loads the first 200-chunk + Load-more iff total>200', async () => {
    window.history.replaceState({}, '', '/?pics=200')
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    expect(store.items.length).toBe(200)
    expect(w.find('[data-testid="gv2-load-more"]').exists()).toBe(true)
    w.unmount()

    setActivePinia(createPinia())
    TOTAL = 150
    window.history.replaceState({}, '', '/?pics=200')
    const small = mountView()
    await flushPromises()
    expect(small.find('[data-testid="gv2-load-more"]').exists()).toBe(false)
    small.unmount()
  })

  it('Load-more appends page++ chunks until empty (no dupes)', async () => {
    window.history.replaceState({}, '', '/?pics=200')
    const w = mountView()
    await flushPromises()
    await w.find('[data-testid="gv2-load-more"]').trigger('click')
    await flushPromises()
    const store = useGallery()
    expect(store.items.length).toBe(500)
    expect(new Set(store.items.map((it) => it.path)).size).toBe(500)
    const pages = mockFetch.mock.calls
      .filter((c: unknown[]) => String(c[0]).includes('/api/gallery'))
      .map((c) => new URLSearchParams(String(c[0]).split('?')[1]).get('page'))
    expect(pages).toContain('2')
    expect(pages).toContain('3')
    w.unmount()
  })

  it('appendPage dedupes by canonical path (duplicate injection)', async () => {
    const w = mountView()
    await flushPromises()
    const vm = vmOf(w)
    const before = useGallery().items.length
    const dupes: GalleryItem[] = [
      { ...useGallery().items[0]! },
      { ...useGallery().items[1]! },
      {
        path: 'gallery/fresh.jpg',
        name: 'fresh.jpg',
        tags: 'dog',
        type: 'image',
        width: 10,
        height: 10,
        mtime: 1,
      },
    ]
    const added = vm.appendPage(dupes)
    expect(added).toBe(1)
    expect(useGallery().items.length).toBe(before + 1)
    w.unmount()
  })

  it('focusIdx survives append (W3-2 clamp holds on growth)', async () => {
    window.history.replaceState({}, '', '/?pics=200')
    const w = mountView()
    await flushPromises()
    const vm = vmOf(w)
    vm.focusIdx = 5
    await nextTick()
    await w.find('[data-testid="gv2-load-more"]').trigger('click')
    await flushPromises()
    expect(vmOf(w).focusIdx).toBe(5)
    w.unmount()
  })

  it('Load-more hidden in paged modes (ONE pager only)', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-testid="gv2-load-more"]').exists()).toBe(false)
    w.unmount()
  })
})

describe('W4-2 source contracts', () => {
  /* Strip reduce gates first (Motion sweep idiom): `transition: none` /
   * `animation: none` inside the gate are the fix, not live motion. */
  function liveSrc(src: string): string {
    let out = ''
    let rest = src
    const re = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g
    let m: RegExpExecArray | null
    let last = 0
    while ((m = re.exec(rest)) !== null) {
      let depth = 1
      let i = m.index + m[0].length
      while (i < rest.length && depth > 0) {
        const ch = rest.charAt(i)
        if (ch === '{') depth += 1
        else if (ch === '}') depth -= 1
        i += 1
      }
      out += rest.slice(last, m.index)
      rest = rest.slice(i)
      re.lastIndex = 0
      last = 0
    }
    return out + rest
  }

  it('no auto-sentinel in pager or view (explicit button only)', () => {
    expect(V2PaginationSource).not.toContain('IntersectionObserver')
    expect(GalleryV2ViewSource).not.toContain('IntersectionObserver')
  })

  it('toolbar owns perPage select only (no pager duplication)', () => {
    expect(V2ToolbarSource).not.toContain('gv2-pager')
    expect(V2ToolbarSource).not.toContain('gv2-page-prev')
    expect(V2ToolbarSource).not.toContain('gv2-page-next')
    expect(V2ToolbarSource).not.toContain('gv2-load-more')
  })

  it('pager CSS carries no motion (sweep-safe) and no forbidden APIs', () => {
    expect(liveSrc(V2PaginationSource)).not.toMatch(/transition\s*:/)
    expect(liveSrc(V2PaginationSource)).not.toMatch(/animation\s*:/)
    expect(V2PaginationSource).not.toContain('window.innerWidth')
    expect(V2PaginationSource).not.toContain('matchMedia')
    expect(V2PaginationSource).not.toContain('prefers-color-scheme')
  })
})
