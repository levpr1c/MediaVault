/**
 * Page-change flight for the gallery wall — the blur-through variant.
 *
 * ── WHAT HAPPENS ─────────────────────────────────────────────────────────────
 * The whole card melts into its own blur; the page is swapped while it is
 * molten; the blur resolves into the next photographs.
 *
 *   leave  — a full-strength blurred copy of the photograph the card is LEAVING
 *            rises over the card (the veil), and the photograph itself recedes
 *            and softens underneath it. The veil is a layer above the WHOLE card,
 *            so it absorbs the caption strip and the format badge too — that is
 *            why it is a copy of the photograph rather than a `filter` on the
 *            picture, which would leave the card's plate showing as a ring.
 *   peak   — the hold. Every card is opaque behind its own blur and every
 *            transition is `none`, and on ONE frame of this phase the page
 *            (photographs AND pack) is replaced. That patch is the only
 *            discontinuous event in the flight.
 *   arrive — the veil fades and the next photograph sharpens from the same blur
 *            on the same curve, staggered in DOM order.
 *
 * There is no accent colour, no palette extraction and no oklch morph: one
 * photograph melts into a blur of itself and that blur resolves into the next
 * photograph.
 *
 * ── WHY SLOTS ────────────────────────────────────────────────────────────────
 * A card's identity across a page change is its SLOT (index in the page), not
 * the file path. Keyed by slot, the same `<button class="gv-tile">` survives the
 * change and keeps its DOM node — which is what lets a card that is leaving be
 * covered by a copy of its own photograph while the arriving one is patched
 * underneath that copy.
 *
 * ── WHY CSS TRANSITIONS AND NOT A HAND-WRITTEN FLIP ──────────────────────────
 * Everything animated is a PAINT property of one card — the veil's `opacity`,
 * the photograph's `transform` and `filter` — plus the wall's own `height`. All
 * of it is a transition on properties the browser already knows the start value
 * of, so there is no window between "new layout" and "start animating". A WAAPI
 * FLIP would have to read rects, apply the layout and invert, and any frame
 * painted in between shows the new page at rest. And this flight animates NO
 * GEOMETRY AT ALL: no tile's `width`, `height`, `--gv-x` or `--gv-y` is ever
 * interpolated, so the argument against a hand-written FLIP is now stronger, not
 * weaker — there is no box to invert, and the one instant the pack changes is a
 * patch taken while every card is covered.
 */

