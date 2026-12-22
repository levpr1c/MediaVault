<script setup lang="ts">
// Pagination — rendered up to THREE times from one component: the chrome's top seam,
// the bar below the wall, and (on a phone, where the chrome is not mounted at all)
// a standalone bar at the top of the wall.
//
// ── ONE COMPONENT, SEVERAL INSTANCES, ONE STATE ───────────────────────────────
// Every instance reads the same store getters and calls the same `setPage`, so they
// cannot disagree about the current page or the window. There is no local copy of
// anything: a second holder here is exactly the split brain the reference's density
// guard (`GalleryView.vue:47-54`) exists to prevent.
//
// ── THE THIRD PLACEMENT, AND WHY IT IS NOT A SECOND COMPONENT ────────────────
// The owner, 2026-11-29: «сверху страницы (в самом начале) тоже нету пагинации, а
// это удобно очень». Above 600px that seam already exists — it is drawn inside the
// chrome silhouette's notch. BELOW 600px `GalleryChrome` is not mounted at all
// (`GalleryView.vue`, `v-if="!phone"`), so the only pager a phone had was the one at
// the FOOT of the wall. `above-wall-phone` is that missing seam: the same component,
// the same store, mounted in `.gv-main` directly above `GalleryGrid` when `phone`.
//
// It is a placement and not a boolean because three things differ and all three are
// placement facts rather than flags: the `data-slot` it publishes (still
// `pagination-above`, so a phone and a desktop answer the same probe), the surface it
// wears (it is NOT on the silhouette, so it wears the same standalone card the below
// seam wears — see the stylesheet), and whether a page change scrolls the wall (the
// notch instance must not, because it is only reachable while already on screen; this
// one may, and does, exactly as the below instance does).
//
// It is deliberately NOT sticky. The chrome's behaviour — away on the way down, back
// on the first upward pixel — belongs to the bar, and a second sticky pager under a
// sticky bar is two things fighting for the same 8px. The reader asked for a pager AT
// THE START of the page, not for one that follows them.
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

// ── THE COMPACT FORM IS A CONTROL NOW, NOT A READOUT ─────────────────────────
// The owner, same message: «Тут можно побольше шагов сделать и место под КОНКРЕТНЫЙ
// ВЫБОР СТРАНИЦЫ». On a phone the bar was `‹ 2 / 46 ›`: one page per tap, and no way
// to reach page 30 except by pressing `›` twenty-eight times.
//
// Two things were added, and the shapes were chosen against a 390px budget (the
// `gv-main` padding leaves 358px, the card's inset 338px):
//
//   * STEP SIZE. A pair of double chevrons, one at each end of the row, moving
//     `PAGE_STEP` pages. This is the literal reading of «побольше шагов» — bigger
//     steps — and it is the only one of the three candidates that costs no extra
//     surface: no long-press, no menu, no second row. Both clamp through
//     `store.setPage`, so from page 3 a 10-page jump lands on 1 rather than 0.
//   * A SPECIFIC PAGE. The `2` badge became a numeric FIELD — digits only, committed
//     on `change` (Enter, or the blur that ends an edit) — with the `/ 46` total kept
//     beside it. Three shapes were weighed and the reasons are measured:
//     (a) `<select>` of one option per page: a native wheel on a phone is the
//     platform's own picker and looks like the obvious answer, but it puts 95 nodes
//     into every instance and costs happy-dom ~6.7s on the first mount of a 42-page
//     collection (5 options: 0.9s; `GalleryPageUrl`'s first row went 0.7s → 6.8s while
//     the select was in place). A pager that makes every suite pay seconds for a list
//     nobody opens is not the lighter control, it is the heavier one;
//     (b) number input: spinners in every desktop browser, and `value` is `''` for
//     anything the browser cannot parse, so "what did they type" has no answer;
//     (c) text field with `inputmode="numeric"`: one node, the keypad on a phone, and
//     the two digits that are actually wanted. Chosen.
//     Its one real risk — iOS zooming the page when a field under 16px takes focus —
//     is answered where it belongs: `font-size: 16px` in the phone block.
//
// The row is `« ‹ [2 / 46] › »` at every width below 860px, and above that the numbers
// strip is unchanged: the desktop pager already lists every page in its window, so the
// jump pair is `display: none` there rather than a second way to do the same thing.
// It is hidden with `display`, not `visibility`, so those two buttons leave the tab
// order at the width where their function is redundant.
//
// The 44px floor for the whole compact row lives in the `(max-width: 599.98px)` block
// of the stylesheet — the same literal `GallerySidebar.css` switches its drawer on, and
// the width at which a finger is the only pointer. It is a CSS media query and not a
// `matchMedia`: this build permits exactly one JS media query and the pager must not
// be a second.

