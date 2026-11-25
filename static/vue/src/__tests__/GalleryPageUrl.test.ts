/**
 * The wall's page is an address (`?page=N`), so Back steps back a page.
 *
 * ── WHAT THIS FILE IS FOR ────────────────────────────────────────────────────
 * Before this, the pager was store-only state. Measured in Firefox against the
 * live server: pressing page 2 left `history.length` at 1, so there was nothing
 * for Back to step on and the browser left `/mediavault/gallery` for whatever
 * route preceded it. The owner's report is the same defect on the tag manager;
 * this is the gallery half.
 *
 * ── WHY THE ROUTER IS THE SUBJECT AND NOT A STRING ───────────────────────────
 * Each test drives a REAL navigation: a click on the pager, then
 * `router.back()`, then asserts the store followed. Removing the route watcher
 * in `use-gallery-page-url.ts` makes the Back assertions fail — this file cannot
 * be satisfied by a source-string match.
 *
 * `happy-dom` computes no layout, so nothing here is a claim about how the wall
 * looks; it is a claim about history and state.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

import GalleryPagination from '../mediavault/views/gallery/ui/GalleryPagination.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'

let wrapper: VueWrapper | null = null
let router: Router | null = null

const TOTAL = 1260
const PER_PAGE = 30
const PAGES = TOTAL / PER_PAGE

/** The store's setup body fires `load()`; without a stub it outlives the test. */
/**
 * The same rows the store is seeded with. `load()` REPLACES `items` wholesale,
 * and the store's `loadStarted` flag is module-scoped, so only the first store
 * in this file ever fetches — the mock still has to answer that one with a full
 * collection, or the first test would measure an empty wall.
 */
function makeRows(count = TOTAL) {
  return Array.from({ length: count }, (_, i) => ({
    path: `row-${i}.jpg`,
    name: `row-${String(i).padStart(4, '0')}.jpg`,
    tags: 'landscape',
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + i,
    source_site: null,
    fetched: true,
  }))
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: makeRows(),
        total: TOTAL,
        pages: PAGES,
        page: 1,
        per_page: 200,
        categories: {},
        folder_counts: {},
        site_counts: {},
        media_dir_set: true,
        current_folder: 'all',
        current_site: 'all',
      }),
    })),
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  router = null
  vi.unstubAllGlobals()
})

function seed(): void {
  useGalleryStore().$patch({ items: makeRows() })
}

/** Vue flushes watchers on microtasks; router navigations resolve on more than one. */
async function settle(): Promise<void> {
  await flushPromises()
  await flushPromises()
}

async function mountPager(path = '/gallery'): Promise<{ store: ReturnType<typeof useGalleryStore> }> {
  const pinia = createPinia()
  setActivePinia(pinia)
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/gallery', name: 'gallery', component: { template: '<div />' } },
      { path: '/elsewhere', name: 'elsewhere', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  wrapper = mount(GalleryPagination, {
    props: { placement: 'above-wall' },
    global: { plugins: [pinia, router] },
  })
  await settle()
  seed()
  await settle()
  return { store: useGalleryStore() }
}

function pageButton(page: number) {
  return wrapper!.find(`[data-testid="gallery-page-num"][data-page="${String(page)}"]`)
}

describe('gallery pager · the page lives in the address', () => {
  it('a pager click writes `?page=2` and moves the store', async () => {
    const { store } = await mountPager()
    expect(store.pageCount).toBe(PAGES)

    await pageButton(2).trigger('click')
    await settle()

    expect(store.page).toBe(2)
    expect(router!.currentRoute.value.query.page).toBe('2')
  })

  it('Back returns to the previous LIST page, not to another route', async () => {
    const { store } = await mountPager()
    await router!.push('/elsewhere')
    await router!.push('/gallery')
    await settle()

    await pageButton(2).trigger('click')
    await settle()
    await pageButton(3).trigger('click')
    await settle()
    expect(store.page).toBe(3)

    router!.back()
    await settle()
    expect(store.page, 'one Back = one page, not an exit').toBe(2)
    expect(router!.currentRoute.value.query.page).toBe('2')

    router!.back()
    await settle()
    expect(store.page).toBe(1)
    expect(router!.currentRoute.value.query.page).toBeUndefined()
  })

  it('Back that leaves the pager entirely still lands on the entered page', async () => {
    const { store } = await mountPager()
    await router!.push('/elsewhere') // the history entry a stale Back used to reach
    await router!.push('/gallery')
    await settle()

    await pageButton(4).trigger('click')
    await settle()
    expect(store.page).toBe(4)

    // 4 → 1 → the entry before the gallery. The page never teleports.
    router!.back()
    await settle()
    expect(store.page).toBe(1)
    expect(router!.currentRoute.value.path).toBe('/gallery')

    router!.back()
    await settle()
    expect(router!.currentRoute.value.path, 'only now does the gallery leave').toBe('/elsewhere')
  })

  it('a cold `?page=5` deep link opens on page 5 once the collection is known', async () => {
    const { store } = await mountPager('/gallery?page=5')
    expect(store.page).toBe(5)
    expect(pageButton(5).attributes('aria-current')).toBe('page')
  })

  it('a filter reset REPLACES the address instead of pushing a second entry', async () => {
    const { store } = await mountPager()
    await pageButton(2).trigger('click')
    await settle()
    expect(router!.currentRoute.value.query.page).toBe('2')

    // Every filter-ish setter lands on page 1; the reader did not navigate, so
    // the entry they are standing on is corrected rather than a new one added.
    store.setQuery('landscape')
    await settle()

    expect(store.page).toBe(1)
    expect(router!.currentRoute.value.query.page).toBeUndefined()
  })

  it('the wall\'s TWO pagers agree: the one that was not clicked does not eat the entry', async () => {
    // The wall mounts the pager twice (above and below). Only the clicked
    // instance pushes; the other one sees the same store change with a URL that
    // has not caught up and, without the shared marker, REPLACES the entry the
    // first one just pushed — `?page=2` in the address, `history.length` stuck
    // at 1, Back with nothing to step on. Measured in Firefox in exactly that
    // shape, so both instances are mounted here.
    const pinia = createPinia()
    setActivePinia(pinia)
    router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/gallery', name: 'gallery', component: { template: '<div />' } }],
    })
    await router.push('/gallery')
    await router.isReady()
    const first = mount(GalleryPagination, {
      props: { placement: 'above-wall' },
      global: { plugins: [pinia, router] },
    })
    wrapper = mount(GalleryPagination, {
      props: { placement: 'below-wall' },
      global: { plugins: [pinia, router] },
    })
    await settle()
    seed()
    await settle()

    const store = useGalleryStore()
    await first.find('[data-testid="gallery-page-num"][data-page="2"]').trigger('click')
    await settle()
    expect(store.page).toBe(2)

    router.back()
    await settle()
    first.unmount()
    expect(store.page, 'Back has an entry to consume').toBe(1)
    expect(router.currentRoute.value.query.page).toBeUndefined()
  })

  it('a page beyond the collection is corrected in the address, not left dangling', async () => {
    await mountPager('/gallery?page=999')
    await settle()
    const store = useGalleryStore()
    expect(store.page).toBe(PAGES)
    expect(router!.currentRoute.value.query.page).toBe(String(PAGES))
  })
})
