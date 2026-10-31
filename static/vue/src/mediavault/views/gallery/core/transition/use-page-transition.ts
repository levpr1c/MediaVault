/**
 * Page-change flight for the gallery wall.
 *
 * ── WHY SLOTS ──
 * A card's identity across a page change is its SLOT (index in the page), not
 * the file path. Keyed by slot, the same `<button class="gv-tile">` survives the
 * change; only its `item` and `placement` props move. The wall therefore renders
 * `slots`, NOT `store.paged` — which is what makes it structurally impossible for
 * the photographs to change before the out-phase has played: the new page only
 * reaches the DOM when `slots` is assigned, and that assignment happens after the
 * shrink + blur wave has finished.
 *
 * ── WHY CSS TRANSITIONS, NOT A HAND-WRITTEN FLIP ──
 * The morph animates the tile's own `width` / `height` / `transform`, and the
 * photo animates `transform` / `filter` / `opacity` on `.gv-media`. Driving those
 * from WAAPI means reading rects, applying a layout and then inverting — and if
 * the browser paints between the swap and the animation being created, the cards
 * jump first and animate second. That is precisely the "фотки меняются сразу, а
 * потом анимация" defect this file has already been rewritten twice for. A CSS
 * transition has no such window: the browser interpolates from whatever the
 * tile's CURRENT computed box was to the new one, whenever the patch lands.
 * `object-fit: cover` keeps the photo undistorted and the radius never scales.
 *
 * ── PHASES (see `page-transition-config.ts` for the numbers) ──
 *  out     — the photo shrinks, THEN dims and blurs. The card stays put.
 *  reshape — at peak blur: src swaps AND the box morphs to its new placement.
 *  in      — the photo grows back, unblurs, brightens.
 */

