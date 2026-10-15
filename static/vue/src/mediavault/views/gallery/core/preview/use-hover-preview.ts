/**
 * Hover preview — dwell, crossfade to the original, muted inline video.
 *
 * ── THE SIX PINNED SEMANTICS (todo 10) ───────────────────────────────────────
 *  1. `pointerenter` starts a {@link HOVER_DWELL_MS} (J7) timer. Nothing visible
 *     changes before it fires — no element is shown, no `src` is bound, no
 *     opacity moves.
 *  2. `pointerleave` BEFORE the timer fires clears it and marks the request
 *     stale.
 *  3. `pointerleave` AFTER loading started also marks it stale, and a completion
 *     that arrives afterwards is DISCARDED. A tile you have already left never
 *     flashes its original underneath the cursor.
 *  4. The original `<img>` is ALWAYS MOUNTED in the tile, `opacity: 0`, sharing
 *     the preview's box. It is not created on demand: an element created at the
 *     moment of the hover has no box yet, so it paints a frame of nothing and
 *     the fade starts from a pop. Only its `src` is withheld, and only until the
 *     decode is authorised.
 *  5. A load error means "keep showing the preview". No error UI, no retry, no
 *     rejected promise escaping the module.
 *  6. Re-entering an item reuses the already-decoded original — the decode
 *     cache is keyed by URL and a failed URL stays cached, which is what makes
 *     "no retry" and "no second decode" the same fact.
 *
 * ── WHY THE STALENESS GUARD IS A MONOTONIC TOKEN, NOT A BOOLEAN ──────────────
 * A boolean `stale` flag cannot tell "the request I am waiting on is the current
 * one" apart from "some newer request exists". Rapid enter → leave → enter
 * (a sweep across the wall does this constantly) leaves the boolean `false`
 * again, so the FIRST load's late completion would sail through and swap an
 * original for a tile whose second load has not finished. A counter that is
 * bumped on EVERY enter and EVERY leave makes the check exact: a completion
 * applies only if the token it captured is still the live one.
 *
 * ── THE CONCURRENCY CAP IS A PAGE-WIDE SINGLETON, NOT PER-TILE ───────────────
 * J9 caps simultaneous original decodes at {@link MAX_INFLIGHT_ORIGINALS}
 * across the whole wall. A per-tile cap of 4 would permit 4 × 30–90 = 120–360
 * concurrent decodes, which is the thing the cap exists to prevent. So the
 * registry is a module singleton and the composable takes it by injection
 * (which is also how the spec drives it deterministically).
 *
 * Queue discipline is FIFO admission with DROP, never defer. A pointer sweep
 * that leaves 20 tiles behind it has abandoned every one of those requests, and
 * a deferred swap is precisely the flicker this feature exists to remove — the
 * original would arrive under a cursor that has long since moved on. A dropped
 * request resolves false, which is the same terminal state as a decode failure
 * (semantic 5), so the tile simply keeps its preview.
 *
 * ── SCOPE OF THE CAP ────────────────────────────────────────────────────────
 * Only decodes routed through {@link OriginalRegistry.decode} are counted. The
 * preview `<img>` is a plain declarative element in the tile template and never
 * touches the registry; video elements likewise. So the cap bounds exactly the
 * work this module creates.
 *
 * ── TOUCH ───────────────────────────────────────────────────────────────────
 * Everything is gated behind {@link HOVER_MEDIA_QUERY}. On a coarse pointer the
 * composable installs NO pointer listeners at all, which is why they are attached
 * imperatively here rather than as `@pointerenter` in the tile template: a
 * template binding attaches unconditionally and would leave a live listener
 * behind on a touch device — an inert listener, but one that contradicts the
 * contract and that a future `touchstart` adapter could accidentally revive.
 * There is deliberately no viewport read anywhere in this file.
 *
 * ── REDUCED MOTION IS CSS, NOT JS ────────────────────────────────────────────
 * `prefers-reduced-motion` is NOT queried here, and the project bans any JS
 * media query other than {@link HOVER_MEDIA_QUERY}. The crossfade duration lives
 * in `GalleryTile.vue` as a transition on the original layer, neutralised by a
 * reduced-motion block beside the tile's other two. Consequently reduced motion
 * changes only the DURATION of the swap: the dwell, the decode, the cap and the
 * staleness guard are all untouched, because suppressing the decode would remove
 * a feature rather than soften an animation. `use-hover-preview.spec.ts` pins
 * this by asserting that no query containing `prefers-reduced-motion` is ever
 * issued.
 *
 * ── WHAT "ABORT" MEANS HERE ─────────────────────────────────────────────────
 * An `Image` decode that is already running cannot be cancelled — there is no
 * API for it, and the decode is SHARED between every tile showing the same URL.
 * So {@link HoverPreview} aborts the tile's SUBSCRIPTION: the token is bumped so
 * the completion can never reach the component, and the tile's `Image` handle is
 * released. The decode finishes and warms the cache, which is the outcome we
 * wanted anyway.
 */

