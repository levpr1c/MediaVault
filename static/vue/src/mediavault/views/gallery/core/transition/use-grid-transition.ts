/**
 * The wall's flight engine — ONE skeleton, TWO triggers.
 *
 * ── TWO TRIGGERS, ONE GESTURE ────────────────────────────────────────────────
 * `transitionTo` / the page watcher play the PAGE CHANGE, described below.
 * `rebuild()` plays the same three beats when the wall's OWN BOX changes under it —
 * a sidebar collapse, a density or grid-mode pick — on the shorter clock in
 * `config.rebuild` and with no ghost, because the arriving picture is the outgoing
 * one. It differs from the page change in exactly two ways, both the owner's:
 * NO CARD TRAVELS (no `fromPlacement`, no box keyframes), and only the cards that
 * lost their slot in the pack are defocused at all (`TransitionSlot.changed`).
 * The rebuild adds one outcome a page change does not have — a card the reflow
 * brought INTO the viewport enters from outside the wall instead of appearing
 * (`mergeRebuildSlots`).
 *
 * ── WHAT HAPPENS (the `veil` gesture, which is the default) ──────────────────
 * The pictures contract; the page swaps under the outgoing picture, held as an
 * opaque copy that cross-dissolves into the arriving one; every card that exists on
 * BOTH pages is then seen travelling from its old box into its new one — position
 * first, size after, so the card is watched changing shape rather than seen at two
 * sizes — and finally the arriving picture expands back.
 *
 *   leave  — `.gv-media` contracts to `--gv-scale`. `.gv-tile`'s BOX does not move
 *            here: the plate and the caption row stay exactly where they are, so the
 *            ring the departing picture opens is the card's own plate. No `src` and
 *            no box changes.
 *   morph  — ONE frame: the page is swapped (new rows, NEW placements, the wall's
 *            own height), the outgoing picture is stamped on every slot as its
 *            `ghostSrc` so it can dissolve, and every SURVIVING tile begins the box
 *            morph: `translate` back to the old top-left, `scale` back to the old
 *            size, both flown home under the ghost. See SLOTS AND BOXES below.
 *   reveal — the picture expands back to rest, on the same wave the departure used.
 *
 * THE DEFOCUS IS BACK, AND IT IS A PICTURE RATHER THAN A FILTER. `filter: blur()`
 * on the media box was retired twice by measurement (a filter LAYER inside a box
 * that animates is re-rasterised every frame; thirty of them cost two thirds of the
 * flight's frames). What ships now is a PRE-BAKED twin: `/api/thumbnail?…&blur=16`
 * (`core/data/media.ts`'s `blurUrl`), served small by the server on its own cache
 * key, mounted as `img.gv-defocus` and ramped by `opacity` alone. The ramp is
 * compositor work; the cost that remains is the FIRST raster of those layers, which
 * is why the visible page is warmed on idle (`warmIdle`). Measurements and the
 * variants that lost are in `grid-transition-config.ts`'s `shrinkScale` and
 * `ui/GalleryGrid.vue`'s VEIL block.
 *
 * IT IS THE CARD'S PLACE, NOT THE PHOTOGRAPH (2026-11-15). The layer is a sibling of
 * the picture button and `inset: 0` on the tile, so it does NOT inherit `.gv-media`'s
 * contraction: the ring the contracting photograph opens shows the same blurred
 * picture continuing instead of the card's sharp plate, and `below`'s caption band
 * sits on it too. One composition, no seam — and one `<img>` per visible tile, which
 * is the same count it was when it lived inside the media box (`GalleryTile.vue`).
 *
 * `deform` is the same skeleton plus travel: the pictures slide aside (and some
 * tilt or flip) on a wave, and the arriving one slides in from the opposite side.
 * One config field away (`GRID_TRANSITION.motion`), never forced.
 *
 * ── WHY SLOTS ────────────────────────────────────────────────────────────────
 * A tile's identity across a page change is its SLOT (index in the page), not the
 * file path. Keyed by slot, the same `<div class="gv-tile">` survives the change
 * and keeps its DOM node — which is what lets the picture that is leaving be held
 * over the picture that has arrived, in the same box, AND what lets that box
 * travel: a slot that survives knows the placement it is leaving.
 *
 * ── SLOTS AND BOXES: WHERE THE MORPH COMES FROM ─────────────────────────────
 * `masonry.ts` answers the geometry question twice — the outgoing page's `Placement`
 * and the incoming page's — so the morph needs no measurement at all. `mergeSlots`
 * hands the surviving slot the OLD placement as `fromPlacement`, the wall projects
 * it to `--gv-from-pos` / `--gv-from-shape`, and the tile's `morph` animation
 * inverts its own (already re-laid-out) rectangle back to that box and flies it
 * home as a `transform`. Nothing layout-shaped is animated, nothing is re-packed,
 * and a slow frame is a late frame rather than a card in the wrong place.
 *
 * THIS REPLACES THE OLD TRAVEL, AND IT IS NOT THE SAME MISTAKE. That one interpolated
 * `width` / `height` per tile and let the browser run `transform` on the compositor
 * and `height` on the main thread: measured in Firefox 158, at 90 tiles the two
 * timelines parted company — 44 overlapping frame-samples, worst 102 px. Here the
 * only animated properties are `translate` and `scale`, both compositor-owned, both
 * inside one tile's own paint.
 *
 * The preconditions the settle rests on, all of them true here:
 *   · both packs come from the SAME caption-height map — the settle measures the
 *     page that just mounted synchronously, so the pack that first paints is the
 *     measured one;
 *   · a `leaving` slot keeps its old box and only fades — `syncPlacements` skips it,
 *     and it is given no `fromPlacement` so it cannot be inverted into movement;
 *   · a slot the page has GROWN into has no old box to travel from — it appears at
 *     its own box, and its ghost is its own new photograph.
 */

