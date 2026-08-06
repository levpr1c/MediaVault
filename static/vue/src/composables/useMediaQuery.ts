import { ref, onMounted, onBeforeUnmount, type Ref } from 'vue'

/**
 * SSR-safe reactive `matchMedia` wrapper.
 *
 * Creates the MediaQueryList once, subscribes to its `change` event and
 * exposes a reactive boolean. Outside a browser (SSR / type-check) the ref
 * keeps the provided default (desktop by default) and never crashes.
 *
 * Replaces imperative viewport-width reads for breakpoint decisions that
 * change data, not just styles (e.g. Lightbox's 768px single-file split).
 */
export function useMediaQuery(query: string, defaultValue = false): Ref<boolean> {
  const matches = ref(defaultValue)
  let mql: MediaQueryList | null = null
  let onChange: ((e: MediaQueryListEvent) => void) | null = null

  onMounted(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    mql = window.matchMedia(query)
    matches.value = mql.matches
    onChange = (e: MediaQueryListEvent): void => {
      matches.value = e.matches
    }
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
    } else if (typeof mql.addListener === 'function') {
      // Legacy fallback (old WebKit) — addListener is a deprecated alias.
      mql.addListener(onChange)
    }
  })

  onBeforeUnmount(() => {
    if (mql && onChange) {
      if (typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', onChange)
      } else if (typeof mql.removeListener === 'function') {
        mql.removeListener(onChange)
      }
    }
    mql = null
    onChange = null
  })

  return matches
}