import { onBeforeUnmount, ref, toValue, type ComponentPublicInstance, type MaybeRefOrGetter, type Ref } from 'vue'

import { originalUrl } from '../data/media'
import type { GalleryFile } from '../types'

/** J7 — how long the pointer must rest on a tile before anything happens. */
export const HOVER_DWELL_MS = 200

/** J9 — simultaneous hover-original decodes allowed across the whole wall. */
export const MAX_INFLIGHT_ORIGINALS = 4

/**
 * The ONLY media query this module may read. `(hover: hover) and (pointer:
 * fine)` is the conjunction because either alone is wrong on convertible
 * devices: a touch laptop reports a fine pointer but no hover, and a stylus
 * tablet can report hover while being driven by touch.
 */
export const HOVER_MEDIA_QUERY = '(hover: hover) and (pointer: fine)'

/** Lifecycle of one tile's original layer. Published as `data-state` for QA. */
export type OriginalState = 'idle' | 'loading' | 'ready' | 'failed'

export interface OriginalRegistryOptions {
  /** Defaults to {@link MAX_INFLIGHT_ORIGINALS}. */
  readonly maxInFlight?: number
  /** Decode seam. Defaults to `new Image()`. Tests inject a controllable one. */
  readonly createImage?: () => HTMLImageElement
}

/** Cumulative counters. `peakInFlight` is the authoritative max-concurrency gauge. */
export interface OriginalRegistryStats {
  /** Decodes actually started (deduplicated, so re-entering does not count twice). */
  readonly started: number
  /** Decodes that settled, successfully or not. */
  readonly settled: number
  /** Currently running. Never exceeds the cap. */
  readonly inFlight: number
  /** High-water mark of `inFlight`. */
  readonly peakInFlight: number
  /** Requests refused because the cap was full. */
  readonly dropped: number
}

export interface OriginalRegistry {
  /**
   * Decode `url`, or join the decode already running for it.
   *
   * The returned promise NEVER rejects: it resolves `true` only for an original
   * that decoded, and `false` for a failure, a constructor throw, or a request
   * dropped by the cap. Callers therefore have no error path to handle, which is
   * what makes semantic 5 ("keep showing the preview") the default rather than
   * something each caller has to remember.
   */
  decode(url: string): Promise<boolean>
  /** True once `url` has settled successfully — the no-second-decode fast path. */
  isDecoded(url: string): boolean
  readonly stats: OriginalRegistryStats
  /** Drops every cache entry and zeroes the counters. Test isolation only. */
  reset(): void
}