import { computed, nextTick, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'

import { blurUrl, previewUrl } from '../data/media'
import type { Placement } from '../layout/masonry'
import type { GalleryFile } from '../types'
import {
  enterEdgeFor,
  gridTransitionVars,
  resolveGridTransition,
  type Direction,
  type FlightKind,
  type PageChangeMotion,
  type TransitionConfig,
} from './grid-transition-config'
import { warmMedia } from './preload-media'

/**
 * The wall's three flight phases plus rest. Mirrors `data-phase` in the CSS.
 * `morph` is the swap AND the travel: the page changes on its first frame and the
 * boxes move for the phase's whole duration. There is no hold — the blur that used
 * to need one is already up, because `leave` ramped it on the picture itself.
 */
export type TransitionPhase = 'idle' | 'leave' | 'morph' | 'reveal'

export interface TransitionSlot {
  readonly key: number
  readonly item: GalleryFile
  readonly placement: Placement
  /**
   * THE BOX THIS CARD IS FLYING FROM — the outgoing page's placement for this slot,
   * or `null` when there is none.
   *
   * It is the whole input of the box morph: `ui/GalleryGrid.vue` publishes it as
   * `--gv-from-pos` / `--gv-from-shape`, and the tile's `morph` animation inverts its
   * own rectangle back to it and then flies home. Both numbers are wall-local
   * placements, so no `getBoundingClientRect()` is read and no layout is measured —
   * `masonry.ts` already answered the question twice.
   *
   * Three writers, and the distinction is the flight's:
   *   created (`snap`)  — `null`: the wall is at rest, there is nothing to fly from.
   *   survived a swap   — the OUTGOING slot's placement: the card travels.
   *   leaving (page shrank) — `null`: it keeps its own box and only fades, so it must
   *                     never be handed an inversion of itself.
   *   grown (page grew into the slot) — `null`: a box it never had cannot be flown
   *                     from, so the card simply appears — see `mergeSlots`.
   */
  readonly fromPlacement: Placement | null
  /**
   * The OUTGOING photograph — the layer that dissolves out from under the blur.
   *
   * It is `.gv-ghost` inside `.gv-media`, painted over the live `<img>` and faded
   * 1 → 0 across `morph`, which is what turns the swap into one soft picture fading
   * into another instead of a cut. It is therefore always the picture the reader is
   * LEAVING, never the arriving one.
   *
   * Two writers, both naming the outgoing picture:
   *   in `leave`  — each slot stamps its own picture, so the ghost has an image on
   *                 the very first frame it is visible;
   *   at the swap — `mergeSlots` stamps what was in that slot BEFORE the swap. A
   *                 slot the new page no longer has keeps its own preview for the
   *                 same reason; a slot the page has GROWN into has no outgoing
   *                 picture at all, so it gets its own arriving one — the ghost then
   *                 fades out over an identical image, i.e. the tile simply appears.
   *
   * `null` at rest, when there is no flight and nothing to dissolve.
   */
  readonly ghostSrc: string | null
  /**
   * THE PRE-BAKED DEFOCUS OF THE OUTGOING PHOTOGRAPH — a URL, or `null` at rest.
   *
   * Same lifecycle as {@link TransitionSlot.ghostSrc} and for the same reason: it
   * is the picture that was ON SCREEN a frame before the swap, so it must be stamped
   * in `leave` and then LEFT ALONE through `morph`. Recomputing it from the arriving
   * item would swap the layer's `src` at the swap frame — a fetch and a decode in
   * the one frame this design refuses to spend work in — and the defocus would
   * change picture under itself instead of holding while the page changes.
   *
   * It is an `<img>` whose source is `/api/thumbnail?path=…&blur=16`, i.e. a real
   * small bitmap, NOT a `filter`. The flight ramps its `opacity`; the compositor
   * owns that, which is why the defocus can come back at all (`use-grid-transition`
   * header, `grid-transition-config.ts`'s `shrinkScale`).
   *
   * `null` in the reduced-motion path by construction: `fly()` returns before this
   * is stamped, so the instant swap mounts no defocus layer and mounts no second
   * `<img>` per tile.
   */
  readonly blurSrc: string | null
  /**
   * WHERE A CARD ARRIVES FROM when the pack it is joining is not the pack it left.
   *
   * Written by a REBUILD only (a page change never moves a box without the card
   * being on screen, and a card the page has GROWN into has no old box either — see
   * `fromPlacement`). It carries the top-left of the box the card starts OUTSIDE the
   * wall from, in the packer's own coordinates: the wall publishes it as
   * `--gv-from-pos` and the tile's `morph` animation slides from there into its
   * placed box, fading in at the same time.
   *
   * `null` whenever the card was already on screen — a rebuild must not animate a
   * card the reader was already looking at as if it had just appeared — and `null` at
   * rest, in the reduced-motion path (which never enters a phase), and on every page
   * change.
   *
   * The edge is chosen by `enterEdgeFor` from the pack's own numbers, so the swap
   * frame reads no geometry.
   */
  readonly enteredFrom: { readonly x: number; readonly y: number } | null
  /**
   * THIS CARD IS BEING REBUILT — the one per-tile flag a rebuild owns, and the only
   * thing that draws the line between "the reader's card was rearranged" and "the
   * reader's card stayed where it was".
   *
   * `true` only on a rebuild, and only for a card that lost its slot in the pack
   * (`rearrangedPlacement`). Such a card is the ONLY one that gets a baked defocus
   * layer and the only one the stylesheet contracts; every other card on the wall is
   * pixel-identical through the whole gesture. It reaches CSS as `data-changed` on the
   * tile, and every rule that reads it is scoped to `[data-kind='rebuild']`, so a page
   * change is untouched by it.
   *
   * `false` everywhere else: a page change rewrites every photograph, so it blurs all
   * of them; a card the reflow brought into the frame ARRIVES instead (`enteredFrom`)
   * and has no old place to be rearranged from.
   */
  readonly changed: boolean
  /**
   * THIS CARD CROSSES CELLS, SO IT SNAPS INSTEAD OF TRAVELLING — and it stays VISIBLE
   * while it does.
   *
   * ── THE ARITHMETIC THAT EARNED IT ──────────────────────────────────────────
   * `masonry.ts` assigns cells row-major (`column = index % columns`, row = that
   * assignment's row), so a column-count change re-derives every cell. For 30 items
   * going 5 → 6 columns:
   *
   *   card 9   (row 1, col 4) → (row 1, col 3)   ONE cell left        → travels
   *   card 10  (row 2, col 0) → (row 1, col 4)   four cells right     → snaps
   *   card 5   (row 1, col 0) → (row 0, col 5)   five cells right     → snaps
   *
   * The one-step movers ARE the rigid slide the owner describes. The rest change ROW,
   * which is what makes them appear to cross each other — the chess-pieces read — so
   * they are given no box to fly from and their new box lands in the swap frame, the
   * same frame every other box is written.
   *
   * ── AND WHY THEY DO NOT FADE, WHICH IS THE WHOLE CORRECTION ────────────────
   * The first version of this dissolved them: fade out across `leave`, fade back in
   * across `morph`. MEASURED on the live wall at 1440x900, 250 ms into a collapse, with
   * a screenshot: **half the wall was a hole** — fourteen tiles at opacity 0 over their
   * own dark plates, for ~260 ms. A blur hides POSITION; it cannot hide ABSENCE. So a
   * crossing card keeps its medium and its plate at full strength and its box changes
   * in one frame: a blurred smudge that teleports is invisible, a missing tile is not.
   *
   * No stylesheet rule keys off this flag — the snap is what happens when a tile has no
   * `--gv-from-*` at all, which is the absence of a field, not a state to paint. It is
   * carried on the slot so the decision is legible and testable (`crossedCell`).
   *
   * `false` everywhere else — every page change, every arrival, every landing.
   */
  readonly snapping: boolean
  /**
   * The page got SHORTER and this slot has no replacement. The node stays
   * mounted — same key, same box — so it can dissolve, and is dropped when the
   * flight lands.
   */
  readonly leaving: boolean
}

/**
 * Module scope on purpose: the wall and BOTH pagination instances (above and
 * below the wall) read the same flag, so there is no way for the pager to accept
 * a click the wall is not ready for.
 */
export const galleryTransitionBusy = ref(false)

/** The reduced-motion gate. Same predicate the stylesheet's media query uses. */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * One frame of slack per phase boundary. Every tile shares one duration and one
 * curve from its own start frame, so the whole wall finishes together; stopping on
 * the exact boundary millisecond can still cut that last frame, which the reader
 * sees as a 1px snap on the picture growing back.
 */
const FRAME_MS = 16

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
}

/**
 * Resolve when the document's web fonts have settled. Total: a browser without
 * `document.fonts` (or a harness that stubs it away) resolves on the spot.
 *
 * ── WHY THE FLIGHT WAITS FOR TYPE ───────────────────────────────────────────
 * `below`'s caption band is a MEASURED box: the settle reads each strip's painted
 * height in the swap frame and the packer reserves it. A webfont that arrives after
 * that read changes every strip's metrics — a chip that wraps one more row is 18px —
 * and the `ResizeObserver` then delivers a new map, which repacks the wall AFTER the
 * page change has landed. That is the second shape change, arriving through a
 * different door than the scale bug in `use-gallery-caption-measure.ts`.
 *
 * So type is part of the pre-swap budget, beside the decode: it is started when the
 * flight starts, given the whole of `leave` as runway, and raced against
 * `preloadTimeout` exactly as the decode is — a slow font can shorten the blur, it
 * can never hold the wall in the air or move a card after it lands.
 */
export function fontsReady(): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve()
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts
  if (fonts === undefined) return Promise.resolve()
  return fonts.ready.then(() => undefined)
}

export interface GridTransitionOptions {
  readonly containerRef: Ref<HTMLElement | null>
  readonly items: Ref<readonly GalleryFile[]>
  readonly placements: Ref<readonly Placement[]>
  readonly height: Ref<number>
  readonly page: Ref<number>
  readonly config?: Partial<TransitionConfig>
  /**
   * The settle window: called ONCE per flight, in the swap frame of `morph`, after
   * the new page is in the DOM and before `reveal` renders. `GalleryGrid` uses it to
   * read the incoming page's caption heights SYNCHRONOUSLY, so the pack that first
   * paints is already the measured one and there is nothing left to settle after
   * `land()`.
   *
   * MUST BE SYNCHRONOUS. It runs inside the swap frame; anything that yields a
   * macrotask between the swap patch and the `reveal` patch lets the browser paint
   * the pre-settle pack, which is the 46px jump this exists to remove.
   */
  readonly onSettled?: () => void
  /**
   * Extra milliseconds the current wave needs beyond the phase duration —
   * `deform.step × (visibleCount − 1)` in `deform`, `swapStagger × (visibleCount −
   * 1)` in `veil`, computed by the wall because only the wall knows what is on
   * screen. Read once per flight, at the same moment the ranks are computed. Absent
   * means `0`.
   *
   * It is added to the `leave` wait in `deform` (the pictures depart in a wave, so
   * the phase cannot end before the last one has started), and to `morph` and
   * `reveal` in both gestures: the last visible tile starts its transitions that
   * much later, and without the tail the phase would flip to `idle` while the last
   * tiles are still mid-transition and the picture would snap — the very defect the
   * stagger exists to look like.
   */
  readonly waveMs?: () => number
  /**
   * WHAT WAS ON SCREEN before this flight — read by the wall, which is the only
   * thing that can measure, and read ONCE per flight on the pre-flight frame.
   *
   * A rebuild needs it for the only per-tile question it asks: "was this card
   * visible a moment ago?" A card that was NOT, and whose new box lands inside the
   * viewport band, is one the reflow brought into the frame — and it enters from
   * outside rather than appearing. The viewport BAND is captured here too, as the
   * wall's own top in viewport coordinates plus the document's client height, so the
   * swap frame can test a new box for visibility with arithmetic instead of a rect
   * read (the one thing this file refuses to do in that frame).
   *
   * Absent (a harness, a wall that has not measured) means "everything was on
   * screen": no card is treated as an arrival, which is the conservative direction —
   * a missed entrance is a card that appears where it belongs.
   */
  readonly frame?: () => OnScreenFrame | null
  /**
   * RE-PACK A PRECOMPUTED TARGET IN THE SWAP FRAME, with the caption heights the swap
   * frame just measured. Returns `null` when the target cannot be improved on.
   *
   * ── WHY A FLIGHT NEEDS TO ASK ──────────────────────────────────────────────
   * A precomputed target (`GridTransition.rebuild(target)`) is packed BEFORE the panel
   * moves, from the caption heights of the wall the reader is looking at. `below`'s
   * caption band is a MEASURED box and it re-wraps at the toggled width — measured on
   * the live wall, a chip that gains a line is 18px — so the target can be a caption
   * line short in one column and long in another. The page change has the same problem
   * and solves it the same way: `onSettled` measures in the swap frame, and the pack
   * that FIRST PAINTS is the measured one (`syncPlacements`).
   *
   * Called once, between `onSettled()` and the `morph` flip — two microtasks, no paint
   * in between — so the correction cannot be seen as a move. The flags the flight
   * already decided (`changed`, `enteredFrom`) are NOT re-derived: they describe what
   * the reader watched through `leave`, and a card cannot un-blur mid-air.
   */
  readonly refreshTarget?: (target: RebuildTarget) => RebuildTarget | null
  /**
   * THE WALL'S GEOMETRY, LOCKED WHILE A FLIGHT WEARING A PRECOMPUTED PACK IS IN THE AIR.
   *
   * The flight sets it the moment it takes the pack in hand and clears it on the landing
   * frame; `useGridLayout` refuses every commit while it is set (see
   * `GridLayoutOptions.frozen`, which carries the measurement). Two things this buys,
   * and the second is the one the reader sees:
   *
   *   · no intermediate pack can ever reach the wall, on any machine — a commit that
   *     lands during `leave` would give a card two `x` values, the first while its
   *     photograph is still partly sharp;
   *   · the commit that WOULD have landed mid-`morph` re-renders thirty tiles under the
   *     defocus; without it the swap and the ramp get the frames to themselves.
   *
   * Absent (a harness) means the wall is never locked, which is the old behaviour.
   */
  readonly geometryLock?: Ref<boolean>
}

