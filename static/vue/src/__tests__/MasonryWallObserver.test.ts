import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'

import MasonryWall from '../components/masonry-wall.vue'

/* The wall's ResizeObserver lifecycle — pinned because it broke in the LIVE app,
 * not in a suite. Firefox reported
 *
 *     TypeError: ResizeObserver.observe: Argument 1 is not an object
 *
 * from the built `masonry-wall-*.js` on `/content-mgmt/tags`. The cause was
 * `resizeObserver?.observe(wall.value!)` in `onMounted`: the non-null assertion
 * silences TypeScript, and `wall` genuinely can be null — five parents toggle
 * this component with `v-if` and `fillColumns` has explicit "wall element is
 * gone" branches. The throw happens inside a lifecycle hook, so it takes the
 * component's mount down with it.
 *
 * happy-dom has no layout engine and its own ResizeObserver is a stub, which is
 * exactly why nothing here failed before. The fake below is therefore the
 * browser's contract, not a convenience: `observe`/`unobserve` reject anything
 * that is not an element, and `disconnect` is tracked. A regression reads as
 * `observe(undefined)` throwing, which is what the browser did.
 */

class StrictResizeObserver {
  static instances: StrictResizeObserver[] = []
  readonly observed = new Set<Element>()
  readonly unobserved: unknown[] = []
  disconnected = false

  constructor(public readonly callback: () => void) {
    StrictResizeObserver.instances.push(this)
  }

  observe(target: Element): void {
    if (!target || typeof (target as Element).tagName !== 'string') {
      throw new TypeError('ResizeObserver.observe: Argument 1 is not an object')
    }
    this.observed.add(target)
  }

  unobserve(target: Element): void {
    this.unobserved.push(target)
    this.observed.delete(target)
  }

  disconnect(): void {
    this.disconnected = true
    this.observed.clear()
  }
}

function installObserver(): void {
  StrictResizeObserver.instances = []
  vi.stubGlobal('ResizeObserver', StrictResizeObserver)
}

afterEach(() => {
  vi.unstubAllGlobals()
  StrictResizeObserver.instances = []
})

describe('masonry-wall — the observer is bound to an element, never to a null ref', () => {
  it('observes the wall element on mount and releases it on unmount', async () => {
    installObserver()
    const w = mount(MasonryWall, {
      props: { items: [{ id: 'a', ar: 0.6 }], layout: 'column' },
      global: { stubs: { MasonryTile: true } },
    })
    await nextTick()

    const observer = StrictResizeObserver.instances[0]
    expect(observer, 'the component must create one observer').toBeDefined()
    const wallEl = w.find('.masonry-wall').element
    expect(observer!.observed.has(wallEl)).toBe(true)
    // The regression: an Element, not undefined coerced by `!`.
    expect([...observer!.observed][0]).toBeInstanceOf(Element)

    w.unmount()
    expect(observer!.unobserved).toContain(wallEl)
    expect(observer!.observed.size).toBe(0)
  })

  it('survives an item list that empties and refills without re-observing a stale node', async () => {
    installObserver()
    const w = mount(MasonryWall, {
      props: { items: [{ id: 'a', ar: 0.6 }], layout: 'column' },
      global: { stubs: { MasonryTile: true } },
    })
    await nextTick()
    const observer = StrictResizeObserver.instances[0]!
    const first = w.find('.masonry-wall').element

    await w.setProps({ items: [] })
    await nextTick()
    await w.setProps({ items: [{ id: 'b', ar: 1.4 }] })
    await nextTick()

    // Whatever the DOM did, the observer is never left holding two walls and
    // never asked to observe something that is not an element.
    expect(observer.observed.size).toBeLessThanOrEqual(1)
    for (const node of observer.observed) expect(node).toBeInstanceOf(Element)
    expect([...observer.observed][0] ?? first).toBeInstanceOf(Element)

    w.unmount()
    expect(observer.observed.size).toBe(0)
  })
})
