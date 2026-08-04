import { ref, onMounted, onBeforeUnmount, type Ref } from 'vue'

export interface ViewportSize {
  width: Ref<number>
  height: Ref<number>
}

/**
 * Reactive viewport size backed by a ResizeObserver on the document root.
 *
 * Replaces imperative viewport dimension reads (innerWidth/innerHeight) in
 * layout code: the refs update whenever the viewport (root element content box)
 * resizes, so sizing derived from them stays in sync without `resize`
 * listeners or reading globals on every layout pass.
 *
 * SSR-safe: when `window`/`ResizeObserver` are unavailable the refs stay 0 and
 * callers fall back gracefully (their sizing math just produces 0-width boxes,
 * matching a non-rendered component).
 */
export function useViewportSize(): ViewportSize {
  const width = ref(0)
  const height = ref(0)
  let ro: ResizeObserver | null = null

  onMounted(() => {
    if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    // Synchronous initial value so the first layout pass is correct even
    // before the (async) first RO entry arrives.
    width.value = root.clientWidth
    height.value = root.clientHeight
    ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      width.value = entry.contentRect.width
      height.value = entry.contentRect.height
    })
    ro.observe(root)
  })

  onBeforeUnmount(() => {
    ro?.disconnect()
    ro = null
  })

  return { width, height }
}