// ── AND THEN IT HAD TO *LOOK* LIKE A FIELD ───────────────────────────────────
// The picker above worked, and the owner still could not see it: «пагинация по моему
// может имеет поле, В КОТОРОЕ Я МОГУ ВВЕСТИ ЦИФРУ, чтобы скакнуть на страницу с
// определённой цифрой». A control nobody recognises is a control that is not there.
// The first pass had dressed the field in the badge's own clothes — a solid
// `--v2c-primary` plate, the exact shape of the page chip it replaced — so the one
// thing it never said was "you can type here".
//
// Three things say it now, strongest first:
//
//   1. A BORDER THAT IS THERE AT REST. Not a hairline that arrives on hover or on
//      focus: a phone shows neither. It is `--input-border` over `--input-bg`, the
//      pair this build already owns and already spends on the search field
//      (`ContentSearchSearchBar.vue:252-254`), so the pager's field is the same
//      object as every other field in the gallery rather than a fourth control
//      style. Both tokens are declared in BOTH themes, so the field needs no
//      fallback literal and the two themes cannot fork it.
//   2. A WORD INSIDE THE BOX. `p.` / `стр.`, an 11px span, is the label a paper page
//      number wears. The same fact is in the field's accessible name
//      (`mv.gallery.pagerFieldLabel`), so the eye and the screen reader are told the
//      same thing — and the word is `aria-hidden`, because the name already says it.
//   3. A CARET IN THE ACCENT. `caret-color: var(--v2c-primary)` is invisible in a
//      screenshot and unmissable the moment the box is touched, and it is the one
//      property that separates a text box from a badge.
//
// The box is a `<label>`, so the prefix is part of the tap target, and it is 44px
// tall on a phone for the reason the steps are.
//
// ── THE STRIP GETS ONE TOO, AT THE LINE THE NUMBERS USE ─────────────────────
// Typing a page is not a phone-only wish, so `‹ Prev 1 2 3 4 5 … 46 Next ›` grows the
// same field after `Next`. It arrives at `--gv-pager-wide` (860), with the number row,
// and that is a MEASURED line rather than a cautious one: the notch is sized from this
// card, so what has to fit is the worst window (`PAGINATION_MAX_VISIBLE = 5` with both
// ellipses: 246px of numbers) plus `Prev` 70, `Next` 72, the field 64 and three 6px
// gaps — a 470 row, a 490 card and a 522 notch inside the 552px wall `.gv-main` has at
// 860 with the sidebar open. 30px of slack, measured in Firefox at 860/940/960/1440.
//
// A second line at 960 was written first and deleted: it bought nothing (the 860
// arithmetic already fits) and it left a 100px band where the reader had the strip and
// no field, which is the owner's complaint one viewport smaller.
//
// ONE `draft`, TWO FIELDS. Only one of the two can be on screen (the compact form
// leaves at 860 and this one arrives there), so they share the typing state and the
// three handlers rather than carrying two copies of the commit contract. The hidden
// one is `display: none`, so it is not focusable, not announced and cannot be typed
// into; there is nothing for a second ref to keep in sync.

import { computed, ref, watch } from 'vue'

import { galleryTransitionBusy } from '../core/transition/use-grid-transition'
import { useGalleryStore } from '../../../stores/useGallery'
import { t } from './gallery-i18n'
import { scrollSourceOf } from './scroll-container'
import { useGalleryPageUrl } from './use-gallery-page-url'