import { computed, nextTick, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'

import { previewUrl } from '../data/media'
import type { Placement } from '../layout/masonry'
import type { GalleryFile } from '../types'
import {
  gridTransitionVars,
  resolveGridTransition,
  transitionStep,
  type Direction,
  type TransitionConfig,
} from './grid-transition-config'
import { warmMedia } from './preload-media'

/** The wall's three flight phases plus rest. Mirrors `data-phase` in the CSS. */
export type TransitionPhase = 'idle' | 'leave' | 'peak' | 'arrive'

export interface TransitionSlot {
  readonly key: number
  readonly item: GalleryFile
  readonly placement: Placement
  /**
   * The thumbnail the card is LEAVING — its own picture on the tick the flight
   * started, or the outgoing row's when this slot already holds the new one.
   *
   * It is what the veil renders (`--gv-veil-image` on `.gv-tile::after`): an
   * opaque blurred copy of the photograph the incoming `src` cannot disturb, so
   * the flight dissolves from one picture to the next instead of cutting between
   * them. `null` at rest, when there is no flight and nothing to keep — and on a
   * slot the page has GROWN into, whose veil then falls back to its own preview.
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
 * One frame of slack per phase boundary. A phase's last tile finishes its
 * transition on the exact millisecond the composable stops waiting, and stopping
 * on the boundary frame can cut that transition's final frame — which the reader
 * sees as a 1px snap on the last card of the wave.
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
}

export interface GridTransition {
  readonly slots: Ref<readonly TransitionSlot[]>
  readonly wallHeight: Ref<number>
  readonly busy: Ref<boolean>
  /** The same fact under the name the brief uses. */
  readonly isAnimating: Ref<boolean>
  readonly phase: Ref<TransitionPhase>
  /** Stagger order for a slot: forward on next, reversed on prev. */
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

  /** 0 for the first card, `count - 1` for the last — reversed on `prev`. */
  function delayFor(index: number): number {
    const count = orderCount.value
    if (count < 2) return 0
    const order = direction.value >= 0 ? index : count - 1 - index
    return Math.max(0, order)
  }

  /**
   * THE stagger of the current wave — one number, frozen for the whole flight and
   * handed to CSS. `orderCount` is set once, BEFORE the first phase renders, to
   * the larger of the two card counts: changing it mid-flight would rewrite
   * `--gv-step` under a transition that is already running.
   */
  const stepMs = computed(() => transitionStep(config, orderCount.value))

  const vars = computed<Readonly<Record<string, string>>>(() =>
    gridTransitionVars(config, stepMs.value),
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
   * Splice the new page into the existing slot array. Slots the new page still
   * has are REPLACED IN PLACE (same key → same DOM node → the arriving photograph
   * has a card already in the pack to appear inside); slots it no longer has keep
   * their old item and placement and are flagged `leaving`.
   *
   * `ghostSrc` is read off the OUTGOING slot's own row, here, at merge time,
   * because this is the last moment at which that row still exists: the incoming
   * row becomes the live photograph under the veil, while the outgoing row's
   * preview becomes the blurred copy the veil fades out.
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
        merged.push({
          ...incoming,
          ghostSrc: outgoing === undefined ? null : previewUrl(outgoing.item),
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
    // BOTH counts, before anything renders: `delayFor` is read by every tile in
    // the first phase render, and the wave has to be sized for the longer of the
    // two pages or the incoming extra cards would queue past the end of a phase.
    orderCount.value = Math.max(fromSlots.length, nextItems.length)

    // Started here, awaited only at the peak — the cards melt whether or not the
    // next page has finished decoding, and by the time the hold asks, the decode
    // has had `leave + wave` of runway.
    const ready = warmMedia(nextItems.map((item) => previewUrl(item)))

    const reduced = prefersReducedMotion()
    /** The last card's own delay, capped by `maxStagger`. One number, every phase. */
    const wave = stepMs.value * Math.max(0, orderCount.value - 1)

    if (reduced) {
      // Two crossfade legs and one swap: the photograph fades out, the page
      // changes at zero, the next photograph fades in. Nothing here enters
      // `peak`, because `peak` is the blur hold and this reader gets no blur —
      // the gate in `GalleryGrid.vue` collapses the veil and every transform to
      // `none`, so what is left is the ORDER of the page change.
      slots.value = fromSlots.map((slot) => ({ ...slot, ghostSrc: previewUrl(slot.item) }))
      phase.value = 'leave'
      await nextTick()
      await wait(config.reducedMs / 2)

      const nextSlots = buildSlots(nextItems, options.placements.value, false)
      slots.value = nextSlots
      wallHeight.value = options.height.value
      phase.value = 'arrive'
      await nextTick()
      await wait(config.reducedMs / 2)

      land(nextSlots, nextPage, wall)
      return
    }

    // 1 · LEAVE — every card melts into its own blur, staggered in DOM order. No
    //     box and no `src` changes here: the wall is still page N−1, at rest,
    //     under a rising veil. Each slot gets the veil of ITSELF, stamped before
    //     the phase renders, so the copy has an image on the very first frame it
    //     is visible; a veil created at the swap would have nothing to fade from.
    slots.value = fromSlots.map((slot) => ({ ...slot, ghostSrc: previewUrl(slot.item) }))
    phase.value = 'leave'
    await nextTick()
    await wait(config.durations.leave + wave + FRAME_MS)

    // 2 · PEAK — hold at full veil, wait (briefly) for the next page to decode,
    //     then swap the page in ONE patch. This is the ONLY geometry change in
    //     the whole flight: `slots` carries the new placements, `wallHeight` the
    //     new bottom edge. Every tile is opaque behind its veil and has
    //     `transition: none` on every property, so the patch cannot be seen as a
    //     shape, an edge or a half-swapped photograph. The wait is bounded by
    //     `preloadTimeout` MINUS the hold already spent, so a cold disk can only
    //     extend the hold to its cap, never to `preloadTimeout` on top of it.
    phase.value = 'peak'
    await nextTick()
    await wait(config.durations.peak)
    await Promise.race([ready, wait(Math.max(0, config.preloadTimeout - config.durations.peak))])

    const nextSlots = buildSlots(nextItems, options.placements.value, false)
    const merged = mergeSlots(fromSlots, nextSlots)
    slots.value = merged
    wallHeight.value = options.height.value
    await nextTick()

    // 3 · ARRIVE — the veil resolves and the next photographs sharpen in DOM
    //     order (reversed on `prev`). The wave is `orderCount`-sized rather than
    //     `nextSlots`-sized: the cards a shorter page is dropping are still
    //     mounted and still staggering, so the last of them has to finish inside
    //     this phase too — and `orderCount` is already the longer of the two
    //     counts, which is why `merged` needs no wave of its own.
    phase.value = 'arrive'
    await nextTick()
    await wait(config.durations.arrive + wave + FRAME_MS)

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
