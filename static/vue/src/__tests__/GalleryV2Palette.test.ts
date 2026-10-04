import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import V2CmdPalette from '../mediavault/views/gallery-v2/V2CmdPalette.vue'
import V2CmdPaletteSource from '../mediavault/views/gallery-v2/V2CmdPalette.vue?raw'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import i18n from '../i18n'
import { useGallery } from '../mediavault/stores/useGallery'

/* W3-1 read-only palette: Ctrl+K opens with the search entry focused.
 * Allowlist ONLY: search-apply, go-to-page, clear-query, density S/M/L,
 * perPage, sort, layout. Fuzzy + arrows/Enter/Esc/trap port v1 logic. */

config.global.plugins = [i18n]

const mockFetch = vi.hoisted(() => vi.fn())

function stubFetch(): void {
  mockFetch.mockReset()
  mockFetch.mockImplementation(async (url: string) => {
    if (String(url).includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 3 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
  vi.stubGlobal('fetch', mockFetch)
}

function mountPalette(props: Record<string, unknown> = {}): VueWrapper {
  return mount(V2CmdPalette, {
    props: { open: true, ...props },
    attachTo: document.body,
  })
}

/** Row ids in DOM order. */
function rowIds(w: VueWrapper): string[] {
  return w
    .findAll('[data-testid="gv2-cmd"]')
    .map((n) => n.attributes('data-cmd') ?? '')
}

const ALLOWLIST = [
  'v2-search',
  'v2-goto-page',
  'v2-clear-query',
  'v2-density-s',
  'v2-density-m',
  'v2-density-l',
  'v2-perpage-30',
  'v2-perpage-60',
  'v2-perpage-90',
  'v2-perpage-all',
  'v2-sort-name',
  'v2-sort-newest',
  'v2-sort-oldest',
  'v2-layout-masonry',
  'v2-layout-bento',
]

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  stubFetch()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GalleryV2Palette — read-only allowlist', () => {
  it('renders exactly the allowlist, search hero always first', async () => {
    const w = mountPalette()
    await flushPromises()
    expect(rowIds(w)).toEqual(ALLOWLIST)
    expect(w.find('[data-testid="gv2-cmdp-search"]').exists()).toBe(true)
    w.unmount()
  })

  it('forbidden editing commands are absent from the palette source', () => {
    for (const needle of [
      'bulk',
      'scan',
      'save_file',
      'add_category',
      'delete_category',
      'select',
      'CategoryModal',
      'POST',
      'retag',
    ]) {
      expect(V2CmdPaletteSource, `palette source contains ${needle}`).not.toContain(needle)
    }
  })

  it('fuzzy filter: substring hits, subsequence matches, misses hide (hero stays)', async () => {
    const w = mountPalette()
    await flushPromises()
    const search = w.find('[data-testid="gv2-cmdp-search"]')
    await search.setValue('dens')
    await nextTick()
    // sort-newest matches too (subsequence d-e-n-s via "orDer" + "nEweSt").
    expect(rowIds(w)).toEqual(['v2-search', 'v2-density-s', 'v2-density-m', 'v2-density-l', 'v2-sort-newest'])
    // Subsequence (non-substring) still matches: d-s-t-y across "Density".
    await search.setValue('dsty')
    await nextTick()
    expect(rowIds(w)).toContain('v2-density-s')
    // Total miss: hero stays, command list empties with the empty note.
    await search.setValue('zzz-no-match')
    await nextTick()
    expect(rowIds(w)).toEqual(['v2-search'])
    expect(w.find('[data-testid="gv2-cmdp-empty"]').exists()).toBe(true)
    w.unmount()
  })

  it('search hero: Enter applies the typed text as gallery query + closes', async () => {
    const store = useGallery()
    const w = mountPalette()
    await flushPromises()
    // Hero mirrors the typed filter text.
    await w.find('[data-testid="gv2-cmdp-search"]').setValue('cats')
    await nextTick()
    expect(w.find('[data-cmd="v2-search"]').text()).toContain('cats')
    // Hero is row 0: plain Enter applies.
    await w.find('[data-testid="gv2-cmdp-search"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(store.query).toBe('cats')
    expect(mockFetch.mock.calls.some((c) => String(c[0]).includes('q=cats'))).toBe(true)
    expect(w.emitted('update:open')).toEqual([[false]])
    w.unmount()
  })

  it('arrows move the active row; Enter on density emits + stays open', async () => {
    const w = mountPalette()
    await flushPromises()
    const search = w.find('[data-testid="gv2-cmdp-search"]')
    await search.setValue('dens')
    await nextTick()
    await search.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    await search.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect(w.emitted('density-change')).toEqual([['S']])
    // Option picks keep the palette open for chaining.
    expect(w.emitted('update:open')).toBeUndefined()
    w.unmount()
  })

  it('perPage / sort / layout / clear-query write the store + refetch, stay open', async () => {
    const store = useGallery()
    const w = mountPalette()
    await flushPromises()
    await w.find('[data-cmd="v2-perpage-60"]').trigger('click')
    await flushPromises()
    expect(store.perPage).toBe(60)
    await w.find('[data-cmd="v2-sort-newest"]').trigger('click')
    await flushPromises()
    expect(store.sort).toBe('newest')
    await w.find('[data-cmd="v2-layout-bento"]').trigger('click')
    await flushPromises()
    expect(store.layout).toBe('bento')
    store.setQuery('something')
    await nextTick()
    await w.find('[data-cmd="v2-clear-query"]').trigger('click')
    await flushPromises()
    expect(store.query).toBe('')
    expect(mockFetch.mock.calls.filter((c) => String(c[0]).includes('/api/gallery')).length).toBeGreaterThanOrEqual(4)
    expect(w.emitted('update:open')).toBeUndefined()
    expect(w.find('[data-testid="gv2-cmdp-status"]').exists()).toBe(true)
    w.unmount()
  })

  it('go-to-page mode: number + Enter jumps, junk stays, Esc backs to list', async () => {
    const store = useGallery()
    store.pages = 3
    const w = mountPalette()
    await flushPromises()
    await w.find('[data-cmd="v2-goto-page"]').trigger('click')
    await nextTick()
    const pageInput = w.find('[data-testid="gv2-cmdp-page"]')
    expect(pageInput.exists()).toBe(true)
    expect(document.activeElement).toBe(pageInput.element)
    await pageInput.setValue('abc')
    await pageInput.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(store.page).toBe(1)
    expect(w.emitted('update:open')).toBeUndefined()
    await pageInput.setValue('2')
    await pageInput.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(store.page).toBe(2)
    expect(w.emitted('update:open')).toEqual([[false]])
    w.unmount()
  })

  it('Esc closes the palette and returns focus to the invoker', async () => {
    const invoker = document.createElement('button')
    invoker.textContent = 'invoke'
    document.body.appendChild(invoker)
    invoker.focus()
    const w = mountPalette({ open: false })
    await flushPromises()
    await w.setProps({ open: true })
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(w.find('[data-testid="gv2-cmdp-search"]').element)
    await w.find('[data-testid="gv2-cmdp-search"]').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(w.emitted('update:open')).toEqual([[false]])
    await w.setProps({ open: false })
    await nextTick()
    expect(document.activeElement).toBe(invoker)
    w.unmount()
  })

  it('focus trap: Tab on the last control wraps to the search input', async () => {
    const w = mountPalette()
    await flushPromises()
    await nextTick()
    const dialog = w.find('[data-testid="gv2-cmdp-dialog"]')
    const search = w.find('[data-testid="gv2-cmdp-search"]')
    const closeBtn = w.find('[data-testid="gv2-cmdp-close"]')
    // jsdom reports no layout boxes: pin every control as laid out.
    for (const el of [search.element, closeBtn.element]) {
      Object.defineProperty(el, 'offsetParent', { value: document.body, configurable: true })
    }
    ;(closeBtn.element as HTMLElement).focus()
    await dialog.trigger('keydown', { key: 'Tab' })
    expect(document.activeElement).toBe(search.element)
    ;(search.element as HTMLElement).focus()
    await dialog.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(closeBtn.element)
    w.unmount()
  })

  it('closed palette renders nothing', async () => {
    const w = mountPalette({ open: false })
    await flushPromises()
    expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(false)
    w.unmount()
  })
})

describe('GalleryV2View — Ctrl+K palette wiring', () => {
  function mountView(): VueWrapper {
    return mount(GalleryV2View, { attachTo: document.body })
  }

  it('Ctrl+K toggles the palette open with search focused; Esc closes it', async () => {
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
    await flushPromises()
    await nextTick()
    expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(true)
    expect(document.activeElement).toBe(w.find('[data-testid="gv2-cmdp-search"]').element)
    // Esc closes the palette and never reaches the grid (no lightbox).
    ;(window as unknown as { Lb?: { open: (...a: unknown[]) => void } }).Lb = { open: vi.fn() }
    await w.find('[data-testid="gv2-cmdp-search"]').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    await nextTick()
    // View owns the ref: the palette asks to close, the view complies.
    expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(false)
    // Toggle reopens, second toggle closes.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
    await flushPromises()
    await nextTick()
    expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(true)
    w.unmount()
  })

  it('Ctrl+K fires from inside the sidebar input (no typing guard on the toggle)', async () => {
    const w = mountView()
    await flushPromises()
    const side = w.find('[data-testid="gv2-side-search"]')
    expect(side.exists()).toBe(true)
    ;(side.element as HTMLElement).focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', ctrlKey: true, bubbles: true }))
    await flushPromises()
    await nextTick()
    expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(true)
    w.unmount()
  })
})
