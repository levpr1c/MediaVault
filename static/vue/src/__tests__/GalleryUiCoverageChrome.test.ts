/**
 * THE NUMBER THE CHROME NOW SAYS — `All` is a FILTER, and this is its gap.
 *
 * `GalleryCoreCoverage` proves the ACCOUNTING: `coverage.hidden` is 1688 of 3017
 * on the live corpus, read off the arrays. Nothing in the chrome said it, so a
 * reader who finished «45 pages» had no way to learn that 1688 files sit behind
 * the `Comics` chip. This suite is the other half: the gap is RENDERED, the
 * press goes to the comics SET the way the `Comics` pill does, and the marker
 * disappears in the two states where it would be a lie —
 *
 *   • `hidden === 0` (nothing is behind a chip at all), and
 *   • the hidden set is not exactly the comics population the endpoint
 *     advertises (`folderCounts.comics`), which is how the sidebar's client-side
 *     tag chips are caught without a second count: a tag narrows `matching`, so
 *     `hidden` grows past the comics total and the marker stays away.
 *
 * Geometry is NOT proven here: happy-dom has no layout engine. The measured
 * widths at 1440x900 and 390x844 live in the lane's report, not in this file.
 */

import { Storage } from 'happy-dom'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'

const PHONE_QUERY = '(max-width: 599.98px)'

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
 * Five rows: two comics sources (the only two the live DB has), three rows that
 * survive `folder=all`. `hidden` is therefore 2, and `folder_counts.comics` is
 * 2 too — the exact state in which the marker is allowed to speak.
 */
function corpus(): GalleryFile[] {
  return [
    item({ path: 'loose.jpg', name: 'loose.jpg', source_site: null }),
    item({ path: 'Downloads/rule34/a.jpg', name: 'a.jpg', source_site: 'rule34' }),
    item({ path: 'Downloads/x.jpg', name: 'x.jpg', source_site: null }),
    item({ path: 'Downloads/nhentai/n.jpg', name: 'n.jpg', source_site: 'nhentai' }),
    item({ path: 'Downloads/hentaichan/h.jpg', name: 'h.jpg', source_site: 'hentaichan' }),
  ]
}

function pageBody(rows: readonly GalleryFile[], comics: number): Record<string, unknown> {
  return {
    files: rows,
    total: rows.length,
    pages: 1,
    page: 1,
    per_page: 200,
    categories: {},
    // The endpoint's unfiltered tallies — the chips print these, and the marker
    // uses `comics` only to check that `hidden` is that population.
    folder_counts: { gallery: 1, downloads: 4, comics },
    site_counts: {},
    media_dir_set: true,
    current_folder: 'all',
    current_site: 'all',
  }
}

let wrapper: VueWrapper | null = null
let restoreMatchMedia: (() => void) | null = null

function stubFetch(body: Record<string, unknown>): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body })))
}

