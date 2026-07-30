import { computed, type Ref } from 'vue'
import MasonryWall from '../components/masonry-wall.vue'

export interface UseMasonryOptions {
  /** Reactive column width in px (driven by card size selector) */
  columnWidth: Ref<number>
  /** Gap between masonry items in px */
  gap?: number
  /** Row-major (left-to-right, then top-to-bottom) instead of column-major */
  rowMajor?: boolean
}

/**
 * Composable wrapping patched MasonryWall for ContentSearch grid.
 *
 * Returns the MasonryWall component and reactive props to bind in the template.
 * Supports row-major mode via the `rowMajor` option.
 */
export function useMasonry(options: UseMasonryOptions) {
  const { columnWidth, gap = 12, rowMajor = false } = options

  const masonryColumnWidth = computed(() => columnWidth.value)

  return {
    MasonryWall,
    masonryColumnWidth,
    gap,
    rowMajor,
  }
}
