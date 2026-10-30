import { nextTick, ref, shallowRef, watch, type Ref } from 'vue'

import { previewUrl } from '../data/media'
import type { Placement } from '../layout/masonry'
import type { GalleryFile } from '../types'
import {
  PAGE_TRANSITION,
  resolvePageTransition,
  type PageTransitionConfig,
} from './page-transition-config'

export interface TransitionSlot {
  readonly key: number
  readonly item: GalleryFile
  readonly placement: Placement
}

export const galleryTransitionBusy = ref(false)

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
  readonly items: Ref<readonly GalleryFile[]>
  readonly placements: Ref<readonly Placement[]>
  readonly height: Ref<number>
  readonly page: Ref<number>
  readonly config?: Partial<PageTransitionConfig>
}

export interface PageTransition {
  readonly slots: Ref<readonly TransitionSlot[]>
  readonly ghosts: Ref<readonly TransitionSlot[]>
  readonly wallHeight: Ref<number>
  readonly busy: Ref<boolean>
  readonly phase: Ref<'idle' | 'out' | 'reshape' | 'in'>
  readonly reshapeMs: number
}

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

  function staggerStep(count: number): number {
    if (count < 2) return 0
    return Math.min(config.stagger, config.staggerMax / (count - 1))
  }

  function delayFor(index: number, count: number, direction: number, step: number): number {
    const order = direction >= 0 ? index : count - 1 - index
    return Math.max(0, order) * step
  }

  function clearAnimations(): void {
    for (const animation of flightAnimations) {
      try { animation.cancel() } catch { /* teardown */ }
    }
    flightAnimations = []
  }

  function animateMediaOut(wall: HTMLElement, count: number, direction: number, step: number): void {
    const media = wall.querySelectorAll<HTMLElement>('.gv-media')
    for (let i = 0; i < count && i < media.length; i++) {
      const element = media[i]!
      const animation = element.animate(
        [
          { transform: 'scale(1)', filter: 'blur(0px)', opacity: 1 },
          {
            transform: `scale(${config.scaleMin})`,
            filter: `blur(${config.blurMax}px)`,
            opacity: 0.6,
          },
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

  function animateMorph(wall: HTMLElement, from: readonly MeasuredBox[], count: number, direction: number, step: number): void {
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
          fill: 'both',
        },
      )
      flightAnimations.push(animation)
    }
  }

  function animateGhosts(wall: HTMLElement, offset: number, count: number, direction: number, step: number): void {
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
          fill: 'forwards',
        },
      )
      flightAnimations.push(animation)
    }
  }

  function animateEntering(wall: HTMLElement, offset: number, count: number, direction: number, step: number): void {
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
          fill: 'both',
        },
      )
      flightAnimations.push(animation)
    }
  }

  function animateMediaIn(wall: HTMLElement, count: number, direction: number, step: number): void {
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
          fill: 'both',
        },
      )
      flightAnimations.push(animation)
    }
  }

  function fadeWall(wall: HTMLElement): void {
    flightAnimations.push(
      wall.animate([{ opacity: 0.55 }, { opacity: 1 }], {
        duration: 200,
        easing: 'ease-out',
      }),
    )
  }

  async function preload(items: readonly GalleryFile[]): Promise<void> {
    const urls = items.slice(0, 12).map((item) => previewUrl(item))
    const loads = urls.map(
      (url) =>
        new Promise<void>((resolve) => {
          if (typeof Image === 'undefined') { resolve(); return }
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

    // Phase 1 — уход контента: shrink + blur + dim, staggered. Wait the FULL
    // wave so no card is still mid-shrink when we swap its photo.
    animateMediaOut(wall, fromCount, direction, oldStep)
    // Preload is FIRE-AND-FORGET. Awaiting `decode()` here was the bug behind
    // the "frozen / janky" flight: `outTotal` is ~650 ms while the preload
    // timeout is 900 ms, so the wall sat shrunk and blurred for an extra 250 ms
    // while 24 images decoded on the main thread. The browser already keeps the
    // old frame on screen until the new one is ready, and the media is at peak
    // blur when the src swaps, so nothing blank is ever shown.
    void preload(options.items.value)
    await wait(outTotal)

    // Phase 2 — смена формы: swap src at peak blur + morph. The media is already
    // at its most blurred, so the new src lands invisibly.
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

    // Phase 3 — приход контента: grow + unblur.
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
    await nextTick()
    focusFirst(wall)

    if (pendingPage !== null) {
      const queued = pendingPage
      pendingPage = null
      void fly(queued)
    }
  }

  watch(options.page, (next, previous) => {
    if (next === previous) return
    if (busy.value) {
      pendingPage = next
      return
    }
    void fly(next)
  }, { flush: 'pre' })

  watch([options.placements, options.items], () => {
    if (busy.value) return
    snap()
  }, { flush: 'pre' })

  return { slots, ghosts, wallHeight, busy, phase, reshapeMs: config.durations.reshape }
}
