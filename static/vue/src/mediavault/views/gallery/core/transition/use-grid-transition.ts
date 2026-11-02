/**
 * Page-change flight for the gallery wall.
 *
 * ── WHAT HAPPENS ─────────────────────────────────────────────────────────────
 * The PHOTOGRAPH shrinks inside a card that does not move, the blur comes up
 * slowly, then under the blur the old photograph fades into the new one WHILE the
 * boxes glide to the new pack, then the photograph grows back and the blur lifts.
 *
 *   leave  — `.gv-media` contracts to `scale(--gv-scale)` and blurs to
 *            `--gv-blur` on ONE curve. `.gv-tile` is not animated at all: the
 *            plate and the caption row stay exactly where they are, so the ring
 *            that opens around the picture is the card's own plate. No `src` and
 *            no box changes here.
 *   morph  — ONE frame: the page is swapped (new rows, NEW placements, the wall's
 *            own height), and the picture that was on screen is stamped on every
 *            slot as its `ghostSrc` so it can dissolve across the phase. The
 *            boxes glide; the swap itself is invisible because it happens under a
 *            still-opaque blurred copy of the outgoing photograph.
 *   reveal — the photograph returns to 1 and the blur resolves to
 *            `--gv-reveal-blur`; the ghost is gone and the new pack is what is left.
 *
 * There is no accent colour, no palette extraction and no oklch morph: one picture
 * pulls back into a blur of itself, the page changes under that blur, and the blur
 * resolves into the next photograph.
 *
 * ── WHY SLOTS ────────────────────────────────────────────────────────────────
 * A tile's identity across a page change is its SLOT (index in the page), not the
 * file path. Keyed by slot, the same `<button class="gv-tile">` survives the change
 * and keeps its DOM node — which is what lets the picture that is leaving be held
 * over the picture that has arrived, in the same box, while the box travels.
 *
 * ── WHY CSS TRANSITIONS AND NOT A HAND-WRITTEN FLIP ──────────────────────────
 * Everything animated is a property the browser already knows the start value of,
 * so there is no window between "new layout" and "start animating". A WAAPI FLIP
 * would have to read rects, apply the layout and invert, and any frame painted in
 * between shows the new pack at rest.
 *
 * THE BOXES ARE INTERPOLATED IN THIS PASS, and that is allowed because the packer's
 * arithmetic makes it provably safe — `masonry.ts` packs a column as
 * `y_next = y + height + extraHeight + gap`, while `columns`, `colWidth` and a
 * slot's column are container- and index-derived and therefore identical on both
 * pages. Give EVERY tile the same duration and the same easing and no delay, and
 * two stacked tiles keep `gap(t) = (1 − t)(extra + WALL_GAP) + t(extra′ + WALL_GAP)
 * ≥ WALL_GAP` at every instant; cross-column pairs cannot collide at all because
 * their `x` and `width` never change. So the invariant is a property of ONE SHARED
 * `t` — and a per-tile geometry delay, `calc(var(--gv-i) * …)` on `width`, `height`
 * or `transform`, is exactly what breaks it. That is the overlap this flight
 * shipped twice before; `stagger` is 0 and stays 0. What IS staggered is the
 * VISIBLE replacement — the ghost's dissolve and the picture's blur resolve, on
 * ranks the wall computes from what is on screen. See `swapStagger`.
 *
 * The preconditions this rests on, all of them true here:
 *   · both packs share the SAME caption-height map — the settle measures the page
 *     that just mounted synchronously, so the pack that first paints is the settled
 *     one;
 *   · a `leaving` slot keeps its old box and only fades: it is not a member of the
 *     new pack and `syncPlacements` skips it;
 *   · a slot the page has GROWN into has no old box to travel from — it appears at
 *     its own box, and its ghost is its own new photograph.
 */

