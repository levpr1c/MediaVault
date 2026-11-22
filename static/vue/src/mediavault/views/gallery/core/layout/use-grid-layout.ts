/**
 * Grid layout — masonry placement application and fixed square cells.
 *
 * Two halves, deliberately separated by a single exported seam:
 *
 *   1. {@link computeGridGeometry} — PURE. Chooses the branch (masonry vs
 *      fixed), packs, and derives `objectFit`. No Vue, no DOM, no timers. The
 *      unit spec drives this half directly.
 *   2. {@link useGridLayout} — the composable. Owns the parts a pure function
 *      cannot: observing a container, debouncing, tearing down.
 *
 * ── WHY THE MODE BRANCH LIVES BELOW THE OBSERVER ─────────────────────────────
 * The two modes are genuinely different geometry — masonry derives its columns
 * from the density target, fixed is a hard 4-track grid — so this is a real
 * branch, not a two-line decision over shared maths. It still lives in the PURE
 * half, because that is what lets the spec prove "Fixed ignores ratios" and
 * "Fixed is four tracks" without a browser.
 *
 * ── THE 9:21 RULE DOES NOT APPLY IN FIXED MODE ───────────────────────────────
 * The brief: "Not applied in Fixed mode." In Masonry the crop is performed by
 * SIZING THE BOX at the capped ratio (`computeMasonry` divides `colWidth` by it)
 * while `object-fit: cover` with `object-position: top` reveals the top of a
 * taller source — the caller owns that CSS. In Fixed the cells are square by
 * definition, so the ratios are consumed for their COUNT (one tile per item)
 * and ignored for geometry; `objectFit` is then whatever the store says, which
 * is the only place `contain` is reachable at all.
 *
 * ── NO VIEWPORT READS ────────────────────────────────────────────────────────
 * There is no `window.innerWidth`, no `window.innerHeight` and no JS media query
 * anywhere in this file — the project-wide ban. The container is measured with
 * `ResizeObserver`, which is the only measure that is correct inside a container
 * whose width is not the viewport's.
 *
 * The sidebar is that container's other half: a 260px flex sibling above
 * 599.98px whose width animates on every collapse, so the wall has to be
 * re-measured mid-flight. Below that breakpoint the sidebar is a fixed drawer
 * and takes no width, so a collapse there cannot reach this observer at all —
 * but a viewport resize still can, and it is the same kind of stream, so
 * everything below stands exactly as written.
 *
 * ── WHY THE RECOMPUTE IS DEBOUNCED, AND ONLY THE RESIZE PATH ─────────────────
 * A viewport resize drives the container's width through a drag, and
 * `ResizeObserver` fires on every frame of it. Recomputing per frame would
 * repack the wall ~20 times mid-drag, so the resize path is a TRAILING debounce:
 * the timer is reset on each observation and fires once, 200ms after the last
 * one. Trailing rather than leading because the first observation of a drag
 * measures the width it is LEAVING — leading-edge would repack the wall
 * mid-drag, at the old width, and hold that value until the next resize.
 *
 * Discrete option changes (mode / density / fit / ratios) deliberately do NOT
 * go through the debounce. A mode toggle is a click, not a stream, and delaying
 * it 200ms is a perceptible input lag for no benefit.
 *
 * ── AND WHAT THE COMMIT ITSELF CHECKS ────────────────────────────────────────
 * The debounce assumes the observation stream is dense. It is the browser's to
 * give and it is not always: Firefox left a 375ms hole in the middle of a 350ms
 * sidebar collapse, and the trailing timer fired straight into it, repacking the
 * wall twice for one collapse. So `fire()` re-measures before it commits and
 * restarts the window if the width has moved on. The detail, and the measurement,
 * are on `fire()` itself.
 *
 * ── THE SECOND PACK, PACKED BEFORE IT IS NEEDED ──────────────────────────────
 * A commit cannot happen while the sidebar's 160ms `width` transition is running —
 * the gate above, and it is right — so the wall is 200-570ms away from having the
 * pack the reader just asked for. The gesture that answers the click therefore used
 * to have nothing to animate until the packer landed: measured at 2560x1080, the
 * first phase began 444ms after the click.
 *
 * {@link GridLayout.altPack} is the answer: the SAME packer, run a second time for
 * the width the wall would have if the sidebar were toggled — the measured width
 * plus or minus the sidebar's own column — and packed with the track count the wall
 * is ALREADY wearing, never one re-counted for the wider box. That one argument is
 * what makes the toggle a change of card SIZE instead of a change of cells: the
 * wider box is divided into the same tracks, so `index % columns` cannot reassign a
 * single card (see {@link GridLayout.altPack} and `publishAlt`). The size of the
 * sidebar column is not guessed here: it arrives through
 * {@link GridLayoutOptions.altWidthPx}, which the caller measures off the sidebar
 * element (`ui/use-gallery-sidebar-geometry.ts`), and a delta of `0` — an unmeasured
 * sidebar, the drawer below the breakpoint — means there is no alternative pack at all.
 *
 * It is recomputed inside {@link recompute}, i.e. on the same debounced cadence as
 * the live pack and never per observed frame, and it costs one pure arithmetic pass
 * over the ratios. Nothing here publishes it: `altPack` is a ref the wall reads AT
 * THE CLICK, and the flight then animates to it while the real pack is still on its
 * way. Whether the two agree is `use-grid-transition`'s question, not this file's.
 */