/**
 * THE PACK A REBUILD FLIES TO when it does not have to wait for the packer: the
 * alternative pack `useGridLayout` computed for the toggled width.
 *
 * `width` and `delta` are carried so the flight can keep packing for the SAME width
 * after the click — the sidebar has moved by then, and asking the DOM again would
 * describe the other end of the gesture (`refreshTarget`).
 */
export interface RebuildTarget {
  /** The width this pack was computed for. */
  readonly width: number
  /** Signed px between {@link RebuildTarget.width} and the live wall's width. */
  readonly delta: number
  readonly placements: readonly Placement[]
  readonly height: number
}

/**
 * WHAT THE PACKER SAID ABOUT A PRECOMPUTED PACK, in numbers — the record that answers
 * "did the gesture animate to the pack the wall ended up wearing?".
 *
 * `agreed` is `null` until the packer has actually committed a pack different from the
 * one the flight started on, `true` when every box matches within
 * {@link TARGET_EPSILON_PX}, `false` when it does not — in which case the wall adopts
 * the real pack in ONE frame at landing (`snap()`), with no second gesture.
 */
export interface RebuildAudit {
  /** `precomputed` flew to a pack in hand; `pack` waited for the packer (the old path). */
  readonly source: 'precomputed' | 'pack'
  readonly agreed: boolean | null
  /** The largest |Δ| over x, y, width and height across every slot, in px. */
  readonly maxDeltaPx: number
  /** The width the pack was computed for. */
  readonly width: number
  readonly delta: number
}

/** See {@link GridTransitionOptions.frame}. Coordinates are viewport-relative. */
export interface OnScreenFrame {
  /** Slot index → its rank among the tiles that were on screen. */
  readonly visible: ReadonlyMap<number, number>
  /** The wall's top edge, in viewport coordinates, on the pre-flight frame. */
  readonly wallTop: number
  /** `document.documentElement.clientHeight` on the same frame. */
  readonly viewportHeight: number
}

export interface GridTransition {
  readonly slots: Ref<readonly TransitionSlot[]>
  readonly wallHeight: Ref<number>
  readonly busy: Ref<boolean>
  /** The same fact under the name the brief uses. */
  readonly isAnimating: Ref<boolean>
  readonly phase: Ref<TransitionPhase>
  /**
   * Which gesture is being played. The wall stamps it as `data-motion`, and the
   * stylesheet keys the two `.gv-media` rule sets on it — so the mode lives in ONE
   * place (the config) and reaches CSS as an attribute rather than as a second
   * media query or a class the markup has to remember.
   */
  readonly motion: PageChangeMotion
  /**
   * A slot's DOM ORDER — forward on `next`, reversed on `prev`.
   *
   * It WAS what the wall published per tile as `--gv-i`. Since the wave became
   * VISIBLE-only the wall ranks the tiles on screen itself (it is the only place
   * that knows which they are), so nothing publishes this any more; it survives as
   * the direction-aware description of the page change, which is what `--gv-i`
   * used to mean.
   */
  readonly delayFor: (index: number) => number
  /** The config projected to CSS custom properties, for the wall's inline style. */
  readonly vars: ComputedRef<Readonly<Record<string, string>>>
  /**
   * Which flight is playing. `page` at rest and for a page change, `rebuild` while
   * the wall is answering its own box changing under it.
   *
   * It exists so that {@link GridTransition.vars} can hand the stylesheet the
   * rebuild's shorter clocks WITHOUT a second set of tokens: the phase rules read
   * one name per phase, and the only difference between the two flights is the
   * number those names resolve to.
   */
  readonly kind: Ref<FlightKind>
  /** Explicit flight seam. The page watcher is the usual caller. */
  readonly transitionTo: (direction: Direction, items?: readonly GalleryFile[]) => Promise<void>
  /**
   * THE REBUILD — the flight the wall plays when ITS OWN BOX changes, i.e. when the
   * sidebar collapses or expands, or a density / grid mode is picked.
   *
   * Same phases and the same CSS; a shorter clock (`config.rebuild`) and no ghost,
   * because the arriving picture is the outgoing one. It WAITS for the pack first
   * (`config.rebuild.packWait`) and then plays: every card that lost its slot in the
   * pack (`TransitionSlot.changed`) is defocused where it stands and takes its new box
   * in the swap frame — none of them travels; a card the reflow brought into the
   * viewport enters from outside the wall; a card that kept its slot is not touched at
   * all.
   *
   * Called SYNCHRONOUSLY from the trigger (`flush: 'sync'` on the store flags) so the
   * wall takes its "what was on screen" snapshot on the click's own frame; the phases
   * then begin once the packer can commit, which is only after the width has stopped
   * moving.
   *
   * ── THE ARGUMENT IS THE WHOLE POINT OF THE 2026-11-22 REVISION ─────────────
   * `target` (see {@link RebuildTarget}) is the pack in hand: `useGridLayout.altPack`,
   * computed for the width the wall will have once the sidebar has moved. With it the
   * flight opens `leave` in the SAME TICK as the click — the wait for the packer, the
   * 60 ms window and the panel's own 160 ms are all gone from the reader's timeline —
   * and the swap writes that pack, because by then the packer still has not committed.
   * When the packer does, `land()` compares the two ({@link RebuildAudit}) and, if they
   * disagree, adopts the real one in one frame rather than playing a second gesture.
   *
   * Omitting it is the old path, unchanged: wait for the packer (bounded by
   * `config.rebuild.packWait`) and play the phases only when it has moved. That is the
   * fallback for a wall with no alternative pack — the first 300 ms of a mount, the
   * drawer below the breakpoint, a viewport resize.
   */
  readonly rebuild: (target?: RebuildTarget) => Promise<void>
  /** The last precomputed flight's agreement with the packer. See {@link RebuildAudit}. */
  readonly audit: Ref<RebuildAudit | null>
  readonly config: TransitionConfig
}


function buildSlots(
  items: readonly GalleryFile[],
  placements: readonly Placement[],
  ghost: boolean,
): TransitionSlot[] {
  const out: TransitionSlot[] = []
  for (const placement of placements) {
    const item = items[placement.index]
    if (item === undefined) continue
    out.push({
      key: placement.index,
      item,
      placement,
      fromPlacement: null,
      ghostSrc: ghost ? previewUrl(item) : null,
      // At rest there is no flight, so there is no defocus layer to keep.
      blurSrc: null,
      // Neither is there an arrival: a card in a pack nobody moved is where it is.
      enteredFrom: null,
      // At rest nothing is being rebuilt — the flag belongs to a flight.
      changed: false,
      // …and nothing is snapping: that is a rebuild's travel decision, and at rest
      // there is no travel to decide.
      snapping: false,
      leaving: false,
    })
  }
  return out
}

/**
 * Re-point cards at the CURRENT placements after the settle. `TransitionSlot.placement` is a
 * snapshot taken when the slot was built; the settle changes the pack, so the snapshot has to be
 * refreshed before the frame paints or the cards would be drawn at the estimate forever. A
 * leaving slot keeps its own old box: it is not a member of the new pack and must not move.
 */
function syncPlacements(
  slots: readonly TransitionSlot[],
  live: readonly Placement[],
): TransitionSlot[] {
  return slots.map((slot) => {
    if (slot.leaving) return slot
    const placement = live[slot.key]
    if (placement === undefined || placement === slot.placement) return slot
    return { ...slot, placement }
  })
}

/**
 * The REBUILD's swap: the same items, a new pack — and now the boxes TRAVEL.
 *
 * Three outcomes per slot, and the fields carry the branch:
 *
 *   slot unchanged       — `changed` stays `false`: no defocus layer, no contraction.
 *                          It still TRAVELS (`fromPlacement` = its old box), because its
 *                          box moves with the column width and a wall whose top row
 *                          snapped while everything else glided would tear along that
 *                          seam. Sharp and gliding is what "this card did not change"
 *                          means — see `rearrangedPlacement`.
 *   slot changed         — `changed: true`: the defocus is mounted from the picture that
 *                          is already there and ramps to 1.0 across `leave`; then it
 *                          inverts its new box back to `fromPlacement` and flies home
 *                          across `morph`. Both legs are the page change's own keyframes
 *                          (`--gv-from-pos` / `--gv-from-shape`), so a rebuild does not
 *                          own a second travel mechanism.
 *   was NOT on screen, is now
 *                        — an ARRIVAL: `enteredFrom` is its box pushed `enter` px past
 *                          the nearest wall edge, and it slides in from there with a
 *                          fade. It carries a defocus too now (the owner: «те которые
 *                          выезжают — тоже под блюром»), which is a COLD bitmap — the
 *                          card was not on screen, so `warmIdle` never fetched its
 *                          blurred twin. The layer is mounted anyway: a decode that
 *                          misses the 180 ms ramp shows a sharp card sliding in, which
 *                          is what shipped before this pass, and a decode that lands
 *                          shows the beat he asked for.
 *
 * `ghostSrc` is `null` throughout, and that is the one place a rebuild is genuinely
 * cheaper than a page change: the arriving picture IS the outgoing one, so there is
 * nothing to cross-dissolve. The defocus covers the swap instead.
 */
