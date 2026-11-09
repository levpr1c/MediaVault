import { describe, it, expect } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createMediaVaultRouter } from '../mediavault/router'

/* The gallery route contract after 2026-11-09.
 *
 * The owner merged the Vue gallery into the app's default and then said, twice,
 * that there must be ONE address and no compatibility aliases: «/mediavault/gallery
 * открывает /mediavault/gallery» and «не нужно старые бесполезные URL… найдётся
 * дыра в коде». So `/gallery-v2` and `/gallery-vue` are DELETED from the route
 * table — not redirected — and `/gallery` is the only destination that mounts
 * `views/gallery/GalleryView.vue`.
 *
 * These tests pin exactly that: one destination, no aliases, and a stale URL
 * staying stale (a router with no match for `/gallery-v2` is the point, not a
 * defect). DOM assertions about the gallery body live in the gallery suites.
 */

describe('gallery route', () => {
  it('resolves /gallery to a lazy component module', async () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery')
    expect(record).toBeDefined()
    expect(record!.name).toBe('gallery')
    const route = router.resolve('/gallery')
    const galleryComponent = route.matched[0]!.components!.default
    expect(galleryComponent).toBeTypeOf('function')
    const galleryView = await (galleryComponent as () => Promise<unknown>)()
    expect(galleryView).toBeDefined()
    expect((galleryView as { default?: unknown }).default).toBeDefined()
  }, 20_000 /* awaits the real module graph — see the note this file used to carry:
            * transforming GalleryView.vue and everything it mounts measured
            * 3.5-5 s, which straddles the 5 s default. A per-test budget keeps
            * the rest of the suite on the tighter default. */)

  it('/gallery is a real destination, not a redirect', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const record = router.getRoutes().find((r) => r.path === '/gallery')
    expect(record!.redirect).toBeUndefined()
    expect(record!.components!.default).toBeTypeOf('function')
  })

  it('has no /gallery-v2 alias at all (deleted, not redirected)', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    expect(router.getRoutes().find((r) => r.path === '/gallery-v2')).toBeUndefined()
    expect(router.getRoutes().find((r) => r.name === 'gallery-v2')).toBeUndefined()
  })

  it('has no /gallery-vue alias at all (gen1 tombstone is gone)', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    expect(router.getRoutes().find((r) => r.path === '/gallery-vue')).toBeUndefined()
    expect(router.getRoutes().find((r) => r.name === 'gallery-vue')).toBeUndefined()
  })

  it('leaves exactly one gallery destination in the route table', () => {
    const router = createMediaVaultRouter(createMemoryHistory())
    const withComponent = router
      .getRoutes()
      .filter((r) => r.path.startsWith('/gallery') && r.components !== undefined)
    expect(withComponent.map((r) => r.path)).toEqual(['/gallery'])
  })
})
