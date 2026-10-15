import { describe, expect, it } from 'vitest'
import { ref } from 'vue'

import MasonryWall from '../components/masonry-wall.vue'
import { useMasonry } from '../composables/useMasonry'

/* `useMasonry` — the composable wrapper the mediavault ContentSearch grid binds.
 *
 * Task 7 gave the wrapped component a SECOND mode (`grid-span`). The wrapper
 * did not follow: it forwarded `columnWidth`, `gap` and `rowMajor` and had no
 * way to express the new mode at all, so it was structurally pinned to column
 * mode. That is now fixed with an optional `layout` that DEFAULTS to
 * `'column'`.
 *
 * The default is the load-bearing part. Every existing caller omits `layout`,
 * so if this suite ever has to be relaxed because a consumer "needs" grid-span
 * by default, the real answer is that the caller must pass it explicitly.
 * `ContentSearchResults.vue` (the only `useMasonry` caller) is one of the five
 * production consumers that render against column mode's per-column wrappers.
 */

const columnWidth = () => ref(220)

describe('useMasonry', () => {
  it('returns the same component the direct importers use', () => {
    expect(useMasonry({ columnWidth: columnWidth() }).MasonryWall).toBe(MasonryWall)
  })

  it('defaults to column mode, not grid-span', () => {
    expect(useMasonry({ columnWidth: columnWidth() }).layout).toBe('column')
    expect(useMasonry({ columnWidth: columnWidth(), layout: undefined }).layout).toBe('column')
  })

  it('keeps the pre-existing defaults for gap and rowMajor', () => {
    const bare = useMasonry({ columnWidth: columnWidth() })
    expect(bare.gap).toBe(12)
    expect(bare.rowMajor).toBe(false)

    const explicit = useMasonry({ columnWidth: columnWidth(), gap: 10, rowMajor: true })
    expect(explicit.gap).toBe(10)
    expect(explicit.rowMajor).toBe(true)
  })

  it('reaches grid-span when asked, without disturbing the other options', () => {
    const r = useMasonry({ columnWidth: columnWidth(), gap: 8, rowMajor: true, layout: 'grid-span' })
    expect(r.layout).toBe('grid-span')
    expect(r.gap).toBe(8)
    expect(r.rowMajor).toBe(true)
  })

  it('tracks the column-width ref and does not freeze it', () => {
    const width = ref(220)
    const r = useMasonry({ columnWidth: width })
    expect(r.masonryColumnWidth.value).toBe(220)
    width.value = 400
    expect(r.masonryColumnWidth.value).toBe(400)
  })

  it('accepts only the two layouts the component declares', () => {
    // Compile-time contract, asserted at runtime because a typo here would
    // otherwise surface as a silent fall-through to column mode.
    const layouts: Array<'column' | 'grid-span'> = ['column', 'grid-span']
    for (const layout of layouts) {
      expect(useMasonry({ columnWidth: columnWidth(), layout }).layout).toBe(layout)
    }
  })
})
