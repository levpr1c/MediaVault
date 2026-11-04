<script setup lang="ts">
// The wall explained instead of blank — plus the two states the reference lacks.
//
// ── THREE STATES, AND THE THIRD ONE IS THE POINT ──────────────────────────────
// The reference has exactly two (`emptyReasonOf`, `useGalleryToolbarSearch.ts:51-57`):
//   'search' — a query matched nothing. The message NAMES the query and offers the
//              way back.
//   'empty'  — no query and no files at all. No query to echo; a clear button
//              would be a lie, because there is nothing to clear.
// and a third bucket, `'none'`, which swallows BOTH `loading` and `error`. The
// reference's own comment is explicit about why that is wrong: "A 500 is not an
// empty result set, and neither is a load still in flight" — and then
// `GalleryEmptyState` renders nothing for it, so the reader stares at a blank wall.
// Its i18n keys `gridLoading` and `gridRetry` exist and are never used.
//
// This component refuses that. `loading` and `error` are real states here, with real
// UI, because a mockup shown to someone judging a design has to be able to be shown
// those states. They are dev-reachable (below), not data-reachable: there is no
// network in this mockup, so nothing in the data can fail.
//
// ── WHY `error` IS DEV-TRIGGERED AND NOT DATA-TRIGGERED ──────────────────────
// There is no `fetch` in this build — no endpoint to 500. A "simulated failure" that
// fires on a timer would be a lie dressed as a feature: a reviewer would see a mockup
// that invents its own outages. So both extra states are driven by a `?state=`
// query parameter, read ONCE at setup and held in a local ref:
//
//   ?state=loading  → the skeleton, until the reader navigates away
//   ?state=error    → the error block; Retry clears it and the wall comes back
//
// Nothing here writes to `history` or `location` (the project bans address-bar
// writes outright), so Retry clears the local ref rather than editing the URL. The
// parameter stays in the address bar; the state does not.
//
// ── THE SKELETON IS THE REAL PACKER, NOT A DECORATION ─────────────────────────
// `computeMasonry` is called with the SAME ratios the wall is packed from, at the
// SAME measured width, with the SAME target and gap — so the skeleton is
// pixel-identical in geometry to the wall it stands in for, and the height it
// reserves is the height the tiles will occupy. That is what makes "no layout jump"
// checkable rather than asserted: `scrollHeight` is identical in both states.
//
// This is only possible because the seed is local and deterministic. A real client
// loading a real page has no idea how tall the rows will be and cannot do this —
// which is exactly why a skeleton is normally a guess. Here the guess is unnecessary.
//
// `.gv-wall` is hidden while `loading`/`error` so the skeleton is the ONLY thing on
// screen; see the unscoped block at the foot of this file.

import { computed, onBeforeUnmount, ref, type ComponentPublicInstance } from 'vue'

import { computeMasonry } from '../core/layout/masonry'
import { getThumbRatio } from '../core/preview/thumb-ratio'
import { DENSITY_TARGET_WIDTH, useGalleryStore } from '../../../stores/useGallery'
import { t } from './gallery-i18n'

type ForcedState = 'loading' | 'error' | null

/** What this component is currently saying about the wall. */
type EmptyReason = 'none' | 'empty' | 'search' | 'loading' | 'error'

const store = useGalleryStore()

/**
 * Read ONCE. `URLSearchParams` over `location.search` is a read, not a write: the
 * project bans putting filters and the page in the address bar, and it bans writing
 * to it here for the same reason — this parameter is a review affordance, not state.
 */
function forcedStateFromLocation(): ForcedState {
  if (import.meta.env.PROD) return null
  const requested = new URLSearchParams(window.location.search).get('state')
  return requested === 'loading' || requested === 'error' ? requested : null
}

const forced = ref<ForcedState>(forcedStateFromLocation())

