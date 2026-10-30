/**
 * The page-change flight for the gallery wall.
 *
 * ── WHY SLOTS, NOT CONTENT KEYS ───────────────────────────────────────────────
 * A card's identity across a page change is its SLOT (its index in the page),
 * not the file's path. Keyed by path, Vue tears the whole wall down and builds a
 * new one, and there is nothing left to animate from: every node is new. Keyed by
 * slot, the same `<button class="gv-tile">` survives the page change, and its
 * `item` prop is what moves — which is exactly what a morph needs.
 *
 * ── THREE PHASES, ONE GESTURE ─────────────────────────────────────────────────
 *  1. OUT     — `.gv-media` shrinks to `scaleMin`, blurs to `blurMax`, dims. The
 *               CARD (border, plate, radius) does not move, so the shape has a
 *               stable thing to morph from.
 *  2. RESHAPE — the card's width/height/transform animate from the measured old
 *               box to the measured new box. `src` swaps here, while the media is
 *               at its most blurred. Cards that leave fade/scale out; cards that
 *               arrive fade/scale in.
 *  3. IN      — the new media grows, unblurs and brightens back to rest.
 *
 * ── WHY WIDTH/HEIGHT AND NOT A PARENT SCALE ───────────────────────────────────
 * A FLIP that scales the card would scale its child image too, distorting a 3:4
 * photo into a 16:9 one for the length of the flight. Animating the box's own
 * `width`/`height`/`transform` instead makes `object-fit: cover` re-crop on every
 * frame — the image stays undistorted and the radius stays exactly `8px`, because
 * it is never scaled. The Web Animations API drives those properties directly,
 * so no layout is read or written from JavaScript per frame.
 *
 * ── INTERRUPTION ──────────────────────────────────────────────────────────────
 * A second page request during a flight does not reverse or redirect. The current
 * flight finishes and the LAST request is queued for one more flight afterwards —
 * the simpler of the two strategies the brief allows, and the one that cannot
 * leave a half-morphed card behind.
 */

import { nextTick, ref, shallowRef, watch, type Ref } from 'vue'

import { previewUrl } from '../data/media'
import type { Placement } from '../layout/masonry'
import type { GalleryFile } from '../types'
import {
  PAGE_TRANSITION,
  resolvePageTransition,
  type PageTransitionConfig,
} from './page-transition-config'

/** One rendered card: its slot identity, the file it shows, and its box. */
export interface TransitionSlot {
  /** Stable slot identity — the index in the page, NOT the file path. */
  readonly key: number
  readonly item: GalleryFile
  readonly placement: Placement
}

/**
 * Shared with the pager. The grid owns the flight; the pager reads this to disable
 * its controls and publish `aria-busy`. Module-scoped because the gallery mounts
 * exactly one wall at a time, and threading a store field through would make the
 * store own an animation detail it has no other reason to know.
 */
export const galleryTransitionBusy = ref(false)

