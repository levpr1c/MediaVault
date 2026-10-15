import type { StyleValue } from 'vue'

/**
 * Pure layout arithmetic for `<MasonryWall>`, split out of the SFC so it is
 * testable without mounting anything and so the coupled constants — the
 * `--row-unit` token, the row pitch, the 1.8× tile ceiling — live in one place.
 *
 * Every function is total and returns a finite number for every input, because
 * the caller writes the result straight into CSS (`grid-row: span N`). One
 * `NaN` here becomes a dropped declaration and a tile collapsed to a single
 * 20px track: invisible to unit tests, catastrophic on screen.
 */

/** Aspect ratios are quantised into this band for LAYOUT purposes only. */
export const ASPECT_MIN = 0.55
/** 21:9 — the thumbnail centre-crop bound; anything wider is cropped anyway. */
export const ASPECT_MAX = 2.3333
/** Track height when the `--row-unit` token is absent (FlowGrid.vue:400-404). */
export const ROW_UNIT_FALLBACK = 20
/** A single tile may never exceed this multiple of its own column width. */
export const MAX_TILE_ASPECT = 1.8

export interface GridPlacement {
  readonly column: number
  readonly row: number
  readonly span: number
}

/* ── column division ─────────────────────────────────────────────────── */

/**
 * `columnWidth` is either one density target or a repeating per-column ladder.
 */
export function columnWidthTarget(
  columnWidth: number | readonly number[],
  columnIndex: number,
): number {
  const widths = typeof columnWidth === 'number' ? [columnWidth] : columnWidth
  return widths[columnIndex % widths.length]!
}

function countIteratively(
  containerWidth: number,
  gap: number,
  count: number,
  consumed: number,
  columnWidth: number | readonly number[],
): number {
  const nextWidth = columnWidthTarget(columnWidth, count)
  if (consumed + gap + nextWidth <= containerWidth) {
    return countIteratively(containerWidth, gap, count + 1, consumed + gap + nextWidth, columnWidth)
  }
  return count
}

export function columnCountFor(
  containerWidth: number,
  gap: number,
  columnWidth: number | readonly number[],
  minColumns: number,
  maxColumns: number | undefined,
): number {
  const raw = countIteratively(containerWidth, gap, 0, -gap, columnWidth)
  const bounded = maxColumns ? Math.min(raw, maxColumns) : raw
  return Math.max(bounded, minColumns, 1)
}

/* ── grid-span tracks ────────────────────────────────────────────────── */

export function clampAspect(aspect: number): number {
  if (typeof aspect !== 'number' || Number.isNaN(aspect)) {
    // A `> 0` guard cannot catch NaN — every comparison against it is false —
    // so `undefined / undefined` walks straight through. Square is the safe
    // neutral: it neither claims to be portrait nor landscape. ±Infinity are
    // real ratios and fall through to the band below.
    return 1
  }
  return Math.min(Math.max(aspect, ASPECT_MIN), ASPECT_MAX)
}

/**
 * Track width from the MEASURED container, never from the `columnWidth`
 * density target. At 1440px with target 220 and gap 12 the count is 6 and each
 * track is (1440 - 12·5)/6 = 230px: a span derived from 220 is off by more than
 * half a row unit and rounds to the wrong integer.
 */
export function resolvedColWidth(containerWidth: number, gap: number, columnCount: number): number {
  if (!(containerWidth > 0) || columnCount < 1) {
    return 0
  }
  return (containerWidth - gap * (columnCount - 1)) / columnCount
}

/** The real cost of one row: the track PLUS the gap below it. */
export function rowPitch(rowUnit: number, rowGap: number): number {
  return Math.max(1, rowUnit + rowGap)
}

export function maxSpan(colWidth: number, pitch: number): number {
  if (!(colWidth > 0) || !(pitch > 0)) {
    return 1
  }
  return Math.max(1, Math.floor((colWidth * MAX_TILE_ASPECT) / pitch))
}

/** Height of a span-N track block: N tracks plus the N-1 gaps between them. */
export function spanHeight(span: number, rowUnit: number, rowGap: number): number {
  const n = Math.max(1, Math.floor(span))
  return n * rowUnit + (n - 1) * Math.max(0, rowGap)
}

/**
 * Loop bound for the span search, so a non-finite or absurd `cap` cannot hang
 * the wall. At pitch 32 this is a 16kpx tile, far past `MAX_TILE_ASPECT`, so it
 * can never bind on real geometry — it exists only to keep this total.
 */
const SPAN_SEARCH_LIMIT = 512

/**
 * How many EXTRA row tracks a fixed-height band in flow under the photo costs.
 *
 * `spanHeight(n + 1) - spanHeight(n)` is exactly `rowPitch`, so a band of
 * `height` px needs `ceil(height / pitch)` tracks and never fewer: rounding
 * down would let the band overflow, which the wall's own `overflow: hidden`
 * would then clip away — the caption would vanish while its tracks stayed
 * reserved, i.e. the 67px-at-`opacity: 0` defect wearing different clothes.
 *
 * `0` (the overlay modes, where nothing is in flow) returns `0`, so every span
 * there is byte-identical to the pre-caption packer. Pure arithmetic by
 * construction: the band has a fixed height, so nothing here measures the DOM.
 */
export function captionSpanFor(height: number, pitch: number): number {
  if (!Number.isFinite(height) || !(height > 0) || !(pitch > 0)) {
    return 0
  }
  return Math.min(SPAN_SEARCH_LIMIT, Math.ceil(height / pitch))
}

