/**
 * Page-change flight for the gallery wall.
 *
 * ── WHAT HAPPENS (the `deform` gesture, which is the default) ────────────────
 * Every picture slides aside INSIDE its card on a wave — a third of the wall tilts,
 * a quarter flips on its Y axis — contracts, then defocuses; the page swaps under
 * that blur while the outgoing picture is held as an opaque copy; then the arriving
 * picture slides home from the opposite side and sharpens.
 *
 *   leave  — `.gv-media` travels to its tile's `--gv-fx`, dims, and blurs
 *            `blurDelay` later. `.gv-tile` is not animated at all: the plate and
 *            the caption row stay exactly where they are, so the ring the departing
 *            picture opens is the card's own plate. No `src` and no box changes.
 *   morph  — ONE frame: the page is swapped (new rows, NEW placements, the wall's
 *            own height), the outgoing picture is stamped on every slot as its
 *            `ghostSrc` so it can dissolve, and each picture jumps to
 *            `--gv-fx-in` — the opposite side — under a ghost that is still
 *            opaque, so the change of side is never seen.
 *   reveal — the picture slides to rest, sharpens to `--gv-reveal-blur` and
 *            brightens, on the same wave the departure used.
 *
 * `veil` is the same skeleton with no travel: contract + defocus, swap, lift. It is
 * one config field away (`GRID_TRANSITION.motion`), never forced.
 *
 * ── WHY SLOTS ────────────────────────────────────────────────────────────────
 * A tile's identity across a page change is its SLOT (index in the page), not the
 * file path. Keyed by slot, the same `<div class="gv-tile">` survives the change
 * and keeps its DOM node — which is what lets the picture that is leaving be held
 * over the picture that has arrived, in the same box.
 *
 * ── WHY CSS TRANSITIONS AND NOT A HAND-WRITTEN FLIP ──────────────────────────
 * Everything animated is a property the browser already knows the start value of,
 * so there is no window between "new layout" and "start animating". A WAAPI FLIP
 * would have to read rects, apply the layout and invert, and any frame painted in
 * between shows the new pack at rest.
 *
 * THE PACK IS NOT INTERPOLATED. It is replaced in one frame inside `morph`: a box
 * travel was tried and is arithmetically sound under one shared `t` (the config
 * header keeps the proof), but it does not hold in a browser — `transform` on the
 * compositor and `height` on the main thread part company under load (measured: 44
 * overlapping frame-samples, worst 102 px). What moves is `.gv-media`, `inset: 0`
 * inside a clipped card, which is not a member of the pack: a slide, a tilt, a
 * flip, a scale, a filter and an opacity that can neither open a gap in the pack nor
 * close one. That is also why a per-tile `step` is legal on the picture and
 * forbidden on the placements.
 *
 * The preconditions the settle rests on, all of them true here:
 *   · both packs come from the SAME caption-height map — the settle measures the
 *     page that just mounted synchronously, so the pack that first paints is the
 *     measured one;
 *   · a `leaving` slot keeps its old box and only fades — `syncPlacements` skips it;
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
    slots.value = fromSlots.map((slot) => ({ ...slot, ghostSrc: previewUrl(slot.item) }))
    phase.value = 'leave'
    await nextTick()
    await wait(config.durations.leave + FRAME_MS + leaveWave)

    // 1b · The decode has had the whole of `leave` as runway; take the rest of its
    //      budget here. Still before the swap frame, so a cold disk can only delay the
    //      swap — it can never let it paint undecoded pictures.
    await Promise.race([ready, wait(Math.max(0, config.preloadTimeout - config.durations.leave))])

    // 2 · MORPH — ONE frame: the swap. New rows arrive with the NEW placements and
    //     every slot's ghost is re-stamped to the photograph it was showing a frame
    //     ago, so the page changes underneath a still-opaque blurred copy of the
    //     outgoing picture. The PACK IS NOT INTERPOLATED: it is written and painted
    //     as one new set of boxes (see the config header for the browser measurement
    //     that ended the travel). The wall's own height rides `--gv-morph`, so the
    //     pager below does not jump.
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
    //      recomputed, and these two patches are still in the swap frame, so the
    //      boxes that first paint are the measured ones — no second repack after
    //      `land()`.
    nextSlots = syncPlacements(nextSlots, options.placements.value)
    slots.value = syncPlacements(slots.value, options.placements.value)
    wallHeight.value = options.height.value
    await nextTick()

    // 2c · Hold the phase for the ghost's dissolve plus the visible wave's tail. The
    //      last visible tile starts its dissolve `wave` late, so the phase is that
    //      much longer or it would flip to `reveal` — and then to `idle` — while the
    //      last tiles are still dissolving. `wave` was read once, above, from the
    //      snapshot the wall took when it saw `busy`, and is reused for the reveal
    //      wait below.
    await wait(config.durations.morph + FRAME_MS + wave)

    // 3 · REVEAL — the picture slides home (deform) or expands (veil), sharpens to
    //     `--gv-reveal-blur` and brightens while the ghost has already dissolved. The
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
    motion: config.motion,
    delayFor,
    vars,
    transitionTo,
    config,
  }
}
