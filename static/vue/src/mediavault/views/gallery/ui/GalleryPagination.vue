<script setup lang="ts">
// Pagination — rendered TWICE, once above the wall and once below it.
//
// ── ONE COMPONENT, TWO INSTANCES, ONE STATE ───────────────────────────────────
// Both instances read the same store getters and call the same `setPage`, so they
// cannot disagree about the current page or the window. There is no local copy of
// anything: a second holder here is exactly the split brain the reference's density
// guard (`GalleryView.vue:47-54`) exists to prevent.
//
// The WINDOW is not reimplemented. `store.pageEntries` already wraps
// `paginationWindow` (`gallery.ts:213-215`), and that function is the line-for-line
// port of the reference's own window (`useGalleryPagination.ts:82-117`). Computing
// it again here would be the third redesign of a control nobody asked to redesign.
//
// ── NATIVE `:disabled`, NEVER `aria-disabled` ─────────────────────────────────
// `GalleryPagination.vue:59, 106`. The native attribute IS the mechanism: it removes
// the control from the tab order, blocks activation and exposes the state to the
// platform. A parallel `aria-disabled` would duplicate what `disabled` already says
// and can disagree with it. The `.gv-pagination__step:disabled` rule in the
// stylesheet is the whole of the visual treatment.
//
// ── ONE `<nav>`, ONE LABEL ────────────────────────────────────────────────────
// `role="navigation"` on a `<nav>` is redundant in the letter and correct in the
// spirit: the reference states it (`GalleryPagination.vue:44-45`) and the plan
// requires it. `aria-label="Pagination"` is what tells a screen-reader user which
// of the two identical landmarks they are in, given this component renders twice.
// It is the ONE string in this file that stays a literal: the accessibility-floor
// suite asserts this exact source line (`aria-label="Pagination"`), so moving it
// into the catalogue would be a test change, not a locale change.
//
// ── THE READOUT IS GONE, AND WHAT WENT WITH IT ─────────────────────────────────
// There were three of these: two bars and one sentence. The owner asked for the
// `Page 7 of 42 · 1260 items` line to be deleted, and it is — from BOTH seams, since
// one component fills both and deleting one copy is not deleting it.
//
// Two things it was carrying had to be dealt with rather than left behind:
//
//   * `aria-hidden` on the compact `⟨ 7 / 42 ⟩` existed ONLY because the readout said
//     the same thing; it is gone, and so is the attribute. That span is now how a
//     reader is told the page position at the narrow width.
//   * `--gv-chrome-below` — `CORNER + NOTCH_SLACK`, the silhouette's leftover depth
//     below the pager — existed to push the readout clear of the notch's bottom
//     corners. With nothing below the card but the `NOTCH_PAD_BOTTOM`, both the token
//     and the gap that spent it are deleted rather than left at a value nothing reads.
//
// The page-change fade went with the readout. Its trigger was `:key="store.page"` on
// the readouts own span, and a CSS animation replays on INSERTION — so there was no
// trigger left to keep once the element it animated was gone. The visible half of a
// page change is the wall: new tiles fade up on their own (`GalleryTile.vue`).
//
// ── THE PAGE-SIZE CONTROL IS NOT HERE, AND ITS ABSENCE IS THE POINT ───────────
// It used to be. This file rendered `.gv-pagination__sizes` — a `role="radiogroup"`
// of 30 / 60 / 90 — and because the pager mounts TWICE, the owner saw THREE copies
// of one setting on one screen: this bar's two, plus the toolbar's. Three controls
// writing one `perPage` is the split brain this file's own header is written
// against; it only looked survivable because all three agreed.
//
// The toolbar's copy is the survivor (`SettingsToolbar.vue`, group `per-page`): it
// is the one the owner named, it sits with the other six settings, and it is the
// single home the value now has. Nothing here sets `perPage` any more, so a pager
// that scrolls into view can no longer change the page size as a side effect of
// the click that moved it. `PER_PAGE_OPTIONS`, the store and the persistence are
// untouched — this is the removal of a duplicate control, not a redesign of the
// setting.

import { computed } from 'vue'

import { galleryTransitionBusy } from '../core/transition/use-grid-transition'
import { useGalleryStore } from '../../../stores/useGallery'
import { t } from './gallery-i18n'
import { scrollParentOf } from './scroll-container'
import { useGalleryPageUrl } from './use-gallery-page-url'

const props = defineProps<{
  /** Which seam this instance fills. Also the `data-slot` it publishes. */
  placement: 'above-wall' | 'below-wall'
}>()

const store = useGalleryStore()
const busy = galleryTransitionBusy

/*
 * The page is addressable (`?page=N`) and this is the only place in the wall
 * that CHANGES it, so it is also the only place that has to record the change:
 * `commitPage` moves the store and PUSHES a history entry, which is what makes
 * Back step from page 7 to page 6 instead of leaving the gallery. Filter resets
 * and clamps go the other way (REPLACE) inside the hook — see its header.
 */
const pageUrl = useGalleryPageUrl()