import { computed, nextTick, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'

import { previewUrl } from '../data/media'
import type { Placement } from '../layout/masonry'
import type { GalleryFile } from '../types'
import {
  gridTransitionVars,
  resolveGridTransition,
  type Direction,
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
   * `swapStagger × (visibleCount − 1)`, computed by the wall, because only the wall
   * knows what is on screen. Read once per flight, at the same moment the ranks are
   * computed. Absent means `0`.
   *
   * It is added to the `morph` and `reveal` waits and NOT to `leave`: the last
   * visible tile starts its transitions that much later, so without it the phase
   * would flip to `idle` while the last tiles are still mid-transition and the
   * picture would snap — the very defect the stagger exists to look like.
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
      ghostSrc: ghost ? previewUrl(item) : null,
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
   * arriving photograph has a tile already in the pack to appear inside and that
   * tile's box can travel to its new placement. Slots the new page no longer has
   * keep their old item and placement and are flagged `leaving`.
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
   * reason, and needs no source change at all.
   *
   * A slot the page has GROWN INTO has no outgoing picture: it gets its own arriving
   * preview, so its ghost fades out over an identical image and the tile simply
   * appears at its own box instead of travelling from a box it never had.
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
          leaving: false,
        })
        continue
      }
      if (outgoing !== undefined) merged.push({ ...outgoing, leaving: true })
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
    // asks, the decode has had the whole of `leave` as runway.
    const ready = warmMedia(nextItems.map((item) => previewUrl(item)))

    const reduced = prefersReducedMotion()

    if (reduced) {
      // Three beats with the whole gesture removed: the photograph's opacity fades
      // out, the page swaps, the next photograph fades in. NO blur, NO scale, NO
      // travel — and therefore NO ghost, because a ghost exists to be dissolved
      // under a blur this reader never gets. The CSS gate collapses every transform
      // and the wall height snaps, so what is left is the ORDER of the page change.
      //
      // The SETTLE still runs, though: it is not motion. Skipping it would hand a
      // reduced-motion reader the same 46px repack two frames after landing that the
      // main path removes for everyone else.
      phase.value = 'leave'
      await nextTick()
      await wait(config.reducedMs / 2) // 100 ms — the photograph leaves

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

      phase.value = 'reveal'
      await nextTick()
      await wait(config.reducedMs / 2) // 100 ms — the next photograph arrives

      land(nextSlots, nextPage, wall)
      return
    }

    // 1 · LEAVE — the PHOTOGRAPH contracts and defocuses inside a card that does not
    //     move. No box, no `src` and no wall height changes here: the pack is
    //     untouched, so the ring that opens around the picture is the card's own
    //     plate. Each slot is stamped with the ghost of ITSELF before the phase
    //     renders, so the copy that will dissolve in `morph` has an image on the very
    //     first frame it is visible. One duration, one curve, NO per-tile delay.
    slots.value = fromSlots.map((slot) => ({ ...slot, ghostSrc: previewUrl(slot.item) }))
    phase.value = 'leave'
    await nextTick()
    await wait(config.durations.leave + FRAME_MS)

    // 1b · The decode has had the whole of `leave` as runway; take the rest of its
    //      budget here. Still before the swap frame, so a cold disk can only delay the
    //      swap — it can never let it paint undecoded pictures.
    await Promise.race([ready, wait(Math.max(0, config.preloadTimeout - config.durations.leave))])

    // 2 · MORPH — ONE frame: the swap AND the travel. New rows arrive with the NEW
    //     placements and every slot's ghost is re-stamped to the photograph it was
    //     showing a frame ago, so the page changes underneath a still-opaque blurred
    //     copy of the outgoing picture. `phase` flips in this same patch, which is
    //     what lets the inline `--gv-x` / `--gv-y` / width / height changes and the
    //     wall's own height transition on ONE shared curve instead of snapping: the
    //     browser already knows every start value, so the glide begins on the frame
    //     the new pack is written.
    let nextSlots = buildSlots(nextItems, options.placements.value, false)
    slots.value = mergeSlots(fromSlots, nextSlots)
    wallHeight.value = options.height.value
    phase.value = 'morph'
    await nextTick()

    // 2a · THE SETTLE — the caption heights of the page that just mounted, read
    //      synchronously. Still no paint: `nextTick()` is a microtask, so the swap, the
    //      settle and the strip re-render all land in the same frame. Do NOT await
    //      anything macrotask-shaped between here and `reveal`.
    options.onSettled?.()
    await nextTick()

    // 2b · Re-point at the settled pack. `use-grid-layout`'s watcher has already
    //      recomputed, and these two patches are still in the swap frame — the boxes
    //      are re-pointed BEFORE anything paints, so the travel starts from the real
    //      (measured) pack and runs on the curve `--gv-morph` names.
    nextSlots = syncPlacements(nextSlots, options.placements.value)
    slots.value = syncPlacements(slots.value, options.placements.value)
    wallHeight.value = options.height.value
    await nextTick()

    // 2c · Let the travel finish, and give the visible wave its tail. The last
    //      visible tile starts its ghost dissolve `swapStagger × (visibleCount − 1)`
    //      late, so the phase is that much longer or it flips to `reveal` — and then
    //      to `idle` — while the last tiles are still dissolving. The number is read
    //      ONCE here, from the snapshot the wall took when it saw `busy` (its watcher
    //      flushes during the first `await nextTick()` above), and reused for the
    //      reveal wait below.
    const wave = Math.max(0, options.waveMs?.() ?? 0)
    await wait(config.durations.morph + FRAME_MS + wave)

    // 3 · REVEAL — the picture returns to 1 and the blur lifts to `--gv-reveal-blur`
    //     while the ghost has already dissolved. The new grid is what is left. The
    //     resolve is staggered the same way, on the same ranks, so it needs the same
    //     tail.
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
        slots.value = nextSlots.map((slot) => ({ ...slot, ghostSrc: null, leaving: false }))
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
    delayFor,
    vars,
    transitionTo,
    config,
  }
}
