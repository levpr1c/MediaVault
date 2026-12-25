import { computed, toValue, type MaybeRefOrGetter, type Ref } from 'vue'
import MasonryWall from '../components/masonry-wall.vue'

/** Both modes of the component. `'column'` is the default and must stay it. */
export type MasonryLayout = 'column' | 'grid-span'

export interface UseMasonryOptions {
  /** Reactive column width in px (driven by card size selector) */
  columnWidth: Ref<number>
  /** Gap between masonry items in px */
  gap?: number
  /** Row-major (left-to-right, then top-to-bottom) instead of column-major */
  rowMajor?: boolean
  /**
   * Opt in to the flat grid-span wall. Omitted or `'column'` keeps the legacy
   * per-column wrappers, which is what every production consumer renders against
   * — `grid-span` exists for the gallery wall only.
   */
  layout?: MasonryLayout
  /** Column-count floor, reactive when passed as a ref/getter. */
  minColumns?: MaybeRefOrGetter<number | undefined>
  /** Column-count ceiling; equal to minColumns pins an exact count. */
  maxColumns?: MaybeRefOrGetter<number | undefined>
}

/**
 * Composable wrapping patched MasonryWall for ContentSearch grid.
 *
 * Returns the MasonryWall component and reactive props to bind in the template.
 * Supports row-major mode via the `rowMajor` option and both component layouts
 * via `layout`; the default stays `'column'` so no existing caller can shift.
 */
export function useMasonry(options: UseMasonryOptions) {
  const {
    columnWidth,
    gap = 12,
    rowMajor = false,
    layout = 'column',
    minColumns,
    maxColumns,
  } = options

  const masonryColumnWidth = computed(() => columnWidth.value)
  const masonryMinColumns = computed<number | undefined>(() => toValue(minColumns))
  const masonryMaxColumns = computed<number | undefined>(() => toValue(maxColumns))

  return {
    MasonryWall,
    masonryColumnWidth,
    masonryMinColumns,
    masonryMaxColumns,
    gap,
    rowMajor,
    layout,
  }
}
