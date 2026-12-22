/**
 * use-gallery-chrome-autohide.ts — THE DOM HALF of the direction-aware chrome bar.
 *
 * The decision is `core/chrome-autohide.ts` (pure, no DOM). This file is only the
 * three things a pure module cannot do: FIND the scroller, LISTEN to it, and read
 * the reduced-motion preference so the stylesheet can be told to drop the slide.
 *
 * ── WHERE THE SCROLLER IS ────────────────────────────────────────────────────
 * The element to listen to is the nearest ancestor that is a SCROLL CONTAINER,
 * found by walking up and reading `getComputedStyle(node).overflowY` — never by
 * naming `.mv-main`, which belongs to the shell. `scroll-container.ts` owns that
 * walk (and the measured receipt for why the bar cannot use `scrollIntoView`),
 * because `GalleryPagination.vue` needs the same answer when a page change has to
 * put the new page's first row under the bar.
 *
 * ── NO `window.innerWidth`, NO WIDTH AT ALL ──────────────────────────────────
 * Nothing here measures the viewport. The scroll offsets are the scroller's own,
 * which is also why the behaviour is identical at 1440 and 2560 without a
 * breakpoint: the bar leaves after 16px of travel on both.
 *
 * ── THE PREFERENCE IS READ, NOT GUESSED ──────────────────────────────────────
 * `useMediaQuery` is the build's existing wrapper (`src/composables/`, the same
 * one the lightbox uses). The value is handed to the template as `data-motion`,
 * and the SLIDE is what the stylesheet removes: the bar still leaves and returns
 * in the same places, it just changes state in one frame. That is the reason the
 * gate is an attribute here — `GalleryChrome.css` carries ZERO
 * `@media (prefers-reduced-motion)` blocks by contract (`GalleryUiFxMotionGates`
 * pins the per-file count), and this component already answers the same question
 * in JavaScript for the notch flight (`reducedMotion()` there, read per flight).
 */
import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue'

import { useMediaQuery } from '../../../../composables/useMediaQuery'
import {
  CHROME_HIDE_AFTER_PX,
  CHROME_TOP_ZONE_PX,
  chromeShownAt,
  resolveChromeAutohide,
  type ChromeAutohideState,
} from '../core/chrome-autohide'
import { scrollSourceOf, type ScrollSource } from './scroll-container'

export interface GalleryChromeAutohide {
  /** `true` when the bar is away. The only field the view renders. */
  readonly hidden: ComputedRef<boolean>
  /** `true` under `prefers-reduced-motion: reduce` — the slide is dropped. */
  readonly reduceMotion: Ref<boolean>
}

/**
 * @param root the chrome's own element. The scroller is found ABOVE it, so the
 *   hook needs no prop and no knowledge of the shell.
 */
export function useGalleryChromeAutohide(
  root: Readonly<Ref<HTMLElement | null>>,
): GalleryChromeAutohide {
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)', false)
  const state = ref<ChromeAutohideState>(chromeShownAt(0))
  const hidden = computed<boolean>(() => state.value.hidden)

  let source: ScrollSource | null = null
  let unsubscribe: (() => void) | null = null

  function onScroll(): void {
    if (source === null) return
    state.value = resolveChromeAutohide(
      state.value,
      source.scrollTop(),
      CHROME_TOP_ZONE_PX,
      CHROME_HIDE_AFTER_PX,
    )
  }

  onMounted(() => {
    // The element walk first, then the DOCUMENT: on a phone the shell lets the
    // page itself scroll so the browser's own toolbar can collapse
    // (`scroll-container.ts` §THE DOCUMENT IS A SCROLL CONTAINER TOO).
    source = scrollSourceOf(root.value)
    if (source === null) return
    // The state is anchored where the reader already IS, not at 0: a restored
    // scroll position must not read as a downward jump that dismisses the bar
    // before the reader has touched anything.
    state.value = chromeShownAt(source.scrollTop())
    unsubscribe = source.subscribe(onScroll)
  })

  onBeforeUnmount(() => {
    unsubscribe?.()
    unsubscribe = null
    source = null
  })

  return { hidden, reduceMotion }
}
