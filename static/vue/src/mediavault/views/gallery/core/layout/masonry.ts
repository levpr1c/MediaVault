/**
 * Masonry packer — column count and absolute placement.
 *
 * PURE AND SIDE-EFFECT-FREE. No `.vue`, no Pinia, no `window`, no DOM, no
 * ResizeObserver, no timers, no `Math.random`, no `Date.now`. It reads a
 * container width the CALLER measured (todo 7 does the measuring via
 * `ResizeObserver`, debounced 200ms) and returns numbers the caller writes
 * straight into `style`.
 *
 * ── WHY THE PACKER IS ALLOWED TO KNOW THE HEIGHTS ────────────────────────────
 * Every tile has a KNOWN width (the resolved column width) and a KNOWN ratio
 * (the capped preview ratio from `getThumbRatio`), so `height = colWidth /
 * ratio` is arithmetic — not a measurement. Nothing here waits for an image to
 * decode. That is the whole reason this module can be unit-tested: the real
 * gallery's packer cannot, because it balances on `getBoundingClientRect()
 * .height` of already-painted tiles and a skipped or lazy tile reports a false
 * height, sending the balance to garbage (`masonryWallLayout.ts:228-232`).
 *
 * ── TOTALNESS ───────────────────────────────────────────────────────────────
 * `columnCount` is TOTAL: for EVERY numeric `containerWidth`, `targetWidth`
 * and `gap` it returns a finite integer `≥ 1`, because the caller writes that
 * result straight into inline CSS — `columns: Infinity` becomes a dropped
 * declaration, which a unit test cannot see and a screenshot shows only as a
 * collapsed wall. Both guards are the same two-part test — not finite, OR not
 * positive — so one thought covers both halves: a dimension that is not a
 * positive finite number collapses to a single column. `!(x > 0)` alone is NOT
 * enough, because `+Infinity > 0` is true and would leak through.
 *
 * That totality is also what stops {@link computeMasonry} THROWING, which is
 * worse than returning a dropped declaration: `new Array<number>(columns)` is
 * a `RangeError` on a non-finite length. It does NOT sanitise `colWidth`, so a
 * `NaN` container width still packs into `colWidth: NaN` — callers feeding a
 * measured width in must still pass a finite number, exactly as
 * `computeGridGeometry` does before it calls.
 *
 * Separately, a non-finite or non-positive RATIO degrades to `DEFAULT_RATIO`
 * (1) rather than dividing by zero, so one bad row cannot produce an infinite
 * height.
 *
 * ── ROUND-ROBIN IS THE ALGORITHM, AND THE UNEVEN BOTTOM IS THE POINT ────────
 * Legacy assigns a column BEFORE any height exists:
 * `_colArrays[i % _cols].push(h)` (`static/legacy/shared/gallery/gallery.js:344-352`).
 * No tile is ever measured and no column is ever re-chosen, so with
 * variable-height items the columns END AT DIFFERENT HEIGHTS. That ragged
 * bottom is the defining property of the layout the owner asked for; it is not
 * a defect to level, and `masonry.spec.ts` pins it as a property — a column
 * whose natural slot is short stays short.
 *
 * The previous packer chose the SHORTEST column with a leftmost tie-break,
 * which flattened exactly that. That comparator is gone; do not restore it.
 *
 * ── WHAT ROUND-ROBIN MEANS FOR THE PLACEMENT MODEL ──────────────────────────
 * Legacy emits one `<div class="gallery-column">` per column and lets flexbox
 * stack the cards. This module returns absolute boxes instead, so the same
 * assignment is written `column = index % columns` over a running
 * `columnTops[c]` cursor: `y` IS that cursor and each tile advances it by its
 * own height plus the gutter. Same column for the same item, same vertical
 * stack, same ragged bottoms — with no per-column DOM to build and no measured
 * heights anywhere.
 */

import { DEFAULT_RATIO } from '../preview/thumb-ratio'

/**
 * Gutter between tiles on BOTH axes. Legacy: `#gallery.shared-grid{gap:8px}`
 * and `.gallery-column{gap:8px}` (`static/css/mediavault.css:61-62`), which is
 * also the `var gap = 8` that `calcColumnCount` divides by
 * (`gallery.js:562-569`). One constant because it is one number there too.
 */
export const WALL_GAP = 8