/** `prefers-reduced-motion` is read FRESH per flight, never cached. */
function prefersReducedMotion(): boolean {
  return (
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
}

interface MeasuredBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PageTransitionOptions {
  readonly containerRef: Ref<HTMLElement | null>
  /** The page's items — `store.paged`. */
  readonly items: Ref<readonly GalleryFile[]>
  /** The packer's output for those items — `useGridLayout().placements`. */
  readonly placements: Ref<readonly Placement[]>
  /** The packer's wall height for those placements. */
  readonly height: Ref<number>
  /** `store.page`, watched to start a flight. */
  readonly page: Ref<number>
  readonly config?: Partial<PageTransitionConfig>
}

export interface PageTransition {
  /** The cards to render, in slot order. */
  readonly slots: Ref<readonly TransitionSlot[]>
  /** Cards from the previous page that have no successor slot; leaving. */
  readonly ghosts: Ref<readonly TransitionSlot[]>
  /** The wall height to render — held at the OLD value through phase 1. */
  readonly wallHeight: Ref<number>
  readonly busy: Ref<boolean>
  readonly phase: Ref<'idle' | 'out' | 'reshape' | 'in'>
  /**
   * The reshape duration in ms, so the wall's height transition can be declared in
   * CSS without a second copy of the number. Tune `durations.reshape` in
   * `page-transition-config.ts` and the chrome's slide follows.
   */
  readonly reshapeMs: number
}

/** Build slots from a page's items and the packer's placements. */
function buildSlots(
  items: readonly GalleryFile[],
  placements: readonly Placement[],
): TransitionSlot[] {
  const out: TransitionSlot[] = []
  for (const placement of placements) {
    const item = items[placement.index]
    if (item !== undefined) out.push({ key: placement.index, item, placement })
  }
  return out
}

/** Wall-local boxes for the first `count` tiles, in DOM order. */
function measureTiles(wall: HTMLElement, count: number): MeasuredBox[] {
  const wallRect = wall.getBoundingClientRect()
  const tiles = wall.querySelectorAll<HTMLElement>('.gv-tile')
  const boxes: MeasuredBox[] = []
  for (let i = 0; i < count && i < tiles.length; i++) {
    const rect = tiles[i]!.getBoundingClientRect()
    boxes.push({
      x: rect.left - wallRect.left,
      y: rect.top - wallRect.top,
      width: rect.width,
      height: rect.height,
    })
  }
  return boxes
}

export function usePageTransition(options: PageTransitionOptions): PageTransition {
  const config = resolvePageTransition(options.config)

  const slots = shallowRef<readonly TransitionSlot[]>([])
  const ghosts = shallowRef<readonly TransitionSlot[]>([])
  const wallHeight = ref(0)
  const busy = ref(false)
  const phase = ref<'idle' | 'out' | 'reshape' | 'in'>('idle')

  let shownPage = options.page.value
  let pendingPage: number | null = null
  let flightAnimations: Animation[] = []

  /** Stagger step for a wave over `count` cards, capped by `staggerMax`. */
  function staggerStep(count: number): number {
    if (count < 2) return 0
    return Math.min(config.stagger, config.staggerMax / (count - 1))
  }

  /** Stagger order: left→right/top→bottom on next, reversed on prev. */
  function delayFor(index: number, count: number, direction: number, step: number): number {
    const order = direction >= 0 ? index : count - 1 - index
    return Math.max(0, order) * step
  }

  function clearAnimations(): void {
    for (const animation of flightAnimations) {
      try {
        animation.cancel()
      } catch {
        /* an animation cancelled by teardown is not an error */
      }
    }
    flightAnimations = []
  }

  function animateMediaOut(
    wall: HTMLElement,
    count: number,
    direction: number,
    step: number,
  ): void {
    // Phase 1 — SHRINK only. Blur is deliberately NOT applied here: the user
    // wants the photo to shrink first and only blur AT the moment the card
    // transforms and the image swaps. Applying blur here made the swap happen
    // mid-blur for late-stagger cards and read as "photos changed too early".
    const media = wall.querySelectorAll<HTMLElement>('.gv-media')
    for (let i = 0; i < count && i < media.length; i++) {
      const element = media[i]!
      const animation = element.animate(
        [
          { transform: 'scale(1)', opacity: 1 },
          { transform: `scale(${config.scaleMin})`, opacity: 0.6 },
        ],
        {
          duration: config.durations.out,
          delay: delayFor(i, count, direction, step),
          easing: config.easing.enter,
          fill: 'forwards',
        },
      )
      flightAnimations.push(animation)
    }
  }

  /** Phase 1b — blur ramps to `blurMax` for EVERY card in one common wave, so
   *  the swap happens at peak blur regardless of the per-card morph stagger. */
  function animateBlurUp(wall: HTMLElement): void {
    const media = wall.querySelectorAll<HTMLElement>('.gv-media')
    for (let i = 0; i < media.length; i++) {
      const element = media[i]!
      const animation = element.animate(
        [{ filter: 'blur(0px)' }, { filter: `blur(${config.blurMax}px)` }],
        {
          duration: config.durations.blur,
          easing: config.easing.enter,
          fill: 'both',
        },
      )
      flightAnimations.push(animation)
    }
  }

  function animateMorph(
    wall: HTMLElement,
    from: readonly MeasuredBox[],
    count: number,
    direction: number,
    step: number,
  ): void {
    const tiles = wall.querySelectorAll<HTMLElement>('.gv-tile')
    const to = measureTiles(wall, count)
    const shared = Math.min(from.length, to.length)
    for (let i = 0; i < shared; i++) {
      const element = tiles[i]
      const start = from[i]
      const end = to[i]
      if (element === undefined || start === undefined || end === undefined) continue
      const animation = element.animate(
        [
          {
            width: `${start.width}px`,
            height: `${start.height}px`,
            transform: `translate3d(${start.x}px, ${start.y}px, 0)`,
          },
          {
            width: `${end.width}px`,
            height: `${end.height}px`,
            transform: `translate3d(${end.x}px, ${end.y}px, 0)`,
          },
        ],
        {
          duration: config.durations.reshape,
          delay: delayFor(i, count, direction, step),
          easing: config.easing.morph,
          // BACKWARDS matters here: without it the card would sit at its NEW
          // box for the length of its own stagger delay and then jump back to
          // the OLD one when the animation starts.
          fill: 'both',
        },
      )
      flightAnimations.push(animation)
    }
  }

  /** Cards that have no successor slot: they scale down and fade out. */
  function animateGhosts(
    wall: HTMLElement,
    offset: number,
    count: number,
    direction: number,
    step: number,
  ): void {
    const tiles = wall.querySelectorAll<HTMLElement>('.gv-tile')
    for (let i = 0; i < count; i++) {
      const element = tiles[offset + i]
      if (element === undefined) continue
      const animation = element.animate(
        [
          { opacity: 1, transform: 'scale(1)' },
          { opacity: 0, transform: `scale(${config.cardEnterScale})` },
        ],
        {
          duration: config.durations.reshape,
          delay: delayFor(i, count, direction, step),
          easing: config.easing.morph,
          fill: 'both',
        },
      )
      flightAnimations.push(animation)
    }
  }

  /** New slots when the page grew: they scale up and fade in. */
  function animateEntering(
    wall: HTMLElement,
    offset: number,
    count: number,
    direction: number,
    step: number,
  ): void {
    const tiles = wall.querySelectorAll<HTMLElement>('.gv-tile')
    for (let i = 0; i < count; i++) {
      const element = tiles[offset + i]
      if (element === undefined) continue
      const animation = element.animate(
        [
          { opacity: 0, transform: `scale(${config.cardEnterScale})` },
          { opacity: 1, transform: 'scale(1)' },
        ],
        {
          duration: config.durations.reshape,
          delay: delayFor(i, count, direction, step),
          easing: config.easing.morph,
          // BACKWARDS holds opacity 0 through the stagger delay, so a new card
          // cannot flash at full opacity before its turn arrives.
          fill: 'both',
        },
      )
      flightAnimations.push(animation)
    }
  }

  function animateMediaIn(
    wall: HTMLElement,
    count: number,
    direction: number,
    step: number,
  ): void {
    const media = wall.querySelectorAll<HTMLElement>('.gv-media')
    for (let i = 0; i < count && i < media.length; i++) {
      const element = media[i]!
      const animation = element.animate(
        [
          {
            transform: `scale(${config.scaleMin})`,
            filter: `blur(${config.blurMax}px)`,
            opacity: 0.6,
          },
          { transform: 'scale(1)', filter: 'blur(0px)', opacity: 1 },
        ],
        {
          duration: config.durations.in,
          delay: delayFor(i, count, direction, step),
          easing: config.easing.enter,
          fill: 'forwards',
        },
      )
      flightAnimations.push(animation)
    }
  }

  /** A cheap fallback for reduced motion: one wall crossfade, no morph or blur. */
  function fadeWall(wall: HTMLElement): void {
    flightAnimations.push(
      wall.animate([{ opacity: 0.55 }, { opacity: 1 }], {
        duration: 200,
        easing: 'ease-out',
      }),
    )
  }

  /** Decode the next page's thumbnails, but never block the flight for long. */
  async function preload(items: readonly GalleryFile[]): Promise<void> {
    const urls = items.slice(0, 24).map((item) => previewUrl(item))
    const loads = urls.map(
      (url) =>
        new Promise<void>((resolve) => {
          if (typeof Image === 'undefined') {
            resolve()
            return
          }
          const image = new Image()
          const done = (): void => resolve()
          image.onload = () => {
            if (typeof image.decode === 'function') {
              image.decode().then(done, done)
            } else {
              done()
            }
          }
          image.onerror = done
          image.src = url
        }),
    )
    await Promise.race([Promise.all(loads), wait(config.preloadTimeout)])
  }

  /** Keep focus in the wall after a flight, without yanking the scroll position. */
  function focusFirst(wall: HTMLElement): void {
    if (!config.focus) return
    const first = wall.querySelector<HTMLElement>('.gv-tile')
    first?.focus({ preventScroll: true })
  }

  function snap(): void {
    clearAnimations()
    slots.value = buildSlots(options.items.value, options.placements.value)
    ghosts.value = []
    wallHeight.value = options.height.value
  }

  /**
   * Does what is on the wall still describe `options.items`?
   *
   * The page watcher owns the flight and the placements watcher deliberately
   * stands down while one is running, so a change that lands MID-flight — a
   * sidebar filter, a density switch — is not repainted by anyone once the
   * flight ends. This check catches that: if it diverged, the wall snaps to the
   * truth instead of keeping a page the store no longer holds.
   */
  function matchesOptions(): boolean {
    const items = options.items.value
    const current = slots.value
    if (items.length !== current.length) return false
    for (let i = 0; i < items.length; i++) {
      if (items[i]?.path !== current[i]?.item.path) return false
    }
    return true
  }

  async function fly(nextPage: number): Promise<void> {
    const wall = options.containerRef.value
    const fromSlots = slots.value

    if (wall === null) {
      snap()
      shownPage = nextPage
      return
    }

    if (fromSlots.length === 0 || prefersReducedMotion()) {
      busy.value = true
      galleryTransitionBusy.value = true
      await nextTick()
      snap()
      if (fromSlots.length > 0) fadeWall(wall)
      await wait(200)
      busy.value = false
      galleryTransitionBusy.value = false
      phase.value = 'idle'
      shownPage = nextPage
      if (pendingPage !== null) {
        const queued = pendingPage
        pendingPage = null
        void fly(queued)
      }
      return
    }

    busy.value = true
    galleryTransitionBusy.value = true
    phase.value = 'out'

    const direction = nextPage >= shownPage ? 1 : -1
    const fromCount = fromSlots.length
    const fromBoxes = measureTiles(wall, fromCount)
    const oldStep = staggerStep(fromCount)
    const outTotal = config.durations.out + oldStep * Math.max(0, fromCount - 1)

    // Phase 1 — shrink (no blur). Wait the FULL wave, including per-card
    // stagger delays, so no card is still mid-shrink when we swap its photo.
    animateMediaOut(wall, fromCount, direction, oldStep)
    await Promise.all([preload(options.items.value), wait(outTotal)])

    // Phase 1b — blur ramps to peak for ALL cards in one common wave.
    animateBlurUp(wall)
    await wait(config.durations.blur)

    // Phase 2 — swap at peak blur + morph. The media is already shrunk and
    // blurred, so the new src lands invisibly and unblurs only in phase 3.
    await nextTick()
    const nextSlots = buildSlots(options.items.value, options.placements.value)
    const nextCount = nextSlots.length
    const step = staggerStep(Math.max(fromCount, nextCount))

    ghosts.value = fromSlots.slice(nextCount)
    slots.value = nextSlots
    wallHeight.value = options.height.value
    await nextTick()

    phase.value = 'reshape'
    animateMorph(wall, fromBoxes, nextCount, direction, step)
    if (fromCount > nextCount) {
      animateGhosts(wall, nextCount, fromCount - nextCount, direction, step)
    } else if (nextCount > fromCount) {
      animateEntering(wall, fromCount, nextCount - fromCount, direction, step)
    }

    const reshapeTotal = config.durations.reshape + step * Math.max(0, Math.max(fromCount, nextCount) - 1)
    await wait(reshapeTotal)

    // Phase 3 — grow + unblur.
    phase.value = 'in'
    const inTotal = config.durations.in + step * Math.max(0, nextCount - 1)
    animateMediaIn(wall, nextCount + ghosts.value.length, direction, step)
    await wait(inTotal)

    clearAnimations()
    ghosts.value = []
    busy.value = false
    galleryTransitionBusy.value = false
    phase.value = 'idle'
    shownPage = nextPage
    // The wall only loses `inert` on the next patch; focusing a still-inert
    // button is a silent no-op, so focus waits one tick.
    await nextTick()
    focusFirst(wall)

    if (pendingPage !== null) {
      const queued = pendingPage
      pendingPage = null
      void fly(queued)
      return
    }
    // A filter or density change during the flight found the placements watcher
    // standing down; the wall is the last word on what is shown, so it corrects
    // itself here rather than waiting for the next interaction.
    if (!matchesOptions()) snap()
  }

  // The page watcher is registered BEFORE the placements watcher so that on a
  // page change it flips `busy` first and the placement watcher leaves the
  // incoming slots to the flight. `useGridLayout`'s own ratios watcher was
  // registered earlier still, so `placements` is already the NEW page's by the
  // time this runs — but the DOM is not patched yet, which is what lets
  // `measureTiles` read the OLD boxes.
  watch(
    options.page,
    (next, previous) => {
      if (next === previous) return
      if (busy.value) {
        pendingPage = next
        return
      }
      void fly(next)
    },
    { flush: 'pre' },
  )

  watch(
    [options.placements, options.items],
    () => {
      if (busy.value) return
      snap()
    },
    { flush: 'pre' },
  )

  // The very first layout arrives through this watcher; nothing renders until a
  // placement exists, and the wall is empty (height 0) until then.
  return { slots, ghosts, wallHeight, busy, phase, reshapeMs: config.durations.reshape }
}
