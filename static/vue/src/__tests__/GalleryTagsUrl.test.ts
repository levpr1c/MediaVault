/**
 * `?tags=` — the wall's tag filter as an address (2026-12-04).
 *
 * The lightbox's «Поиск по галерее» became a real `<a href>` so a middle click
 * can open it in a new tab. That link is only useful if the wall can READ the
 * parameter, and an address that works one way is a trap: this file pins both
 * directions, plus the one distinction the hook exists for — a cold load without
 * `?tags=` must keep the PERSISTED filter, while Back/Forward without it clears.
 *
 * happy-dom computes no layout; nothing here is a claim about the wall's paint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

import { useGalleryStore } from '../mediavault/stores/useGallery'
import { useGalleryTagsUrl } from '../mediavault/views/gallery/ui/use-gallery-tags-url'
import { useGalleryPageUrl } from '../mediavault/views/gallery/ui/use-gallery-page-url'

const Harness = defineComponent({
  setup() {
    useGalleryTagsUrl()
    return () => null
  },
})

/**
 * The REAL mount order of the view: `GallerySidebar` (tags) is set up before
 * `GalleryPagination` (page), which is what makes the two writers race.
 */
const BothHarness = defineComponent({
  setup() {
    useGalleryTagsUrl()
    useGalleryPageUrl()
    return () => null
  },
})

let router: Router
let wrapper: VueWrapper | null = null

function galleryRows() {
  return [
    {
      path: 'a.jpg',
      name: 'a.jpg',
      tags: 'alpha,beta',
      type: 'image' as const,
      width: 1000,
      height: 1500,
      mtime: 1_700_000_000,
      source_site: null,
      fetched: true,
    },
  ]
}

async function settle(): Promise<void> {
  await flushPromises()
  await nextTick()
}

/** A fresh pinia + router + mounted harness, so each test owns its store. */
async function mountAt(path: string, component: typeof Harness = Harness) {
  const pinia = createPinia()
  setActivePinia(pinia)
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/gallery', name: 'gallery', component: { template: '<div />' } }],
  })
  await router.push(path)
  await router.isReady()
  wrapper = mount(component, { global: { plugins: [pinia, router] } })
  await settle()
  return useGalleryStore()
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: galleryRows(),
        total: 1,
        pages: 1,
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
  vi.unstubAllGlobals()
})

describe('useGalleryTagsUrl · address → store', () => {
  it('adopts `?tags=a,b` on a cold load', async () => {
    const store = await mountAt('/gallery?tags=alpha,beta')
    expect(store.selectedTags).toEqual(['alpha', 'beta'])
  })

  it('follows Back/Forward: no `?tags=` after a mount that had it clears the filter', async () => {
    const store = await mountAt('/gallery?tags=alpha,beta')
    expect(store.selectedTags).toEqual(['alpha', 'beta'])

    await router.push('/gallery')
    await settle()
    expect(store.selectedTags).toEqual([])
  })
})

describe('useGalleryTagsUrl · store → address', () => {
  it('writes the marked keys as `?tags=a,b`', async () => {
    const store = await mountAt('/gallery')
    store.setTags(['alpha', 'beta'])
    await settle()
    expect(router.currentRoute.value.query.tags).toBe('alpha,beta')
  })

  it('removes the parameter when the filter empties', async () => {
    const store = await mountAt('/gallery')
    store.setTags(['alpha'])
    await settle()
    expect(router.currentRoute.value.query.tags).toBe('alpha')

    store.clearTags()
    await settle()
    expect(router.currentRoute.value.query.tags).toBeUndefined()
  })

  it('carries the page the store is actually on, never the one the address had', async () => {
    const store = await mountAt('/gallery?page=3')
    store.setTags(['alpha'])
    await settle()
    // `setTags` resets the page to 1, so the address must not claim page 3.
    expect(router.currentRoute.value.query.tags).toBe('alpha')
    expect(router.currentRoute.value.query.page).toBeUndefined()
  })

  /*
   * ── TWO WRITERS, ONE QUERY OBJECT (2026-12-04) ────────────────────────────
   * `use-gallery-page-url` is the second writer of the same address and it is
   * mounted by the pager, AFTER this hook. `router.replace` is asynchronous, so
   * its watcher builds its query from the route as it was BEFORE our write — and
   * a filter change resets the page, which is exactly when both watchers fire.
   * Without the reconciliation this hook now carries, the pager's replace drops
   * `?tags=` from an address whose store still holds the filter. The harness
   * mounts both hooks in the view's own order, so this is the race, not a
   * simulation of it.
   */
  it('keeps `?tags=` when the pager corrects `?page=` in the same tick', async () => {
    const store = await mountAt('/gallery', BothHarness)
    const rows = Array.from({ length: 600 }, (_, index) => ({
      ...galleryRows()[0]!,
      path: `f${index}.jpg`,
      name: `f${index}.jpg`,
    }))
    store.$patch({ items: rows })
    await settle()

    store.setPage(3)
    await settle()
    expect(router.currentRoute.value.query.page).toBe('3')

    store.setTags(['alpha'])
    await settle()
    expect(router.currentRoute.value.query.tags).toBe('alpha')
    expect(router.currentRoute.value.query.page).toBeUndefined()
  })

  /*
   * ── REMOVING A CHIP MUST NOT RESURRECT IT FROM THE ADDRESS (2026-12-08) ────
   * Owner: «нажимаю "убрать" — он убирается, и через несколько секунд заново
   * применяется, потому что он захардкожен в ссылке». A filter change resets the
   * page, so the pager's writer fires in the same tick and builds its query from
   * the address as it was BEFORE the removal — the two `replace`s land in either
   * order, and when the stale one lands last the ADDRESS carries the removed tag
   * again. Nothing then moved the store, so the tag reappeared applied.
   */
  it('removing a tag does not come back from a stale `?tags=` write', async () => {
    const store = await mountAt('/gallery?tags=alpha,beta&page=3', BothHarness)
    expect(store.selectedTags).toEqual(['alpha', 'beta'])

    store.toggleTag('alpha')
    await settle()
    await settle()

    expect(store.selectedTags).toEqual(['beta'])
    expect(router.currentRoute.value.query.tags).toBe('beta')
    expect(router.currentRoute.value.query.page).toBeUndefined()
  })
})