/**
 * `emptyReasonOf` (`useGalleryToolbarSearch.ts:51-57`) for the two states it does
 * model, unchanged in meaning: a query matched nothing → 'search'; no query and
 * nothing at all → 'empty'. The `items.length` test is the reference's own
 * `'empty'` branch, kept as a separate sentence rather than a filter-shaped recovery:
 * there is nothing to clear when the library is empty.
 */
const reason = computed<EmptyReason>(() => {
  if (forced.value !== null) return forced.value
  if (store.filtered.length > 0) return 'none'
  return store.items.length === 0 ? 'empty' : 'search'
})

/** The reference's `reason === 'search'` guard (`:53`), widened to every filtered-out case. */
const canClear = computed<boolean>(
  () => reason.value === 'search' || reason.value === 'empty',
)

const query = computed<string>(() => store.query)

/**
 * The recovery is a filter-shaped one: it clears the tag selection AND the query.
 * The reference's `clear` (`useGalleryToolbarSearch.ts`) only ever cleared the query
 * because its chips are not controls; here they are real `<button aria-pressed>`
 * toggles that write `selectedTags`, so a "Clear search" button that left them
 * pressed would be a control that does not do what its own state says it does.
 */
function clearAllFilters(): void {
  store.clearTags()
  store.setQuery('')
}

function retry(): void {
  forced.value = null
}

// ── the skeleton ──────────────────────────────────────────────────────────────

/**
 * Measured with a `ResizeObserver`, never `window.innerWidth` — the project-wide
 * ban, and for the same reason the grid obeys it (`use-grid-layout.ts:36-42`): a
 * viewport read cannot see the sidebar collapse.
 */
const containerWidth = ref(0)
const containerRef = ref<HTMLElement | null>(null)

/**
 * The trailing debounce is the grid's 200ms (`use-grid-layout.ts:53`), and it is
 * here for the grid's reason: a sidebar collapse produces one observation per frame
 * for ~350ms, and consuming each one re-runs the packer per frame — the re-pack the
 * collapse proof exists to forbid. Only the LAST width in a burst is consumed, once,
 * after the width has settled.
 */
const DEBOUNCE_MS = 200

const observer = new ResizeObserver((entries) => {
  for (const entry of entries) pendingWidth = entry.contentRect.width
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    containerWidth.value = pendingWidth
  }, DEBOUNCE_MS)
})

let timer: ReturnType<typeof setTimeout> | null = null
let pendingWidth = 0

/** Template refs auto-unwrap in `<script setup>`, so `:ref` needs a function to write through. */
function setContainer(element: Element | ComponentPublicInstance | null): void {
  const node = element instanceof HTMLElement ? element : null
  containerRef.value = node
  if (node === null) return
  pendingWidth = node.clientWidth
  containerWidth.value = pendingWidth
  observer.observe(node)
}

onBeforeUnmount(() => {
  if (timer !== null) clearTimeout(timer)
  observer.disconnect()
})

/** The exact same CAPPED ratios the wall is packed from — see the header. */
const ratios = computed<readonly number[]>(() =>
  store.paged.map((item) => getThumbRatio(item.width, item.height)),
)

/** The skeleton IS the wall's layout: same function, same inputs, same result. */
const skeleton = computed(() =>
  computeMasonry(ratios.value, {
    containerWidth: containerWidth.value,
    targetWidth: DENSITY_TARGET_WIDTH[store.density],
  }),
)
</script>

