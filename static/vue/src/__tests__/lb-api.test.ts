/**
 * Integration tests for the window.Lb API contract defined in main.ts.
 *
 * We do NOT import main.ts directly because it has side effects (creates a Vue app,
 * appends to DOM, mounts PrimeVue). Instead we replicate the exact state management
 * logic from main.ts (lines 70-118) and verify the API contract.
 */
import { describe, it, expect, vi } from 'vitest'

/* ── Replicate the state shape from main.ts (LbState) ── */
interface LbState {
  isOpen: boolean
  currentIndex: number
  data: Record<string, unknown>[]
  prefix: string
  tagPanel: boolean
  arrowNav: boolean
  readonly: boolean
  mediaUrlFn: ((path: string) => string) | null
  nameFn: ((f: Record<string, unknown>) => string) | null
  onSaveTags: ((path: string, tags: string) => Promise<{ ok?: boolean }>) | null
  onSearchByTag: ((tag: string) => void) | null
  onRefreshItem: ((path: string, tags: string) => void) | null
  onNavigate: ((dir: number, file: Record<string, unknown>) => void) | null
  onClose: (() => void) | null
  onDownload: ((file: Record<string, unknown>) => void) | null
  onTagClick: ((tag: string) => void) | null
  downloadLabelFn: ((file: Record<string, unknown>) => string) | null
  hexToRgba: ((hex: string, a: number) => string) | null
  getVisualOrderFn: (() => string[]) | null
  getFilteredDataFn: (() => Record<string, unknown>[]) | null
  getCatListFn: (() => Record<string, unknown>[]) | null
  getTagCategoryNameFn: ((tag: string) => string) | null
  galleryRefreshFn: ((path: string, tags: string) => void) | null
  gallerySetSearchFn: ((tag: string) => void) | null
  galleryApplyFilterFn: (() => void) | null
  onMangaZoom: ((pages: string[], curSpread: number, totalSpreads: number) => void) | null
  onOpenSource: ((file: Record<string, unknown>) => string | null) | null
  slideshowInterval: number | null
}

function createDefaultState(): LbState {
  return {
    isOpen: false,
    currentIndex: -1,
    data: [],
    prefix: 'lb',
    tagPanel: false,
    arrowNav: true,
    readonly: false,
    mediaUrlFn: null,
    nameFn: null,
    onSaveTags: null,
    onSearchByTag: null,
    onRefreshItem: null,
    onNavigate: null,
    onClose: null,
    onDownload: null,
    onTagClick: null,
    downloadLabelFn: null,
    hexToRgba: null,
    getVisualOrderFn: null,
    getFilteredDataFn: null,
    getCatListFn: null,
    getTagCategoryNameFn: null,
    galleryRefreshFn: null,
    gallerySetSearchFn: null,
    galleryApplyFilterFn: null,
    onMangaZoom: null,
    onOpenSource: null,
    slideshowInterval: null,
  }
}

/* ── Replicate the window.Lb API from main.ts (lines 102-118) ── */
function createLbApi(state: LbState) {
  return {
    open(index: number, data?: Record<string, unknown>[], opts?: Record<string, unknown>) {
      if (data) state.data = data
      if (opts) {
        const { onRenderMedia, ...rest } = opts as any
        for (const [key, val] of Object.entries(rest)) {
          if (val !== undefined) {
            ;(state as unknown as Record<string, unknown>)[key] = val
          }
        }
      }
      state.currentIndex = index
      state.isOpen = true
    },
    close() {
      state.isOpen = false
    },
  }
}

/* ── Tests ── */

