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

import { nextTick, ref, shallowRef, watch, type Ref } from 'vue'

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
  /** The config projected to CSS custom properties, for the wall's inline style. */
  readonly vars: Readonly<Record<string, string>>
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
    orderCount.value = fromSlots.length

    const reduced = prefersReducedMotion()
    const step = stepFor(fromSlots.length)
    preload(options.items.value)

    // Phase 1 — the photo shrinks, then dims and blurs. No photo is touched here.
    phase.value = 'out'
    await nextTick()
    await wait(reduced ? 120 : config.durations.out + step * Math.max(0, fromSlots.length - 1))

    // Peak blur → the src swap and the card morph land in the SAME patch.
    const nextSlots = buildSlots(options.items.value, options.placements.value)
    const merged = mergeSlots(fromSlots, nextSlots)
    orderCount.value = Math.max(fromSlots.length, nextSlots.length)
    slots.value = merged
    wallHeight.value = options.height.value
    phase.value = 'reshape'
    await nextTick()

    const morphStep = step * config.morphStagger
    if (!reduced) {
      await wait(
        config.durations.reshape + morphStep * Math.max(0, merged.length - 1),
      )
    }

    // Phase 3 — grow, unblur, brighten.
    phase.value = 'in'
    const inStep = stepFor(nextSlots.length)
    await nextTick()
    await wait(reduced ? 120 : config.durations.in + inStep * Math.max(0, nextSlots.length - 1))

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
  // it re-lays the wall in place. Guarded by `busy` so the packer's own update
  // during a flight can never snap the photos ahead of the animation.
  // `flush: 'pre'` and registration ORDER matter: this watcher is created AFTER
  // the page watcher above, and Vue runs `pre` watchers in creation order, so on
  // a page change the page watcher has already set `busy` by the time this one
  // sees the new placements.
  watch(
    [options.placements, options.items],
    () => {
      if (busy.value) return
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
    vars: pageTransitionVars(config),
    config,
  }
}