export function createOriginalRegistry(options: OriginalRegistryOptions = {}): OriginalRegistry {
  const maxInFlight = options.maxInFlight ?? MAX_INFLIGHT_ORIGINALS
  const createImage = options.createImage ?? ((): HTMLImageElement => new Image())

  const attempts = new Map<string, Promise<boolean>>()
  const decoded = new Set<string>()

  let inFlight = 0
  let started = 0
  let settled = 0
  let peakInFlight = 0
  let dropped = 0

  function decodeOnce(url: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let image: HTMLImageElement | null = null
      let done = false

      function settle(ok: boolean): void {
        if (done) return
        done = true
        if (image !== null) {
          image.removeEventListener('load', onLoad)
          image.removeEventListener('error', onError)
        }
        inFlight -= 1
        settled += 1
        if (ok) decoded.add(url)
        resolve(ok)
      }

      function onLoad(): void {
        settle(true)
      }

      function onError(): void {
        settle(false)
      }

      try {
        image = createImage()
      } catch {
        // A hostile environment that cannot construct an Image is an error, not
        // a crash: the tile keeps its preview (semantic 5).
        settle(false)
        return
      }

      image.addEventListener('load', onLoad)
      image.addEventListener('error', onError)
      image.src = url
    })
  }

  function decode(url: string): Promise<boolean> {
    const cached = attempts.get(url)
    if (cached !== undefined) return cached

    if (inFlight >= maxInFlight) {
      dropped += 1
      // Deliberately NOT cached: the cap says nothing about whether this URL is
      // decodable, so a later hover must be free to try again.
      return Promise.resolve(false)
    }

    inFlight += 1
    started += 1
    if (inFlight > peakInFlight) peakInFlight = inFlight

    const pending = decodeOnce(url)
    attempts.set(url, pending)
    return pending
  }

  const stats: OriginalRegistryStats = {
    get started(): number {
      return started
    },
    get settled(): number {
      return settled
    },
    get inFlight(): number {
      return inFlight
    },
    get peakInFlight(): number {
      return peakInFlight
    },
    get dropped(): number {
      return dropped
    },
  }

  return {
    decode,
    isDecoded: (url: string): boolean => decoded.has(url),
    stats,
    reset(): void {
      attempts.clear()
      decoded.clear()
      inFlight = 0
      started = 0
      settled = 0
      peakInFlight = 0
      dropped = 0
    },
  }
}

/** The page-wide registry. The cap is a page budget, so this is a singleton. */
export const originalRegistry: OriginalRegistry = createOriginalRegistry()

export interface HoverPreviewOptions {
  /** The item whose original is decoded on hover. Read afresh on every enter. */
  readonly item: MaybeRefOrGetter<GalleryFile | undefined>
  /** Defaults to the page-wide {@link originalRegistry}. */
  readonly registry?: OriginalRegistry
  /** Defaults to {@link HOVER_DWELL_MS}. */
  readonly dwellMs?: number
}

/**
 * Five members, each one concept the tile template has to bind. Nothing else is
 * exposed: the dwell timer, the token, the queue and the element handles are all
 * private, so the tile cannot accidentally reach past the contract.
 */
export interface HoverPreview {
  /**
   * Function ref for the tile's root `<button>`. Attaches `pointerenter` /
   * `pointerleave` imperatively, and only when {@link HOVER_MEDIA_QUERY} matches.
   * Calling it again with a different element moves the listeners.
   */
  readonly setTile: (el: Element | ComponentPublicInstance | null) => void
  /** Function ref for the hover `<video>`: plays on mount, tears down on unmount. */
  readonly setVideo: (el: Element | ComponentPublicInstance | null) => void
  /** `src` for the always-mounted original `<img>`. `undefined` until decoded. */
  readonly originalSrc: Readonly<Ref<string | undefined>>
  /** Publishes `data-state`; `'ready'` is the single condition for showing it. */
  readonly originalState: Readonly<Ref<OriginalState>>
  /** True while the `<video>` should be mounted. */
  readonly videoActive: Readonly<Ref<boolean>>
}

/** Drops a rejected `.play()` promise. The tile shows its poster either way. */
function swallow(reason: unknown): void {
  void reason
}

/**
 * Mount hover preview on one tile. Must be called from `setup()` — it registers
 * the unmount teardown that clears the dwell timer and detaches the listeners.
 */
