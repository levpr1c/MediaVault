import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import MasonryWall from '../components/masonry-wall.vue'

/* ═══════════════════════════════════════════════════════════════
 * MasonryWall null-wall guards — search-page crash:
 * `Uncaught (in promise) TypeError: Cannot read properties of null
 * (reading 'getBoundingClientRect')`.
 *
 * Root cause: ContentSearchResults.vue mounts <MasonryWall> behind
 * `v-if="loading"` / `v-if="!loading && pageItems.length > 0"`, so the
 * whole wall instance is destroyed when results empty out / swap. The
 * in-flight `fillColumns` recursion (`await nextTick`, one step per
 * item) or a debounced resize `redraw()` then resumes with
 * `wall.value === null` and dereferences it unconditionally
 * (`columnCount()` → `wall.value!.getBoundingClientRect()`,
 * `fillColumns` → `[...wall.value!.children]`).
 *
 * Guards under test: columnCount() falls back to minColumns, fillColumns
 * aborts the pass when the wall is gone, unmount bumps currentRedrawId
 * so late continuations exit via the redraw-id check.
 * Mounts the REAL component (no stub) via a template host to avoid
 * generic-SFC type friction; happy-dom reports width 0 → 1 column.
 * ═══════════════════════════════════════════════════════════════ */

function hostWith(items: number[], extra = ''): VueWrapper {
  const Host = defineComponent({
    components: { MasonryWall },
    data: () => ({ items }),
    template: `<MasonryWall :items="items" ${extra} />`,
  })
  return mount(Host, { attachTo: document.body })
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('MasonryWall null-wall guards', () => {
  it('mounts with empty items without throwing (wall fallback path)', async () => {
    const wrapper = hostWith([])
    await flushPromises()
    await nextTick()

    expect(wrapper.find('.masonry-wall').exists()).toBe(true)
    wrapper.unmount()
  })

  it('unmount mid-redraw resolves silently (no unhandled rejection)', async () => {
    const errors: unknown[] = []
    const onUnhandled = (e: PromiseRejectionEvent): void => {
      errors.push(e.reason)
    }
    window.addEventListener('unhandledrejection', onUnhandled)
    try {
      // Row-major keeps the pass off DOM measuring; the crash under test
      // is the null wall ref after teardown, common to both modes.
      const wrapper = hostWith([1, 2, 3, 4, 5], ':row-major="true"')
      await flushPromises()

      // Swap items → items watcher fires redraw(true) → async fillColumns
      // recursion starts; unmount before it drains.
      ;(wrapper.vm as unknown as { items: number[] }).items = [6, 7, 8, 9, 10, 11]
      wrapper.unmount()
      await flushPromises()
      await nextTick()
      await flushPromises()
    } finally {
      window.removeEventListener('unhandledrejection', onUnhandled)
    }

    expect(errors).toEqual([])
  })

  it('row-major layout is unchanged when the wall exists', async () => {
    const wrapper = hostWith([1, 2, 3], ':row-major="true"')
    await flushPromises()
    await nextTick()

    // happy-dom measures width 0 → single fallback column holding all items.
    expect(wrapper.findAll('.masonry-column').length).toBe(1)
    expect(wrapper.findAll('.masonry-item').length).toBe(3)
    expect(wrapper.find('.masonry-item').text()).toContain('1')
    const wall = wrapper.findComponent(MasonryWall) as unknown as VueWrapper
    expect(wall.emitted('redraw')).toBeTruthy()

    wrapper.unmount()
  })

  it('column-major layout mounts without throwing when the wall exists', async () => {
    const wrapper = hostWith([1, 2])
    await flushPromises()
    await nextTick()

    expect(wrapper.find('.masonry-wall').exists()).toBe(true)
    expect(wrapper.findAll('.masonry-item').length).toBe(2)
    const wall = wrapper.findComponent(MasonryWall) as unknown as VueWrapper
    expect(wall.emitted('redraw')).toBeTruthy()

    wrapper.unmount()
  })
})
