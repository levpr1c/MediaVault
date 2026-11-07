import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed, ref } from 'vue'
import i18n from '../i18n'
import FilesTab from '../content-mgmt/components/tabs/FilesTab.vue'
import type { CategoryVm } from '../content-mgmt/components/tabs/tab-types'
import type { GalleryFile, UseFileFiltersReturn } from '../content-mgmt/composables/useFileFilters'

/* GAP-2: FilesTab 4-chip preview uses server-verbatim colors (shell's
 * /api/categories list via displayTags); lightbox open attaches
 * _tagsByCategory + cat fns so the panel groups instead of flattening.
 * Server colors are off-palette (#0a0b0c) to prove verbatim reuse. */

const MasonryWallStub = {
  name: 'MasonryWall',
  props: { items: { type: Array, required: true } },
  template: '<div class="masonry-stub"><template v-for="(it, i) in items" :key="i"><slot :item="it" /></template></div>',
}

function makeFile(over: Partial<GalleryFile> = {}): GalleryFile {
  return {
    path: '/media/a.jpg',
    name: 'a.jpg',
    tags: 'picasso, sky',
    type: 'image',
    width: 800,
    height: 600,
    mtime: 1700000001,
    fetched: true,
    ...over,
  }
}

function makeFilters(files: GalleryFile[]): UseFileFiltersReturn {
  return {
    fileSearch: ref(''),
    noTagsOnly: ref(false),
    sortBy: ref('name'),
    page: ref(1),
    pageSize: ref(30),
    thumbSize: ref('M'),
    files: ref(files),
    total: ref(files.length),
    totalPages: ref(1),
    loading: ref(false),
    loadError: ref(''),
    thumbWidth: computed(() => 360),
    pageNumbers: computed(() => [{ type: 'page', value: 1 }]),
    fetchGallery: async () => {},
    fetchUntaggedTotal: async () => 0,
    goToPage: () => {},
    changeSort: () => {},
    changePageSize: () => {},
    changeThumbSize: () => {},
    loadPrefs: () => {},
  }
}

const SERVER_CATS: CategoryVm[] = [
  { name: 'artist', color: '#0a0b0c', members: ['picasso'] },
  { name: 'general', color: '#0d0e0f', members: ['sky'] },
]

function mountTab(
  files: GalleryFile[],
  displayTags: CategoryVm[] = SERVER_CATS,
  tagCategoryMap: Record<string, string> = { picasso: 'artist', sky: 'general' },
): VueWrapper {
  return mount(FilesTab, {
    props: {
      filters: makeFilters(files),
      displayTags,
      tagCategoryMap,
      noTagsCount: 0,
      dragTag: '',
    },
    global: { plugins: [i18n], stubs: { MasonryWall: MasonryWallStub } },
    attachTo: document.body,
  })
}

let lbOpen: ReturnType<typeof vi.fn>

beforeEach(() => {
  lbOpen = vi.fn()
  Object.defineProperty(window, 'Lb', { value: { open: lbOpen }, configurable: true, writable: true })
  document.body.innerHTML = ''
})

afterEach(() => {
  Object.defineProperty(window, 'Lb', { value: undefined, configurable: true, writable: true })
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GAP-2 FilesTab preview chips', () => {
  it('chip color is server-verbatim (displayTags color, not the local map)', async () => {
    const w = mountTab([makeFile()])
    await flushPromises()
    const chips = w.findAll('.tm-card-chips .cm-chip')
    expect(chips.length).toBeGreaterThan(0)
    const picasso = chips.find((c) => c.text() === 'picasso')!
    // #0a0b0c → rgb(10, 11, 12); local artist fallback would be 255,68,68.
    expect(picasso.attributes('style') ?? '').toMatch(/10,\s*11,\s*12/)
    expect(picasso.attributes('style') ?? '').not.toMatch(/255,\s*68,\s*68/)
    w.unmount()
  })

  it('category missing from displayTags falls back to the local map', async () => {
    const w = mountTab([makeFile()], [], { picasso: 'artist' })
    await flushPromises()
    const picasso = w.findAll('.tm-card-chips .cm-chip').find((c) => c.text() === 'picasso')!
    expect(picasso.attributes('style') ?? '').toMatch(/255,\s*68,\s*68/)
    w.unmount()
  })
})

describe('GAP-2 FilesTab lightbox open', () => {
  it('attaches _tagsByCategory + cat fns (panel groups, never flat)', async () => {
    const w = mountTab([makeFile()])
    await flushPromises()
    await w.find('.tm-card').trigger('click')
    expect(lbOpen).toHaveBeenCalledTimes(1)
    const items = lbOpen.mock.calls[0]![1] as Array<Record<string, unknown>>
    expect(items[0]!['_tagsByCategory']).toEqual({ artist: ['picasso'], general: ['sky'] })
    expect(items[0]!['tags']).toBe('picasso, sky')
    const opts = lbOpen.mock.calls[0]![2] as Record<string, unknown>
    expect(typeof opts['getCatListFn']).toBe('function')
    expect(typeof opts['getTagCategoryNameFn']).toBe('function')
    const catList = (opts['getCatListFn'] as () => Array<{ name: string; color: string }>)()
    expect(catList).toContainEqual({ name: 'artist', color: '#0a0b0c' })
    expect((opts['getTagCategoryNameFn'] as (t: string) => string)('picasso')).toBe('artist')
    w.unmount()
  })
})