import { computed, nextTick, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'

import { previewUrl } from '../data/media'
import type { Placement } from '../layout/masonry'
import type { GalleryFile } from '../types'
import {
  pageTransitionVars,
  resolvePageTransition,
  type PageTransitionConfig,
} from './page-transition-config'

export type TransitionPhase = 'idle' | 'out' | 'reshape' | 'in'

export interface TransitionSlot {
  readonly key: number
  readonly item: GalleryFile
  readonly placement: Placement
  /**
   * The page got SHORTER and this slot has no replacement. The node stays
   * mounted — same key, same box — so it can fade out, and is dropped when the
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

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
}

export interface PageTransitionOptions {
  readonly containerRef: Ref<HTMLElement | null>
  readonly items: Ref<readonly GalleryFile[]>
  readonly placements: Ref<readonly Placement[]>
  readonly height: Ref<number>
  readonly page: Ref<number>
  readonly config?: Partial<PageTransitionConfig>
}

export interface PageTransition {
  readonly slots: Ref<readonly TransitionSlot[]>
  readonly wallHeight: Ref<number>
  readonly busy: Ref<boolean>
  readonly phase: Ref<TransitionPhase>
  /** Stagger order for a slot: forward on next, reversed on prev. */
  readonly delayFor: (index: number) => number
  /**
   * The config projected to CSS custom properties, for the wall's inline style.
   *
   * COMPUTED, not frozen: the per-tile stagger has to be the CLAMPED one, and the
   * clamp depends on how many cards are in the wave. Publishing `config.stagger`
   * (the ceiling) while the JS waited on the clamped value is exactly how the
   * `prev` flight broke its own order — 29 slots at 24ms is a 696ms delay on tile
   * 0, but the wall only waited 500ms before swapping, so the photograph changed
   * before that card had begun to shrink. One number, published once, read by both
   * sides.
   */
  readonly vars: ComputedRef<Readonly<Record<string, string>>>
  readonly config: PageTransitionConfig
}

function buildSlots(
  items: readonly GalleryFile[],
  placements: readonly Placement[],
): TransitionSlot[] {
  const out: TransitionSlot[] = []
  for (const placement of placements) {
    const item = items[placement.index]
    if (item !== undefined) out.push({ key: placement.index, item, placement, leaving: false })
  }
  return out
}

export function usePageTransition(options: PageTransitionOptions): PageTransition {
  const config = resolvePageTransition(options.config)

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

  function stepFor(count: number): number {
    if (count < 2) return 0
    return Math.min(config.stagger, config.staggerMax / (count - 1))
  }

  /**
   * THE stagger of the current wave — one number, frozen for the whole flight and
   * handed to CSS. `orderCount` is set once, BEFORE the `out` phase renders, to
   * the larger of the two card counts, and is not touched again until the next
   * flight: changing it mid-flight would rewrite `--gv-step` under a transition
   * that is already running.
   */
  const stepMs = computed(() => stepFor(orderCount.value))

  const vars = computed<Readonly<Record<string, string>>>(() => ({
    ...pageTransitionVars(config),
    '--gv-step': `${stepMs.value}ms`,
    '--gv-step-morph': `${stepMs.value * config.morphStagger}ms`,
  }))

  /**
   * Fire-and-forget. Awaiting `decode()` here used to hold the wall shrunk and
   * blurred for up to `preloadTimeout` while a dozen decodes hit the main thread;
   * the browser keeps the previous frame on screen until the new bitmap is ready,
   * and the swap happens at peak blur, so nothing blank is ever shown.
   */
  function preload(items: readonly GalleryFile[]): void {
    const urls = items.slice(0, 12).map((item) => previewUrl(item))
    for (const url of urls) {
      if (typeof Image === 'undefined') return
      const image = new Image()
      image.decoding = 'async'
      image.src = url
    }
  }

  function snap(): void {
    slots.value = buildSlots(options.items.value, options.placements.value)
    wallHeight.value = options.height.value
  }

  function focusFirst(wall: HTMLElement): void {
    if (!config.focus) return
    wall.querySelector<HTMLElement>('.gv-tile')?.focus({ preventScroll: true })
  }

  /**
   * Splice the new page into the existing slot array. Slots the new page still
   * has are REPLACED IN PLACE (same key → same DOM node → the CSS transition has
   * a previous box to interpolate from); slots it no longer has keep their old
   * item and placement and are flagged `leaving`.
   */
  function mergeSlots(
    from: readonly TransitionSlot[],
    next: readonly TransitionSlot[],
  ): TransitionSlot[] {
    const length = Math.max(from.length, next.length)
    const merged: TransitionSlot[] = []
    for (let i = 0; i < length; i++) {
      const incoming = next[i]
      if (incoming !== undefined) {
        merged.push(incoming)
        continue
      }
      const outgoing = from[i]
      if (outgoing !== undefined) merged.push({ ...outgoing, leaving: true })
    }
    return merged
  }

  async function fly(nextPage: number): Promise<void> {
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
    // the `out` render, and the wave has to be sized for the longer of the two
    // pages or the incoming extra cards would queue past the end of the phase.
    orderCount.value = Math.max(fromSlots.length, options.items.value.length)

    const reduced = prefersReducedMotion()
    preload(options.items.value)

    // Phase 1 — the photo shrinks, then dims and blurs. No photo is touched here.
    phase.value = 'out'
    await nextTick()
    await wait(reduced ? 120 : config.durations.out + stepMs.value * Math.max(0, fromSlots.length - 1))

    // Peak blur → the src swap and the card morph land in the SAME patch.
    const nextSlots = buildSlots(options.items.value, options.placements.value)
    const merged = mergeSlots(fromSlots, nextSlots)
    slots.value = merged
    wallHeight.value = options.height.value
    phase.value = 'reshape'
    await nextTick()

    if (!reduced) {
      await wait(
        config.durations.reshape +
          stepMs.value * config.morphStagger * Math.max(0, merged.length - 1),
      )
    }

    // Phase 3 — grow, unblur, brighten.
    phase.value = 'in'
    await nextTick()
    await wait(
      reduced ? 120 : config.durations.in + stepMs.value * Math.max(0, nextSlots.length - 1),
    )

    phase.value = 'idle'
    // Drop the leaving slots only after they are invisible.
    slots.value = nextSlots
    wallHeight.value = options.height.value
    busy.value = false
    galleryTransitionBusy.value = false
    shownPage = nextPage
    await nextTick()
    focusFirst(wall)

    if (pendingPage !== null) {
      const queued = pendingPage
      pendingPage = null
      void fly(queued)
    }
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
      void fly(next)
    },
    { flush: 'pre' },
  )

  // A filter / density / resize change is NOT a page change: it has no flight,
  // it re-lays the wall in place.
  //
  // ── WHY THIS GUARD IS DERIVED FROM STATE AND NOT FROM WATCHER ORDER ─────────
  // It used to read `if (busy.value) return`, on the theory that the page watcher
  // above runs first (both are `flush: 'pre'`) and has already set `busy`. That is
  // FALSE, and it was measured in the live app rather than reasoned about: Vue
  // sorts pre-flush jobs by `instance.uid`, so every watcher in this component
  // shares ONE id and the tie breaks on ENQUEUE order — which depends on which
  // computed notified first, not on which `watch()` call is earlier in the file.
  // On a page change this watcher therefore ran BEFORE the page watcher, saw
  // `busy === false` and snapped the new page into `slots`: the photographs
  // changed on the very first frame of `out`, then shrank, blurred and morph. That
  // is the reported «фото меняется раньше, чем проходит анимация», and it hit both
  // directions.
  //
  // The guard below cannot lose that race, because it names the thing that is true
  // for the whole flight: `store.page` and `shownPage` disagree from the moment
  // the pager is pressed until the flight has landed. A page change owns its own
  // update; only a change that arrives while the wall is showing the page it asked
  // for is a relayout.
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
    phase,
    delayFor,
    vars,
    config,
  }
}