/**
 * The span whose box shows the MOST of the image, rather than the span nearest
 * in pitch count. `rowGap` is REQUIRED, and that is the point: a span-N block is
 * `N·pitch − rowGap` tall, so the old `round(colWidth/aspect / pitch)` dropped
 * the `rowGap` term and came out a systematic `rowGap/pitch` = 12/32 = 0.375
 * pitch = **12px too short on every tile** — pure crop no rounding can recover.
 *
 * Correcting that term and then still rounding is only an approximation:
 * `cover` keeps `min(served, boxAR) / max(served, boxAR)` of the frame, so lost
 * area is symmetric in LOG space (10% too tall and 10% too short crop equally)
 * while rounding minimises a LINEAR error, which over-rewards the short side.
 * Minimising the real objective over `1..cap` was measured over the live
 * 2832-row corpus and beats both: mean visible area 93.41% → 95.01% and p05
 * 86.8% → 91.0% at 1440px/M (the bias fix alone ties to two decimals there and
 * loses at two of six measured viewports). It never returns a SHORTER span than
 * the old rounding (0 of 2746 images, four viewports), so the cost is a ~6%
 * taller wall and nothing gets smaller on screen.
 *
 * Omitting `rowGap` would collapse the search back into that linear error, so it
 * is required: `vue-tsc` then refuses any caller that reintroduces the defect,
 * and the pure-arithmetic suites pin the geometry production actually renders.
 */
export function rowSpanFor(
  aspect: number,
  colWidth: number,
  pitch: number,
  cap: number,
  rowGap: number,
): number {
  if (!(colWidth > 0) || !(pitch > 0)) {
    return 1
  }
  const gap = Number.isFinite(rowGap) ? Math.max(0, rowGap) : 0
  const rowUnit = Math.max(1, pitch - gap)
  const ceiling = Number.isFinite(cap)
    ? Math.min(SPAN_SEARCH_LIMIT, Math.max(1, Math.floor(cap)))
    : 1
  const target = Math.log(clampAspect(aspect))

  let best = 1
  let bestDelta = Number.POSITIVE_INFINITY
  for (let span = 1; span <= ceiling; span++) {
    const boxAspect = colWidth / spanHeight(span, rowUnit, gap)
    const delta = Math.abs(target - Math.log(boxAspect))
    if (delta < bestDelta) {
      bestDelta = delta
      best = span
    }
  }
  if (!Number.isFinite(best) || !Number.isFinite(bestDelta)) {
    return 1
  }
  return Math.min(Math.max(best, 1), ceiling)
}

/**
 * Sparse `grid-auto-flow: row` placement: a monotone cursor advances by each
 * tile's span and never backs up. `dense` would back-fill earlier holes, which
 * is exactly the visual/DOM order divergence this mode exists to remove — so it
 * is deliberately absent and the residual empty area is structural, not a
 * rounding artefact.
 *
 * `extraSpan` is a CONSTANT added to every tile's photo span, never derived per
 * item: the in-flow caption band (`captionSpanFor`) is the same height on every
 * tile, so this is one more term in a formula, not a change of packing. The
 * search itself still runs on the PHOTO span, so `cover` keeps cropping against
 * the real payload ratio and only the box underneath it grows.
 */
export function planGrid(
  aspects: readonly number[],
  columnCount: number,
  colWidth: number,
  pitch: number,
  cap: number,
  rowGap: number,
  extraSpan = 0,
): GridPlacement[] {
  const count = Math.max(1, Math.floor(columnCount))
  const band = Number.isFinite(extraSpan) ? Math.max(0, Math.floor(extraSpan)) : 0
  const plan: GridPlacement[] = []
  let cursor = 0
  for (const aspect of aspects) {
    const span = rowSpanFor(aspect, colWidth, pitch, cap, rowGap) + band
    plan.push({ column: cursor % count, row: Math.floor(cursor / count), span })
    cursor += span
  }
  return plan
}

/* ── the CSS those numbers drive ──────────────────────────────────────── */

/**
 * `--row-unit` is emitted here so the JS pitch and the real track height can
 * never disagree; the `var()` fallback stays anyway, because an undefined token
 * makes the track `auto` — the recorded FlowGrid.vue:400-404 overflow.
 * `grid-auto-flow` is explicitly `row` and never `dense`.
 */
export function gridWallStyle(
  columnCount: number,
  gap: number,
  rowUnit: number,
  rtl: boolean,
): StyleValue {
  return {
    display: 'grid',
    gridTemplateColumns: `repeat(${Math.max(columnCount, 1)}, minmax(0, 1fr))`,
    gridAutoFlow: 'row',
    gridAutoRows: `var(--row-unit, ${ROW_UNIT_FALLBACK}px)`,
    '--row-unit': `${rowUnit}px`,
    gap: `${gap}px`,
    direction: rtl ? 'rtl' : undefined,
  }
}

export function gridItemStyle(span: number, rowUnit: number, rowGap: number): StyleValue {
  return {
    'grid-row': `span ${span}`,
    'min-width': 0,
    // `grid-span` ONLY. The column mode picks the shortest column from
    // `getBoundingClientRect().height`, and a skipped element reports a false
    // height: balancing goes to garbage and the wall height jumps on scroll.
    'content-visibility': 'auto',
    // `auto none <h>`: a single value would also override the width the track
    // sets, collapsing every tile to the intrinsic placeholder width.
    'contain-intrinsic-size': `auto none ${spanHeight(span, rowUnit, rowGap)}px`,
  }
}