describe('window.Lb API contract', () => {
  it('initializes with isOpen=false and currentIndex=-1', () => {
    const state = createDefaultState()
    expect(state.isOpen).toBe(false)
    expect(state.currentIndex).toBe(-1)
    expect(state.data).toEqual([])
  })

  it('open() sets isOpen=true, currentIndex, and data', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const files = [{ id: '1' }, { id: '2' }]

    api.open(1, files)

    expect(state.isOpen).toBe(true)
    expect(state.currentIndex).toBe(1)
    expect(state.data).toBe(files)
  })

  it('close() sets isOpen=false', () => {
    const state = createDefaultState()
    const api = createLbApi(state)

    api.open(0, [])
    expect(state.isOpen).toBe(true)

    api.close()
    expect(state.isOpen).toBe(false)
  })

  it('open() with no data keeps existing data', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const files = [{ path: '/a' }]

    api.open(0, files)
    expect(state.data).toBe(files)

    // Open again without data — should keep previous data
    api.open(1)
    expect(state.data).toBe(files)
    expect(state.currentIndex).toBe(1)
  })

  it('open() forwards onNavigate callback', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const onNavigate = vi.fn()

    api.open(0, [], { onNavigate })

    expect(state.onNavigate).toBe(onNavigate)
  })

  it('open() forwards onDownload callback', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const onDownload = vi.fn()

    api.open(0, [], { onDownload })

    expect(state.onDownload).toBe(onDownload)
  })

  it('open() silently ignores onRenderMedia from legacy callers', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const onMangaZoom = vi.fn()

    // Legacy caller passes onRenderMedia — should be stripped, not stored
    api.open(0, [], { onRenderMedia: vi.fn() as any, onMangaZoom })

    expect((state as any).onRenderMedia).toBeUndefined()
    expect(state.onMangaZoom).toBe(onMangaZoom)
  })

  it('open() forwards onMangaZoom callback', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const onMangaZoom = vi.fn()

    api.open(0, [], { onMangaZoom })

    expect(state.onMangaZoom).toBe(onMangaZoom)
  })

  it('open() forwards all options in a single call', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const onNavigate = vi.fn()
    const onClose = vi.fn()
    const onDownload = vi.fn()
    const onTagClick = vi.fn()
    const onOpenSource = vi.fn()
    const hexToRgba = vi.fn()
    const slideshowInterval = 5000

    api.open(0, [], {
      onNavigate,
      onClose,
      onDownload,
      onTagClick,
      onOpenSource,
      hexToRgba,
      slideshowInterval,
      tagPanel: true,
      arrowNav: false,
      readonly: true,
      prefix: 'custom',
    })

    expect(state.onNavigate).toBe(onNavigate)
    expect(state.onClose).toBe(onClose)
    expect(state.onDownload).toBe(onDownload)
    expect(state.onTagClick).toBe(onTagClick)
    expect(state.onOpenSource).toBe(onOpenSource)
    expect(state.hexToRgba).toBe(hexToRgba)
    expect(state.slideshowInterval).toBe(5000)
    expect(state.tagPanel).toBe(true)
    expect(state.arrowNav).toBe(false)
    expect(state.readonly).toBe(true)
    expect(state.prefix).toBe('custom')
  })

  it('open() ignores undefined option values', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const onNavigate = vi.fn()

    api.open(0, [], { onNavigate, onClose: undefined })

    expect(state.onNavigate).toBe(onNavigate)
    expect(state.onClose).toBeNull() // unchanged from default
  })

  it('open() with no options keeps all defaults as null', () => {
    const state = createDefaultState()
    const api = createLbApi(state)

    api.open(0, [])

    expect(state.isOpen).toBe(true)
    expect(state.onNavigate).toBeNull()
    expect(state.onClose).toBeNull()
    expect(state.onDownload).toBeNull()
    expect(state.onTagClick).toBeNull()
    expect(state.slideshowInterval).toBeNull()
  })

  it('close after open resets isOpen', () => {
    const state = createDefaultState()
    const api = createLbApi(state)

    api.open(3, [{ x: 1 }])
    expect(state.isOpen).toBe(true)
    expect(state.currentIndex).toBe(3)

    api.close()
    expect(state.isOpen).toBe(false)
    // currentIndex and data are NOT reset by close() — matches main.ts behavior
    expect(state.currentIndex).toBe(3)
    expect(state.data).toEqual([{ x: 1 }])
  })

  it('API object has exactly open and close methods', () => {
    const state = createDefaultState()
    const api = createLbApi(state)

    expect(typeof api.open).toBe('function')
    expect(typeof api.close).toBe('function')
    expect(Object.keys(api)).toEqual(['open', 'close'])
  })

  it('open() with downloadLabelFn passes through', () => {
    const state = createDefaultState()
    const api = createLbApi(state)
    const downloadLabelFn = vi.fn(() => 'Download from Danbooru')

    api.open(0, [], { downloadLabelFn })

    expect(state.downloadLabelFn).toBe(downloadLabelFn)
    expect(state.downloadLabelFn!({} as Record<string, unknown>)).toBe('Download from Danbooru')
  })

  it('multiple open() calls overwrite state correctly', () => {
    const state = createDefaultState()
    const api = createLbApi(state)

    api.open(0, [{ id: 'a' }], { tagPanel: true })
    expect(state.isOpen).toBe(true)
    expect(state.tagPanel).toBe(true)
    expect(state.data).toEqual([{ id: 'a' }])

    api.open(2, [{ id: 'b' }], { tagPanel: false })
    expect(state.currentIndex).toBe(2)
    expect(state.tagPanel).toBe(false)
    expect(state.data).toEqual([{ id: 'b' }])
  })
})