import { computed, onBeforeUnmount, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'

import { DENSITY_TARGET_WIDTH } from './density'
import { WALL_GAP, columnCount, computeMasonry, extraHeightAt, type Placement } from './masonry'
import type { Density, Fit, GridMode } from '../types'

/*
 * ── FIXED MODE IS LEGACY'S GRID, NOT A DENSITY-SIZED MESH ────────────────────
 * `mediavault.css:187-188`, verbatim:
 *
 *   #gallery.fixed { display: grid; grid-template-columns:
 *                    repeat(var(--grid-cols, 4), 1fr); gap: 12px;
 *                    justify-items: center }
 *   #gallery.fixed .file-card { width: 100%; max-width: 280px }
 *
 * `--grid-cols` is `4` in `:root` (`mediavault.css:7`) and nothing in the
 * legacy tree ever overrides it, so the track count is a CONSTANT. It does not
 * come from the density target and it does not come from the container width —
 * that is the visible change from the density-sized square mesh this mode used
 * to produce.
 *
 * `1fr` tracks share the container minus three 12px gutters; `justify-items:
 * center` centres a tile inside its OWN track; `max-width: 280px` is what stops
 * a 1920px wall from drawing four 470px tiles. So the x pitch is the TRACK
 * pitch and the y pitch is the (narrower) TILE pitch, which is also what
 * `grid-auto-rows: auto` over centred items does in CSS.
 */
export const FIXED_COLUMNS = 4

/** Fixed-mode gutter. Legacy's own `gap: 12px` — deliberately NOT {@link WALL_GAP}. */
export const FIXED_GAP = 12

/** Legacy's `.file-card { max-width: 280px }` inside a `1fr` track. */
export const FIXED_TILE_MAX_WIDTH = 280

/** Trailing-debounce window for resize-driven recomputes, in milliseconds. */
export const DEFAULT_DEBOUNCE_MS = 200

/**
 * How far the live width may differ from the last observed one before the commit
 * is treated as stale and the window is restarted. Half a pixel, because that is
 * the unit `contentRect` and `getBoundingClientRect` disagree by at rest — the
 * comparison must not fire on rounding alone, and a real in-flight width is
 * moving by far more than this every frame.
 */
const STALE_EPSILON_PX = 0.5

/**
 * Do two placements describe the same box? Used only to keep `altPack`'s object
 * identity across recomputes that produced identical arithmetic, so the wall's
 * `watch` on it does not fire for a pack nothing changed.
 */
function samePlacement(a: Placement | undefined, b: Placement | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.column === b.column
}

/** Everything {@link computeGridGeometry} needs. `containerWidth` is a CSS-pixel measurement. */
export interface GridGeometryInput {
  /** Display ratio PER ITEM in DOM order — the CAPPED value from `getThumbRatio`. */
  readonly ratios: readonly number[]
  /** Measured container width. Sanitised inside, so `NaN`/`-1` cannot escape. */
  readonly containerWidth: number
  readonly gridMode: GridMode
  /** Density target for this pass — resolve it with {@link resolveTargetWidth}. */
  readonly targetWidth: number
  readonly fit: Fit
  readonly gap?: number
  /**
   * HOW MANY TRACKS, when the caller has decided and the width must not. Omitted
   * means the packer's own density rule, exactly as before.
   *
   * THIS IS THE SIDEBAR TOGGLE'S LOCK, and it exists because of one measured
   * number. Handing the wall the sidebar's 276px and letting it re-count its
   * tracks answered "one more track" (5 → 6 at 1440), and `index % columns`
   * reassigns 25 of 30 cards: that is the owner's «эффект шахматной перестановки»
   * — cards taking each other's cells — not cards changing size. Packed at the
   * count it already has, the same wall gives every card +24 % width in place.
   * See {@link useGridLayout}'s `recompute` for where the number comes from.
   */
  readonly columns?: number
  /**
   * Per-item height occupied below that item's box — the `below` caption. See
   * {@link MasonryOptions.extraHeights}; it reaches both branches here, because a
   * caption that the packer ignored in FIXED mode would overlap the next row just
   * as surely as one it ignored in masonry.
   */
  readonly extraHeights?: readonly number[]
}

/** The packed wall plus the fit the tile's `<img>` should use. */
export interface GridGeometry {
  readonly columns: number
  readonly colWidth: number
  /** Bottom edge of the lowest tile, excluding the trailing gutter. `0` if empty. */
  readonly containerHeight: number
  readonly placements: readonly Placement[]
  /** `'cover'` always in masonry; the store's `fit` in fixed mode. */
  readonly objectFit: Fit
}

/** Density → column target. A caller-supplied map REPLACES the default wholesale, never merges. */
export function resolveTargetWidth(
  density: Density,
  targetWidths: Readonly<Record<Density, number>> = DENSITY_TARGET_WIDTH,
): number {
  return targetWidths[density]
}

/**
 * Uniform square cells, row-major, inside legacy's fixed grid.
 *
 * The tile is SQUARE at `min(track, 280)` and centred in its track, so when the
 * 280px cap bites the x pitch (`track + gap`) and the y pitch (`cell + gap`) are
 * different numbers — which is exactly `justify-items: center` over
 * `grid-auto-rows: auto`. `ratio` is never read: fixed cells are square by
 * definition, which is also why the 9:21 floor does not apply in this mode.
 *
 * Rows advance by the OCCUPIED height, so a `below` caption moves the row below it.
 * A row's own pitch is set by its TALLEST occupant — one captioned tile in a row
 * lifts the whole row, exactly as the tallest cell in a CSS grid row lifts it — so
 * the cursors are built in two passes rather than read from a running index.
 * With no extras every `rowExtra` is `0` and `rowTop[row]` reduces to
 * `row · (cell + gap)`, the number this function returned before the field existed.
 */
function fixedCells(
  count: number,
  columns: number,
  track: number,
  cell: number,
  gap: number,
  extraHeights: readonly number[] | undefined,
): { readonly placements: readonly Placement[]; readonly bottom: number } {
  const inset = (track - cell) / 2
  const rows = Math.ceil(count / columns)

  const rowExtra: number[] = []
  for (let row = 0; row < rows; row++) {
    let tallest = 0
    for (let column = 0; column < columns; column++) {
      tallest = Math.max(tallest, extraHeightAt(extraHeights, row * columns + column))
    }
    rowExtra[row] = tallest
  }

  const rowTops: number[] = []
  for (let row = 0; row < rows; row++) {
    rowTops[row] = row === 0 ? 0 : (rowTops[row - 1] ?? 0) + cell + gap + (rowExtra[row - 1] ?? 0)
  }

  const placements = Array.from({ length: count }, (_ignored, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    return {
      index,
      column,
      x: column * (track + gap) + inset,
      y: rowTops[row] ?? 0,
      width: cell,
      height: cell,
    }
  })

  return {
    placements,
    bottom: rows === 0 ? 0 : (rowTops[rows - 1] ?? 0) + cell + (rowExtra[rows - 1] ?? 0),
  }
}

/**
 * Legacy's fixed branch, as numbers. `columns` is the `:root --grid-cols`
 * constant, never a function of the density target or the container width;
 * `colWidth` is the TRACK, which is the quantity that fills the container.
 */
function fixedGeometry(
  count: number,
  containerWidth: number,
  gap: number,
  fit: Fit,
  extraHeights: readonly number[] | undefined,
): GridGeometry {
  // An unmeasurable container collapses to one track: four tracks of a negative
  // width is a declaration the browser drops. `computeGridGeometry` has already
  // sanitised the width to a finite `≥ 0`, so the positivity test is total here.
  const columns = containerWidth > 0 ? FIXED_COLUMNS : 1
  const track = Math.max(0, (containerWidth - gap * (columns - 1)) / columns)
  const cell = Math.min(track, FIXED_TILE_MAX_WIDTH)
  const grid = fixedCells(count, columns, track, cell, gap, extraHeights)
  return {
    columns,
    colWidth: track,
    containerHeight: grid.bottom,
    placements: grid.placements,
    objectFit: fit,
  }
}

/**
 * The layout for one (ratios, width, mode, density, fit) tuple. Total by
 * construction: a hidden container measures `0`, which yields `columns: 1`,
 * `colWidth: 0` and a finite `containerHeight` — never `NaN`/`Infinity`, which
 * would land in a style string as a DROPPED declaration.
 *
 * `gap` overrides the gutter of whichever mode is ACTIVE; omitting it gives
 * masonry {@link WALL_GAP} and fixed {@link FIXED_GAP}, which are different
 * numbers in legacy and must not be unified.
 */
export function computeGridGeometry(input: GridGeometryInput): GridGeometry {
  const measured = input.containerWidth
  const containerWidth = Number.isFinite(measured) && measured > 0 ? measured : 0

  if (input.gridMode === 'fixed') {
    return fixedGeometry(input.ratios.length, containerWidth, input.gap ?? FIXED_GAP, input.fit, input.extraHeights)
  }

  const packed = computeMasonry(input.ratios, {
    containerWidth,
    targetWidth: input.targetWidth,
    gap: input.gap ?? WALL_GAP,
    columns: input.columns,
    extraHeights: input.extraHeights,
  })
  return { ...packed, objectFit: 'cover' }
}

export interface GridLayoutOptions {
  /** CAPPED ratios from `getThumbRatio`, in DOM order. Replaced wholesale, never mutated. */
  readonly ratios: Ref<readonly number[]>
  readonly gridMode: Ref<GridMode>
  readonly density: Ref<Density>
  readonly fit: Ref<Fit>
  readonly targetWidths?: Readonly<Record<Density, number>>
  readonly gap?: number
  readonly debounceMs?: number
  /**
   * Per-item occupied height below the box — see {@link GridGeometryInput.extraHeights}.
   *
   * OPTIONAL on purpose: `GalleryCoreGridLayout.test.ts` builds its harness from a
   * four-field options object, and a required field here would be a breaking change
   * to the composable's contract for a feature only one caller uses. It is also in
   * the discrete-change watch list below, so flipping the card style repacks the wall
   * on the spot instead of waiting for a resize to notice.
   */
  readonly extraHeights?: Ref<readonly number[]>
  /**
   * SIGNED pixels between the width the wall has and the width it would have after a
   * sidebar toggle: `+column` while the panel is open (collapsing hands the wall the
   * column back), `-column` while it is collapsed, `0` when there is no column to hand
   * over at all — the drawer below the breakpoint, a sidebar nothing has measured yet.
   *
   * A GETTER rather than a `Ref` because the caller measures an element: the value is
   * read once per commit, exactly like {@link recompute}'s own width, and never on a
   * frame of the panel's transition.
   */
  readonly altWidthPx?: () => number
  /**
   * HOW MUCH WIDER THE WALL IS THAN IT WOULD BE WITH THE PANEL IN THE ROW — `0` while the
   * panel is out, the whole column once it is away, and every value in between for the
   * 160 ms its `width` animates.
   *
   * THE COLUMN COUNT IS DERIVED FROM THIS, and that is the whole reason it exists. The
   * count has to be the one the wall would have with the panel PRESENT — the same number
   * in both states, so a toggle changes card sizes and nothing else — and the honest way
   * to say that is `wallWidth − wallGain`, because the panel hands that width over
   * gradually and takes it back gradually. Measured at 1440x900: `1132 + 0 = 1408 + 276
   * = 1408` on every frame, so the reference is 1132 throughout and the count is 5
   * whether the panel is out, in, or half-way.
   *
   * ── WHY A SIGNED DELTA ALONE IS NOT ENOUGH (MEASURED) ──────────────────────
   * `altWidthPx` says which WAY the wall is about to move and by how much, and
   * `min(w, w + delta)` reproduces the reference AT REST. Mid-animation it does not:
   * with the panel half-way (`w` 1270, still "open") the minimum is 1270, which is
   * neither state's width, and a commit landing there packed the wall at a count that
   * belongs to no width the reader can name. On the animated path the geometry lock
   * hides that window; with `prefers-reduced-motion` there is no lock, and the flash of
   * an intermediate pack was visible for a frame.
   *
   * A getter, read once per commit, exactly like {@link altWidthPx}. Absent falls back
   * to the delta rule, so a caller with no DOM to measure still gets the at-rest answer.
   */
  readonly wallGainPx?: () => number
  /**
   * THE WALL'S GEOMETRY IS SOMEBODY ELSE'S FOR THE DURATION OF A FLIGHT.
   *
   * While this is `true` NO commit is published — not from an observation, not from the
   * debounce, not from the caption map, not from a density pick. `pendingWidth` keeps
   * tracking the box (the release commits it), and nothing else about the composable
   * changes: the pack it is already holding simply stays the pack on record.
   *
   * ── WHY, MEASURED (2026-11-22) ──────────────────────────────────────────────
   * A rebuild with a precomputed pack writes its boxes ONCE, at the `leave -> morph`
   * boundary. The sidebar's 160 ms `width` transition and this composable's 60 ms window
   * do not know that: measured on the live wall at 1440x900, `data-column-count` — which
   * ONLY a commit writes — moved 5 -> 6 at **466 ms**, i.e. in the middle of `morph`,
   * and the commit re-rendered all thirty tiles under the defocus. On a machine where
   * that commit lands inside `leave` instead (the owner's trace) the wall takes an
   * INTERMEDIATE pack: the card is given two `x` values and the first one arrives while
   * the photograph is still 37 % sharp. That is the «резкость» — a pack nobody asked
   * for, painted under a blur that has not closed yet.
   *
   * So the flight owns the geometry while it is in the air (`use-grid-transition`'s
   * `geometryLock`), and the observed width takes over on the landing frame — which is
   * also the moment `audit` compares the two and `snap()` absorbs a sub-pixel difference.
   */
  readonly frozen?: Ref<boolean>
}

export interface GridLayout {
  /** Bind to the wall element. The composable observes it and stamps the data attributes. */
  readonly containerRef: Ref<HTMLElement | null>
  readonly columns: Ref<number>
  readonly colWidth: Ref<number>
  readonly containerHeight: Ref<number>
  readonly placements: Ref<readonly Placement[]>
  /** What the tile's `<img>` should use; the caller writes it into `style.objectFit`. */
  readonly objectFit: Ref<Fit>
  /**
   * Bumps ONCE per width observation that actually moved the box, and never for a
   * height-only delivery or for the first measurement of a mounted element.
   *
   * ── WHY THE WALL NEEDS IT ──────────────────────────────────────────────────
   * A re-layout is not an event the wall can see: the pack is committed 60 ms after the
   * width has STOPPED moving (`fire()` refuses a width a running transition has not
   * finished — measured on the live wall, 2026-11-22: 160 ms of panel, then the window,
   * then the commit at ~260 ms after the click). This counter is the moment the box
   * STARTED moving: the first observation past the rounding slack, which in Firefox on
   * a software-rendered box arrived 1–4 frames after the click (85–191 ms, frame time
   * 33–50 ms there) and is one frame at 60 Hz. It is what lets
   * `use-grid-transition`'s `rebuild()` open its wait for the packer on the click's own
   * frame (and mark the wall busy and snapshot what is on screen while the OLD pack is
   * still the one on screen) instead of starting after the debounce window.
   *
   * It does NOT open a phase by itself: the pack decides which cards were rearranged,
   * so the flight waits for it (`config.rebuild.packWait`) and only then paints.
   *
   * It carries no width: it is a tick, not a measurement. The pack still comes from
   * `placements`, measured and coalesced, so no second opinion about geometry exists.
   */
  readonly resizeTick: Ref<number>
  /**
   * THE PACK THE WALL WOULD WEAR IF THE SIDEBAR WERE TOGGLED — computed on the live
   * pack's own cadence, from the measured column in {@link GridLayoutOptions.altWidthPx}.
   *
   * `null` until a column has been measured (the cold start: a wall that has just
   * mounted has no reading yet), below the breakpoint, and on any wall whose caller
   * passes no delta. A `null` here is not an error — it is the signal the wall reads to
   * fall back to the old path, which waits for the packer and therefore has nothing to
   * animate until it lands.
   *
   * It is a PACK, not a preview: the same `Placement` objects the packer would publish,
   * for `width` (which {@link GridAltPack} carries, because the flight has to keep
   * packing for that width after the sidebar has already moved).
   *
   * ITS `columns` IS THE LIVE PACK'S, always. This pack exists to change how big the
   * cards are, never which cell a card sits in — see `publishAlt`.
   */
  readonly altPack: Ref<GridAltPack | null>
  /**
   * The geometry for an ARBITRARY width, from the current inputs, with no publishing.
   *
   * The flight uses it in the swap frame: the caption heights of the toggled wall are
   * measured there, in the same unpainted frame, so the pack that first paints is the
   * measured one and the wall does not earn a second, unexplained move 60ms later. Same
   * arithmetic as the live pack — one packer, no second opinion.
   *
   * The TRACK COUNT defaults to the one the wall is wearing, so the re-pack re-lays the
   * cells the flight is already flying to instead of re-counting them for the target
   * width — which is the same defect {@link GridAltPack} had one level up.
   */
  readonly packForWidth: (width: number, columns?: number) => GridGeometry
}

/** See {@link GridLayout.altPack}. */
export interface GridAltPack {
  /** The width this pack was computed for — `observed + delta`, never a guess. */
  readonly width: number
  /** Signed px between {@link GridAltPack.width} and the observed width. */
  readonly delta: number
  readonly columns: number
  readonly height: number
  readonly placements: readonly Placement[]
}

/**
 * Measure a container and publish its grid layout.
 *
 * Must be called from `setup()`: it registers `onBeforeUnmount`, and a leaked
 * `ResizeObserver` keeps firing after the wall is gone.
 */
export function useGridLayout(options: GridLayoutOptions): GridLayout {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const targetWidths = options.targetWidths ?? DENSITY_TARGET_WIDTH

  const containerRef = ref<HTMLElement | null>(null)
  const columns = ref(1)
  const colWidth = ref(0)
  const containerHeight = ref(0)
  const placements = shallowRef<readonly Placement[]>([])
  const objectFit = ref<Fit>('cover')
  const resizeTick = ref(0)
  const altPack = shallowRef<GridAltPack | null>(null)

  /**
   * Has this element been measured once? The observer's FIRST delivery repeats the
   * width the template ref already handed us, so a tick there would open a rebuild
   * flight for a wall that has not moved at all.
   */
  let primed = false

  const targetWidth: ComputedRef<number> = computed(() => resolveTargetWidth(options.density.value, targetWidths))

  /** Latest observation, captured on the observer thread and consumed by the debounce. */
  let pendingWidth = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let flight: number | null = null

  function recompute(measuredWidth: number): void {
    // ── AND NO PACK IS PUBLISHED AT ALL WHILE A FLIGHT OWNS THE GEOMETRY ──────
    // See {@link GridLayoutOptions.frozen}. This is the FIRST gate, ahead of the
    // still-moving-width one, because a frozen commit must not even reschedule: the
    // release below publishes the width the box has ended up at, and there is nothing
    // for a timer to do in between.
    if (options.frozen?.value === true) return
    // ── A PACK IS NEVER PUBLISHED FOR A BOX THAT IS STILL MOVING ──────────────
    // Measured on the live wall, 2026-11-22 (Firefox, 1440x900, `below`): the
    // sidebar's 160 ms `width` transition re-wraps every tile's tag strip, the caption
    // observer delivers the new heights four frames in, and this discrete watcher
    // repacked the wall for the width it was passing THROUGH — 1322 of an eventual
    // 1408, published **71 ms** into a collapse that was still running until ~150.
    // The wall then stood in a 1322-wide pack inside a 1408 box, and the real pack
    // arrived 160 ms later as a second, unexplained move.
    //
    // The `fire()` path already refuses exactly this (a stale width, or a width
    // transition still running). This is the same rule applied to the OTHER two
    // writers — the discrete option watcher and the caption map — so every commit goes
    // through one gate. A refused commit is not lost: `schedule()` guarantees a
    // `fire()` after the window, and `fire()` re-measures and publishes then.
    if (isWidthStillMoving()) {
      schedule()
      return
    }
    const geometry = packForWidth(measuredWidth, liveColumns(measuredWidth))
    columns.value = geometry.columns
    colWidth.value = geometry.colWidth
    containerHeight.value = geometry.containerHeight
    placements.value = geometry.placements
    objectFit.value = geometry.objectFit
    publishAlt(measuredWidth)
    stampContainer(geometry.columns)
    announceRecompute()
  }

  /**
   * The pack for any width, from the CURRENT inputs. `containerWidth` is sanitised by
   * {@link computeGridGeometry} itself, so a `0` or a `NaN` degrades to one column
   * instead of reaching a style string.
   *
   * `columns` defaults to the count the wall is WEARING — the flight's swap-frame
   * re-pack therefore re-lays the same tracks for the width the flight is heading to,
   * which is the same count the precomputed target used. Omit it only for a pack that
   * is allowed to choose its own.
   */
  function packForWidth(width: number, trackCount: number = columns.value): GridGeometry {
    return computeGridGeometry({
      ratios: options.ratios.value,
      containerWidth: width,
      gridMode: options.gridMode.value,
      targetWidth: targetWidth.value,
      fit: options.fit.value,
      gap: options.gap,
      columns: trackCount,
      extraHeights: options.extraHeights?.value,
    })
  }

  /**
   * ── THE COLUMN COUNT IS A PROPERTY OF THE WORKSPACE, NOT OF THE PANEL ───────
   * How many tracks a wall that measures `width` packs, in EITHER sidebar state — the
   * same answer in both, which is what makes a toggle a change of card SIZE and nothing
   * else:
   *
   *   1440×900, open:   wall 1132, gain 0   → ref 1132 → round(1140/228) = 5 tracks
   *                     → colWidth 221.6
   *   1440×900, closed: wall 1408, gain 276 → ref 1408−276 = 1132 → 5 tracks
   *                     → colWidth 275.2  (+25 %)
   *
   * Counting on the wall's own width instead answers 6 while the panel is out — 182px
   * cards, i.e. the density setting silently violated in the state the reader spends most
   * of their time in — and, worse, `index % columns` then reassigns 25 of 30 cards on the
   * toggle: the owner's «эффект шахматной перестановки». Counting on the reference costs
   * the wide state its density target and buys both states the same cells.
   *
   * WHY IT IS NOT A "LOCK": a window resize still re-derives, because the wall and the
   * occupancy are both measured and the workspace changes with the window. Only a toggle
   * — the one gesture that moves the INNER width without moving the workspace — is
   * invisible to it. A drawer below the breakpoint hands over nothing to measure, so the
   * reference is the wall's own width and the packer's density rule answers exactly as it
   * did before any of this existed.
   *
   * See {@link columnReferenceWidth} for the arithmetic and for what happens when the
   * caller cannot tell us the occupancy.
   */
  function liveColumns(width: number): number {
    return columnCount(columnReferenceWidth(width), targetWidth.value, options.gap ?? WALL_GAP)
  }

  function columnReferenceWidth(width: number): number {
    const gain = options.wallGainPx?.() ?? Number.NaN
    if (Number.isFinite(gain) && gain >= 0) {
      const reference = width - gain
      if (Number.isFinite(reference) && reference > 0) return reference
    }
    const delta = options.altWidthPx?.() ?? 0
    const alternate = width + delta
    if (!Number.isFinite(alternate) || !(alternate > 0)) return width
    return Math.min(width, alternate)
  }

  /**
   * Pack the alternative width — on the LIVE commit's cadence, never per observed
   * frame, and never while the width is still moving (which is why it is called from
   * {@link recompute} and nowhere else).
   *
   * A delta of `0` CLEARS the pack rather than packing the live width twice: the wall
   * reads `null` as "fall back to waiting for the packer", and a pack that is merely a
   * copy of the live one would make the difference between "precomputed" and "not yet
   * known" invisible to it.
   *
   * ── AND IT PACKS THE LIVE TRACK COUNT, NOT ONE OF ITS OWN ───────────────────
   * `columns.value` is passed explicitly. That is the whole fix for the gesture this
   * pack exists to serve: re-counting the tracks for the wider box answered "one more
   * column" (5 → 6 at 1440), `masonry.ts` reassigns `index % columns`, and 25 of 30
   * cards took a different cell under the blur — a permutation, which is the one thing
   * the owner says he can still see. The same count over the wider box is the same
   * cards in the same cells, 24 % wider. See {@link useGridLayout}'s `liveColumns` for
   * why the live count itself no longer reacts to the panel.
   */
  function publishAlt(measuredWidth: number): void {
    const delta = options.altWidthPx?.() ?? 0
    if (!Number.isFinite(delta) || delta === 0) {
      altPack.value = null
      return
    }
    const width = measuredWidth + delta
    if (!Number.isFinite(width) || !(width > 0)) {
      altPack.value = null
      return
    }
    const geometry = packForWidth(width, columns.value)
    const previous = altPack.value
    if (
      previous !== null &&
      previous.width === width &&
      previous.delta === delta &&
      previous.columns === geometry.columns &&
      previous.height === geometry.containerHeight &&
      previous.placements.length === geometry.placements.length &&
      previous.placements.every((placement, index) => samePlacement(placement, geometry.placements[index]))
    ) {
      return
    }
    altPack.value = {
      width,
      delta,
      columns: geometry.columns,
      height: geometry.containerHeight,
      placements: geometry.placements,
    }
  }

  /**
   * `data-column-count` is the seam a resize is checked through: it holds while
   * the observation stream is coalesced, then moves once — `data-grid-mode` is
   * stamped the same way. The spec asserts that over a FAKE observer, so it pins
   * the debounce's timing and NOT a real CSS transition; that one was measured by
   * hand. Both are compared before writing, or every recompute fires a mutation
   * record.
   */
  function stampContainer(count: number): void {
    const element = containerRef.value
    if (!element) return
    const next: Readonly<Record<string, string>> = {
      'data-column-count': String(count),
      'data-grid-mode': options.gridMode.value,
    }
    for (const [name, value] of Object.entries(next)) {
      if (element.getAttribute(name) !== value) element.setAttribute(name, value)
    }
  }

  /**
   * `will-change: transform` for the duration of the repack, then released on
   * the next frame. A PERMANENT `will-change` on the wall would pin a compositor
   * layer for the life of the page for no benefit, and a blanket one per tile is
   * 60 layers. One hint on the single container, held for exactly one frame,
   * is the whole of it — the caller never sets it itself.
   */
  function announceRecompute(): void {
    const element = containerRef.value
    if (!element) return
    element.style.willChange = 'transform'
    if (flight !== null) cancelAnimationFrame(flight)
    flight = requestAnimationFrame(() => {
      flight = null
      const live = containerRef.value
      if (live) live.style.willChange = ''
    })
  }

  /**
   * The container's live CONTENT width — the same box `contentRect` reports and
   * the same box {@link computeGridGeometry} is handed. `getBoundingClientRect`
   * is the border box, so padding and border come off; both are constant for this
   * element, and this runs at most once per debounce window.
   *
   * `0` means "not measurable here": a detached or `display: none` container, and
   * `happy-dom`, which has no layout engine. A caller cannot tell a real zero from
   * an unmeasurable one, so the result is used only to REFUSE a stale commit —
   * never to make one.
   */
  function liveContentWidth(): number {
    const element = containerRef.value
    if (element === null) return 0
    const cs = getComputedStyle(element)
    const frame =
      (Number.parseFloat(cs.borderLeftWidth) || 0) +
      (Number.parseFloat(cs.borderRightWidth) || 0) +
      (Number.parseFloat(cs.paddingLeft) || 0) +
      (Number.parseFloat(cs.paddingRight) || 0)
    return element.getBoundingClientRect().width - frame
  }

    function schedule(): void {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(fire, debounceMs)
  }

  /**
   * Is a `width` transition still running anywhere in the document?
   *
   * The re-measure below cannot see the case this answers, because in it the
   * layout is frozen too: the observer is not late, the box has genuinely stopped
   * being repainted mid-curve. Measured in headless Firefox across 6 collapses at
   * 1280px, the split is exact — every collapse that repacked twice still had one
   * running `width` transition at the moment of the first repack (at 16ms, 183ms
   * and 184ms into the curve, with the container still at 1040 and 1240), and
   * every collapse that repacked once had none, with the container already at its
   * final 1248.
   *
   * Unscoped on purpose. The container's own box is not what animates — a sibling
   * flex item's width is, and that is outside `contains()`. So the question is
   * asked of the whole document and answered conservatively: a false positive
   * costs one deferred repack and clears itself the moment the transition ends,
   * while a false negative costs the double repack this exists to prevent. This
   * app has exactly one `width` transition — the sidebar column — and
   * `sidebar-geometry.spec.ts` pins that nothing else joined it.
   */
  function isWidthStillMoving(): boolean {
    if (typeof document.getAnimations !== 'function') return false
    return document.getAnimations().some((animation) => {
      if (animation.playState !== 'running') return false
      // `transitionProperty` is what distinguishes a `CSSTransition` from a
      // `CSSAnimation`, and checking it structurally avoids depending on the
      // `CSSTransition` global existing.
      return (animation as Partial<CSSTransition>).transitionProperty === 'width'
    })
  }

  /**
   * Commit the debounced width — but only if the layout has actually stopped.
   *
   * Two independent reasons a pending width can be wrong, and both are the
   * browser's timing rather than this code's arithmetic:
   *
   * 1. THE STREAM STALLED. The trailing timer fired into a hole in the
   *    observation stream and committed a width the observer had already left.
   *    Re-measuring catches that, because the layout moved on even though the
   *    delivery did not.
   * 2. THE LAYOUT STALLED. Delivery was faithful and the box really was still at
   *    the old width, because the transition had not reached the end of its curve.
   *    A re-measure cannot see this — it reads the same stale number — so
   *    {@link isWidthStillMoving} is asked instead.
   *
   * Either way the answer is the same: restart the window and look again. A width
   * still in flight is left alone until it stops, which is what the trailing
   * debounce already does for observations, applied once more at the only moment
   * where a stale value can still be refused.
   */
  function fire(): void {
    timer = null
    // A frozen wall has no commit to make: the flight is wearing its own pack and the
    // release (`watch` below) publishes the observed width on the landing frame.
    if (options.frozen?.value === true) return
    if (isWidthStillMoving()) {
      schedule()
      return
    }
    const live = liveContentWidth()
    if (live > 0 && Math.abs(live - pendingWidth) > STALE_EPSILON_PX) {
      pendingWidth = live
      schedule()
    } else {
      recompute(pendingWidth)
    }
  }

  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const width = entry.contentRect.width
      // A width-only change, past the rounding slack, and only once the element has
      // been measured: that is the moment the wall's box started moving, which is the
      // signal `resizeTick` exists to publish (see `GridLayout.resizeTick`). A height
      // delivery carries the same width and bumps nothing.
      if (primed && Math.abs(width - pendingWidth) > STALE_EPSILON_PX) resizeTick.value += 1
      pendingWidth = width
    }
    schedule()
  })

  function teardown(): void {
    observer.disconnect()
    if (timer !== null) clearTimeout(timer)
    timer = null
    if (flight !== null) cancelAnimationFrame(flight)
    flight = null
  }

  onBeforeUnmount(teardown)

  // The element arrives via template ref, after setup, so observation follows it.
  watch(containerRef, (element, previous) => {
    if (previous) observer.unobserve(previous)
    primed = false
    if (!element) return
    pendingWidth = element.clientWidth
    observer.observe(element)
    recompute(pendingWidth)
    // The first delivery repeats this width; the SECOND is the first real change.
    primed = true
  })

  /**
   * THE RELEASE — the one commit a frozen wall defers.
   *
   * `sync` on purpose. The landing frame clears the lock and then, in the SAME tick,
   * asks `audit` whether the packer agreed with the pack the flight flew to. The audit
   * reads `placements`, so the observed pack has to be published BEFORE it runs; a
   * flush-deferred publish would make the audit compare the target against the pack the
   * wall wore before the click and report a disagreement that does not exist.
   *
   * ── AND IT RE-MEASURES, BECAUSE A LOCK CAN END EARLY (2026-11-23) ──────────
   * `pendingWidth` is the last OBSERVATION, and an observation is a frame behind the
   * layout: the observer delivers at the end of a frame, while a flight can end inside
   * one. The two are interchangeable while nothing else is moving — which is the animated
   * path's landing, 300+ ms after a 160 ms panel — but not when the lock is short: with
   * `prefers-reduced-motion: reduce` the release lands ~2 frames after the click, and
   * measured at 1440x900 it published the OLD width together with the NEW handed-over
   * column. That pair describes a workspace that does not exist, and the arithmetic said
   * four tracks of 277 px on a 1408 px wall for ~100 ms.
   *
   * So the release reads the box, exactly as `fire()` does before it commits: one
   * measurement per flight, on the frame the wall becomes its own again.
   */
  watch(
    () => options.frozen?.value === true,
    (isFrozen) => {
      if (isFrozen) {
        if (timer !== null) clearTimeout(timer)
        timer = null
        return
      }
      const live = liveContentWidth()
      if (live > 0) pendingWidth = live
      recompute(pendingWidth)
    },
    { flush: 'sync' },
  )

  // Discrete changes land immediately; only resize coalesces.
  watch(
    [
      () => options.ratios.value,
      () => options.gridMode.value,
      () => options.density.value,
      () => options.fit.value,
      () => options.extraHeights?.value,
    ],
    () => recompute(pendingWidth),
  )

  return { containerRef, columns, colWidth, containerHeight, placements, objectFit, resizeTick, altPack, packForWidth }
}