/**
 * `GalleryView.vue:51` / `:64` published `data-slot="pagination-above"` and
 * `data-slot="pagination-below"`. One component filling two seams cannot hard-code
 * either, so the slot name is DERIVED from the placement — a mapping, not a second
 * source of truth, and the placement itself is what `data-placement` publishes.
 */
const slotName = computed<'pagination-above' | 'pagination-below'>(() =>
  props.placement === 'above-wall' ? 'pagination-above' : 'pagination-below',
)

/**
 * The chrome silhouette — toolbar + top pager — is the anchor, NOT the wall.
 *
 * `GalleryGrid.vue` is a verified, finished file that this task may not modify, so
 * the chrome is addressed by its own class (`GalleryChrome.css`). Scrolling the
 * WALL to `start` was the defect the owner reported: the chrome sits ABOVE the
 * wall, so putting the wall's first row at the viewport top scrolled the toolbar and
 * the pager that was just pressed out of view («жму на пагинацию и она уезжает
 * вверх»). Anchoring the chrome keeps the pager on screen and puts the new page's
 * first row directly beneath it, which is the intent — see the page-change rows.
 *
 * Synchronous, not `nextTick`-deferred: the chrome's offset from the document top
 * does not change with the page, so the target position is already correct when
 * `setPage` returns — and there is no timer, `requestAnimationFrame` or `await` on
 * the click path for a lightbox opening to queue behind.
 *
 * NO LONGER `scrollIntoView`, AND THE CHANGE HAS RECEIPTS (2026-11-22). The chrome
 * is `position: sticky` now — it leaves on a downward scroll and returns on the
 * first upward pixel — and every way of asking the browser "put the chrome at the
 * top" is poisoned by that. MEASURED in Firefox at 1440x900 against the live
 * server, with the reader at the wall's foot (scrollTop 1438.5):
 *
 *   `chrome.scrollIntoView({block:'start'})`, bar shown  → 1437.5 → 1437.5, NO-OP
 *        (a pinned bar IS visible, and that is all scrollIntoView promises)
 *   `chrome.scrollIntoView({block:'start'})`, bar away   → 1438.5 → 1324.5
 *        (moved by the transform, not by the layout)
 *   `offsetTop` summed up the offsetParent chain         → 1439, not 16
 *        (`offsetTop` is the USED position: for a sticky box it includes the
 *        sticky adjustment, so while pinned it reads as the scrollport top)
 *
 * So the destination is the one number nothing can taint: the scroll container's
 * own top, `scrollTop = 0`. That is also the literal intent — the new page begins
 * under the chrome as though the gallery had just opened, with the bar at its rest
 * position and the first row directly beneath it, instead of tucked under a pinned
 * bar at 16px. The container comes from `scroll-container.ts`, never from a class
 * name the shell owns.
 */
const CHROME_SELECTOR = '.gv-chrome, .gvm'

/**
 * THE TOP PAGER NEVER SCROLLS. A reader can only press the above-wall pager while
 * it is on screen, so the page is already where they chose; moving the window at
 * all is what the owner saw as «хром всё равно съезжает немного». The chrome
 * stays perfectly still for that instance.
 *
 * The BELOW-wall pager is the one that needs the anchor: the reader is at the foot
 * of a 3000px wall, and the new page has to begin under the chrome rather than
 * under their old scroll position. The scroll it performs is upward, so the
 * auto-hide hook sees it as the return it is and the bar comes back for the page
 * the reader just asked for.
 *
 * `.gvm` is the phone's compact bar (`MobileChrome.vue`) — the second half of
 * `CHROME_SELECTOR`. Below 600px `.gv-chrome` is not mounted, and the ONLY job of
 * this lookup is to find the scroll container above the bar; without the fallback
 * the below-wall pager would silently stop returning to the top of a new page on
 * a phone.
 */
function scrollGridIntoView(): void {
  if (props.placement === 'above-wall') return
  const scroller = scrollParentOf(document.querySelector<HTMLElement>(CHROME_SELECTOR))
  if (scroller === null) return
  scroller.scrollTop = 0
}

function goTo(page: number): void {
  pageUrl.commitPage(page)
  scrollGridIntoView()
}

function step(delta: number): void {
  goTo(store.page + delta)
}
</script>

