/**
 * THE COMICS AXIS IN THE FOLDER FILTER (owner, 2026-11-04).
 *
 * Two complaints, one seam. «В галерее показываются кадры из комиксов, хотя я не
 * выбирал комиксы» is the FIRST one: comic frames must not appear until the
 * `Comics` chip is on. «Кнопки по центру» is the second, and it is a stylesheet
 * contract rather than behaviour, so it is pinned at the bottom of this file.
 *
 * ── WHAT MAKES A ROW A COMIC ──────────────────────────────────────────────────
 * `source_site` membership in `COMICS_SOURCE_IDS` — the client's mirror of the
 * backend's `sources.registry.comics_source_ids()`. `tests/test_gallery_comics_folder.py`
 * holds the two lists equal, so this suite can treat the constant as given and
 * spend its assertions on BEHAVIOUR:
 *
 *   • `All` = everything that is NOT a comics source. Not "everything".
 *   • `Gallery` / `Downloads` also exclude comics rows, so the four chips are
 *     mutually exclusive and no chip double-counts another.
 *   • `Comics` = exactly the comics rows, and nothing else reaches them.
 *   • A NULL `source_site` is NOT comics. That is 1810 of the 2832 live rows and
 *     it must keep behaving exactly as it did before this change — which is why
 *     it is asserted from several directions below rather than once.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  COMICS_SOURCE_IDS,
  FOLDER_FILTERS,
  PREFS_STORAGE_KEY,
  PREFS_VERSION,
  readPrefs,
} from '../mediavault/views/gallery/core/store/prefs'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration } from './galleryCss'

/** One page of the real endpoint, empty. `load()` runs from the store's setup body. */
const EMPTY_RESPONSE = {
  files: [],
  total: 0,
  pages: 1,
  page: 1,
  per_page: 200,
  categories: {},
  folder_counts: {},
  site_counts: {},
  media_dir_set: true,
  current_folder: 'all',
  current_site: 'all',
}

function item(overrides: Partial<GalleryFile> = {}): GalleryFile {
  return {
    path: 'a.jpg',
    name: 'a.jpg',
    tags: '',
    type: 'image',
    width: 100,
    height: 100,
    mtime: 1_700_000_000,
    source_site: null,
    fetched: false,
    ...overrides,
  }
}

/**
 * Five rows, one per case that matters: a NULL-site gallery row, a NULL-site
 * downloads row, a gallery-source downloads row, and one row from EACH comics
 * source — so a chip that only ever learned one id fails here.
 */
function corpus(): GalleryFile[] {
  return [
    item({ path: 'loose.jpg', name: 'loose.jpg', source_site: null }),
    item({ path: 'Downloads/rule34/a.jpg', name: 'a.jpg', source_site: 'rule34' }),
    item({ path: 'Downloads/nhentai/n.jpg', name: 'n.jpg', source_site: 'nhentai' }),
    item({ path: 'Downloads/hentaichan/h.jpg', name: 'h.jpg', source_site: 'hentaichan' }),
    item({ path: 'Downloads/x.jpg', name: 'x.jpg', source_site: null }),
  ]
}

function named(rows: readonly GalleryFile[]): string[] {
  return rows.map((row) => row.path)
}

function localised(key: 'en' | 'ru'): string {
  const path = join(import.meta.dirname, '..', 'i18n', 'locales', `${key}.json`)
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
    mv: { gallery: Record<string, string> }
  }
  return parsed.mv.gallery['folderComics'] ?? ''
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  // Same reason as `GalleryCoreStore`: vitest + happy-dom 16 installs no usable
  // `localStorage`, and the store's real read/write path is half of what this
  // suite checks.
  vi.stubGlobal('localStorage', new Storage())
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ ...EMPTY_RESPONSE }) })),
  )
  setActivePinia(createPinia())
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

/** Mount first, then ask for the store — the mount creates this test's Pinia. */
function mountToolbar(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(SettingsToolbar, { attachTo: document.body, global: { plugins: [pinia] } })
  return wrapper
}

function storeWith(rows: readonly GalleryFile[]) {
  const store = useGalleryStore()
  store.$patch({ items: rows })
  return store
}

describe('the offered vocabulary', () => {
  it('is All / Gallery / Downloads / Comics, in that order', () => {
    expect([...FOLDER_FILTERS]).toEqual(['all', 'gallery', 'downloads', 'comics'])
  })

  it('declares the comics ids as a sorted, duplicate-free list', () => {
    // Sorted, because the backend builds its placeholders from a sorted set and
    // the parity test compares the two by value; a reordered literal would pass
    // that test and still make this list a second, drifting opinion.
    expect([...COMICS_SOURCE_IDS]).toEqual([...COMICS_SOURCE_IDS].sort())
    expect(new Set(COMICS_SOURCE_IDS).size).toBe(COMICS_SOURCE_IDS.length)
    expect(COMICS_SOURCE_IDS.length).toBeGreaterThan(0)
  })
})

