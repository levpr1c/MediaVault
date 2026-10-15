import { describe, it, expect } from 'vitest'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import MasonryWall from '../components/masonry-wall.vue'

/* ═══════════════════════════════════════════════════════════════
 * masonry-wall append mode.
 *
 * Regression: the items watcher called redraw(true), which wipes every
 * column and re-places items one nextTick at a time. On the auto-scan
 * stream a new result lands every ~1s, so each arrival cancelled the
 * in-flight rebuild and the wall kept only its first node — the grid
 * showed 1 card while the scan reported dozens found.
 *
 * append (opt-in, row-major only) grows the tail in place: already
 * placed items keep their DOM nodes, nothing is re-measured.
 * ═══════════════════════════════════════════════════════════════ */

interface Cell {
  id: string
}

async function mountWall(items: Cell[], extra: Record<string, unknown> = {}): Promise<VueWrapper> {
  const w = mount(MasonryWall, {
    props: { items, columnWidth: 100, minColumns: 3, rowMajor: true, append: true, ...extra },
    slots: { default: '<div class="cell">{{ params.item.id }}</div>' },
    attachTo: document.body,
  })
  // Mount-time redraw places items one nextTick at a time.
  await flush()
  return w
}

async function flush(times = 12): Promise<void> {
  for (let i = 0; i < times; i++) await nextTick()
}

async function grow(w: VueWrapper, items: Cell[]): Promise<void> {
  await w.setProps({ items })
  await flush()
}

/** Placement is synchronous; Vue's DOM patch is not. Poll instead of guessing ticks. */
async function waitForCells(w: VueWrapper, expected: number, tries = 60): Promise<number> {
  for (let i = 0; i < tries; i++) {
    const n = w.findAll('.cell').length
    if (n === expected) return n
    await nextTick()
  }
  return w.findAll('.cell').length
}

describe('masonry-wall — append mode', () => {
  it('renders items pushed into the SAME reactive array (real stream path)', async () => {
    // The composable holds a ref and mutates it with push(); the prop identity
    // never changes. Watching `() => items` missed this entirely.
    const live = ref<Cell[]>([{ id: 'a' }])
    const w = mount(MasonryWall, {
      props: { items: live.value, columnWidth: 100, minColumns: 3, rowMajor: true, append: true },
      slots: { default: '<div class="cell">{{ params.item.id }}</div>' },
      attachTo: document.body,
    })
    await flush()

    for (let i = 1; i < 20; i++) {
      live.value.push({ id: String.fromCharCode(97 + i) })
      await nextTick()
    }
    await flush(10)
    expect(w.findAll('.cell')).toHaveLength(20)
  })

  it('renders one cell per item as the list grows', async () => {
    const w = await mountWall([{ id: 'a' }])
    for (let n = 2; n <= 8; n++) {
      await grow(w, Array.from({ length: n }, (_, i) => ({ id: String.fromCharCode(97 + i) })))
    }
    // DOM order is column-grouped (that is how a flex column wall serialises);
    // placement order is asserted separately below.
    expect(w.findAll('.cell').map(c => c.text()).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  })

  it('keeps already-placed DOM nodes across growth (no rebuild/reflow)', async () => {
    const w = await mountWall([{ id: 'a' }])
    const firstNode = w.findAll('.cell')[0]!.element

    await grow(w, [{ id: 'a' }, { id: 'b' }])
    await grow(w, [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }])

    expect(w.findAll('.cell')[0]!.element).toBe(firstNode)
    expect(w.findAll('.cell')).toHaveLength(4)
  })

  it('distributes row-major: consecutive items land in different columns', async () => {
    const w = await mountWall([{ id: 'a' }])
    await grow(w, [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }])

    const columns = w.findAll('.masonry-column')
    expect(columns.length).toBeGreaterThanOrEqual(3)
    expect(columns[0]!.findAll('.cell')[0]!.text()).toBe('a')
    expect(columns[1]!.findAll('.cell')[0]!.text()).toBe('b')
  })

  it('falls back to a full rebuild when the list shrinks', async () => {
    const w = await mountWall([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }])
    await grow(w, [{ id: 'a' }])
    expect(w.findAll('.cell')).toHaveLength(1)
  })

  it('keeps every item when the list grows faster than a rebuild could finish', async () => {
    const w = await mountWall([{ id: 'a' }])
    // The live-scan case: one result per tick, no settle time between arrivals.
    // A full rebuild needs several ticks per item, so it restarts forever and
    // the wall keeps only its first few nodes.
    for (let n = 2; n <= 12; n++) {
      await w.setProps({ items: Array.from({ length: n }, (_, i) => ({ id: String.fromCharCode(97 + i) })) })
    }
    await flush(20)
    expect(w.findAll('.cell')).toHaveLength(12)
  })

  it('keeps every item on a live-scale stream (300 arrivals, one per tick)', async () => {
    const w = await mountWall([{ id: 'a0' }])
    // Real scan shape: hundreds of results trickling in one per tick while the
    // wall also re-measures its column count. A per-item-tick rebuild can never
    // finish before the next arrival cancels it.
    for (let n = 2; n <= 300; n++) {
      await w.setProps({ items: Array.from({ length: n }, (_, i) => ({ id: `a${i}` })) })
    }
    expect(await waitForCells(w, 300)).toBe(300)
  }, 20_000 /* The 299 sequential `setProps` calls make this test O(n^2) on
            * purpose -- it is the regression guard for a per-tick rebuild that
            * can never settle before the next arrival cancels it. Measured
            * 2026-10-13: 5795-6190 ms for this file in isolation, and it timed
            * out at the default 5000 ms under full-suite parallel load. Per-test
            * budget instead of a global `testTimeout`, so the rest of the suite
            * keeps the tighter default. The assertion is unchanged. */)

  it('leaves the default (append off) path rendering every item', async () => {
    const w = await mountWall([{ id: 'a' }], { append: false })
    for (let n = 2; n <= 6; n++) {
      await grow(w, Array.from({ length: n }, (_, i) => ({ id: String.fromCharCode(97 + i) })))
    }
    expect(w.findAll('.cell')).toHaveLength(6)
  })
})