<template>
  <!--
    `v-if="store.paginationVisible"` is `GalleryPagination.vue:44` verbatim: a single
    page shows no controls at all (`useGalleryPagination.ts:143`, `pages > 1`).

    There is NO `max-width` anywhere in this file or its stylesheet, and that is
    load-bearing rather than taste — see the NO `max-width` header in the stylesheet.
  -->
  <nav
    v-if="store.paginationVisible"
    class="gv-pagination"
    role="navigation"
    aria-label="Pagination"
    :data-slot="slotName"
    :data-placement="placement"
    :aria-busy="busy ? 'true' : 'false'"
    data-testid="gallery-pagination"
  >
    <!--
      `data-placement` used to select two SURFACES here: a glass card on the below seam
      and a pill that straddled the toolbar card's bottom edge on the above one. It no
      longer selects any surface at all, and the stylesheet is where that is decided.

      On the ABOVE seam this element carries NO paint — not a background, not a border,
      not a radius, not a shadow. It is content drawn on the chrome silhouette
      (`GalleryChrome.vue`), which measures this card's own box to size the notch
      around it. That is what finally made the toolbar and this pager ONE figure: while
      both were boxes, the toolbar's 1px bottom edge ran the full width of the strip and
      across the seam, and no radius, mask or overlap could remove a line that belongs
      to a separate box. One outline has no interior edge to draw.
    -->
    <div class="gv-pagination__card">
      <div class="gv-pagination__row">
        <!-- gallery.js:583-584: disabled at the first page, not merely inert. -->
        <button
          class="gv-btn gv-pagination__step"
          type="button"
          data-testid="gallery-page-prev"
          :disabled="!store.canPrev || busy"
          @click="step(-1)"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
          <!--
            The word, not the chevron, is this button's accessible name: the `<svg>`
            above is `aria-hidden` and the button carries no `aria-label`. The
            stylesheet hides it visually in the compact state with a clip rather than
            with `display: none`, so the name survives the width — see
            `.gv-pagination__step-label` in the stylesheet.
          -->
          <span class="gv-pagination__step-label">{{ t('mv.gallery.pagerPrev') }}</span>
        </button>

        <!--
          THE COMPACT FORM — `⟨ 7 / 42 ⟩`, the resting state.

          It is rendered at EVERY width and shown by CSS only at the narrow one, which
          keeps the compact/expanded switch out of JavaScript entirely: this build
          permits exactly one JS media query, `(hover: hover) and (pointer: fine)`.
          A `matchMedia` in this component would have been the obvious way to switch
          and would have put a viewport listener on the click path of every pager
          control in the app, for a difference that is one container's `display`.

          It was `aria-hidden` because the `Page 7 of 42 · 1260 items` readout under
          this row announced the same sentence at every width, so hiding this one lost
          nothing. The owner has since asked for that readout to be deleted from BOTH
          seams, which removed the duplicate and with it the justification: this span is
          now the ONLY place a screen-reader user is told which page of how many they
          are on at the narrow width, so it is no longer hidden. Above `--gv-pager-wide`
          it computes `display: none` and leaves the accessibility tree with it, and the
          number row carries the position there through `aria-current="page"`.
        -->
        <span class="gv-pagination__compact" aria-live="polite">
          <b class="gv-pagination__compact-page">{{ store.page }}</b>
          <span>/ {{ store.pageCount }}</span>
        </span>

        <!--
          One flat list, because the anchor/ellipsis ORDER is the legacy contract
          (`gallery.js:601-607`). Splitting anchors from gaps into two collections is
          how the visual order silently drifts from the arithmetic.

          ── `fx-underline` / `fx-underline--active`, RESTORED 2026-10-11 ─────────
          MediaVault's own `.fx-underline` sweep (`mediavault/style.css:272-294`),
          applied to the page numbers rather than reimplemented. The mapping is the
          one `style.css:394-395` records as the build's DoD — "underline is NAV":
          a page number is a navigation target, not a button that does something to
          this screen, and the underline that sweeps in under the hovered entry and
          sits drawn under the current one is exactly the "you are here" language
          the rest of the app already speaks.

          It is the same two-class pattern the sibling builds use on their nav items
          (`admin/AdminApp.vue:88-89`, `content-mgmt/ContentMgmtApp.vue:145-146`):
          the modifier rides the SAME predicate as `aria-current`, so the drawn
          "current" state and the announced one cannot drift apart.

          Zero new CSS ships for the motion. `.fx-underline`, `.fx-underline::after`
          and `.fx-underline--active::after` are all declared, and all gated, in
          `mediavault/style.css:462-489` — this file adds a colour for the bar and
          nothing else. The step buttons (`prev` / `next`) deliberately do NOT get
          it: they act on this screen rather than navigating within it.
        -->
        <span class="gv-pagination__numbers">
          <template v-for="entry in store.pageEntries" :key="`${entry.kind}-${entry.page ?? 'gap'}`">
            <span
              v-if="entry.kind === 'gap'"
              class="gv-pagination__gap"
              data-testid="gallery-page-gap"
              aria-hidden="true"
            >…</span>
            <button
              v-else
              class="gv-btn gv-pagination__num fx-underline"
              :class="{ 'fx-underline--active': entry.page === store.page }"
              type="button"
              data-testid="gallery-page-num"
              :data-page="String(entry.page)"
              :aria-current="entry.page === store.page ? 'page' : undefined"
              :disabled="busy"
              @click="goTo(entry.page)"
            >{{ entry.page }}</button>
          </template>
        </span>

        <button
          class="gv-btn gv-pagination__step"
          type="button"
          data-testid="gallery-page-next"
          :disabled="!store.canNext || busy"
          @click="step(1)"
        >
          <span class="gv-pagination__step-label">{{ t('mv.gallery.pagerNext') }}</span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>
      </div>
    </div>
  </nav>
</template>

<style scoped src="./GalleryPagination.css"></style>