<script lang="ts" generic="T">
export type NonEmptyArray<T> = [T, ...T[]]
export type Column = number[]
export type KeyMapper<T> = (
  item: T,
  column: number,
  row: number,
  index: number,
) => string | number | symbol | undefined
</script>

<script setup lang="ts" generic="T">
import type { StyleValue, VNode } from 'vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import {
  ROW_UNIT_FALLBACK,
  columnCountFor,
  columnWidthTarget,
  gridItemStyle,
  gridWallStyle,
  maxSpan,
  planGrid,
  resolvedColWidth,
  rowPitch,
  type GridPlacement,
} from './masonryWallLayout'

// Simple debounce implementation
function debounce<T extends (...args: any[]) => any>(func: T, wait: number = 200): (...args: Parameters<T>) => void {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return (...args: Parameters<T>) => {
    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
}

const {
  columnWidth = 400,
  gap = 0,
  items,
  maxColumns,
  minColumns = 1,
  rtl = false,
  scrollContainer = null,
  ssrColumns = 0,
  rowMajor = false,
  append = false,
  layout = 'column',
  rowUnit = ROW_UNIT_FALLBACK,
  aspectOf = () => 1,
  extraRowSpan = 0,
} = defineProps<{
  columnWidth?: number | NonEmptyArray<number> | undefined
  items: T[]
  gap?: number | undefined
  rtl?: boolean | undefined
  ssrColumns?: number | undefined
  scrollContainer?: HTMLElement | null | undefined
  minColumns?: number | undefined
  maxColumns?: number | undefined
  keyMapper?: KeyMapper<T> | undefined
  /** If true: row-major (left→right, top→bottom). Default false: column-major (shortest column). */
  rowMajor?: boolean | undefined
  /**
   * If true (requires rowMajor): a growing `items` list appends the new tail to the
   * existing columns instead of rebuilding. Rebuilding wipes every column and
   * re-places items one `nextTick` at a time, so on a fast stream each new item
   * cancels the in-flight rebuild and the wall keeps only its first few nodes.
   */
  append?: boolean | undefined
  /**
   * `'column'` (default, unchanged): flex columns measured by height, so every
   * tile is nested in a per-column wrapper and document order is column-major.
   * `'grid-span'`: one flat grid whose tiles are all direct children, each
   * spanning an arithmetically computed number of row tracks — the only mode in
   * which document order equals item order.
   */
  layout?: 'column' | 'grid-span' | undefined
  /**
   * Height of one row track in `grid-span` mode. Emitted as `--row-unit` on the
   * wall so the CSS track and the JS pitch can never disagree; the stylesheet
   * still reads `var(--row-unit, 20px)` so an undefined token stays harmless.
   */
  rowUnit?: number | undefined
  /**
   * `grid-span` only: the item's width/height ratio, used for the span. `0` and
   * `NaN` are valid corpus values (86 of 2832 rows are `0/0`) and are clamped,
   * not trusted. Spans are recomputed on width / gap / rowUnit / layout /
   * item-count changes; rewriting ratios in place without changing the count
   * leaves them stale, so remount instead.
   */
  aspectOf?: ((item: T) => number) | undefined
  /**
   * `grid-span` only: CONSTANT extra row tracks every tile spends on a band in
   * flow under the photo — the gallery's `below` card style
   * (`masonryWallLayout.captionSpanFor`). `0` (the default, and what all five
   * `column`-mode consumers and both overlay modes pass implicitly) leaves every
   * computed span byte-identical to a wall without this prop. It is one more
   * term in the span formula, never a second packing pass: the search still
   * runs on the photo span, so `cover` still crops against the payload ratio.
   */
  extraRowSpan?: number | undefined
}>()

const emit = defineEmits<{
  (event: 'redraw'): void
  (event: 'redrawSkip'): void
}>()

defineSlots<{
  default?: (props: {
    item: T
    column: number
    columnCount: number
    row: number
    index: number
  }) => VNode | VNode[] | Element | Element[]
}>()

const columns = ref<Column[]>([])
const wall = useTemplateRef<HTMLDivElement>('wall')
const gridSpan = computed(() => layout === 'grid-span')
const flatOrder = computed(() => items.map((_, index) => index))
const gridPlacements = ref<GridPlacement[]>([])
const wallWidth = ref(0)

/** Byte-identical to the pre-`layout` inline style object: five consumers pin it. */
const columnWallStyle = computed<StyleValue>(() => ({
  display: 'flex',
  gap: `${gap}px`,
  flexDirection: rtl ? 'row-reverse' : undefined,
}))

const gridStyle = computed<StyleValue>(() =>
  gridWallStyle(columns.value.length, gap, rowUnit, rtl),
)

function tileStyle(index: number): StyleValue {
  return gridItemStyle(gridPlacements.value[index]?.span ?? 1, rowUnit, gap)
}

function planGridTiles(): void {
  const count = Math.max(columns.value.length, 1)
  const colWidth = resolvedColWidth(wallWidth.value, gap, count)
  const pitch = rowPitch(rowUnit, gap)
  gridPlacements.value = planGrid(
    items.map(item => aspectOf(item)),
    count,
    colWidth,
    pitch,
    maxSpan(colWidth, pitch),
    gap,
    extraRowSpan,
  )
}

function createColumns(count: number): Column[] {
  return Array.from({ length: count }).map(() => [])
}

function getColumnWidthTarget(columnIndex: number): number {
  return columnWidthTarget(columnWidth, columnIndex)
}

function columnCount(): number {
  const wallEl = wall.value
  if (!wallEl) {
    // Wall element is gone (empty results via v-if, before mount, after
    // unmount) while a redraw still fires — fall back instead of crashing.
    return Math.max(minColumns, 1)
  }
  const measured = wallEl.getBoundingClientRect().width
  wallWidth.value = measured
  return columnCountFor(measured, gap, columnWidth, minColumns, maxColumns)
}

if (ssrColumns > 0) {
  const newColumns = createColumns(ssrColumns)
  for (let i = 0; i < items.length; i++) {
    // Row-major and column-major both use round-robin for SSR
    newColumns[i % ssrColumns]!.push(i)
  }
  columns.value = newColumns
}

let currentRedrawId = 0
let lastGridKey = ''

/**
 * Identity of a computed grid-span placement. Width and gap feed the track
 * width, gap and rowUnit feed the pitch, so all three belong in the key —
 * without them a resize that keeps the column count would skip and leave
 * every span stale. `extraRowSpan` belongs there for the same reason and for a
 * sharper one: the card style resolves from an async GET, so the wall plans its
 * first pass at `0` and a mode that arrives later would otherwise leave every
 * span stale with no resize to notice.
 */
function gridLayoutKey(count: number): string {
  return `${count}|${wallWidth.value}|${gap}|${rowUnit}|${extraRowSpan}`
}

async function fillColumns(itemIndex: number, assignedRedrawId: number) {
  if (itemIndex >= items.length) {
    return
  }
  await nextTick()
  if (currentRedrawId !== assignedRedrawId) {
    // Skip if a new redraw has been requested in parallel,
    // e.g., in an onMounted hook during initial render
    return
  }
  const wallEl = wall.value
  if (!wallEl) {
    // Wall element is gone (v-if removed the grid, or the component was
    // unmounted mid-redraw) — abort this pass instead of crashing.
    return
  }

  if (rowMajor) {
    // Row-major: round-robin — items fill left-to-right, then top-to-bottom
    columns.value[itemIndex % columns.value.length]!.push(itemIndex)
  } else {
    // Column-major (original): assign each item to the shortest column
    const columnDivs = [...wallEl.children] as HTMLDivElement[]
    const target = columnDivs.reduce((prev, curr) =>
      curr.getBoundingClientRect().height < prev.getBoundingClientRect().height ? curr : prev,
    )
    columns.value[+target.dataset.index!]!.push(itemIndex)
  }

  await fillColumns(itemIndex + 1, assignedRedrawId)
}

async function redraw(force = false) {
  const newColumnCount = columnCount()
  // Column mode keeps its original skip rule verbatim; grid-span adds the
  // layout key because its output depends on more than the column count.
  const unchanged = gridSpan.value
    ? columns.value.length === newColumnCount && gridLayoutKey(newColumnCount) === lastGridKey
    : columns.value.length === newColumnCount
  if (unchanged && !force) {
    emit('redrawSkip')
    return
  }
  if (gridSpan.value) {
    lastGridKey = gridLayoutKey(newColumnCount)
  }
  const redrawId = ++currentRedrawId
  columns.value = createColumns(newColumnCount)
  const scrollY = scrollContainer ? scrollContainer.scrollTop : window.scrollY
  if (gridSpan.value) {
    // Height follows from the span, so no measuring pass and no per-item tick:
    // the whole list is placed in one synchronous sweep.
    planGridTiles()
  } else if (rowMajor) {
    // Row-major placement needs no measurement, so the whole list goes in one
    // synchronous pass. The async path yields a tick per item, which on a live
    // stream never finishes before the next arrival cancels it — that truncated
    // a running scan to its first card.
    for (let i = 0; i < items.length; i++) {
      columns.value[i % newColumnCount]!.push(i)
    }
  } else {
    await fillColumns(0, redrawId)
  }
  if (scrollContainer) {
    scrollContainer.scrollBy({ top: scrollY - scrollContainer.scrollTop })
  } else {
    window.scrollTo({ top: scrollY })
  }
  emit('redraw')
}

/**
 * Row-major only: place the tail after the already-placed prefix.
 * Placement is derived from `columns` rather than a separate counter — a counter
 * desyncs when a mount-time redraw and an items change interleave.
 *
 * The placed indices come back in COLUMN order, not ascending (row-major over 3
 * columns yields 0,3,6,1,4,7,...), so they must be validated as a set.
 */
function canAppend(): boolean {
  if (!append || !rowMajor || columns.value.length === 0) return false
  const placed = columns.value.flat()
  if (placed.length === 0 || placed.length >= items.length) return false
  const seen = new Set(placed)
  if (seen.size !== placed.length) return false
  for (let i = 0; i < placed.length; i++) {
    if (!seen.has(i)) return false
  }
  return true
}

function appendTail(from: number): void {
  const next = columns.value.map(column => [...column])
  for (let i = from; i < items.length; i++) {
    next[i % next.length]!.push(i)
  }
  columns.value = next
}

const resizeObserver =
  typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(debounce(() => redraw()))

// The wall element can be ABSENT — at mount and later. Five parents toggle this
// component with `v-if`, and this file's own comments at `fillColumns` record
// that the element disappears "via v-if, before mount, after unmount". The old
// `observe(wall.value!)` therefore threw
// `TypeError: ResizeObserver.observe: Argument 1 is not an object` inside a
// lifecycle hook, which takes the whole component's mount down with it (seen in
// the live app, not in a suite: happy-dom has no layout engine and no observer).
// The observer is now bound to the ELEMENT through a watcher: it attaches when
// the element appears and detaches when it goes away, so it can never be left
// observing a detached node and can never be handed a null.
const observedWall = ref<HTMLDivElement | null>(null)

function bindWallObserver(el: HTMLDivElement | null | undefined): void {
  const next = el ?? null
  if (observedWall.value === next) return
  if (observedWall.value) resizeObserver?.unobserve(observedWall.value)
  observedWall.value = next
  if (next) resizeObserver?.observe(next)
}

watch(wall, bindWallObserver, { flush: 'post' })

onMounted(async () => {
  await redraw()
  bindWallObserver(wall.value)
})

onBeforeUnmount(() => {
  // Invalidate in-flight fillColumns recursion so late async continuations
  // (await nextTick) exit via the redraw-id check instead of touching a
  // detached wall ref.
  currentRedrawId++
  bindWallObserver(null)
})

// Watch the LENGTH, not the reference: consumers stream results into the same
// array with push(), so the prop identity never changes and `() => items` never
// fired — the wall kept only its mount-time item. `.length` tracks the array's
// own dep, so in-place growth is seen, and placement only depends on indices.
watch(
  () => items.length,
  () => {
    if (canAppend()) {
      appendTail(columns.value.flat().length)
      emit('redraw')
      return
    }
    void redraw(true)
  },
)
watch([() => columnWidth, () => gap, () => minColumns, () => maxColumns], () => redraw())
// Switching layout, the row unit or the in-flow band invalidates every computed
// span, so force the pass instead of letting the skip rule fire.
watch([() => layout, () => rowUnit, () => extraRowSpan], () => redraw(true))
</script>

<template>
  <div ref="wall" class="masonry-wall" :style="gridSpan ? gridStyle : columnWallStyle">
    <!-- grid-span: ONE flat container, every tile a direct child, so document
         order is item order. No per-column wrappers exist in this branch. -->
    <template v-if="gridSpan">
      <div
        v-for="itemIndex in flatOrder"
        :key="keyMapper?.(items[itemIndex]!, gridPlacements[itemIndex]?.column ?? 0, gridPlacements[itemIndex]?.row ?? 0, itemIndex) ?? itemIndex"
        class="masonry-item"
        :data-column="gridPlacements[itemIndex]?.column ?? 0"
        :data-row="gridPlacements[itemIndex]?.row ?? 0"
        :style="tileStyle(itemIndex)"
      >
        <slot
          :item="items[itemIndex]!"
          :column="gridPlacements[itemIndex]?.column ?? 0"
          :column-count="columns.length"
          :row="gridPlacements[itemIndex]?.row ?? 0"
          :index="itemIndex"
        >
          {{ items[itemIndex] }}
        </slot>
      </div>
    </template>
    <template v-else>
      <div
        v-for="(column, columnIndex) in columns"
        :key="columnIndex"
        class="masonry-column"
        :data-index="columnIndex"
        :style="{
          display: 'flex',
          'flex-basis': `${getColumnWidthTarget(columnIndex)}px`,
          'flex-direction': 'column',
          'flex-grow': 1,
          gap: `${gap}px`,
          height: 'max-content',
          'min-width': 0,
        }"
      >
        <div
          v-for="(itemIndex, row) in column"
          :key="keyMapper?.(items[itemIndex]!, columnIndex, row, itemIndex) ?? itemIndex"
          class="masonry-item"
        >
          <slot
            :item="items[itemIndex]!"
            :column="columnIndex"
            :column-count="columns.length"
            :row="row"
            :index="itemIndex"
          >
            {{ items[itemIndex] }}
          </slot>
        </div>
      </div>
    </template>
  </div>
</template>