export function useHoverPreview(options: HoverPreviewOptions): HoverPreview {
  const registry = options.registry ?? originalRegistry
  const dwellMs = options.dwellMs ?? HOVER_DWELL_MS

  const originalSrc = ref<string | undefined>(undefined)
  const originalState = ref<OriginalState>('idle')
  const videoActive = ref(false)

  /** Bumped on every enter and every leave. See the header for why. */
  let token = 0
  let dwell: ReturnType<typeof setTimeout> | null = null
  let tile: Element | null = null
  let video: HTMLVideoElement | null = null

  function clearDwell(): void {
    if (dwell !== null) clearTimeout(dwell)
    dwell = null
  }

  function source(): { readonly url: string; readonly video: boolean } | null {
    const item = toValue(options.item)
    if (item === undefined) return null
    return { url: originalUrl(item), video: item.type === 'video' }
  }

  function stopVideo(): void {
    // Done BEFORE `videoActive` flips, while the element is still in the tree —
    // `pause()` and `currentTime = 0` are no-ops' worth of work on a node that
    // Vue is about to detach, but doing them here keeps the ordering explicit
    // instead of depending on when a function ref is nulled.
    if (video !== null) {
      video.pause()
      video.currentTime = 0
      video = null
    }
    videoActive.value = false
  }

  function activate(enteredAt: number): void {
    const target = source()
    if (target === null) return

    // A tile is keyed by `item.path` upstream, so the URL cannot change under a
    // live hover. If it ever does, the stale `src` is dropped rather than
    // crossfaded in as somebody else's original.
    if (originalSrc.value !== undefined && originalSrc.value !== target.url) originalSrc.value = undefined

    if (target.video) {
      // Video tiles never decode an original: the `<video>` IS the hover layer,
      // so counting it against the cap would steal slots from photo tiles for
      // work the cap was never meant to bound.
      videoActive.value = true
      return
    }

    if (registry.isDecoded(target.url)) {
      originalSrc.value = target.url
      originalState.value = 'ready'
      return
    }

    originalState.value = 'loading'
    void registry.decode(target.url).then((ok) => {
      // Semantic 3: a completion that arrives after the pointer left is dropped
      // on the floor. It still warms the cache for the next hover.
      if (enteredAt !== token) return
      if (ok) {
        originalSrc.value = target.url
        originalState.value = 'ready'
      } else {
        originalState.value = 'failed'
      }
    })
  }

  function onEnter(): void {
    clearDwell()
    const enteredAt = (token += 1)
    dwell = setTimeout(() => {
      dwell = null
      activate(enteredAt)
    }, dwellMs)
  }

  function onLeave(): void {
    clearDwell()
    token += 1
    stopVideo()
    // The `src` stays bound. The decode is cached, so keeping the element warm
    // is what makes a re-entry swap with no second request (semantic 6); only
    // the visibility state reverts to the preview.
    originalState.value = 'idle'
  }

  function detach(): void {
    clearDwell()
    token += 1
    stopVideo()
    if (tile !== null) {
      tile.removeEventListener('pointerenter', onEnter)
      tile.removeEventListener('pointerleave', onLeave)
      tile = null
    }
  }

  function setTile(candidate: Element | ComponentPublicInstance | null): void {
    // A template ref yields a component instance for a component host; neither tile host is one.
    const element = candidate instanceof Element ? candidate : null
    if (element === tile) return
    detach()
    tile = element
    // No viewport read and no resize handling: the hover capability is a device
    // property, and re-reading it per mount means a pointer that changes later
    // is picked up by whatever mounts next.
    if (tile === null) return
    if (!window.matchMedia(HOVER_MEDIA_QUERY).matches) return
    tile.addEventListener('pointerenter', onEnter)
    tile.addEventListener('pointerleave', onLeave)
  }

  function setVideo(candidate: Element | ComponentPublicInstance | null): void {
    if (candidate instanceof HTMLVideoElement) {
      const element = candidate
      video = element
      // Muted is asserted on every mount, not just set in the template: an
      // element reused by the reconciler could arrive unmuted. Volume is never
      // written — muted is what silences output, and touching `volume` would be
      // a second, conflicting way to say the same thing.
      element.muted = true
      const started = element.play()
      if (started instanceof Promise) started.catch(swallow)
      return
    }
    // Vue nulls a function ref when the element unmounts. If the element is
    // gone without `stopVideo` having run, still release it.
    video = null
  }

  onBeforeUnmount(detach)

  return { setTile, setVideo, originalSrc, originalState, videoActive }
}
