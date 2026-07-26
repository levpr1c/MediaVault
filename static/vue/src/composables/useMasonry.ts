import { computed, type Ref } from 'vue'
import { MasonryWall } from '@yeger/vue-masonry-wall'

export interface UseMasonryOptions {
  /** Reactive column width in px (driven by card size selector) */
  columnWidth: Ref<number>
  /** Gap between masonry items in px */
  gap?: number
}

/**
 * Composable wrapping @yeger/vue-masonry-wall for ContentSearch grid.
 *
 * Returns the MasonryWall component and reactive props to bind in the template.
 * MasonryWall handles layout automatically via ResizeObserver and reactive props —
 * no imperative init/layout/destroy cycle needed.
 */
export function useMasonry(options: UseMasonryOptions) {
  const { columnWidth, gap = 12 } = options

  const masonryColumnWidth = computed(() => columnWidth.value)

  return {
    MasonryWall,
    masonryColumnWidth,
    gap,
  }
}