function mergeRebuildSlots(
  from: readonly TransitionSlot[],
  next: readonly TransitionSlot[],
  frame: OnScreenFrame | null,
  enter: number,
): TransitionSlot[] {
  let packWidth = 0
  let packHeight = 0
  for (const slot of next) {
    packWidth = Math.max(packWidth, slot.placement.x + slot.placement.width)
    packHeight = Math.max(packHeight, slot.placement.y + slot.placement.height)
  }

  // The two packs' column counts, read back off the packs themselves. They are what
  // turns a placement into a CELL (see `packCell`), and therefore what decides which
  // cards glide and which ones snap.
  const oldColumns = packColumns(from.map((slot) => slot.placement))
  const newColumns = packColumns(next.map((slot) => slot.placement))

  return next.map((slot) => {
    const outgoing = from[slot.key]
    const changed =
      outgoing !== undefined && rearrangedPlacement(outgoing.placement, slot.placement)
    // With no measurement, treat every card as one the reader was already watching:
    // no arrival is invented, and the cards that were rearranged still defocus.
    const wasVisible = frame === null || frame.visible.has(slot.key)
    const isVisible = frame === null || boxIsOnScreen(slot.placement, frame)

    if (!wasVisible && isVisible) {
      return {
        ...slot,
        ghostSrc: null,
        blurSrc: blurUrl(slot.item),
        fromPlacement: null,
        enteredFrom: entryPointFor(slot.placement, packWidth, packHeight, enter),
        changed: false,
        snapping: false,
      }
    }

    // ── TRAVEL, OR SNAP ────────────────────────────────────────────────────────
    // A card one cell away glides there (the rigid slide). A card that changed ROW is
    // the one the reader would see crossing the wall, so it is given no box to fly from
    // at all: its box lands in the swap frame with every other box, at full opacity —
    // see `crossedCell` and `TransitionSlot.snapping`.
    const snapping =
      changed && outgoing !== undefined
        ? crossedCell(outgoing.placement, slot.placement, oldColumns, newColumns)
        : false

    return {
      ...slot,
      ghostSrc: null,
      blurSrc: changed ? blurUrl(slot.item) : null,
      // ── THE TRAVEL, FOR THE CARDS THAT CAN BE READ WHILE THEY MOVE ──────────
      // The box this card is LEAVING. `ui/GalleryGrid.vue` publishes it as
      // `--gv-from-pos` / `--gv-from-shape` and the tile inverts its new rectangle back
      // to it, then flies home across `morph` — at defocus 1.0, which is what makes the
      // inversion legible instead of the "chess pieces" read that retired it.
      //
      // `null` for a SNAPPING card: its box is a no-op, so the new box lands in the swap
      // frame — covered by the defocus, which is at 1.0 there — and it never travels a
      // pixel. It keeps its medium: a hole in the wall is the one thing the blur cannot
      // hide, which is what the dissolve got wrong.
      //
      // A LEAVING slot (a shorter page) is the other exception and is handled by
      // `syncPlacements`, which never moves it.
      fromPlacement: snapping || outgoing === undefined ? null : outgoing.placement,
      enteredFrom: null,
      changed,
      snapping,
    }
  })
}

/**
 * WAS THIS CARD REARRANGED BY THE NEW PACK? The rebuild's one per-tile question, and
 * it is asked of the SLOT, never of the rectangle.
 *
 * The owner, 2026-11-22: «Первые четыре-пять фотографий блюрить не надо — они не
 * перестраиваются и остаются на месте». A column-count change (5 → 6 when the sidebar
 * folds) gives every card a new WIDTH, so a rectangle comparison answers "all of them"
 * and the whole wall blurs again — the complaint, not the fix. What he is describing
 * is the pack's own notion of a card staying put: `masonry.ts` places card `i` in
 * `column = i % columns` at that column's cursor `y`, so the row-major TOP ROW keeps
 * its column and its `y = 0` while every card below lands in a different column at a
 * different height.
 *
 * Hence: same `column` AND same `y` ⇒ not rearranged. Pure, total, and no DOM: both
 * numbers came out of the packer, so this needs no rect and no viewport.
 */
export function rearrangedPlacement(a: Placement, b: Placement): boolean {
  return a.column !== b.column || a.y !== b.y
}

/** A card's cell in the packer's own row-major assignment. */
export interface PackCell {
  /** `floor(index / columns)` — the round-robin row, not a painted row. */
  readonly row: number
  /** `index % columns` — the packer's `column`. */
  readonly column: number
}

/**
 * The cell a slot occupies in a pack of `columns` columns, in the packer's OWN terms:
 * `masonry.ts` writes `column = index % columns` and places a card at that column's
 * running cursor, so the row is `floor(index / columns)` and nothing else.
 *
 * Total: a non-finite or non-positive column count collapses to one column, which is
 * the same degradation `columnCount` performs.
 */
export function packCell(index: number, columns: number): PackCell {
  const safe = Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1
  return { row: Math.floor(index / safe), column: index % safe }
}

/**
 * How many columns a pack was packed into, read back off the pack itself.
 *
 * `max(column) + 1` is exact for every pack with at least as many items as columns —
 * which is every wall this app draws (30-90 items against 4-11 tracks). With FEWER
 * items than columns the answer undercounts, and the effect is benign by construction:
 * such a pack gives every card its own column, so a column-count change moves almost
 * nothing and the predicate's answer stays "travel".
 */
export function packColumns(placements: readonly Placement[]): number {
  let highest = -1
  for (const placement of placements) {
    if (Number.isFinite(placement.column)) highest = Math.max(highest, placement.column)
  }
  return Math.max(1, Math.round(highest) + 1)
}

/**
 * DOES THIS CARD CROSS CELLS — more than one step away from the cell it was in?
 *
 * This is the predicate that splits a rebuild's pack into the two things the owner sees:
 *
 *   · `false` — the card moved at most one cell in each axis. In a 5 → 6 reflow that is
 *     the majority of the top-left of the pack: `column = index % columns` shifts by one,
 *     so the card glides ONE column left while the panel moves. That is the rigid slide
 *     he asks for, and it keeps the FLIP travel.
 *   · `true` — the card changed ROW: index 5 goes from (row 1, col 0) to (row 0, col 5),
 *     i.e. from the left edge to the right edge of the wall. Those crossing each other is
 *     exactly «эффект, будто карточки на игральной доске передвигаются». Those cards
 *     SNAP instead (see `TransitionSlot.snapping`).
 *
 * Pure, total, no DOM: both cells come from the packer's own two numbers.
 *
 * SYMMETRIC BY CONSTRUCTION, and that matters: on the way back (6 → 5) the two cell
 * deltas are the exact negation of the way out, so `|Δ|` — and therefore the answer — is
 * the same card in both directions. It is not the complement by accident; it is the same
 * set, and `GalleryCoreRebuildFlight` pins that.
 */
export function crossedCell(
  a: Placement,
  b: Placement,
  oldColumns: number,
  newColumns: number,
): boolean {
  const from = packCell(a.index, oldColumns)
  const to = packCell(b.index, newColumns)
  return Math.abs(to.row - from.row) > 1 || Math.abs(to.column - from.column) > 1
}

/** Two placements describe the same rectangle. Identity is not enough: the pack is rebuilt. */
function sameBox(a: Placement, b: Placement): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/**
 * How far the packer may disagree with a precomputed pack before the wall is treated as
 * standing in the wrong place, in px.
 *
 * Half a pixel, the same slack `use-grid-layout` uses for its stale-width test and for
 * the same reason: `contentRect`, `clientWidth` and `getBoundingClientRect` disagree by
 * a fraction at rest, and the precomputed width is the observed width plus a column
 * that is itself a computed length. A REAL disagreement — a caption that gained a line
 * at the toggled width — is 10-18px, an order of magnitude above this.
 */
export const TARGET_EPSILON_PX = 0.5

/**
 * The largest box disagreement between two packs, in px. `Infinity` when they do not
 * describe the same slots at all.
 *
 * Compared against the TARGET rather than against the slots on screen: the slots still
 * wear the OLD pack for the whole of `leave`, so a commit that lands that early would
 * read as a total disagreement with a pack that is simply not written yet.
 */
function maxPackDelta(target: readonly Placement[], live: readonly Placement[]): number {
  const length = Math.max(target.length, live.length)
  let worst = 0
  for (let index = 0; index < length; index++) {
    const wanted = target[index]
    const actual = live[index]
    if (wanted === undefined || actual === undefined) return Number.POSITIVE_INFINITY
    worst = Math.max(
      worst,
      Math.abs(actual.x - wanted.x),
      Math.abs(actual.y - wanted.y),
      Math.abs(actual.width - wanted.width),
      Math.abs(actual.height - wanted.height),
    )
  }
  return worst
}