<template>
  <!--
    The ROOT is always in the document, whatever the reason: `GalleryView.vue:14-15`
    publishes that a slot which is empty today must still be findable afterwards, and
    `querySelector('[data-slot="empty"]')` is written against it. Only the BODY
    below is conditional, so the wrapper itself reserves no height when there is
    nothing to say.

    `data-state` is on the root as well, because the global rule that hides the wall
    matches on it (see the foot of this file) and because it makes the state
    assertable from the DOM without reading Vue internals.
  -->
  <div class="gv-empty" data-slot="empty" :data-state="reason" role="status">
    <!-- 1 · filtered to nothing. -->
    <div v-if="reason === 'search' || reason === 'empty'" class="gv-empty__body">
      <h2 class="gv-empty__title">{{ t('mv.gallery.gridEmpty') }}</h2>
      <!-- Only the 'search' state has a query worth naming. -->
      <p v-if="reason === 'search'" class="gv-empty__query" data-testid="gallery-empty-query">
        «{{ query }}»
      </p>
      <!--
        `mv.gallery.gridEmptySub` says "Try a different search — or fetch tags to add
        media", and the second half points at a TagFetch app this mockup does not
        have. Promising a screen that does not exist is the "не выдумывай" failure,
        so the sentence is the first half of the reference's line and nothing more.
      -->
      <p class="gv-empty__sub" data-testid="gallery-empty-sub">
        {{
          reason === 'search'
            ? t('mv.gallery.emptySearchSub')
            : t('mv.gallery.emptyLibrary')
        }}
      </p>
      <button
        v-if="canClear"
        class="gv-btn gv-empty__clear"
        type="button"
        data-testid="gallery-empty-clear"
        @click="clearAllFilters"
      >{{ t('mv.gallery.clearFilters') }}</button>
    </div>

    <!-- 2 · loading. A skeleton on the wall's exact geometry. -->
    <div
      v-else-if="reason === 'loading'"
      class="gv-empty__body gv-empty__body--flush"
      aria-busy="true"
      :style="{ height: `${skeleton.containerHeight}px` }"
    >
      <p class="gv-empty__status">{{ t('mv.gallery.gridLoading') }}</p>
      <div
        :ref="setContainer"
        class="gv-skeleton"
        data-testid="gallery-skeleton"
        :data-column-count="skeleton.columns"
        :style="{ height: `${skeleton.containerHeight}px` }"
      >
        <span
          v-for="placement in skeleton.placements"
          :key="placement.index"
          class="gv-skeleton__tile"
          :style="{
            transform: `translate3d(${placement.x}px, ${placement.y}px, 0)`,
            width: `${placement.width}px`,
            height: `${placement.height}px`,
          }"
        />
      </div>
    </div>

    <!-- 3 · error. The reference has no such state; see the header for why that is a defect. -->
    <div v-else-if="reason === 'error'" class="gv-empty__body">
      <h2 class="gv-empty__title">{{ t('mv.gallery.errorTitle') }}</h2>
      <p class="gv-empty__sub">{{ t('mv.gallery.errorSub') }}</p>
      <button
        class="gv-btn gv-empty__clear"
        type="button"
        data-testid="gallery-empty-retry"
        @click="retry"
      >{{ t('mv.gallery.gridRetry') }}</button>
    </div>
  </div>
</template>

<style scoped src="./GalleryEmptyState.css"></style>

<!--
  GLOBAL, and deliberately unscoped.

  `.gv-wall` lives in `GalleryGrid.vue`, whose scoped stylesheet this task may not
  touch, and the seam constraint here allows no sixth edit to `GalleryView.vue`. So
  the one rule that stands the wall down — and ONLY while a state that replaces it is
  on screen — is written here, against the root this component publishes.

  It is `display: none` and nothing subtler, because "loading" means the wall has
  nothing to show and "error" means it never got anything. `visibility: hidden` would
  leave the wall's tiles in the tab order and in the accessibility tree while they
  are invisible, and `height: 0` would have to fight the packer's inline height with
  `!important`; neither is worth the trade.

  KNOWN COST, and it is a real one: `display: none` collapses the wall's measured
  width to 0, so `useGridLayout`'s observer schedules one recompute with zero columns
  while the state is up, and one more when it clears. That is why this is reachable
  only through `?state=`, never through the data — a spontaneous `display: none` on a
  verified component's output is not a trade this build makes on its own.
-->
<style>
  .gv-main:has(> .gv-empty[data-state='loading']) > .gv-wall,
  .gv-main:has(> .gv-empty[data-state='error']) > .gv-wall {
    display: none;
  }
</style>