/**
 * THE SIDEBAR REFLECTS THE CURRENT PAGE (owner, 2026-12-26).
 *
 * ── THE RULE ─────────────────────────────────────────────────────────────────
 * On a page of 90 photos the tag panel lists the tags carried by THOSE rows and
 * each counter is a page-file count, not a database total. `GallerySidebar.vue`
 * feeds `sidebarGroups(store.paged, ...)`, so the store's current page slice
 * decides the groups, the heading totals and the chips. `GallerySidebarSearch`
 * uses the same `store.paged` counts for its tag and META suggestions (covered
 * by `GalleryUiSidebarMetaSearch.test.ts`).
 *
 * Selected tags stay usable: the filter chip row projects `store.selectedTags`
 * and still offers remove even when the filtered page is empty and the group
 * list has no rows. There is deliberately no fallback to `store.items`.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import GallerySidebar from '../mediavault/views/gallery/ui/GallerySidebar.vue'
import { resetCategoryMap } from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import { setSelection } from '@/shared/tagSelect'

function row(name: string, tags: string): GalleryFile {
  return {
    path: `gallery/${name}`,
    name,
    tags,
    type: 'image',
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000,
    source_site: null,
    fetched: true,
  }
}

function pad(index: number): string {
  return String(index).padStart(2, '0')
}

let wrapper: VueWrapper | null = null

function mountSidebar(
  items: readonly GalleryFile[],
  options: { page?: number; selected?: readonly string[] } = {},
): { store: ReturnType<typeof useGalleryStore> } {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({
    items,
    page: options.page ?? 1,
    perPage: 30,
    selectedTags: [...(options.selected ?? [])],
    query: '',
  })
  wrapper = mount(GallerySidebar, {
    attachTo: document.body,
    global: { plugins: [pinia] },
  })
  return { store }
}

function chipTags(): string[] {
  return (wrapper?.findAll('[data-testid="sidebar-chip"]') ?? []).map(
    (node) => node.attributes('data-tag') ?? '',
  )
}

function chipCount(tag: string): string {
  const node = wrapper
    ?.findAll('[data-testid="sidebar-chip"]')
    .find((chip) => chip.attributes('data-tag') === tag)
  return node?.find('.gv-chip-count').text() ?? ''
}

function headingText(): string {
  return wrapper?.find('[data-testid="sidebar-heading"]').text() ?? ''
}

beforeEach(() => {
  window.localStorage?.clear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  resetCategoryMap()
  setSelection([])
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  setSelection([])
  vi.unstubAllGlobals()
  resetCategoryMap()
})

describe('sidebar groups · current page only', () => {
  const page1 = Array.from({ length: 30 }, (_, i) => row(`a-${pad(i)}.jpg`, 'shared_tag,page_one_tag'))
  const page2 = Array.from({ length: 5 }, (_, i) => row(`b-${pad(i)}.jpg`, 'shared_tag,page_two_tag'))

  it('shows page-1 tags with page-1 counts, never the library vocabulary', () => {
    mountSidebar([...page1, ...page2], { page: 1 })

    expect(chipTags().sort()).toEqual(['page_one_tag', 'shared_tag'])
    expect(chipCount('page_one_tag')).toBe('(30)')
    expect(chipCount('shared_tag')).toBe('(30)')
    // Both tags present on page 1, not the library's third tag.
    expect(headingText()).toBe('general (2)')
    expect(chipTags()).not.toContain('page_two_tag')
  })

  it('follows a page change to the second page', async () => {
    const { store } = mountSidebar([...page1, ...page2], { page: 1 })

    store.setPage(2)
    await wrapper?.vm.$nextTick()

    expect(chipTags().sort()).toEqual(['page_two_tag', 'shared_tag'])
    expect(chipCount('page_two_tag')).toBe('(5)')
    expect(chipCount('shared_tag')).toBe('(5)')
    expect(chipTags()).not.toContain('page_one_tag')
    expect(headingText()).toBe('general (2)')
  })
})

describe('sidebar groups · the 15-chip cap', () => {
  it('shows 15 chips and folds a 16th tag into the «+1» line', () => {
    const items = Array.from({ length: 16 }, (_, i) => row(`c-${pad(i)}.jpg`, `tag_${pad(i)}`))
    mountSidebar(items, { page: 1 })

    expect(chipTags()).toHaveLength(15)
    expect(headingText()).toBe('general (16)')
    const more = wrapper?.find('[data-testid="sidebar-more"]')
    expect(more?.exists()).toBe(true)
    expect(more?.text()).toMatch(/\+\s*1/)
  })
})

describe('sidebar groups · selected filters survive an empty page', () => {
  it('shows the empty line for no group rows, keeps the filter text editable, and recovers', async () => {
    const items = [row('a.jpg', 'kept_tag'), row('b.jpg', 'other_tag')]
    const { store } = mountSidebar(items, { selected: ['ghost_tag'] })

    // `ghost_tag` filters every row out: page is empty, so groups are empty.
    expect(wrapper?.find('[data-testid="sidebar-empty"]').exists()).toBe(true)
    expect(chipTags()).toEqual([])

    // The search field still shows the filter text, so the filter is not lost.
    const field = wrapper?.find('[data-testid="sidebar-search"]')
    expect((field?.element as HTMLTextAreaElement).value).toBe('ghost_tag')

    store.toggleTag('ghost_tag')
    await wrapper?.vm.$nextTick()

    expect(store.selectedTags).toEqual([])
    expect((field?.element as HTMLTextAreaElement).value).toBe('')
    expect(wrapper?.find('[data-testid="sidebar-empty"]').exists()).toBe(false)
    expect(chipTags().sort()).toEqual(['kept_tag', 'other_tag'])
  })
})
