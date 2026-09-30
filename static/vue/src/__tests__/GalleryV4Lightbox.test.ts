import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import GalleryV4View from '../mediavault/views/gallery-v4/GalleryV4View.vue'
import GalleryV4ViewSource from '../mediavault/views/gallery-v4/GalleryV4View.vue?raw'
import i18n from '../i18n'
import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'

/* gallery-v4 lightbox parity: the SAME window.Lb option bag as gallery-v2
 * (mediavault/components/gallery/useLightboxBridge.ts:287-306), the SAME
 * toLightboxItems projection, and the SAME keyboard model (j/k no-wrap,
 * Enter open, Ctrl/Cmd+K palette) with guard order palette → typing →
 * isLbOpen(). window.Lb is the real singleton contract — never forked. */
config.global.plugins = [i18n]

const mockReadShellAuth = vi.hoisted(() => vi.fn())
vi.mock('../mediavault/utils/shellAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mediavault/utils/shellAuth')>()
  return { ...actual, readShellAuth: mockReadShellAuth }
})

const mockFetch = vi.hoisted(() => vi.fn())

/* File-unique paths: earlier wrappers keep window keydown listeners until
 * unmount, so Lb.open assertions pick OUR call out by unique path. */
const ITEMS: GalleryItem[] = [
  { path: 'gallery/gv4-a.jpg', name: 'gv4-a.jpg', tags: 'cat, dog, photo', type: 'image', width: 100, height: 200, mtime: 1700000001, source_site: 'danbooru', fetched: true },
  { path: 'gallery/gv4-b.jpg', name: 'gv4-b.jpg', tags: 'bird, photo', type: 'image', width: 300, height: 150, mtime: 1700000002, source_site: 'rule34', fetched: false },
  { path: 'gallery/gv4-c.jpg', name: 'gv4-c.jpg', tags: '', type: 'image', width: 10, height: 10, mtime: 1700000003 },
]

/** Exactly the option keys openGalleryLightbox passes, minus the conditional. */
const BASE_OPTION_KEYS = [
  'getCatListFn',
  'getTagCategoryNameFn',
  'mediaUrlFn',
  'nameFn',
  'onSearchByTag',
  'prefix',
  'tagPanel',
]

function stubFetch(): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

/* Every wrapper is tracked and unmounted in afterEach: a leaked wrapper
 * keeps its window keydown listener alive and silently multiplies the
 * Lb.open call count of the NEXT test (v2 file has the same hazard). */
const mounted: VueWrapper[] = []

async function mountWithItems(): Promise<VueWrapper> {
  const w = mount(GalleryV4View, { attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  const store = useGallery()
  store.items = [...ITEMS]
  store.total = ITEMS.length
  store.pages = 1
  await nextTick()
  return w
}

function pressKey(key: string, target?: Element, mods?: { ctrlKey?: boolean }): void {
  const el = target ?? window
  el.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }),
  )
}

function lbOpen(): ReturnType<typeof vi.fn> {
  return (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb
    .open as unknown as ReturnType<typeof vi.fn>
}

function setLbOpen(open: boolean): void {
  ;(window as unknown as { __lbState?: { isOpen: boolean } }).__lbState = { isOpen: open }
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockReadShellAuth.mockReturnValue({ role: 'admin', permissions: null })
  mockFetch.mockReset()
  stubFetch()
  vi.stubGlobal('fetch', mockFetch)
  ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn() }
})

afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.unmount()
  delete (window as unknown as { Lb?: unknown }).Lb
  delete (window as unknown as { __lbState?: unknown }).__lbState
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GalleryV4 — Lb.open option bag parity with gallery-v2', () => {
  it('lbOpen is called with (index, data, options) and the clicked index', async () => {
    const w = await mountWithItems()
    const tiles = w.findAll('[data-testid="gv4-tile"]')
    expect(tiles).toHaveLength(3)
    await tiles[1]!.trigger('click')
    await nextTick()
    const open = lbOpen()
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0]).toHaveLength(3)
    expect(open.mock.calls[0]![0]).toBe(1)
    expect(Array.isArray(open.mock.calls[0]![1])).toBe(true)
    expect(typeof open.mock.calls[0]![2]).toBe('object')
    w.unmount()
  })

  it('prefix is "gv" and the option key set is EXACTLY the 7 v2 keys when canTag is false', async () => {
    mockReadShellAuth.mockReturnValue({ role: 'user', permissions: null })
    const w = await mountWithItems()
    await w.findAll('[data-testid="gv4-tile"]')[0]!.trigger('click')
    await nextTick()
    const opts = lbOpen().mock.calls[0]![2] as Record<string, unknown>
    expect(Object.keys(opts).sort()).toEqual([...BASE_OPTION_KEYS].sort())
    expect(opts.prefix).toBe('gv')
    w.unmount()
  })

  it('the same set PLUS onSaveTags when the tag perm is present', async () => {
    mockReadShellAuth.mockReturnValue({ role: 'admin', permissions: null })
    const w = await mountWithItems()
    await w.findAll('[data-testid="gv4-tile"]')[0]!.trigger('click')
    await nextTick()
    const opts = lbOpen().mock.calls[0]![2] as Record<string, unknown>
    expect(Object.keys(opts).sort()).toEqual([...BASE_OPTION_KEYS, 'onSaveTags'].sort())
    expect(typeof opts.onSaveTags).toBe('function')
    w.unmount()
  })

  it('option callables are functions, not nulls (mount.ts copies them once)', async () => {
    const w = await mountWithItems()
    await w.findAll('[data-testid="gv4-tile"]')[0]!.trigger('click')
    await nextTick()
    const opts = lbOpen().mock.calls[0]![2] as Record<string, unknown>
    for (const k of ['getCatListFn', 'getTagCategoryNameFn', 'mediaUrlFn', 'nameFn', 'onSearchByTag']) {
      expect(typeof opts[k], `${k} must be a function`).toBe('function')
    }
    w.unmount()
  })

  it('mediaUrlFn builds /api/media?path=… and nameFn resolves the file name', async () => {
    const w = await mountWithItems()
    await w.findAll('[data-testid="gv4-tile"]')[0]!.trigger('click')
    await nextTick()
    const opts = lbOpen().mock.calls[0]![2] as {
      mediaUrlFn: (p: string) => string
      nameFn: (f: { name?: string; path?: string }) => string
    }
    expect(opts.mediaUrlFn('gallery/a b.jpg')).toBe(
      '/api/media?path=' + encodeURIComponent('gallery/a b.jpg'),
    )
    expect(opts.nameFn({ name: 'x.jpg' })).toBe('x.jpg')
    w.unmount()
  })
})

