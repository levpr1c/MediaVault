import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildGalleryTagsByCategory,
  getGalleryCatList,
  getGalleryTagCategory,
  isVideoItem,
  mediaUrlFor,
  openGalleryLightbox,
  resetLightboxCategoryCache,
  toLightboxItems,
} from '../mediavault/components/gallery/useLightboxBridge'
/* `attachVideoPreview` + `VIDEO_PREVIEW_CLASS` and their two describes were
 * deleted with the dead half of the bridge (2026-11-09): the ported legacy
 * hover-preview path had zero production callers — the live gallery uses
 * `views/gallery/core/preview/use-hover-preview.ts` — so the only thing keeping
 * it alive was this suite. Nothing else in the file was about that path. */
/* The row type lives with the wire contract, not in the store: the stage-1
 * rewrite replaced the old composable store's `GalleryItem` with `GalleryFile`
 * in `core/types.ts` (`src/app/schemas.py:11-21`). The bridge module aliases it
 * the same way (`useLightboxBridge.ts:27`), so this suite does too — the alias
 * keeps every `GalleryItem` reference below untouched. */
import type { GalleryFile as GalleryItem } from '../mediavault/views/gallery/core/types'

/* ═══════════════════════════════════════════════════════════════
 * useLightboxBridge — W2-T11 (FlowGrid → window.Lb + hover preview).
 * Pure fns unit-tested; preview DOM via real dispatch (jsdom/happy-dom);
 * IntersectionObserver is absent in test env — bridge guards it.
 * ═══════════════════════════════════════════════════════════════ */

function item(over: Partial<GalleryItem> = {}): GalleryItem {
  return {
    path: 'gallery/a.jpg',
    name: 'a.jpg',
    tags: 'cat',
    type: 'image',
    width: 100,
    height: 200,
    mtime: 1700000001,
    /* `source_site` is `| null` on the wire (`schemas.py:15`) and `fetched` is
     * the endpoint's computed flag (`media_gallery.py:153`). Neither existed on
     * the old store's row; both are required by the new contract, and nothing
     * in this suite asserts on either — they are here so the fixture is a real
     * `GalleryFile` rather than a structural subset of one. */
    source_site: null,
    fetched: false,
    ...over,
  }
}

describe('isVideoItem (legacy gallery.js:383-385 parity)', () => {
  it('detects video by extension', () => {
    // `type: 'image'` on all three, on purpose: it is the CONTRADICTORY value,
    // so the assertion proves the extension wins over the column rather than
    // merely agreeing with it. It was `''` before the stage-1 type swap, which
    // `core/types.ts:39` narrows to `MediaType = 'image' | 'video'` — the old
    // value no longer type-checks, and no real row can carry it either.
    expect(isVideoItem(item({ name: 'clip.mp4', type: 'image' })).valueOf()).toBe(true)
    expect(isVideoItem(item({ name: 'clip.WEBM', type: 'image' })).valueOf()).toBe(true)
    expect(isVideoItem(item({ name: 'clip.mkv', type: 'image' })).valueOf()).toBe(true)
  })

  it('falls back to item.type', () => {
    expect(isVideoItem(item({ name: 'noext', type: 'video' })).valueOf()).toBe(true)
    expect(isVideoItem(item({ name: 'pic.jpg', type: 'image' })).valueOf()).toBe(false)
  })
})

describe('mediaUrlFor', () => {
  it('builds /api/media?path= with encoding', () => {
    expect(mediaUrlFor('a/b c.mp4')).toBe('/api/media?path=' + encodeURIComponent('a/b c.mp4'))
  })
})