describe('folder=all — «everything that is NOT comics»', () => {
  it('is the default, and it hides both comics sources', () => {
    const store = storeWith(corpus())

    // The default is what a reader who has never touched this control sees, and
    // it is the whole defect: comic frames were in it.
    expect(store.folder).toBe('all')
    expect(named(store.filtered)).toEqual([
      'loose.jpg',
      'Downloads/rule34/a.jpg',
      'Downloads/x.jpg',
    ])
  })

  it('keeps NULL `source_site` rows — 1810 of the live rows behave as they always did', () => {
    const store = storeWith(corpus())

    store.setFolder('all')

    const kept = store.filtered.map((row) => row.source_site)
    expect(kept).toContain(null)
    expect(kept).not.toContain('nhentai')
    expect(kept).not.toContain('hentaichan')
    expect(store.filtered).toHaveLength(3)
  })

  it('is a real stored value, not just the absence of a filter', () => {
    const store = storeWith(corpus())

    store.setFolder('comics')
    store.setFolder('all')

    expect(store.folder).toBe('all')
    expect(named(store.filtered)).not.toContain('Downloads/nhentai/n.jpg')
  })
})

describe('folder=comics — exactly the comics rows', () => {
  it('returns both comics sources and nothing else', () => {
    const store = storeWith(corpus())

    store.setFolder('comics')

    expect(named(store.filtered)).toEqual([
      'Downloads/nhentai/n.jpg',
      'Downloads/hentaichan/h.jpg',
    ])
  })

  it('is decided by `source_site`, never by the path', () => {
    const store = storeWith([
      // A path that LOOKS like a comic pack but carries no comics source: it is
      // an ordinary download now. The old path-`LIKE` rule would have caught it.
      item({ path: 'Downloads/nhentai/plain.jpg', name: 'plain.jpg', source_site: null }),
      // …and a comics row that is not under a comics-looking folder.
      item({ path: 'Downloads/rule34/c.jpg', name: 'c.jpg', source_site: 'nhentai' }),
    ])

    store.setFolder('comics')

    expect(named(store.filtered)).toEqual(['Downloads/rule34/c.jpg'])
  })
})

describe('the path chips exclude comics too, so the four chips are disjoint', () => {
  it('`gallery` and `downloads` never reach a comics row', () => {
    const store = storeWith(corpus())

    store.setFolder('gallery')
    expect(named(store.filtered)).toEqual(['loose.jpg'])

    store.setFolder('downloads')
    expect(named(store.filtered)).toEqual(['Downloads/rule34/a.jpg', 'Downloads/x.jpg'])
  })

  it('multi-select composes without overlapping: downloads + comics is the whole downloads side', () => {
    const store = storeWith(corpus())

    store.setFolder('comics')
    store.toggleFolder('downloads')

    expect(store.folder).toBe('comics,downloads')
    expect(named(store.filtered).sort()).toEqual([
      'Downloads/hentaichan/h.jpg',
      'Downloads/nhentai/n.jpg',
      'Downloads/rule34/a.jpg',
      'Downloads/x.jpg',
    ])
  })

  it('toggling comics on and off returns to All, the sentinel the chips start from', () => {
    const store = storeWith(corpus())

    store.toggleFolder('comics')
    expect(store.folder).toBe('comics')

    store.toggleFolder('comics')
    expect(store.folder).toBe('all')
  })

  it('resets the page to 1, like every other filter-ish setter', () => {
    const store = storeWith(corpus())

    store.setPage(2)
    store.setFolder('comics')

    expect(store.page).toBe(1)
  })
})

describe('the chip persists, through the same `oneOf(...) ?? fallback` guard', () => {
  it('writes the value into the envelope', () => {
    const store = storeWith(corpus())

    store.setFolder('comics')

    const stored = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) ?? '{}') as {
      v?: number
      folder?: string
    }
    expect(stored.v).toBe(PREFS_VERSION)
    expect(stored.folder).toBe('comics')
  })

  it('reads it back, and rejects anything outside the vocabulary', () => {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ v: PREFS_VERSION, folder: 'comics' }))
    expect(readPrefs().folder).toBe('comics')

    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ v: PREFS_VERSION, folder: 'nhentai' }))
    // A stored value this build does not offer costs that field its value and
    // nothing else — and it must NOT be read as a folder name.
    expect(readPrefs().folder).toBe('all')
  })
})