/**
 * Is this box inside the viewport band the wall captured before the flight?
 *
 * `frame.wallTop` is where the wall's top edge sat in viewport coordinates, so a
 * pack-local `y` becomes a viewport `y` by addition — no rect read, and the reader
 * cannot have scrolled between the two frames (the wall is `inert` and the flight is
 * 200 ms of absolute-positioned boxes, not a scroll).
 */
function boxIsOnScreen(placement: Placement, frame: OnScreenFrame): boolean {
  const top = frame.wallTop + placement.y
  return top + placement.height > 0 && top < frame.viewportHeight
}

/** The top-left a card starts from: its own box, pushed past the nearest wall edge. */
function entryPointFor(
  placement: Placement,
  packWidth: number,
  packHeight: number,
  enter: number,
): { readonly x: number; readonly y: number } {
  switch (enterEdgeFor(placement, { width: packWidth, height: packHeight })) {
    case 'top':
      return { x: placement.x, y: placement.y - enter }
    case 'bottom':
      return { x: placement.x, y: placement.y + enter }
    case 'left':
      return { x: placement.x - enter, y: placement.y }
    default:
      return { x: placement.x + enter, y: placement.y }
  }
}

export function useGridTransition(options: GridTransitionOptions): GridTransition {
  const config = resolveGridTransition(options.config)

  const slots = shallowRef<readonly TransitionSlot[]>([])
  const wallHeight = ref(0)
  const busy = ref(false)
  const phase = ref<TransitionPhase>('idle')
  const audit = ref<RebuildAudit | null>(null)

  /**
   * THE FLIGHT THAT IS WAITING TO BE CHECKED: the target a precomputed rebuild is
   * flying to, and the pack the wall was wearing when it started. `packAtStart` is how
   * "the packer has committed" is recognised — a pack that is still the SAME ARRAY is a
   * packer that has not spoken yet, and comparing against it would be comparing the
   * wall with the wall.
   */
  let awaiting: { readonly target: RebuildTarget; readonly packAtStart: readonly Placement[] } | null = null

  const direction = ref(1)
  const orderCount = ref(0)
  /** Which flight is playing — see {@link GridTransition.kind}. */
  const kind = ref<FlightKind>('page')

  let shownPage = options.page.value
  let pendingPage: number | null = null

  /**
   * Resolvers waiting for the packer's NEXT commit, and the watcher that releases
   * them. A rebuild has to start on the click (the panel is 160 ms and the beat has
   * to be under it) while the pack cannot be committed until the width stops moving —
   * so the flight holds its `leave` pose here for the pack, bounded by
   * `config.rebuild.packWait`.
   *
   * `flush: 'sync'` is not a micro-optimisation: the release must run in the tick the
   * packer writes, before the swap frame renders, or the flight would hold one extra
   * frame past the pose it is already in.
   */
  const packWaiters = new Set<() => void>()
  watch(
    options.placements,
    () => {
      // The audit reads the packer's answer BEFORE the pre-flush `snap()` adopts it —
      // this watcher is `sync`, so it is the first thing to see a new pack. A commit
      // that lands after the flight (measured: ~570 ms at 2560x1080 against a ~430 ms
      // gesture) is audited here rather than at landing, which is the whole reason the
      // check is armed across the landing instead of run only in it.
      auditAgainstLive()
      const waiters = [...packWaiters]
      packWaiters.clear()
      for (const release of waiters) release()
    },
    { flush: 'sync' },
  )

  /**
   * Resolve `true` when the packer commits a pack different from `since`, `false` if
   * `timeout` expires first. Total: an unchanged pack after the timeout is a wall that
   * did not need to be rebuilt, which is a fact and not an error.
   */
  function waitForPack(since: readonly Placement[], timeout: number): Promise<boolean> {
    if (options.placements.value !== since) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      let done = false
      const settle = (arrived: boolean): void => {
        if (done) return
        done = true
        packWaiters.delete(onArrive)
        if (timer !== null) clearTimeout(timer)
        resolve(arrived)
      }
      const onArrive = (): void => settle(true)
      packWaiters.add(onArrive)
      timer = setTimeout(() => settle(false), Math.max(0, timeout))
    })
  }

  /**
   * DID THE PACKER AGREE WITH THE PACK WE FLEW TO? Answers `true` when it has now been
   * checked (a pack different from the one the flight started on has committed) and
   * `false` when the packer still has not spoken, in which case the check stays armed
   * and the placements watcher runs it the moment there is something to compare.
   *
   * Called in two places, and both are needed:
   *   · at landing — the pack usually commits DURING the gesture (measured: ~220ms after
   *     the click at 1440x900, i.e. inside `leave`), so this is the normal case;
   *   · from the sync placements watcher — for a 2560px wall the commit lands at ~570ms,
   *     i.e. after the flight has already come to rest.
   *
   * The comparison is on the TARGET — re-packed once in the swap frame if the caller
   * asked (`refreshTarget`) — because the slots on screen still wear the old pack for
   * the whole of `leave`, and a commit that lands that early is an early packer, not a
   * disagreement.
   */
  function auditAgainstLive(): boolean {
    if (awaiting === null) return false
    const live = options.placements.value
    if (live === awaiting.packAtStart) return false
    const maxDeltaPx = maxPackDelta(awaiting.target.placements, live)
    audit.value = {
      source: 'precomputed',
      agreed: maxDeltaPx <= TARGET_EPSILON_PX,
      maxDeltaPx,
      width: awaiting.target.width,
      delta: awaiting.target.delta,
    }
    awaiting = null
    return true
  }

  /** The caller's re-pack, or the target unchanged when it has no opinion. */
  function refreshTargetOf(target: RebuildTarget): RebuildTarget {
    return options.refreshTarget?.(target) ?? target
  }

  /**
   * The per-tile DOM order published as `--gv-i` before the wave became
   * VISIBLE-only: 0 for the first tile, `count - 1` for the last — reversed on
   * `prev`. Not a time, and not published any more; `GalleryGrid` ranks the tiles
   * that are on screen.
   */
  function delayFor(index: number): number {
    const count = orderCount.value
    if (count < 2) return 0
    const order = direction.value >= 0 ? index : count - 1 - index
    return Math.max(0, order)
  }

  /**
   * The gap between two neighbouring VISIBLE tiles, handed to CSS as `--gv-step`.
   * The wall multiplies its own visible rank by it on the ghost's dissolve and on
   * the picture's blur resolve — never on geometry (see `swapStagger`).
   *
   * Still PUBLISHED for the same reason as before: `GalleryGrid.vue`'s
   * `calc(var(--gv-i, 0) * var(--gv-step, 5ms))` falls back to 5ms per tile when
   * the token is absent, so dropping it would silently drop the wave.
   */
  const vars = computed<Readonly<Record<string, string>>>(() =>
    gridTransitionVars(config, kind.value),
  )

  function snap(): void {
    slots.value = buildSlots(options.items.value, options.placements.value, false)
    wallHeight.value = options.height.value
  }

  function focusFirst(wall: HTMLElement): void {
    if (!config.focus) return
    wall.querySelector<HTMLElement>('.gv-tile')?.focus({ preventScroll: true })
  }

  /**
   * Splice the new page into the existing slot array at the morph frame. Slots the
   * new page still has are REPLACED IN PLACE — same key, same DOM node, so the
   * arriving photograph has a tile already in the pack to appear inside, AND that
   * tile is handed the old slot's box as `fromPlacement` so it can be seen travelling
   * into its new one. Slots the new page no longer has keep their old item and
   * placement and are flagged `leaving`.
   *
   * `ghostSrc` on a SURVIVING slot is the OUTGOING photograph — the picture that is
   * on screen at the instant of the swap. It is the layer that dissolves under the
   * blur across `morph`, so it has to be what the reader was looking at; sourcing it
   * from the arriving picture would make the ghost fade from a picture into itself
   * and the swap would read as a cut. It costs nothing: `leave` already stamped that
   * same URL on the slot, so this usually re-writes the identical string and the
   * browser has it decoded.
   *
   * A DROPPED slot keeps its own outgoing preview (`{ ...outgoing }`) for the same
   * reason, and needs no source change at all. It also gets NO `fromPlacement`: it is
   * not travelling anywhere.
   *
   * A slot the page has GROWN INTO has no outgoing box and no outgoing picture: it
   * gets its own arriving preview, so its ghost fades out over an identical image and
   * the tile simply appears at its own box instead of travelling from a box it never
   * had.
   */
  function mergeSlots(
    from: readonly TransitionSlot[],
    next: readonly TransitionSlot[],
  ): TransitionSlot[] {
    const length = Math.max(from.length, next.length)
    const merged: TransitionSlot[] = []
    for (let i = 0; i < length; i++) {
      const incoming = next[i]
      const outgoing = from[i]
      if (incoming !== undefined) {
        // The OUTGOING photograph, i.e. what was in this slot before the swap. The
        // ghost is the layer that fades out under the blur; it must never be the
        // arriving picture (pass 2 had it backwards for this gesture). A slot with no
        // outgoing picture has never shown anything, so it falls back to its own.
        const ghost = outgoing !== undefined ? previewUrl(outgoing.item) : previewUrl(incoming.item)
        merged.push({
          ...incoming,
          ghostSrc: ghost,
          // The OUTGOING defocus, held across the swap. Derived from the outgoing
          // ITEM, exactly as `ghostSrc` above is — not read off `fromSlots`, which is
          // the snapshot taken before `leave` stamped anything. It is the same URL
          // `leave` already put on the slot, so the node keeps its bitmap and the
          // swap frame performs no fetch and no `src` change. A slot the page GREW
          // into had nothing on screen a moment ago, so it gets no defocus at all
          // rather than a cold URL decoded in the swap frame.
          blurSrc: outgoing !== undefined ? blurUrl(outgoing.item) : null,
          // The box to travel FROM. `null` for a grown slot — see the interface.
          fromPlacement: outgoing !== undefined ? outgoing.placement : null,
          // A page change never snaps a card: every card travels, because every
          // photograph is replaced under a ghost. Only a rebuild asks the question.
          snapping: false,
          leaving: false,
        })
        continue
      }
      if (outgoing !== undefined) {
        merged.push({ ...outgoing, leaving: true, fromPlacement: null, snapping: false })
      }
    }
    return merged
  }

  async function fly(nextPage: number, nextItems: readonly GalleryFile[]): Promise<void> {
    const wall = options.containerRef.value
    const fromSlots = slots.value

    if (wall === null) {
      snap()
      shownPage = nextPage
      return
    }

    busy.value = true
    galleryTransitionBusy.value = true
    // A page change always spends the PAGE budget, even when it follows a rebuild:
    // the rebuild's shorter clock belongs to the re-layout, not to the wall's state.
    kind.value = 'page'
    direction.value = nextPage >= shownPage ? 1 : -1
    // BOTH counts: `delayFor` describes the longer of the two pages, so the incoming
    // extra tiles would not come out of DOM order. Nothing publishes it as `--gv-i`
    // any more — the wall ranks the tiles ON SCREEN when it sees `busy`.
    orderCount.value = Math.max(fromSlots.length, nextItems.length)

    // Started here, awaited only in the tail of `leave` — the picture contracts
    // whether or not the next page has finished decoding, and by the time the swap
    // asks, the decode has had the whole of `leave` as runway. Type is on the same
    // budget and for the same reason: a webfont that lands after the settle moves
    // every caption row it touches (`fontsReady` above), i.e. it moves cards after
    // the page change has landed.
    const ready = Promise.all([warmMedia(nextItems.map((item) => previewUrl(item))), fontsReady()])

    // How much later than the phase's own start the LAST visible tile begins. The
    // wall owns this number (it is the only thing that knows what is on screen) and
    // it is read ONCE here so the JS waits and the CSS delays cannot disagree.
    //
    // In `deform` it applies to `leave` as well: the pictures leave in a wave, so
    // the phase cannot end before the last one has started. In `veil` `leave` is one
    // simultaneous gesture and the wave belongs to the swap only.
    const wave = Math.max(0, options.waveMs?.() ?? 0)
    const leaveWave = config.motion === 'deform' ? wave : 0

    if (prefersReducedMotion()) {
      // AN INSTANT SWAP, not a faster slide. The reader asked the system for no
      // motion, so there is no phase to play: the new page, its pack and its
      // measured captions are written in one frame and the wall is at rest in the
      // next. `phase` never leaves `idle`, which is also what makes the CSS's
      // reduced-motion gate unreachable in this mode — it stays as the guard for a
      // reader who flips the system setting MID-flight, not as this path's
      // mechanism.
      //
      // The SETTLE still runs: it is not motion. Skipping it would hand a
      // reduced-motion reader the same 46px repack two frames after landing that the
      // main path removes for everyone else.
      let nextSlots = buildSlots(nextItems, options.placements.value, false)
      slots.value = nextSlots
      wallHeight.value = options.height.value
      await nextTick()

      options.onSettled?.() // the same settle, same frame
      await nextTick()
      nextSlots = syncPlacements(nextSlots, options.placements.value)
      slots.value = nextSlots
      wallHeight.value = options.height.value
      await nextTick()

      land(nextSlots, nextPage, wall)
      return
    }

    // 1 · LEAVE — the PHOTOGRAPH leaves the card. No box, no `src` and no wall
    //     height changes here: the pack is untouched, so the ring that opens around
    //     the picture is the card's own plate. Each slot is stamped with the ghost of
    //     ITSELF before the phase renders, so the copy that will dissolve in `morph`
    //     has an image on the very first frame it is visible.
    //
    //     `deform` slides and tilts each picture on its own `--gv-i` rank and
    //     measures the phase with `leaveWave`; `veil` contracts all of them at once.
    //     Either way the CSS owns the SHAPE of the motion and this file owns only how
    //     long the phase lasts.
    slots.value = fromSlots.map((slot) => ({
      ...slot,
      ghostSrc: previewUrl(slot.item),
      // Stamped here, from the picture that is on screen RIGHT NOW, and never
      // recomputed: see `TransitionSlot.blurSrc`. The visible page was warmed on
      // idle (`warmIdle`), so this is normally a decode-cache hit.
      blurSrc: blurUrl(slot.item),
    }))
    phase.value = 'leave'
    await nextTick()
    await wait(config.durations.leave + FRAME_MS + leaveWave)

    // 1b · The decode — and the type — have had the whole of `leave` as runway; take
    //      the rest of their budget here. Still before the swap frame, so a cold disk
    //      can only delay the swap — it can never let it paint undecoded pictures, and
    //      a font that lands late can never move a caption row after the settle.
    await Promise.race([ready, wait(Math.max(0, config.preloadTimeout - config.durations.leave))])

    // 2 · MORPH PRELUDE — the new page is written into the slots under the pack the
    //     wall is already wearing and BEFORE the phase flips, so this frame is not
    //     painted and no card is transformed while it is measured. That is what makes
    //     the settle below a LAYOUT read rather than a transformed one: `leave`'s
    //     `.gv-tile` rule is a pure `translate3d`, and the box morph — whose
    //     non-uniform `scale` is the reason this used to publish numbers up to 2.4×
    //     wrong — has not started. `use-gallery-caption-measure` still divides out a
    //     painted scale, because the read can be called from anywhere; here that
    //     factor is exactly 1 and the published height is the observer's own number.
    //
    //     The wall's HEIGHT is deliberately NOT written yet: this frame is not
    //     painted, but the height must change on the frame the phase flips or the
    //     `--gv-morph` glide has nothing to start from and the pager below jumps.
    let nextSlots = buildSlots(nextItems, options.placements.value, false)
    slots.value = mergeSlots(fromSlots, nextSlots)
    await nextTick()

    // 2a · THE SETTLE — the caption heights of the page that just mounted, read
    //      synchronously and untransformed. Still no paint: `nextTick()` is a
    //      microtask, so the swap, the settle and the strip re-render all land in the
    //      same frame. Do NOT await anything macrotask-shaped between here and 2c.
    options.onSettled?.()
    await nextTick()

    // 2b · Re-point at the settled pack. `use-grid-layout`'s watcher has already
    //      recomputed, and these patches are still in the swap frame, so the boxes
    //      that first paint are the measured ones — no second repack after `land()`.
    nextSlots = syncPlacements(nextSlots, options.placements.value)
    slots.value = syncPlacements(slots.value, options.placements.value)

    // 2c · NOW the swap is visible: the phase flips, every surviving card begins its
    //      box morph on this one frame (`--gv-from-pos` / `--gv-from-shape`), the wall
    //      height starts its glide, and the ghost begins to dissolve.
    wallHeight.value = options.height.value
    phase.value = 'morph'
    await nextTick()

    // 2d · Hold the phase for the ghost's dissolve plus the visible wave's tail. The
    //      last visible tile starts its dissolve `wave` late, so the phase is that
    //      much longer or it would flip to `reveal` — and then to `idle` — while the
    //      last tiles are still dissolving. `wave` was read once, above, from the
    //      snapshot the wall took when it saw `busy`, and is reused for the reveal
    //      wait below.
    await wait(config.durations.morph + FRAME_MS + wave)

    // 3 · REVEAL — the picture slides home (deform) or expands (veil) and brightens
    //     while the ghost has already dissolved. The
    //     new grid is what is left. The resolve runs on the same wave, so it needs
    //     the same tail.
    phase.value = 'reveal'
    await nextTick()
    await wait(config.durations.reveal + FRAME_MS + wave)

    land(nextSlots, nextPage, wall)
  }

  /**
   * THE REBUILD — the wall answering its own box changing under it.
   *
   * ── THE PACK COMES FIRST, AND THAT IS THE 2026-11-22 REVISION ───────────────
   * The first version opened `leave` on the click's own frame and held the
   * contracted, defocused pose until the packer committed. Two things were wrong
   * with it, both the owner's: the defocus was stamped on every visible card before
   * anyone knew which cards would actually move («всё блюрится»), and the held pose
   * hid a swap in which every card travelled from its old box to its new one — the
   * «карточки на игральной доске» read.
   *
   * So `rebuild()` now WAITS for the pack first (bounded by
   * `config.rebuild.packWait`, spent while the panel is visibly sliding) and only then
   * opens the three phases. Knowing the pack before the first painted frame is what
   * makes the per-tile decision possible at all: `mergeRebuildSlots` marks the cards
   * that lost their slot in the pack (`rearrangedPlacement`), and the defocus is
   * mounted on those cards and on no others.
   *
   * ── THE THREE THINGS A REBUILD DOES NOT DO ──────────────────────────────────
   *   · it stamps NO ghost: the arriving picture is the outgoing one, so there is
   *     nothing to dissolve (`mergeRebuildSlots`);
   *   · it writes NO `fromPlacement`: no card TRAVELS. The pack is written in the swap
   *     frame and every card simply takes its new box there, under its own defocus;
   *   · it does NOTHING AT ALL to a card that kept its slot, and it runs NO phases
   *     under `prefers-reduced-motion`: the pack is written in one frame, the settle
   *     runs, and the wall is at rest in the next.
   */
  async function rebuild(target?: RebuildTarget): Promise<void> {
    if (busy.value) {
      // A flight is already in the air. NOTHING IS QUEUED HERE, and that is the fix
      // for a measured double flight: the sidebar's width transition delivers a new
      // observation every frame, so ten `resizeTick`s arrive during one collapse, and
      // queueing each of them played a second, empty `leave` after the first landing
      // (seen in Firefox at 1440x900: `leave` again 800 ms after the click).
      //
      // What actually needs re-answering is a pack that changed AFTER the flight had
      // already written one — and that is `land()`'s stale check, which reads the live
      // pack against the slots rather than trusting a queue.
      return
    }

    const wall = options.containerRef.value
    const fromSlots = slots.value
    if (wall === null || fromSlots.length === 0) {
      snap()
      return
    }

    // THE PACK IN HAND — no wait, no window, no observer. This is the path a sidebar
    // toggle takes when `useGridLayout` has already packed the toggled width.
    if (target !== undefined) {
      await rebuildToTarget(target, wall, fromSlots)
      return
    }

    // The pack the wall is wearing. After `waitForPack` returns it is the pack the
    // wall is going to wear, and the two differ by exactly the set of cards this
    // flight rebuilds.
    const packAtStart = options.placements.value

    // Reduced motion: nothing to see, so nothing is played. The pack has still not
    // been committed (the packer refuses a moving width), so this waits too — but
    // with no phase, no stamp and no `busy`: the wall simply changes in one frame.
    if (prefersReducedMotion()) {
      await waitForPack(packAtStart, config.rebuild.packWait)
      let reduced = buildSlots(options.items.value, options.placements.value, false)
      slots.value = reduced
      wallHeight.value = options.height.value
      await nextTick()
      options.onSettled?.()
      await nextTick()
      reduced = syncPlacements(reduced, options.placements.value)
      slots.value = reduced
      wallHeight.value = options.height.value
      return
    }

    // `busy` IS SET BEFORE THE WAIT, and for two reasons: a second `resizeTick` from
    // the same panel animation must not open a second flight, and the wall has to take
    // its "what was on screen" snapshot (`rankVisibleTiles`, keyed off `busy`) while
    // the OLD pack is still the one on screen — which is exactly this window.
    busy.value = true
    galleryTransitionBusy.value = true
    kind.value = 'rebuild'

    // 1 · THE PACK — wait for the packer, then decide per card. The wait is not a
    //     phase: nothing is painted, no card moves, the panel alone is on screen.
    const arrived = await waitForPack(packAtStart, config.rebuild.packWait)

    if (!arrived) {
      // Nothing moved. Release in one frame rather than play a gesture with no
      // rebuild behind it; `land()` is the only place that owns the rest state, so the
      // bail is expressed through it and NOT by clearing the stamps by hand.
      land(fromSlots, shownPage, wall)
      return
    }

    // 2 · THE SET — the new pack, with `changed` decided per card by
    //     `mergeRebuildSlots` and an entrance for the cards the reflow brought into
    //     the frame. Written into the slots we are about to hold, but with the OLD
    //     placements still in place: `leave` must run on the pack the reader is
    //     looking at.
    const nextSlots = mergeRebuildSlots(
      fromSlots,
      buildSlots(options.items.value, options.placements.value, false),
      options.frame?.() ?? null,
      config.rebuild.enter,
    )
    const rebuilding = new Set(nextSlots.filter((slot) => slot.changed).map((slot) => slot.key))
    // The snap decision is carried onto the pose `leave` paints as well, so the per-card
    // answer is readable for the whole gesture and not only from the swap onwards.
    const snapping = new Set(nextSlots.filter((slot) => slot.snapping).map((slot) => slot.key))

    // The visible wave, read ONCE for the whole rebuild — the same number `fly()`
    // reads and for the same reason: the resolve is staggered by the tile's rank
    // (`calc(var(--gv-i) * var(--gv-step))`), so a phase that ends at its own duration
    // leaves the last visible tiles still expanding, and the flip to `idle` snaps
    // them. In `deform` the wave is long enough to govern `leave` as well.
    const wave = Math.max(0, options.waveMs?.() ?? 0)
    const leaveWave = config.motion === 'deform' ? wave : 0

    // 3 · LEAVE — the SAME beat a page change opens with, on the rebuild's clock, for
    //     the cards that were rearranged and for nobody else: those cards get the
    //     baked defocus of the picture already on screen, ramped up by the stylesheet,
    //     and a `data-changed` flag every other card on the wall does not carry. The
    //     pack is untouched here, so nothing has moved yet.
    slots.value = fromSlots.map((slot) => ({
      ...slot,
      ghostSrc: null,
      blurSrc: rebuilding.has(slot.key) ? blurUrl(slot.item) : null,
      enteredFrom: null,
      changed: rebuilding.has(slot.key),
      snapping: snapping.has(slot.key),
    }))
    phase.value = 'leave'
    await nextTick()
    await wait(config.rebuild.durations.leave + FRAME_MS + leaveWave)

    // 4 · THE SWAP — the new pack, written under the defocus and BEFORE the phase
    //     flips, so the settle below still reads an untransformed card. NO card is
    //     handed a `fromPlacement`: the box it is leaving is not a place it flies
    //     from, it is simply gone in this frame.
    slots.value = nextSlots
    await nextTick()
    options.onSettled?.()
    await nextTick()
    const settled = syncPlacements(nextSlots, options.placements.value)
    slots.value = syncPlacements(slots.value, options.placements.value)

    // 5 · MORPH — every card sits in its new box; the arriving ones slide in from the
    //     wall's edge; the wall's own height glides on the same clock.
    wallHeight.value = options.height.value
    phase.value = 'morph'
    await nextTick()
    await wait(config.rebuild.durations.morph + FRAME_MS + wave)

    // 6 · REVEAL — the picture expands back and the defocus clears.
    phase.value = 'reveal'
    await nextTick()
    await wait(config.rebuild.durations.reveal + FRAME_MS + wave)

    land(settled, shownPage, wall)
  }

  /**
   * THE REBUILD WITH THE PACK ALREADY IN HAND — the sidebar toggle's path.
   *
   * The owner, 2026-11-22: «аккуратно выезжают справа новые фотографии, которые
   * буквально должны быть просчитаны и расположены до появления, появляются через
   * полсекунды после того, как я нажал». The half-second was the packer: a commit is
   * refused while the panel's 160 ms `width` transition is running, plus the 60 ms
   * window, so the first phase could not open until ~220-570 ms after the click.
   *
   * Here the target is `useGridLayout.altPack` — the same packer, already run for the
   * width the wall is about to have — so `leave` opens in the CLICK'S OWN TICK and the
   * swap writes that pack while the packer is still silent. Everything else is the
   * gesture the reader already knows: the cards that lost their slot in the pack
   * defocus where they stand, nothing travels, and a card the reflow brings into the
   * frame enters from the wall's nearest edge.
   *
   * ── WHAT REPLACES THE WAIT, AND WHY IT CANNOT BE A GUESS ────────────────────
   * The pack is precomputed from the observed width plus the sidebar's measured column,
   * which is exact arithmetic, but it is packed from the caption heights of the wall the
   * reader is LOOKING AT. Those re-wrap at the new width, so the target is re-packed
   * once in the swap frame (`refreshTarget`, between the settle and the `morph` flip —
   * two microtasks, no paint), and whatever still differs is measured at landing
   * (`auditAgainstLive`) and adopted in ONE frame instead of a second gesture.
   *
   * ── AND NOTHING IS SYNCED AGAINST THE LIVE PACK MID-FLIGHT ──────────────────
   * The fallback path re-points its slots at `options.placements.value` in the swap
   * frame because it waited for that pack. Here the live pack is still the OLD one at
   * that moment, so syncing would undo the target: the wall would swap to the pack it
   * is leaving. The wall therefore wears the target until the packer speaks.
   */
  async function rebuildToTarget(
    target: RebuildTarget,
    wall: HTMLElement,
    fromSlots: readonly TransitionSlot[],
  ): Promise<void> {
    const packAtStart = options.placements.value
    awaiting = { target, packAtStart }
    audit.value = { source: 'precomputed', agreed: null, maxDeltaPx: 0, width: target.width, delta: target.delta }

    if (prefersReducedMotion()) {
      // AN INSTANT SWAP, and the wait for the packer is gone here too: no phase, no
      // defocus, no entrance, no `busy`. The reader asked for no motion, so the only
      // thing left is the layout — and it is known.
      const first = refreshTargetOf(target)
      slots.value = buildSlots(options.items.value, first.placements, false)
      wallHeight.value = first.height
      await nextTick()
      options.onSettled?.()
      await nextTick()
      const second = refreshTargetOf(first)
      slots.value = syncPlacements(slots.value, second.placements)
      wallHeight.value = second.height
      auditAgainstLive()
      return
    }

    // `busy` opens on the click's own frame, which is what lets the wall snapshot what
    // is on screen (`rankVisibleTiles`) while the OLD pack is still the one on screen.
    // The geometry lock goes with it, in the same tick, BEFORE the observer can deliver
    // the panel's first frame of width: from here until `land()` the packer's commits are
    // refused and this flight is the only thing that writes a box.
    busy.value = true
    galleryTransitionBusy.value = true
    kind.value = 'rebuild'
    if (options.geometryLock !== undefined) options.geometryLock.value = true
    await nextTick()

    // 1 · THE SET — decided from the pack in hand, before a single frame is painted.
    const nextSlots = mergeRebuildSlots(
      fromSlots,
      buildSlots(options.items.value, target.placements, false),
      options.frame?.() ?? null,
      config.rebuild.enter,
    )
    const rebuilding = new Set(nextSlots.filter((slot) => slot.changed).map((slot) => slot.key))
    const snapping = new Set(nextSlots.filter((slot) => slot.snapping).map((slot) => slot.key))

    const wave = Math.max(0, options.waveMs?.() ?? 0)
    const leaveWave = config.motion === 'deform' ? wave : 0

    // 2 · LEAVE — the same beat, on the same clock, for the same cards: only the ones
    //     that lost their slot in the pack, and nothing moves yet.
    //
    //     `snapping` is stamped HERE too, on the pose the reader is looking at, so the
    //     decision is readable for the whole gesture. It paints nothing — a snapped card
    //     is a card without a `--gv-from-*`, and that absence is the mechanism.
    slots.value = fromSlots.map((slot) => ({
      ...slot,
      ghostSrc: null,
      blurSrc: rebuilding.has(slot.key) ? blurUrl(slot.item) : null,
      enteredFrom: null,
      changed: rebuilding.has(slot.key),
      snapping: snapping.has(slot.key),
    }))
    phase.value = 'leave'
    await nextTick()
    await wait(config.rebuild.durations.leave + FRAME_MS + leaveWave)

    // 3 · THE SWAP — the precomputed pack, written under the defocus and BEFORE the
    //     phase flips, so the settle still reads an untransformed card. The wall's
    //     height is written here rather than at `morph` because the position of every
    //     card is already final: this is the one frame where both halves change.
    let worn = nextSlots
    slots.value = worn
    wallHeight.value = target.height
    await nextTick()
    options.onSettled?.()
    await nextTick()

    // 3b · THE RE-PACK — the caption heights of the toggled width are now measured, and
    //      this is the last unpainted frame before the swap becomes visible. Only the
    //      boxes move; the flags were decided above and describe what `leave` showed.
    const refreshed = refreshTargetOf(target)
    if (refreshed !== target) {
      awaiting = { target: refreshed, packAtStart }
      worn = syncPlacements(worn, refreshed.placements)
      slots.value = syncPlacements(slots.value, refreshed.placements)
      wallHeight.value = refreshed.height
    }

    // 4 · MORPH — every card sits in its new box; the arrivals slide in from the wall's
    //     edge; the wall's height glides on the same clock.
    phase.value = 'morph'
    await nextTick()
    await wait(config.rebuild.durations.morph + FRAME_MS + wave)

    // 5 · REVEAL — the picture expands back and the defocus clears.
    phase.value = 'reveal'
    await nextTick()
    await wait(config.rebuild.durations.reveal + FRAME_MS + wave)

    land(worn, shownPage, wall, { height: refreshed.height, precomputed: true })
  }

  /**
   * Does the live pack disagree with the boxes this wall is wearing? Read at landing,
   * where it is the only question left: a flight that wrote a pack and then saw the
   * packer move on has a wall standing in the wrong place, and the answer is one more
   * rebuild — never a `snap()`, which would jump.
   */
  function packIsStale(worn: readonly TransitionSlot[]): boolean {
    const live = options.placements.value
    for (const slot of worn) {
      if (slot.leaving) continue
      const placement = live[slot.key]
      if (placement !== undefined && !sameBox(placement, slot.placement)) return true
    }
    return false
  }

  /**
   * The landing sequence: rest state, drop the ghosts, release the pager, move
   * focus, then run whatever was queued while the wall was in the air.
   *
   * `rest` is for a flight that flew to a PRECOMPUTED pack: `height` keeps the wall at
   * the pack's own height (the live height still describes the pack it left), and
   * `precomputed` replaces the stale-pack rebuild with the audit's silent reconcile —
   * see {@link auditAgainstLive}.
   */
  function land(
    nextSlots: readonly TransitionSlot[],
    nextPage: number,
    wall: HTMLElement,
    rest?: { readonly height?: number; readonly precomputed?: boolean },
  ): void {
    void nextTick()
      .then(() => {
        phase.value = 'idle'
        kind.value = 'page'
        // `fromPlacement` is dropped HERE and not earlier: it is what the tile's
        // `morph` animation is reading, and `morph` is over by now. Carrying it into
        // the next flight would be harmless (`mergeSlots` overwrites it) but it would
        // also survive into `idle` as an inline `--gv-from-*` on every tile, i.e. a
        // stale inversion waiting for the next morph rule to match. `enteredFrom` goes
        // with it, for the same reason and into the same inline style.
        slots.value = nextSlots.map((slot) => ({
          ...slot,
          ghostSrc: null,
          blurSrc: null,
          leaving: false,
          fromPlacement: null,
          enteredFrom: null,
          // The rebuild's per-tile flag goes with the rest of the flight state: a card
          // is not "being rebuilt" while the wall is at rest, and a stale `true` would
          // keep it out of the next flight's contract.
          changed: false,
          snapping: false,
        }))
        wallHeight.value = rest?.height ?? options.height.value
        busy.value = false
        galleryTransitionBusy.value = false
        // THE RELEASE, in the landing tick and BEFORE the audit's tick: `useGridLayout`
        // publishes the observed pack synchronously (its release watcher is `sync`), so
        // by the time the audit runs below, `placements` IS the packer's answer. That is
        // what lets the check compare the pack the flight flew to with the pack the wall
        // is about to be handed, instead of with the one it wore before the click.
        if (options.geometryLock !== undefined) options.geometryLock.value = false
        shownPage = nextPage
        return nextTick()
      })
      .then(() => {
        focusFirst(wall)
        if (pendingPage !== null) {
          const queued = pendingPage
          pendingPage = null
          void fly(queued, options.items.value)
          return
        }
        if (rest?.precomputed === true) {
          // ── THE PACKER'S VERDICT, AND THE ONE-FRAME RECONCILE ───────────────────
          // A flight that flew to a pack in hand has to hand the wall over to the pack
          // the packer actually produced. `auditAgainstLive()` runs the comparison when
          // the pack has arrived (it may have, mid-flight — measured ~220ms after the
          // click at 1440x900); when it has not, the armed check stays open and the
          // placements watcher runs it the moment it does, and the wall keeps the
          // target's height and boxes until then, because those are the boxes on screen.
          //
          // Either way the ADOPTION is `snap()`: it rewrites the slots from the live
          // pack with no phases — a no-op when the two agree (identical numbers produce
          // identical inline styles) and one frame of adjustment when they do not. Never
          // `rebuild()`, which would replay the whole flight for a caption line.
          auditAgainstLive()
          if (audit.value !== null && audit.value.agreed !== null) snap()
          return
        }
        // A pack that moved after this flight wrote one — a resize that landed during
        // a page turn, or an observer delivery that followed the settle. One more
        // rebuild answers it, through the same per-tile rules.
        if (packIsStale(nextSlots)) void rebuild()
      })
      .catch(() => {
        busy.value = false
        galleryTransitionBusy.value = false
        // A flight that threw still hands the geometry back, or the wall would be frozen
        // for the life of the page.
        if (options.geometryLock !== undefined) options.geometryLock.value = false
      })
  }

  /**
   * The explicit seam the brief asks for. `items` defaults to the composable's
   * own ref because the wall is data-driven: the store owns the page and hands
   * the rows down, so a caller rarely has a different array to pass.
   */
  async function transitionTo(
    next: Direction,
    items: readonly GalleryFile[] = options.items.value,
  ): Promise<void> {
    direction.value = next === 'next' ? 1 : -1
    if (busy.value) {
      // The page watcher already owns the queue; this only makes sure a target
      // that arrived through this seam is not silently dropped.
      if (options.page.value !== shownPage) pendingPage = options.page.value
      return
    }
    await fly(options.page.value, items)
  }

  watch(
    options.page,
    (next, previous) => {
      if (next === previous) return
      // Interruption policy: let the current flight land, remember only the LAST
      // request. Restarting mid-air is what produces the torn state this design
      // exists to avoid.
      if (busy.value) {
        pendingPage = next
        return
      }
      void fly(next, options.items.value)
    },
    { flush: 'pre' },
  )

  // A filter / density / resize change is NOT a page change: it is a REBUILD, and it
  // has its own flight (`rebuild()` above) — same phases, shorter clock, no ghost.
  // This watcher is the fallback for a pack that changed with NO flight: the landing
  // of a flight that raced it, a mount, an append.
  //
  // ── WHY THIS GUARD IS DERIVED FROM STATE AND NOT FROM WATCHER ORDER ─────────
  // It once read `if (busy.value) return`, on the theory that the page watcher
  // above runs first (both are `flush: 'pre'`). That is FALSE and was measured in
  // the live app: Vue sorts pre-flush jobs by `instance.uid`, so every watcher in
  // this component shares ONE id and the tie breaks on ENQUEUE order. On a page
  // change this watcher therefore ran BEFORE the page watcher, saw `busy === false`
  // and snapped the new page into `slots`: the photographs changed on the very
  // first frame of the flight, then shrank and blurred.
  //
  // The guard below cannot lose that race, because it names the thing that is true
  // for the whole flight: `store.page` and `shownPage` disagree from the moment
  // the pager is pressed until the flight has landed.
  watch(
    [options.placements, options.items],
    () => {
      if (busy.value) return
      if (options.page.value !== shownPage) return
      snap()
    },
    { flush: 'pre' },
  )

  return {
    slots,
    wallHeight,
    busy,
    isAnimating: busy,
    phase,
    motion: config.motion,
    delayFor,
    vars,
    kind,
    transitionTo,
    rebuild,
    audit,
    config,
  }
}
