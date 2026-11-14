/**
 * Page-change flight for the gallery wall.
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
  gridTransitionVars,
  resolveGridTransition,
  type Direction,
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
  /** Explicit flight seam. The page watcher is the usual caller. */
  readonly transitionTo: (direction: Direction, items?: readonly GalleryFile[]) => Promise<void>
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

export function useGridTransition(options: GridTransitionOptions): GridTransition {
  const config = resolveGridTransition(options.config)

  const slots = shallowRef<readonly TransitionSlot[]>([])
  const wallHeight = ref(0)
  const busy = ref(false)
  const phase = ref<TransitionPhase>('idle')

  const direction = ref(1)
  const orderCount = ref(0)

  let shownPage = options.page.value
  let pendingPage: number | null = null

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
  const vars = computed<Readonly<Record<string, string>>>(() => gridTransitionVars(config))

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
          leaving: false,
        })
        continue
      }
      if (outgoing !== undefined) merged.push({ ...outgoing, leaving: true, fromPlacement: null })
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
   * The landing sequence: rest state, drop the ghosts, release the pager, move
   * focus, then run whatever was queued while the wall was in the air.
   */
  function land(nextSlots: readonly TransitionSlot[], nextPage: number, wall: HTMLElement): void {
    void nextTick()
      .then(() => {
        phase.value = 'idle'
        // `fromPlacement` is dropped HERE and not earlier: it is what the tile's
        // `morph` animation is reading, and `morph` is over by now. Carrying it into
        // the next flight would be harmless (`mergeSlots` overwrites it) but it would
        // also survive into `idle` as an inline `--gv-from-*` on every tile, i.e. a
        // stale inversion waiting for the next morph rule to match.
        slots.value = nextSlots.map((slot) => ({
          ...slot,
          ghostSrc: null,
          blurSrc: null,
          leaving: false,
          fromPlacement: null,
        }))
        wallHeight.value = options.height.value
        busy.value = false
        galleryTransitionBusy.value = false
        shownPage = nextPage
        return nextTick()
      })
      .then(() => {
        focusFirst(wall)
        if (pendingPage !== null) {
          const queued = pendingPage
          pendingPage = null
          void fly(queued, options.items.value)
        }
      })
      .catch(() => {
        busy.value = false
        galleryTransitionBusy.value = false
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

  // A filter / density / resize change is NOT a page change: it has no flight,
  // it re-lays the wall in place.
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
    transitionTo,
    config,
  }
}