describe('GalleryV4 — toLightboxItems projection parity', () => {
  it('data rows carry ONLY path/name/tags/width/height', async () => {
    const w = await mountWithItems()
    await w.findAll('[data-testid="gv4-tile"]')[0]!.trigger('click')
    await nextTick()
    const data = lbOpen().mock.calls[0]![1] as Array<Record<string, unknown>>
    expect(data).toHaveLength(3)
    for (const row of data) {
      const keys = Object.keys(row).sort()
      const allowed = ['_tagsByCategory', 'height', 'name', 'path', 'tags', 'width']
      for (const k of keys) expect(allowed, `row leaks ${k}`).toContain(k)
      for (const banned of ['mtime', 'type', 'source_site', 'fetched', 'size', 'folder_type']) {
        expect(row, `row leaks ${banned}`).not.toHaveProperty(banned)
      }
    }
    w.unmount()
  })

  it('null width/height are sent as undefined, never as null', async () => {
    const w = mount(GalleryV4View, { attachTo: document.body })
    mounted.push(w)
    await flushPromises()
    const store = useGallery()
    store.items = [
      { path: 'gallery/noview.jpg', name: 'noview.jpg', tags: 'x', type: 'image', width: null, height: null, mtime: 1 },
    ]
    store.total = 1
    await nextTick()
    await w.findAll('[data-testid="gv4-tile"]')[0]!.trigger('click')
    await nextTick()
    const row = (lbOpen().mock.calls[0]![1] as Array<Record<string, unknown>>)[0]!
    expect(Object.keys(row).sort()).toEqual(['height', 'name', 'path', 'tags', 'width'])
    expect(row.width).toBeUndefined()
    expect(row.height).toBeUndefined()
    w.unmount()
  })

  it('the open index is findIndex(path) clamped to 0 for an unknown path', async () => {
    const w = await mountWithItems()
    const vm = w.vm as unknown as { onOpen: (i: unknown) => void }
    vm.onOpen({ path: 'gallery/does-not-exist.jpg', name: 'x', tags: '', type: 'image', width: 1, height: 1, mtime: 1 })
    await nextTick()
    expect(lbOpen().mock.calls[0]![0]).toBe(0)
    w.unmount()
  })
})

/* The merge trap: lightbox/mount.ts:136-142 copies every DEFINED option key
 * into the reactive state and SKIPS `undefined` — it never resets the bag.
 * A viewer who opens once as admin and then as a plain user therefore keeps
 * the stale onSaveTags callback. This documents the CURRENT behaviour; the
 * fix belongs to the shared singleton, never to a gallery. */