/** Absolute box for one item, in container-local pixels. */
export interface Placement {
  /** Index into the input array — the DOM order the caller rendered it in. */
  readonly index: number
  /** Column this item landed in, 0-based from the left. */
  readonly column: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Inputs to {@link computeMasonry}. `gap` defaults to {@link WALL_GAP}. */
export interface MasonryOptions {
  /** Measured width of the grid container in CSS pixels. */
  readonly containerWidth: number
  /** Desired column width (density target) in CSS pixels. */
  readonly targetWidth: number
  /** Gutter override; omit for {@link WALL_GAP}. */
  readonly gap?: number
  /**
   * HOW MANY TRACKS, when the caller already knows and the width must not decide.
   * Omit it and {@link columnCount} answers from `containerWidth`, as it always
   * has; pass it and that number is used VERBATIM, while `colWidth` is still
   * derived from the REAL `containerWidth` — which is the whole trick: the same
   * tracks, the same cards, a wider box, so every card grows in place.
   *
   * ── WHY THIS FIELD EXISTS (2026-11-23) ──────────────────────────────────────
   * The sidebar toggle hands the wall ~276px without asking it to re-plan its
   * tracks. Counting columns from the wider box answered "one more track", which
   * reassigns `index % columns` for 25 of 30 cards — the owner's «эффект шахматной
   * перестановки» exactly: every card below the top row takes a different cell, so
   * the wall reads as pieces being moved instead of cards changing size. With the
   * count pinned (5 at 1440 instead of 5 → 6) the same cards keep their track and
   * the freed width goes into the cards: 221.6 → 275.2 px, +24 %.
   *
   * It is a PASS-THROUGH, not a policy: which count a wall should keep is
   * `use-grid-layout`'s question, because it is the only side that knows the
   * sidebar's column. This function stays pure and total — a non-finite,
   * non-integer or `≤ 0` value falls back to {@link columnCount} rather than
   * reaching a style string.
   */
  readonly columns?: number
  /**
   * Per-item height occupied BELOW that item's own box, in DOM order — the
   * `show_gallery_tags: 'below'` caption (`ui/use-gallery-card-style.ts`).
   *
   * WHY IT IS HERE AND NOT IN THE TILE. Every tile is `position: absolute` at a
   * `--gv-x` / `--gv-y` the packer wrote (`GalleryTile.vue`'s script header), so
   * the packer is the ONLY thing that knows where the next tile goes. Content that
   * hangs below a tile — a caption, a sticky action row, a second line of chips —
   * is invisible to every other layer, and a taller `z-index` papers over the
   * collision instead of preventing it. The occupied height therefore has to reach
   * the column cursor BEFORE the next item is placed, and that is this array.
   *
   * It is PER ITEM rather than one wall-wide constant because only some tiles have
   * a caption: a `below` tile whose tags are all `META_TAGS` has none, and a wall
   * that reserved a caption row for all thirty would carry a 28px band of dead
   * space under every tile that had nothing to say.
   *
   * Omit it and every placement is bit-for-bit what it was before this field
   * existed — `extraHeightAt` answers `0` and `+ 0` is the identity.
   */
  readonly extraHeights?: readonly number[]
}

/**
 * The extra height for item `index`, sanitised.
 *
 * TOTAL by construction: a missing array, a short array, a `NaN`, an `Infinity` and
 * a negative or zero value all answer `0`. The two-part guard is the same shape as
 * {@link columnCount}'s — not finite OR not positive — because a `+Infinity` here
 * would put `Infinity` into `columnTops[c]`, and every later `y` in that column
 * would be `Infinity` too: one bad row would take a whole column with it, and the
 * wall's `containerHeight` with it.
 */
export function extraHeightAt(extraHeights: readonly number[] | undefined, index: number): number {
  if (extraHeights === undefined) return 0
  const raw = extraHeights[index]
  if (raw === undefined) return 0
  return Number.isFinite(raw) && raw > 0 ? raw : 0
}

/** The packed wall. `containerHeight` bounds every placement's bottom edge. */
export interface MasonryLayout {
  readonly columns: number
  readonly colWidth: number
  /** Bottom edge of the lowest tile, excluding the trailing gutter. `0` if empty. */
  readonly containerHeight: number
  readonly placements: readonly Placement[]
}

/**
 * How many columns fit at `targetWidth` — legacy's `calcColumnCount`
 * (`gallery.js:562-569`):
 * `max(1, round((containerWidth + gap) / (targetWidth + gap)))`.
 *
 * The `+gap` on the numerator is the `(n-1)` gutter correction: `n` columns
 * occupy `n·target + (n-1)·gap`, which rearranges to `n ≤ (W + gap)/(t + gap)`.
 *
 * `round` is not a rounding-error decision and must not be "tidied" to `floor`.
 * `floor` refuses a column until it is fully paid for; `round` accepts one that
 * is half paid for. A 790px container at target 220 is 3.5 strides wide:
 * `floor` answers 3 columns of 258px, `round` answers 4 of 194.5px. Legacy's
 * columns are `flex: 1` and simply fill whatever they are handed, so the second
 * answer is the one that looks like the reference. A silent `round → floor`
 * regression costs one column and is invisible in a screenshot, so
 * `masonry.spec.ts` pins the widths where the two disagree.
 *
 * The consequence, stated rather than "fixed": because `round` can round UP,
 * the resolved columns can come out NARROWER than `targetWidth`. They still
 * exactly fill the container (see {@link computeMasonry}), so nothing overflows
 * — they are simply a little under target.
 *
 * The two guards are deliberately the same shape, and together they are TOTAL:
 * any numeric `containerWidth`, `targetWidth` and `gap` produces a finite
 * integer `≥ 1`. A stride that cannot yield a column (zero, negative, `NaN`,
 * `±Infinity`) and a container that cannot hold one collapse to 1 together.
 * Both halves are needed: `!(x > 0)` alone does NOT reject `+Infinity`, which
 * is `> 0`, so it leaks straight through to a column count of `Infinity`.
 * Collapsing to 1 is also what `GalleryEmptyState` already gets from a
 * not-yet-measured width of `0`, so the guard changes nothing it depends on.
 * Legacy's `calcColumnCount` has NEITHER guard; do not copy that backwards.
 */
export function columnCount(containerWidth: number, targetWidth: number, gap: number = WALL_GAP): number {
  const stride = targetWidth + gap
  if (!Number.isFinite(stride) || !(stride > 0)) return 1
  if (!Number.isFinite(containerWidth) || !(containerWidth > 0)) return 1
  return Math.max(1, Math.round((containerWidth + gap) / stride))
}

/**
 * Packs items round-robin: item `i` goes to column `i % columns`.
 *
 * @param ratios  Display ratio PER ITEM in DOM order — the CAPPED value from
 *   `getThumbRatio`, not the raw source ratio, so the 9:21 floor is honoured by
 *   the box the caller sizes. A non-finite or non-positive entry degrades to
 *   `DEFAULT_RATIO` (1) so one bad row cannot produce an infinite height.
 * @param options Container and target geometry; see {@link MasonryOptions}.
 * @returns Placements in input order plus the geometry they were packed into.
 *
 * `x = column · (colWidth + gap)` and `y` is the previous tile in THAT column's
 * OCCUPIED bottom plus the gutter — occupied meaning its box plus its
 * `options.extraHeights` entry — so tiles in a column stack without overlapping and
 * neighbouring columns are exactly one gutter apart.
 * `colWidth · columns + gap · (columns - 1)` equals `containerWidth`
 * identically — the packer never over- or under-fills the container, which is
 * the invariant the whole wall rests on.
 *
 * `columnTops[c]` ends at each column's own bottom + gutter, so those entries
 * are NOT equal once the ratios differ. That spread is the layout, not noise:
 * `containerHeight` is the tallest one, which is the only figure that has to be
 * correct, because it is the element's own height.
 *
 * `options.columns` overrides the COUNT and nothing else: the tracks still divide
 * this same `containerWidth`, so the wall still exactly fills its box and the only
 * visible difference is that each card is wider than the density target asked for.
 * That is the sidebar toggle's whole geometry — see {@link MasonryOptions.columns}.
 */
/**
 * The number of tracks to pack into: the caller's, when it has one, else
 * {@link columnCount}'s answer for this box.
 *
 * Total, with the same two-part guard every dimension in this module uses — not
 * finite OR not positive — plus the integer test, because a column count is a
 * count: `new Array<number>(4.5)` is a `RangeError` and `4.5` in a style string is
 * a dropped declaration. Anything unusable therefore falls back to the width's
 * own answer rather than to `1`: a caller with a broken override is asking for
 * the normal wall, not for a single column.
 */
function resolveColumns(
  override: number | undefined,
  containerWidth: number,
  targetWidth: number,
  gap: number,
): number {
  if (override !== undefined && Number.isInteger(override) && override > 0) return override
  return columnCount(containerWidth, targetWidth, gap)
}

export function computeMasonry(ratios: readonly number[], options: MasonryOptions): MasonryLayout {
  const gap = options.gap ?? WALL_GAP
  const columns = resolveColumns(options.columns, options.containerWidth, options.targetWidth, gap)
  const colWidth = (options.containerWidth - gap * (columns - 1)) / columns

  // `columnTops[c]` is where the NEXT item in column c starts, i.e. the previous
  // tile's bottom plus the gutter. Seeding at 0 puts the first row flush with
  // the container's top edge, with no leading gutter.
  const columnTops = new Array<number>(columns).fill(0)
  const placements: Placement[] = []

  ratios.forEach((ratio, index) => {
    const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : DEFAULT_RATIO
    // Legacy's whole column assignment, in one expression: `_colArrays[i % _cols]`.
    // No comparison, no tie-break, no rebalancing — the cursor of column
    // `index % columns` is read and advanced, whatever the other columns hold.
    const column = index % columns
    const y = columnTops[column] ?? 0
    const height = colWidth / safeRatio
    // The cursor advances by the OCCUPIED height, not the box height. `height` stays
    // the media box — that is the number the tile paints into — while `extraHeightAt`
    // adds whatever hangs below it before the next item in this column is placed.
    // Zero when `extraHeights` is omitted, so every pinned placement is unchanged.
    const occupied = height + extraHeightAt(options.extraHeights, index)
    placements.push({
      index,
      column,
      x: column * (colWidth + gap),
      y,
      width: colWidth,
      height,
    })
    columnTops[column] = y + occupied + gap
  })

  // `columnTops` carries a trailing gutter, so the wall's true height is one
  // gap less than its tallest entry. Reducing from 0 keeps an empty input at 0
  // instead of `Math.max()` of nothing (-Infinity).
  const tallestTop = columnTops.reduce((max, top) => Math.max(max, top), 0)
  const containerHeight = placements.length === 0 ? 0 : tallestTop - gap

  return { columns, colWidth, containerHeight, placements }
}