describe('the toolbar renders the fourth chip', () => {
  /**
   * The PILLS, not every button in the group. Since 2026-11-14 `folder` is a
   * DISCLOSURE like `site`/`sort`/`per-page`: the group holds a trigger that prints
   * `Folder: All` plus the four pills it unfolds, and the trigger is a `button` with
   * `data-group="folder"` of its own. A bare `group.querySelectorAll('button')` now
   * reads the trigger first, which is why both lists below are scoped to the cell.
   */
  function folderPills(group: Element): HTMLButtonElement[] {
    return [...group.querySelectorAll<HTMLButtonElement>('.gv-expand .gv-btn')]
  }

  it('is a Comics pill in the folder group, after Downloads', () => {
    mountToolbar()

    const group = (wrapper?.element as Element).querySelector('.gv-group[data-group="folder"]')
    expect(group).not.toBeNull()
    expect(folderPills(group!).map((b) => b.dataset['value'])).toEqual([
      'all',
      'gallery',
      'downloads',
      'comics',
    ])
    // The trigger is the collapsed readout and shows the value, never the count —
    // the counts are ~140px the row cannot spend on a control nobody is choosing
    // between (see `folderValueLabel`). It still names its axis.
    const trigger = group!.querySelector('.gv-trigger')!
    expect(trigger.querySelector('.gv-axis')?.textContent?.trim()).toBe('Folder')
    expect(trigger.querySelector('.gv-trigger__value')?.textContent?.trim()).toBe('All')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('labels it from `mv.gallery.folderComics`, which exists in BOTH locales', () => {
    const labels = folderPills(
      mountToolbar().element.querySelector('.gv-group[data-group="folder"]')!,
    ).map((b) => b.textContent?.trim())

    // Both catalogues carry the key (the parity suite holds the two key sets
    // identical; this is the gallery's own read of it), and the rendered chip is
    // the English one because the shared i18n instance resolves `en` here.
    expect(localised('en')).toBe('Comics')
    expect(localised('ru')).toBe('Комиксы')
    expect(labels).toEqual(['All', 'Gallery', 'Downloads', 'Comics'])
  })


  it('presses it, and the store follows — the chip IS the filter', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()
    const comics = view.element.querySelector(
      '[data-group="folder"] button[data-value="comics"]',
    ) as HTMLButtonElement

    comics.click()
    await view.vm.$nextTick()

    expect(store.folder).toBe('comics')
    expect(comics.getAttribute('aria-pressed')).toBe('true')
    expect(
      view.element.querySelector('[data-group="folder"] button[data-value="all"]')?.getAttribute('aria-pressed'),
    ).toBe('false')
  })

  it('shows the endpoint\'s own count on the badge when there is one', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ ...EMPTY_RESPONSE, folder_counts: { comics: 488 } }),
      })),
    )
    const view = mountToolbar()
    const store = useGalleryStore()

    // `loadStarted` is MODULE-scoped, so the setup body's `load()` has already
    // fired for this module — the count only lands if it is driven here.
    await store.load()
    await view.vm.$nextTick()

    expect(store.folderCounts['comics']).toBe(488)
    expect(
      view.element.querySelector('[data-group="folder"] button[data-value="comics"]')?.textContent?.trim(),
    ).toBe('Comics (488)')
  })
})

describe('the control groups are centred, the sidebar toggle is not moved', () => {
  const toolbarCss = readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'SettingsToolbar.css'),
    'utf8',
  )
  const chromeCss = readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'GalleryChrome.css'),
    'utf8',
  )

  it('centres the strip with `safe center`, so overflow still starts at the first group', () => {
    // Plain `center` inside a scroll container (`overflow-x: auto`) puts the
    // leading edge of the overflowing content beyond the scrollport's origin,
    // where it is unreachable. `safe` is what keeps the centring a fits-time
    // behaviour instead of a scroll regression.
    expect(declaration(cssBlock(toolbarCss, '.gv-toolbar'), 'justify-content')).toBe('safe center')
  })

  it('does not centre the PANEL, so the toggle stays at the left edge', () => {
    // The frame holds the toggle and the strip. Its `justify-content` must stay
    // undeclared: any centring here would move the toggle, which is exactly what
    // was not asked for.
    const panel = cssBlock(chromeCss, '.gv-chrome__panel')
    expect(declaration(panel, 'justify-content')).toBeNull()
    expect(declaration(panel, 'display')).toBe('flex')
    expect(declaration(panel, 'align-items')).toBe('center')
  })

  it('cap nothing — no `max-width` on the strip or the frame', () => {
    for (const sheet of [toolbarCss, chromeCss]) {
      expect(declaration(cssBlock(sheet, '.gv-toolbar'), 'max-width')).toBeNull()
      expect(declaration(cssBlock(sheet, '.gv-chrome'), 'max-width')).toBeNull()
      expect(declaration(cssBlock(sheet, '.gv-chrome__panel'), 'max-width')).toBeNull()
    }
  })

  it('keeps the narrow-width behaviour it had: one row, scrolling, never wrapping', () => {
    // `justify-content` must not have been bought with a wrap or a second line.
    const strip = cssBlock(toolbarCss, '.gv-toolbar')
    expect(declaration(strip, 'flex-wrap')).toBeNull()
    expect(declaration(strip, 'overflow-x')).toBe('auto')
    expect(declaration(strip, 'min-width')).toBe('0')
  })
})