describe('GalleryV4 — window.Lb option MERGE trap (mount.ts:136-142)', () => {
  it('a second open without onSaveTags leaves the previous one in __lbState', async () => {
    const state: Record<string, unknown> = {}
    // Re-implement the REAL merge contract from lightbox/mount.ts:136-142:
    // every DEFINED key is copied into the reactive bag, `undefined` keys
    // are skipped, and the bag is never cleared between opens.
    ;(window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open = vi.fn(
      (_index: number, _data?: unknown, opts?: Record<string, unknown>) => {
        if (opts) {
          for (const [k, v] of Object.entries(opts)) {
            if (v !== undefined) state[k] = v
          }
        }
      },
    ) as unknown as ReturnType<typeof vi.fn>
    const openMock = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open

    // First open as admin — onSaveTags IS wired.
    mockReadShellAuth.mockReturnValue({ role: 'admin', permissions: null })
    const w = await mountWithItems()
    await w.findAll('[data-testid="gv4-tile"]')[0]!.trigger('click')
    await nextTick()
    expect(typeof state.onSaveTags).toBe('function')
    w.unmount()

    // Second mount as a plain user — the option bag omits onSaveTags…
    mockReadShellAuth.mockReturnValue({ role: 'user', permissions: null })
    openMock.mockClear()
    const w2 = await mountWithItems()
    await w2.findAll('[data-testid="gv4-tile"]')[0]!.trigger('click')
    await nextTick()
    const opts2 = openMock.mock.calls[0]![2] as Record<string, unknown>
    expect(opts2.onSaveTags).toBeUndefined()
    // …yet the merged singleton state still carries the STALE callback.
    expect(typeof state.onSaveTags).toBe('function')
    w2.unmount()
  })
})

describe('GalleryV4 — keyboard: j/k no-wrap, Enter open, Ctrl/Cmd+K palette', () => {
  it('j then k move DOM focus with a roving tabindex', async () => {
    const w = await mountWithItems()
    const tiles = w.findAll('[data-testid="gv4-tile"]')
    pressKey('j')
    await nextTick()
    expect(document.activeElement).toBe(tiles[0]!.element)
    expect(tiles[0]!.attributes('tabindex')).toBe('0')
    expect(tiles[1]!.attributes('tabindex')).toBe('-1')
    pressKey('j')
    await nextTick()
    expect(document.activeElement).toBe(tiles[1]!.element)
    pressKey('k')
    await nextTick()
    expect(document.activeElement).toBe(tiles[0]!.element)
    w.unmount()
  })

  it('j on the last tile is sticky (no wrap, no scroll, no crash)', async () => {
    const w = await mountWithItems()
    const tiles = w.findAll('[data-testid="gv4-tile"]')
    pressKey('j')
    await nextTick()
    pressKey('j')
    await nextTick()
    pressKey('j')
    await nextTick()
    expect(document.activeElement).toBe(tiles[2]!.element)
    expect((w.vm as unknown as { focusIdx: number }).focusIdx).toBe(2)
    const last = tiles[2]!.element as HTMLElement
    const scroll = vi.fn()
    last.scrollIntoView = scroll
    pressKey('j')
    await nextTick()
    expect(document.activeElement).toBe(last)
    expect(scroll).not.toHaveBeenCalled()
    w.unmount()
  })

  it('k on the first tile is sticky (no wrap back to the last)', async () => {
    const w = await mountWithItems()
    const tiles = w.findAll('[data-testid="gv4-tile"]')
    pressKey('j')
    await nextTick()
    expect(document.activeElement).toBe(tiles[0]!.element)
    pressKey('k')
    await nextTick()
    expect(document.activeElement).toBe(tiles[0]!.element)
    expect((w.vm as unknown as { focusIdx: number }).focusIdx).toBe(0)
    w.unmount()
  })

  it('Enter opens the focused tile exactly once', async () => {
    const w = await mountWithItems()
    pressKey('j')
    await nextTick()
    pressKey('j')
    await nextTick()
    pressKey('Enter')
    await nextTick()
    const open = lbOpen()
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0]![0]).toBe(1)
    w.unmount()
  })

  it('Ctrl+K and Cmd+K both open the palette, and Escape closes it', async () => {
    const w = await mountWithItems()
    expect(w.find('[data-testid="gv4-palette"]').exists()).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
    await nextTick()
    expect(w.find('[data-testid="gv4-palette"]').exists()).toBe(true)
    pressKey('Escape')
    await nextTick()
    expect(w.find('[data-testid="gv4-palette"]').exists()).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
    await nextTick()
    expect(w.find('[data-testid="gv4-palette"]').exists()).toBe(true)
    w.unmount()
  })

  it('Ctrl+K still fires from the search input (palette key skips the typing guard)', async () => {
    const w = await mountWithItems()
    const input = w.find('[data-testid="gv4-search"]')
    expect(input.exists()).toBe(true)
    const el = input.element as HTMLElement
    el.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
    await nextTick()
    expect(w.find('[data-testid="gv4-palette"]').exists()).toBe(true)
    w.unmount()
  })

  it('keys are ignored while typing in the search input', async () => {
    const w = await mountWithItems()
    const input = w.find('[data-testid="gv4-search"]')
    const el = input.element as HTMLElement
    el.focus()
    pressKey('j', el)
    await nextTick()
    expect(document.activeElement).toBe(el)
    pressKey('Enter', el)
    await nextTick()
    expect(lbOpen()).not.toHaveBeenCalled()
    w.unmount()
  })

  it('ALL keys (j/k/Enter AND Ctrl+K) are suppressed while the lightbox is open', async () => {
    const w = await mountWithItems()
    setLbOpen(true)
    pressKey('j')
    await nextTick()
    pressKey('Enter')
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
    await nextTick()
    expect(lbOpen()).not.toHaveBeenCalled()
    expect((w.vm as unknown as { focusIdx: number }).focusIdx).toBe(-1)
    expect(w.find('[data-testid="gv4-palette"]').exists()).toBe(false)
    w.unmount()
  })

  it('the open palette owns the keys — the grid stands down', async () => {
    const w = await mountWithItems()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
    await nextTick()
    expect(w.find('[data-testid="gv4-palette"]').exists()).toBe(true)
    pressKey('j')
    await nextTick()
    pressKey('Enter')
    await nextTick()
    expect(lbOpen()).not.toHaveBeenCalled()
    expect((w.vm as unknown as { focusIdx: number }).focusIdx).toBe(-1)
    w.unmount()
  })

  it('roving tabindex survives a shrinking list (focusIdx clamps)', async () => {
    const w = await mountWithItems()
    pressKey('j')
    await nextTick()
    pressKey('j')
    await nextTick()
    expect((w.vm as unknown as { focusIdx: number }).focusIdx).toBe(1)
    useGallery().items = [ITEMS[0]!]
    await nextTick()
    expect((w.vm as unknown as { focusIdx: number }).focusIdx).toBe(0)
    expect(w.findAll('[data-testid="gv4-tile"]')[0]!.attributes('tabindex')).toBe('0')
    w.unmount()
  })

  it('emptying the list resets focusIdx to -1 and Enter stays silent', async () => {
    const w = await mountWithItems()
    pressKey('j')
    await nextTick()
    useGallery().items = []
    await nextTick()
    expect((w.vm as unknown as { focusIdx: number }).focusIdx).toBe(-1)
    pressKey('Enter')
    await nextTick()
    expect(lbOpen()).not.toHaveBeenCalled()
    w.unmount()
  })
})

