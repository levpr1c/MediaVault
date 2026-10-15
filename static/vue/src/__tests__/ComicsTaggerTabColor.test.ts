import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import i18n from '../i18n'
import ComicsTaggerTab from '../content-mgmt/components/tabs/ComicsTaggerTab.vue'

/* GAP-3: page-tag chips + suggestion colors resolve server-verbatim
 * (full categories list color wins; the local map is fallback only).
 * The composable is mocked so the viewer renders deterministically;
 * the tagColor under test is the tab's own (props.categories lookup).
 * Server color is off-palette (#0a0b0c) to prove verbatim reuse. */

vi.mock('../content-mgmt/composables/useComicsTagging', async () => {
  const { ref, computed } = await import('vue')
  return {
    useComicsTagging: () => ({
      comics: ref([]),
      comicsLoading: ref(false),
      comicsError: ref(''),
      loadComics: vi.fn(),
      selectedComic: ref({ id: 1, title: 'C', cover: null, source: 'r34', page_count: 1 }),
      comicPages: ref([{ page_number: 1, path: '/media/p1.jpg' }]),
      currentPageIndex: ref(0),
      viewerVisible: computed(() => true),
      openComic: vi.fn(),
      navigatePage: vi.fn(),
      closeViewer: vi.fn(),
      currentPageTags: computed(() => ['picasso']),
      saving: ref(false),
      addPageTag: vi.fn(),
      removePageTag: vi.fn(),
      tagSearch: ref('pic'),
      filteredSuggestions: computed(() => [{ name: 'picasso' }]),
      dropTagOnComic: vi.fn(),
    }),
  }
})

const SERVER_CATS = [{ name: 'artist', color: '#0a0b0c', members: ['picasso'] }]

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('GAP-3 ComicsTaggerTab tag colors', () => {
  it('page chip + suggestion use the server-verbatim category color', async () => {
    const w = mount(ComicsTaggerTab, {
      props: {
        categories: SERVER_CATS,
        displayTags: SERVER_CATS,
        tagCategoryMap: { picasso: 'artist' },
        dragTag: '',
      },
      global: {
        plugins: [i18n],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
      attachTo: document.body,
    })
    await flushPromises()
    await nextTick()

    const chip = document.body.querySelector('.cpv-tag-chip') as HTMLElement | null
    expect(chip).not.toBeNull()
    // #0a0b0c → rgb(10, 11, 12); local artist fallback would be 255,68,68.
    expect(chip!.style.cssText).toMatch(/10,\s*11,\s*12/)
    expect(chip!.style.cssText).not.toMatch(/255,\s*68,\s*68/)

    const suggestion = document.body.querySelector('.cpv-tag-suggestion') as HTMLElement | null
    expect(suggestion).not.toBeNull()
    expect(suggestion!.style.cssText).toMatch(/10,\s*11,\s*12/)

    w.unmount()
  })

  it('unknown category falls back to the local map (never unstyled-crash)', async () => {
    const w = mount(ComicsTaggerTab, {
      props: {
        categories: [],
        displayTags: [],
        tagCategoryMap: { picasso: 'artist' },
        dragTag: '',
      },
      global: {
        plugins: [i18n],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
      attachTo: document.body,
    })
    await flushPromises()
    await nextTick()

    const chip = document.body.querySelector('.cpv-tag-chip') as HTMLElement | null
    expect(chip).not.toBeNull()
    expect(chip!.style.cssText).toMatch(/255,\s*68,\s*68/)

    w.unmount()
  })
})
