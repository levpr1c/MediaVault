/**
 * The measured width of one element — the only input the masonry packer needs.
 *
 * ── WHY A ResizeObserver AND NOT `window.innerWidth` ────────────────────────
 * `window.innerWidth` is BANNED across this repo (12 suites assert its absence)
 * and it would be wrong anyway: the wall lives beside a 296px control rail, so the
 * viewport width and the wall width are different numbers. A `ResizeObserver`
 * reports the box that actually exists, which is the number `computeMasonry`
 * divides by.
 *
 * `contentRect` is deliberately not used in favour of `borderBoxSize`: the wall is
 * a full-bleed surface whose padding is part of its own layout, and a content-box
 * width would leave the last column short by the horizontal padding.
 *
 * ── WHY IT WATCHES THE ELEMENT AND NOT JUST `onMounted` ─────────────────────
 * The wall is rendered by a `v-else` branch: it does not exist while the page is
 * idle or loading, so at mount time there is nothing to observe. A one-shot
 * `onMounted` would leave the width at 0 forever — which the packer turns into ONE
 * column, silently, for the whole life of the page. The watch re-attaches when the
 * element appears and disconnects the old observer.
 *
 * ── WHY IT IS SAFE WHERE THERE IS NO ResizeObserver ─────────────────────────
 * happy-dom has no layout engine, and older browsers may lack the API. Both fall
 * back to `0`, which `computeMasonry` handles totally (it collapses to one
 * column), so a test render is a single-column wall and never a crash.
 */

import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

export function useElementWidth(target: Ref<HTMLElement | null>): Ref<number> {
  const width = ref(0)
  let observer: ResizeObserver | null = null

  function detach(): void {
    observer?.disconnect()
    observer = null
  }

  function attach(node: HTMLElement | null): void {
    detach()
    if (node === null) return
    // `clientWidth` is a layout read, but it is the element's OWN width and it is
    // read once per attach, not per paint.
    if (Number.isFinite(node.clientWidth) && node.clientWidth > 0) {
      width.value = node.clientWidth
    }
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      const box = entry?.borderBoxSize?.[0]
      const next = box ? box.inlineSize : entry?.contentRect.width ?? 0
      if (Number.isFinite(next) && next > 0) width.value = next
    })
    observer.observe(node)
  }

  // `flush: 'post'` — the node must be in the DOM before it can be measured.
  watch(target, (node) => attach(node), { immediate: true, flush: 'post' })
  onBeforeUnmount(detach)

  return width
}