describe('toLightboxItems', () => {
  it('maps path/name/tags + W×H, null dims become undefined', () => {
    // `null` dims are a REAL wire state, not a hypothetical: `schemas.py:16-17`
    // types `width`/`height` as `int | None = None`, so Pydantic serialises
    // JSON `null`. The ported `core/types.ts:41-43` narrows the TS side to
    // plain `number` (the mockup only ever saw numbers), so the cast is the
    // honest way to keep exercising `toLightboxItems`' `?? undefined`
    // (`useLightboxBridge.ts:55-56`), which exists for exactly this row.
    const out = toLightboxItems([
      item(),
      item({ path: 'g/b.mp4', name: 'b.mp4', width: null as unknown as number, height: null as unknown as number }),
    ])
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ path: 'gallery/a.jpg', name: 'a.jpg', tags: 'cat', width: 100, height: 200 })
    expect(out[1]).toMatchObject({ path: 'g/b.mp4', name: 'b.mp4' })
    expect(out[1]!.width).toBeUndefined()
    expect(out[1]!.height).toBeUndefined()
  })

  it('carries `rating` through, because the lightbox answers the SFW question itself', () => {
    // Живой баг (владелец, 2026-11-22): «открываю файл с sfw пометкой — в
    // лайтбоксе он почему-то скрыт». Причина ровно здесь: маппинг не копировал
    // `rating`, а `Lightbox.vue` спрашивает `isSfwMasked(path, 'lightbox', rating)`,
    // который на отсутствующем значении падает ЗАКРЫТО — и плашка появлялась на
    // `general`/`sensitive`, которые стена только что показывала открытыми.
    const out = toLightboxItems([
      item({ rating: 'general' }),
      item({ path: 'g/b.jpg', rating: 'sensitive' }),
      item({ path: 'g/c.jpg', rating: 'explicit' }),
      item({ path: 'g/d.jpg', rating: null }),
    ])
    expect(out[0]!.rating).toBe('general')
    expect(out[1]!.rating).toBe('sensitive')
    expect(out[2]!.rating).toBe('explicit')
    // `null` остаётся `null`: «не классифицировали» — это не «безопасно»,
    // и подменять его на `general` здесь нельзя (иначе fail-closed станет
    // fail-open ровно на неразмеченных строках).
    expect(out[3]!.rating).toBeNull()
  })
})

describe('openGalleryLightbox', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('opens at the clicked index with gv opts (mediaUrlFn/nameFn/onSearchByTag)', () => {
    const open = vi.fn()
    vi.stubGlobal('Lb', undefined)
    Object.defineProperty(window, 'Lb', { value: { open }, configurable: true, writable: true })
    // Hermetic: the bridge warms GET /api/categories on open.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const onSearchByTag = vi.fn()
    const rows = [item(), item({ path: 'g/b.mp4', name: 'b.mp4', tags: 'dog' })]

    openGalleryLightbox(rows, rows[1]!, { canTag: false, onSearchByTag })

    expect(open).toHaveBeenCalledTimes(1)
    const [idx, data, opts] = open.mock.calls[0] as [number, { path: string }[], Record<string, unknown>]
    expect(idx).toBe(1)
    expect(data.map((d) => d.path)).toEqual(['gallery/a.jpg', 'g/b.mp4'])
    expect(opts['prefix']).toBe('gv')
    expect(opts['tagPanel']).toBe(true)
    expect(opts['onSaveTags']).toBeUndefined() // no tag perm → UX-hidden
    const mediaUrlFn = opts['mediaUrlFn'] as (p: string) => string
    expect(mediaUrlFn('x/y.mp4')).toBe(mediaUrlFor('x/y.mp4'))
    const nameFn = opts['nameFn'] as (f: { name?: string; path: string }) => string
    expect(nameFn({ name: 'b.mp4', path: 'g/b.mp4' })).toBe('b.mp4')
    const cb = opts['onSearchByTag'] as (t: string) => void
    cb('dog')
    expect(onSearchByTag).toHaveBeenCalledWith('dog')
  })

  it('wires onSaveTags → POST /api/save_file when canTag', async () => {
    const open = vi.fn()
    Object.defineProperty(window, 'Lb', { value: { open }, configurable: true, writable: true })
    const fetchMock = vi.fn().mockResolvedValue({ json: () => Promise.resolve({ ok: true }) })
    vi.stubGlobal('fetch', fetchMock)

    openGalleryLightbox([item()], item(), { canTag: true, onSearchByTag: () => {} })

    const opts = open.mock.calls[0]![2] as Record<string, unknown>
    const onSaveTags = opts['onSaveTags'] as (p: string, t: string) => Promise<{ ok?: boolean }>
    expect(onSaveTags).toBeDefined()
    await expect(onSaveTags('gallery/a.jpg', 'cat, cute')).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/save_file',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ path: 'gallery/a.jpg', tags: 'cat, cute', source: 'tag_editor' }),
      }),
    )
  })

  it('falls back to index 0 for unknown items and no-ops without window.Lb', () => {
    const open = vi.fn()
    Object.defineProperty(window, 'Lb', { value: { open }, configurable: true, writable: true })
    // Hermetic: the bridge warms GET /api/categories on open.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    openGalleryLightbox([item()], item({ path: 'missing.jpg', name: 'missing.jpg' }), {
      canTag: false,
      onSearchByTag: () => {},
    })
    expect(open.mock.calls[0]![0]).toBe(0)

    Object.defineProperty(window, 'Lb', { value: undefined, configurable: true, writable: true })
    expect(() =>
      openGalleryLightbox([item()], item(), { canTag: false, onSearchByTag: () => {} }),
    ).not.toThrow()
  })
})

