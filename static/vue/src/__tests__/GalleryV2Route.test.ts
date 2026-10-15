import { describe, it, expect } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createMediaVaultRouter } from '../mediavault/router'

/* The /gallery-v2 route survived the deletion of both dead generations
 * (gen1 GalleryVueView.vue, gen2 views/gallery-v2/). It now points at the new
 * views/gallery/GalleryView.vue. The real gallery is not built yet, so these
 * tests pin the ROUTE CONTRACT only: which module the route resolves to, and
 * that the retired /gallery-vue bookmark redirects. DOM assertions about the
 * view body belong to the gallery suites, not here. Nothing is stubbed because
 * nothing in this file mounts. */

describe('gallery route', () => {
  it('resolves /gallery-v2 to a lazy component module', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery-v2')
    expect(record).toBeDefined()
    expect(record!.name).toBe('gallery-v2')
    const route = router.resolve('/gallery-v2')
    const galleryComponent = route.matched[0]!.components!.default
    expect(galleryComponent).toBeTypeOf('function')
    const galleryView = await (galleryComponent as () => Promise<unknown>)()
    expect(galleryView).toBeDefined()
    expect((galleryView as { default?: unknown }).default).toBeDefined()
  }, 20_000 /* This is the one test in the suite that AWAITS A REAL MODULE GRAPH.
            * Resolving the lazy `/gallery-v2` import pulls GalleryView.vue and
            * every component it mounts through vitest's transform pipeline.
            * Measured 2026-10-13 on this machine: 5076 / 3841 / 3479 ms across
            * three isolated runs, against a default `testTimeout` of 5000 ms --
            * i.e. it straddles the default by design and failed intermittently
            * purely on wall-clock, never on an assertion. A per-test budget is
            * used rather than raising `testTimeout` globally, so the other 1650
            * tests keep the tighter default. Nothing here is weakened: all four
            * assertions above are unchanged. */)

  it('/gallery-v2 is a real destination, not a redirect', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery-v2')
    expect(record!.redirect).toBeUndefined()
    expect(record!.components!.default).toBeTypeOf('function')
  })

  it('/gallery-vue redirects to /gallery-v2 instead of loading gen1', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery-vue')
    expect(record).toBeDefined()
    expect(record!.redirect).toBe('/gallery-v2')
    expect(record!.components).toBeUndefined()
    await router.push('/gallery-vue')
    expect(router.currentRoute.value.path).toBe('/gallery-v2')
  }, 30000)

  it('leaves exactly one gallery entry point in the route table', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const withComponent = router
      .getRoutes()
      .filter((r) => r.path.startsWith('/gallery') && r.components !== undefined)
    expect(withComponent.map((r) => r.path)).toEqual(['/gallery-v2'])
  })

  it('keeps both gallery route names reserved (no duplicate name)', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    expect(router.getRoutes().filter((r) => r.name === 'gallery-v2')).toHaveLength(1)
    expect(router.getRoutes().filter((r) => r.name === 'gallery-vue')).toHaveLength(1)
  })
})