const props = defineProps<{
  /** Which seam this instance fills. Also the `data-slot` it publishes. */
  placement: 'above-wall' | 'below-wall' | 'above-wall-phone'
}>()

/**
 * How far the double chevrons move. 10 is chosen against the collection rather than
 * from a spacing ladder: the owner's own screenshot reads `2 / 46`, and a tenth of a
 * collection is the step that is worth one press without being able to overshoot a
 * short one. It is not derived from `pageCount` — a step that changed size with the
 * data would be a different gesture on every filter.
 */
const PAGE_STEP = 10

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
 *
 * The phone's top bar and the chrome's notch are the SAME seam, so they publish the
 * same `data-slot`: a probe asking "is there a pager above the wall" gets one answer
 * at both form factors, and the second answer is the absence of the other instance
 * (the chrome is unmounted below 600px, so only one of them can ever be in the DOM).
 */
const slotName = computed<'pagination-above' | 'pagination-below'>(() =>
  props.placement === 'below-wall' ? 'pagination-below' : 'pagination-above',
)

/**
 * The page number the reader is typing, as text.
 *
 * A `watch`-seeded mirror of `store.page` rather than a `v-model` on the store: the
 * field is a text box while it is focused, and writing every keystroke into the page
 * would navigate on the first digit of `17` — a jump to 1, then to 17, which is two
 * wall rebuilds and two history entries for one intention.
 */
const draft = ref('1')

watch(
  () => store.page,
  (page) => {
    draft.value = String(page)
  },
  { immediate: true },
)

/** The field's own name — the position, and the fact that it is typeable. */
const pickerLabel = computed<string>(() =>
  t('mv.gallery.pagerFieldLabel', { page: store.page, pages: store.pageCount }),
)

/**
 * Digits only, and at most what a page count can hold. `type="text"` +
 * `inputmode="numeric"` is deliberate: `type="number"` draws spinners in every desktop
 * browser (two controls that are not the reader's next step) and a wheel on some
 * platforms, and its `value` is `''` for anything the browser cannot parse — which
 * makes "what did they type" unanswerable.
 */
function onInput(event: Event): void {
  const target = event.target as HTMLInputElement | null
  if (target === null) return
  draft.value = target.value.replace(/\D/g, '').slice(0, 3)
}

/**
 * The commit, on `change` — which is Enter, and the blur that ends an edit. Both are
 * one gesture to a reader ("I am done with this number") and neither of them is a
 * `Go` button that would not fit beside four step buttons at 360px.
 *
 * An empty field is not an error: it returns to the page the wall is already on,
 * which is what the field is a mirror of. A NUMBER THAT IS OUT OF RANGE IS clamped
 * into `[1, pageCount]` instead of being refused — typing `0` means the first page,
 * and typing `999` means the last one. `commitPage` → `store.setPage` clamps again,
 * so the address can never name a page the collection does not have.
 */
function commitDraft(): void {
  const raw = draft.value.trim()
  const wanted = raw === '' ? Number.NaN : Number(raw)
  if (!Number.isFinite(wanted)) {
    draft.value = String(store.page)
    return
  }
  goTo(Math.min(Math.max(Math.trunc(wanted), 1), store.pageCount))
  draft.value = String(store.page)
}

/**
 * Escape reverts, Enter commits — and Enter also BLURS.
 *
 * Escape is the "never mind" every text box in every OS has spoken since forever: it
 * puts the field back to the page the wall is on. It deliberately does NOT blur. The
 * blur that would follow raises `change`, and `change` is a COMMIT — so the one
 * gesture that means "never mind" would end in the browser committing whatever the
 * retired draft still was. Keeping focus is also the useful half: the reader who
 * mistyped a page can type the right one without reaching for the box again.
 *
 * Enter committing explicitly is not redundant with `@change`: a keypad's `Go` key
 * (`enterkeyhint="go"`) fires `keydown`, and several mobile keyboards do not fire
 * `change` until the field is left. Blurring here is also what closes the keypad,
 * which is the whole visible feedback that the jump was taken. A second commit from
 * the following `change` is free: `commitPage` returns early when the page has not
 * moved.
 */
function onKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLInputElement | null
  if (event.key === 'Escape') {
    event.preventDefault()
    draft.value = String(store.page)
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    commitDraft()
    target?.blur()
  }
}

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
 *
 * `above-wall-phone` is NOT `above-wall` here, and that asymmetry is the reason the
 * third placement is an enum value rather than a flag: the notch instance is only
 * reachable while it is on screen (it is inside the sticky chrome), so a scroll of its
 * own would be the «хром всё равно съезжает немного» defect. The phone's bar sits in
 * flow at the top of the wall and scrolls away with it, so pressing it is exactly the
 * below-seam gesture — the new page starts under the compact bar — and it takes the
 * same scroll. On a fresh page the position is already 0 and this is a no-op.
 */
function scrollGridIntoView(): void {
  if (props.placement === 'above-wall') return
  // Element scroller on desktop, the document on a phone — the same source the
  // chrome autohide reads (`scroll-container.ts`).
  scrollSourceOf(document.querySelector<HTMLElement>(CHROME_SELECTOR))?.reset()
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
        <!--
          THE LONG STEP, BEFORE `Prev`. A double chevron reads "further in this
          direction" in every pager that has one, and it is placed outside the single
          chevron so the row reads `« ‹ [page] › »` — coarse-to-fine on the way in,
          fine-to-coarse on the way out.

          `display: none` above 860px (the stylesheet's expanded block), so the desktop
          strip is byte-for-byte what it was. The name is an `aria-label` rather than a
          visually-hidden word: there is no word for it that is shorter than the number
          it carries, and `PAGE_STEP` is interpolated so the label cannot promise a
          different step from the one the click performs.

          `!store.canPrev` and not `store.page - PAGE_STEP < 1`: both buttons clamp, so
          the honest disabled state is "no page in this direction", the same predicate
          `Prev`/`Next` already use.
        -->
        <button
          class="gv-btn gv-pagination__step gv-pagination__jump"
          type="button"
          data-testid="gallery-page-jump-back"
          :aria-label="t('mv.gallery.pagerJumpBack', { steps: PAGE_STEP })"
          :disabled="!store.canPrev || busy"
          @click="step(-PAGE_STEP)"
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
            <path d="M11 18l-6-6 6-6" />
            <path d="M18 18l-6-6 6-6" />
          </svg>
        </button>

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
          THE COMPACT FORM — `⟨ 7 / 42 ⟩`, the resting state, AND NOW A CONTROL.

          It is rendered at EVERY width and shown by CSS only at the narrow one, which
          keeps the compact/expanded switch out of JavaScript entirely: this build
          permits exactly one JS media query, `(hover: hover) and (pointer: fine)`.
          A `matchMedia` in this component would have been the obvious way to switch
          and would have put a viewport listener on the click path of every pager
          control in the app, for a difference that is one container's `display`.

          ── THREE CHILDREN, AND EACH ONE HAS A JOB ─────────────────────────────
          (1) `.gv-pagination__status` is the ANNOUNCEMENT, visually hidden. It is
          the element that used to be the visible `7` badge, and the badge stopped
          being plain text when it became an editable field: a live region on a form
          control announces nothing when its value changes, so the sentence moved into
          its own clipped span and the sentence stayed. The clip pattern is
          `.gv-pagination__step-label`'s, which is this file's one way of keeping a
          name in the tree without a glyph on screen.

          (2) `.gv-pagination__field` is the CHOICE: a numeric field showing the
          page, committed on `change` (Enter, or the blur that ends an edit) and
          reverted on Escape. Digits only, `inputmode="numeric"` so a phone opens its
          number pad. Since the owner's second report it wears this build's own field
          clothes — `--input-bg` under a `--input-border` that is visible AT REST —
          because a pill shaped exactly like the page chip it replaced is a pill
          nobody types into. See the SFC's `LOOK LIKE A FIELD` block for the three
          cues and why each one is there. The `p.` / `стр.` prefix is part of the
          `<label>`, so tapping the word focuses the number.

          It is a FIELD and not a `<select>` of forty-six options, and the deciding
          number is measured rather than argued: a select carrying one `<option>` per
          page costs happy-dom ~6.7s on the first mount of a 42-page collection (5
          options: 0.9s; `GalleryPageUrl`'s first row was 0.7s before this change and
          6.8s with the select in place), i.e. every suite that mounts a pager pays
          seconds for a list it never opens. A field is one node. It is also the
          lighter gesture on the device this was drawn for: a native select on a phone
          opens a full-screen wheel for 95 entries, while the field opens the keypad
          for the two digits that are actually wanted — and the double chevrons beside
          it already do the coarse work, so typing is the rare, precise case.

          The iOS auto-zoom that a small field normally causes is answered in the
          stylesheet: `font-size: 16px` in the phone block, which is the documented
          threshold, and 44px of height with it.

          (3) `.gv-pagination__compact-total` is `/ 42` — decoration for the eye, and
          `aria-hidden` because `/ 42` read on its own says nothing; the total is
          inside the field's own name (`mv.gallery.pagerPageOf`).

          Above `--gv-pager-wide` this whole cluster computes `display: none` and
          leaves the accessibility tree with it, and the number row carries the
          position there through `aria-current="page"` — unchanged.

          WHERE THE MARKETING IS: none of these three is a new surface. The badge's own
          fill and the badge's own 8px radius live in the stylesheet exactly where they
          were; the field is a form control that has to be told it may not wear the
          platform's clothes, and that is `appearance` plus a reset padding/border in
          that file.
        -->
        <span class="gv-pagination__compact">
          <span class="gv-pagination__status" aria-live="polite">{{
            t('mv.gallery.mobilePage', { page: store.page, pages: store.pageCount })
          }}</span>

          <label class="gv-pagination__field">
            <span class="gv-pagination__field-hint" aria-hidden="true">{{
              t('mv.gallery.pagerFieldHint')
            }}</span>
            <input
              class="gv-pagination__compact-page"
              data-testid="gallery-page-picker"
              type="text"
              inputmode="numeric"
              autocomplete="off"
              enterkeyhint="go"
              :value="draft"
              :aria-label="pickerLabel"
              :disabled="busy"
              @input="onInput"
              @change="commitDraft"
              @keydown="onKeydown"
            />
          </label>

          <span class="gv-pagination__compact-total" aria-hidden="true">/ {{ store.pageCount }}</span>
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

        <!-- THE LONG STEP, AFTER `Next` — the mirror of the one before `Prev`. -->
        <button
          class="gv-btn gv-pagination__step gv-pagination__jump"
          type="button"
          data-testid="gallery-page-jump-forward"
          :aria-label="t('mv.gallery.pagerJumpForward', { steps: PAGE_STEP })"
          :disabled="!store.canNext || busy"
          @click="step(PAGE_STEP)"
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
            <path d="M13 18l6-6-6-6" />
            <path d="M6 18l6-6-6-6" />
          </svg>
        </button>

        <!--
          THE SAME FIELD, FOR THE STRIP — after `Next`, and shown by the same 860px
          line that brings the number row back. `display: none` in the base cascade,
          `inline-flex` inside that block; see the SFC's `THE STRIP GETS ONE TOO`
          note for the measured notch arithmetic that says it fits there. It shares
          `draft` and all three handlers with the compact field above, and the two can
          never both be on screen.

          The visible total is NOT repeated here: the number row already ends on the
          last page, and `/ 46` beside a strip that just printed `46` would be the
          same fact twice.
        -->
        <label class="gv-pagination__field gv-pagination__strip-field">
          <span class="gv-pagination__field-hint" aria-hidden="true">{{
            t('mv.gallery.pagerFieldHint')
          }}</span>
          <input
            class="gv-pagination__strip-page"
            data-testid="gallery-page-picker-strip"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            enterkeyhint="go"
            :value="draft"
            :aria-label="pickerLabel"
            :disabled="busy"
            @input="onInput"
            @change="commitDraft"
            @keydown="onKeydown"
          />
        </label>
      </div>
    </div>
  </nav>
</template>

<style scoped src="./GalleryPagination.css"></style>