describe('openGalleryLightbox category wiring (gallery → Lb grouped tags)', () => {
  const CATS = {
    categories: [
      { name: 'copyright', color: '#4488ff' },
      { name: 'character', color: '#44cc44' },
      { name: 'artist', color: '#ff4444' },
    ],
    cat_colors: { copyright: '#4488ff', character: '#44cc44', artist: '#ff4444' },
    cat_map: {
      brawl_stars: 'copyright',
      'shelly_(brawl_stars)': 'character',
      znixye: 'artist',
    },
  }

  beforeEach(() => {
    resetLightboxCategoryCache()
  })

  afterEach(() => {
    resetLightboxCategoryCache()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function stubLbOpen(): ReturnType<typeof vi.fn> {
    const open = vi.fn()
    Object.defineProperty(window, 'Lb', { value: { open }, configurable: true, writable: true })
    return open
  }

  it('passes getCatListFn/getTagCategoryNameFn through Lb.open opts', () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => CATS })))
    const open = stubLbOpen()

    openGalleryLightbox([item()], item(), { canTag: false, onSearchByTag: () => {} })

    expect(open).toHaveBeenCalledTimes(1)
    const opts = open.mock.calls[0]![2] as Record<string, unknown>
    expect(typeof opts['getCatListFn']).toBe('function')
    expect(typeof opts['getTagCategoryNameFn']).toBe('function')
    // Pre-fetch: flat, never throws (today's behavior until the GET lands).
    expect((opts['getCatListFn'] as () => unknown[])()).toEqual([])
    expect((opts['getTagCategoryNameFn'] as (t: string) => string)('brawl_stars')).toBe('')
  })

  it('serves server-verbatim colors + cat_map after one cached GET', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/categories')) {
        return { ok: true, json: async () => CATS }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    const open = stubLbOpen()
    const rows = [item()]

    openGalleryLightbox(rows, rows[0]!, { canTag: false, onSearchByTag: () => {} })
    openGalleryLightbox(rows, rows[0]!, { canTag: false, onSearchByTag: () => {} })

    await vi.waitFor(() => {
      expect(getGalleryCatList()).toHaveLength(3)
    })
    const catCalls = fetchMock.mock.calls.filter((args) =>
      String(args[0]).includes('/api/categories'),
    )
    expect(catCalls).toHaveLength(1)
    expect(getGalleryCatList()).toEqual(CATS.categories)
    expect(getGalleryTagCategory('brawl_stars')).toBe('copyright')
    expect(getGalleryTagCategory('shelly_(brawl_stars)')).toBe('character')
    expect(getGalleryTagCategory('znixye')).toBe('artist')
    expect(getGalleryTagCategory('unknown_tag')).toBe('')
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('offline fetch failure degrades to flat (never throws, never blocks open)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('down')
      }),
    )
    const open = stubLbOpen()

    expect(() =>
      openGalleryLightbox([item()], item(), { canTag: false, onSearchByTag: () => {} }),
    ).not.toThrow()
    expect(open).toHaveBeenCalledTimes(1)

    // Settles (no retry storm): empty state → the panel renders flat.
    await vi.waitFor(() => {
      expect(getGalleryCatList()).toEqual([])
    })
    expect(getGalleryTagCategory('brawl_stars')).toBe('')
  })

  it('cat_colors shape (no categories array) builds the list verbatim', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ cat_colors: { meta: '#999999' }, cat_map: { photo: 'meta' } }),
      })),
    )
    stubLbOpen()

    openGalleryLightbox([item()], item(), { canTag: false, onSearchByTag: () => {} })

    await vi.waitFor(() => {
      expect(getGalleryCatList()).toEqual([{ name: 'meta', color: '#999999' }])
    })
    expect(getGalleryTagCategory('photo')).toBe('meta')
  })

  it('toLightboxItems attaches _tagsByCategory when the cache is warm', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => CATS })))
    stubLbOpen()
    const rows = [item({ tags: 'znixye, brawl_stars, photo, shelly_(brawl_stars)' })]
    openGalleryLightbox(rows, rows[0]!, { canTag: false, onSearchByTag: () => {} })
    await vi.waitFor(() => {
      expect(getGalleryCatList()).toHaveLength(3)
    })

    const out = toLightboxItems(rows)
    // Server categories order, unknowns under 'uncategorized' (panel contract).
    expect(out[0]!._tagsByCategory).toEqual({
      copyright: ['brawl_stars'],
      character: ['shelly_(brawl_stars)'],
      artist: ['znixye'],
      uncategorized: ['photo'],
    })
  })

  it('cold open back-fills _tagsByCategory onto __lbState.data when the GET lands', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => CATS })))
    stubLbOpen()
    const openRows = [{ path: 'gallery/a.jpg', tags: 'brawl_stars, photo' }]
    ;(window as unknown as { __lbState?: unknown }).__lbState = { data: openRows }

    openGalleryLightbox([item()], item(), { canTag: false, onSearchByTag: () => {} })

    await vi.waitFor(() => {
      expect(
        (openRows[0] as unknown as { _tagsByCategory?: Record<string, string[]> })._tagsByCategory,
      ).toEqual({ copyright: ['brawl_stars'], uncategorized: ['photo'] })
    })
    delete (window as unknown as { __lbState?: unknown }).__lbState
  })

  it('never clobbers an existing _tagsByCategory (ContentSearch owns it)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => CATS })))
    stubLbOpen()
    const owned = { path: 'cs.jpg', tags: 'brawl_stars', _tagsByCategory: { artist: ['a'] } }
    ;(window as unknown as { __lbState?: unknown }).__lbState = { data: [owned] }

    openGalleryLightbox([item()], item(), { canTag: false, onSearchByTag: () => {} })

    await vi.waitFor(() => {
      expect(getGalleryCatList()).toHaveLength(3)
    })
    expect(owned._tagsByCategory).toEqual({ artist: ['a'] })
    delete (window as unknown as { __lbState?: unknown }).__lbState
  })
})

describe('buildGalleryTagsByCategory', () => {
  const MAP = { brawl_stars: 'copyright', znixye: 'artist' }
  const ORDER = ['copyright', 'character', 'artist']

  it('groups by map in server order, unknowns to uncategorized', () => {
    expect(buildGalleryTagsByCategory('znixye, brawl_stars, photo', MAP, ORDER)).toEqual({
      copyright: ['brawl_stars'],
      artist: ['znixye'],
      uncategorized: ['photo'],
    })
  })

  it('returns undefined for empty tags or an empty map (panel keeps flat)', () => {
    expect(buildGalleryTagsByCategory('', MAP, ORDER)).toBeUndefined()
    expect(buildGalleryTagsByCategory('brawl_stars', {}, ORDER)).toBeUndefined()
  })
})