function mockMatchMedia(phone: boolean): void {
  const original = window.matchMedia
  window.matchMedia = vi.fn((query: string) => ({
    matches: phone && query === PHONE_QUERY,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
  restoreMatchMedia = () => {
    window.matchMedia = original
  }
}

/** Mount, then load through the store's own walk so coverage + counts are real. */
async function mountLoaded(
  component: typeof SettingsToolbar | typeof GalleryView,
  body: Record<string, unknown>,
): Promise<{ store: ReturnType<typeof useGalleryStore>; wrapper: VueWrapper }> {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(component, { attachTo: document.body, global: { plugins: [pinia] } })
  const store = useGalleryStore()
  await store.load()
  await nextTick()
  return { store, wrapper }
}

function toolbar(): VueWrapper {
  if (wrapper === null) throw new Error('nothing mounted')
  return wrapper
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage())
  setActivePinia(createPinia())
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  restoreMatchMedia?.()
  restoreMatchMedia = null
  vi.unstubAllGlobals()
})

describe('desktop strip · the folder segment states the gap', () => {
  it('renders `+N` from `coverage.hidden`, next to the folder group and outside it', async () => {
    stubFetch(pageBody(corpus(), 2))
    const { store } = await mountLoaded(SettingsToolbar, pageBody(corpus(), 2))

    expect(store.coverage).toEqual({ loaded: 5, matching: 3, hidden: 2 })

    const marker = toolbar().find('.gv-gap')
    expect(marker.exists()).toBe(true)
    expect(marker.text()).toBe('+2')
    // The press target is a real control, and it is NOT one of the four folder
    // values: `GalleryUiToolbarInline` counts that set at exactly four.
    expect(marker.attributes('type')).toBe('button')
    expect(marker.element.closest('[data-group]')).toBeNull()
    const folderGroup = toolbar().element.querySelector('.gv-group[data-group="folder"]')
    expect(folderGroup?.nextElementSibling?.classList.contains('gv-gap')).toBe(true)
    // The name is the existing catalogue word plus the number — no new copy.
    expect(marker.attributes('aria-label')).toBe('Comics +2')
  })

  it('performs the `Comics` pill’s press, and leaves with the gap it explained', async () => {
    stubFetch(pageBody(corpus(), 2))
    const { store } = await mountLoaded(SettingsToolbar, pageBody(corpus(), 2))

    await toolbar().find('.gv-gap').trigger('click')
    await nextTick()

    expect(store.folder).toBe('comics')
    expect(store.filtered).toHaveLength(2)
    // The marker's premise is gone (All is no longer the filter), so it is too.
    expect(toolbar().find('.gv-gap').exists()).toBe(false)
  })

  it('says nothing when `hidden === 0`', async () => {
    const rows = corpus().filter((row) => row.source_site !== 'nhentai' && row.source_site !== 'hentaichan')
    stubFetch(pageBody(rows, 0))
    const { store } = await mountLoaded(SettingsToolbar, pageBody(rows, 0))

    expect(store.coverage.hidden).toBe(0)
    expect(toolbar().find('.gv-gap').exists()).toBe(false)
  })

  it('stays away when another folder value is the filter, even with rows hidden', async () => {
    stubFetch(pageBody(corpus(), 2))
    const { store } = await mountLoaded(SettingsToolbar, pageBody(corpus(), 2))
    store.setFolder('gallery')
    await nextTick()

    expect(store.coverage.hidden).toBeGreaterThan(0)
    expect(toolbar().find('.gv-gap').exists()).toBe(false)
  })

  it('stays away when `hidden` is NOT the endpoint’s comics total — the tag-chip guard', async () => {
    // A tag chip narrows `matching`, so `hidden` overshoots the comics count.
    // The marker must not promise rows the `Comics` chip would not show.
    stubFetch(pageBody(corpus(), 4))
    const { store } = await mountLoaded(SettingsToolbar, pageBody(corpus(), 4))

    expect(store.coverage.hidden).toBe(2)
    expect(toolbar().find('.gv-gap').exists()).toBe(false)
  })
})

describe('phone chip row · the same number, one chip', () => {
  it('renders the gap as a 44-floor chip and presses the same action', async () => {
    mockMatchMedia(true)
    stubFetch(pageBody(corpus(), 2))
    const { store } = await mountLoaded(GalleryView, pageBody(corpus(), 2))

    const chip = toolbar().find('[data-testid="mobile-coverage"]')
    expect(chip.exists()).toBe(true)
    expect(chip.text()).toBe('+2')
    expect(chip.classes()).toContain('gvm__chip')
    // It rides the CONTROL row, next to the filter button — NOT the chip row,
    // whose six chips do not fit 340px and would push it onto a second line.
    expect(chip.element.closest('.gvm__row--chips')).toBeNull()
    // Since 2026-12-08 it rides the SEARCH row's own line, inside the search
    // block's `row-tail` slot (`.gsb-row`), immediately before the filter button —
    // the same place it held when the row's first control was a fake field.
    expect(chip.element.parentElement?.classList.contains('gsb-row')).toBe(true)
    expect(chip.element.nextElementSibling?.getAttribute('data-testid')).toBe('mobile-filters')
    expect(chip.attributes('aria-label')).toBe('Comics +2')

    await chip.trigger('click')
    await nextTick()

    expect(store.folder).toBe('comics')
    expect(toolbar().find('[data-testid="mobile-coverage"]').exists()).toBe(false)
  })

  it('renders nothing when `hidden === 0`', async () => {
    mockMatchMedia(true)
    const rows = corpus().filter((row) => row.source_site !== 'nhentai' && row.source_site !== 'hentaichan')
    stubFetch(pageBody(rows, 0))
    await mountLoaded(GalleryView, pageBody(rows, 0))

    expect(toolbar().find('[data-testid="mobile-coverage"]').exists()).toBe(false)
  })
})