describe('GalleryV4 — source contract', () => {
  it('the view owns the bridge, the isLbOpen guard and the roving data-path lookup', () => {
    expect(GalleryV4ViewSource).toContain('openGalleryLightbox')
    expect(GalleryV4ViewSource).toContain('.gv4-tile')
    expect(GalleryV4ViewSource).toContain('__lbState')
    expect(GalleryV4ViewSource).toContain("scrollIntoView({ block: 'nearest', behavior: 'auto' })")
    expect(GalleryV4ViewSource).toContain('getAttribute(\'data-path\')')
  })

  it('the grid handler owns exactly j/k/Enter and nothing else', () => {
    const start = GalleryV4ViewSource.indexOf('function onKeydown')
    expect(start).toBeGreaterThan(-1)
    const handler = GalleryV4ViewSource.slice(start, start + 1400)
    expect(handler).toContain("case 'j'")
    expect(handler).toContain("case 'k'")
    expect(handler).toContain("case 'Enter'")
    expect(handler).not.toContain("case 'x'")
    expect(handler).not.toContain("case 'Escape'")
  })

  it('the JS reduced-motion gate exists (springs are not silenced by CSS alone)', () => {
    expect(GalleryV4ViewSource).toContain("matchMedia('(prefers-reduced-motion: reduce)')")
  })

  it('banned identifiers stay absent from the view source', () => {
    expect(GalleryV4ViewSource).not.toContain('window.innerWidth')
    expect(GalleryV4ViewSource).not.toContain('prefers-color-scheme')
    expect(GalleryV4ViewSource).not.toContain('MediaVaultLightbox')
    expect(GalleryV4ViewSource).not.toContain('<h1')
  })

  it('the density choice reuses the shared mediavault_thumb_size key (never forked)', async () => {
    const src = readFileSync(join(process.cwd(), 'src/mediavault/views/gallery-v4/useGv4State.ts'), 'utf8')
    /* No literal key of its own — the shared module owns the contract. */
    expect(src).not.toContain('mediavault_v4')
    expect(src).toContain('readStoredDensity')
    expect(src).toContain('storeDensity')
    /* …and behaviourally: picking Large writes the legacy numeric width. */
    const w = await mountWithItems()
    await w.find('[data-testid="gv4-density"][data-density="L"]').trigger('click')
    await nextTick()
    expect(localStorage.getItem('mediavault_thumb_size')).toBe('300')
    expect(Object.keys(localStorage).filter((k) => k.includes('thumb'))).toEqual(['mediavault_thumb_size'])
    w.unmount()
  })
})
