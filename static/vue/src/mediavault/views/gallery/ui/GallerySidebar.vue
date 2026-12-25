<script setup lang="ts">
// The tag panel — search and five tag groups: the glass card floating in the left
// column of the gallery on desktop. The collapse is triggered from the bar above
// it, not from here; see below.
//
// ── THE PHONE HAS NO SIDEBAR AT ALL (2026-12-08) ────────────────────────────
// Owner: «В мобильном варианте галереи, когда нажимаю поиск, у меня открывается
// табло слева. Мне не надо… Side Bar мобильный должен быть убран вообще».
// Below 600px this component is still MOUNTED (it hosts the tag-selection and
// `?tags=` mirrors, which must run once for the view's whole life) but it is
// `display: none` (`GallerySidebar.css`), and its search block is not rendered
// there — `MobileChrome.vue` mounts the same `GallerySidebarSearch.vue` in the
// phone bar instead, so there is one input and one listbox id in the DOM at any
// width. The old modal drawer (fixed card, scrim, `useModalSurface`, Back marker,
// drawer head) is deleted, not hidden.
//
// ── THE COLLAPSE POLICY ON DESKTOP ──────────────────────────────────────────
// The sidebar is an in-flow flex column above 599.98px, so its width IS the wall's
// width to subtract: opening and closing it moves the wall's column count —
// measured on the running app at 1920px, 7 masonry columns open and 8 collapsed —
// and the trailing-debounce apparatus in `useGridLayout` exists to hide that from
// the reader for the 350ms the width takes to travel. That is the same contract
// this component had before the panel was floated, and it is the contract
// `use-grid-layout.ts:31-44` still documents.
//
// The trade the desktop column makes, stated rather than buried: opening the
// sidebar takes 276px of the wall — the 260px card plus the 16px it floats by —
// which is what "a column beside the wall" means. The owner asked for exactly
// that layout and rejected the floating one. What is NOT accepted with it is the
// panel covering tiles — the toolbar card lives in `.gv-main` and its left edge is
// the column's right edge plus the 16px gutter, so it never crosses over. Do not
// reintroduce a `position: fixed` box above the breakpoint to "get the width back".
//
// ── THE REFERENCE USED `v-show`, AND THIS IS THE DELIBERATE DIVERGENCE ──────
// `GallerySidebar.vue:11-13` in the reference records its trade: `v-show` keeps
// the collapsed chips out of the tab order, at the cost that `display` cannot be
// transitioned, so its width collapse does not animate at all. This build
// animates the collapse and recovers the tab-order guarantee the other way — a
// DELAYED zero-duration `visibility` flip, scheduled to land once the slide is
// over. See `GallerySidebar.css`.
// Nothing is `display: none` in either state or either motion mode.
//
// ── CHIPS ARE `<button>`, NOT `<span>` — AND THAT IS THE POINT ──────────────
// `GallerySidebar.vue:34-53` in the reference renders chips as bare spans and says
// so explicitly: the delegated click is what legacy does, so a keyboard user
// cannot reach a chip, and no `role` / `tabindex` / focus ring is added "to paper
// over that". That was a fair parity choice for a READ-ONLY legacy page being
// compared side by side. It is wrong here, where selecting tags is a headline
// feature: every chip is a real `<button type="button">` with `aria-pressed`. The
// selection is drawn as a `box-shadow` ring rather than a recolour, because the
// chip's `background` is INLINE (`sidebarChipPaint`, verbatim from the
// reference) and an inline declaration outranks every selector.
//
// ── TWO DELIBERATE DIVERGENCES IN THE GROUPING, BOTH IN THE HELPER ───────────
// 1. Chips are painted with the TAG's own hex, not with the group's colour as the
//    reference does. This seed's `categories` is a flat `tag -> #rrggbb` map with
//    no category axis, so per-tag paint is the honest analogue — and it is what
//    makes "this chip's background is this tag's hex at 12%" checkable.
// 2. The equal-count tie-break is alphabetical, not arrival order. Arrival order
//    in a mockup depends on the row scan and reads as noise.
//
// ── WHAT IS NOT HERE, AND WHY ───────────────────────────────────────────────
// * No collapse toggle. It used to be this component's first child, on the panel's
//   outer edge at x=0, and it was the owner's second complaint of this round: a
//   control floating on the left, 32px wide plus an 8px flex gap, outside the
//   260px panel it controlled — 40px of the row spent on a button. It lives in
//   `AppHeader.vue` now, beside the theme toggle, and this file keeps only what it
//   owns: the panel, its `id` (`gv-sidebar-panel`, still what the toggle's
//   `aria-controls` names), the search field, the groups and the scrim.
// * No `folder` / `site` sections. `setFolder` / `setSite` and their count getters
//   exist and belong to todo 11's toolbar; the reference's sidebar never rendered
//   them either, and a second home for one filter is two owners for one state.
// * No props. The seam comment in `GalleryView.vue` documents that, and mounting a
//   prop-driven component would need a second edit to that file. `GalleryGrid`
//   already reads the store directly; so does this.

import { computed, onMounted, ref, watch } from 'vue'
import { useReducedMotion } from 'motion-v'

import { useGalleryStore } from '../../../stores/useGallery'
import { useMediaQuery } from '../../../../composables/useMediaQuery'
import { galleryPageFlightMs } from '../core/transition/use-grid-transition'
import { isSelected as isTagSelected, toggleTag as toggleSelectedTag } from '../../../../shared/tagSelect'
import GallerySidebarSearch from './GallerySidebarSearch.vue'
import { t } from './gallery-i18n'
import { useGalleryTagSelection } from './use-gallery-tag-selection'
import { useGalleryTagsUrl } from './use-gallery-tags-url'
import {
  ensureCategoryMap,
  sidebarChipMotion,
  sidebarChipPaint,
  sidebarGroups,
  sidebarHeadingColour,
  type SidebarChipMotionOptions,
} from './use-gallery-sidebar-groups'

const store = useGalleryStore()
const open = computed<boolean>(() => store.sidebarOpen)

/*
 * ── THE TAGS ARE THE CURRENT PAGE'S TAGS (owner, 2026-12-26) ────────────────
 * On a page of 90 photos the panel lists the tags carried by THOSE 90 rows and
 * each `(N)` is a count of page files, not a database total. `store.paged` is
 * the store's reactive current-page slice (the loaded prefix in feed mode); a
 * page that is empty after a filter yields no groups and the existing
 * `tagsEmpty` line above — there is deliberately no fallback to `store.items`,
 * because that would answer a question about the library under a page label.
 *
 * Selected tags remain reachable through the filter chip row under the search
 * field, which projects `store.selectedTags` and not the page. A selected tag
 * that no longer appears on the filtered page (a META key such as `photo`, or a
 * real tag an empty page cannot show) therefore still has its remove button.
 */
const groups = computed(() => sidebarGroups(store.paged, store.categories))

/*
 * ── TAGS ENTER WITH A SHORT STAGGER ON PAGE CHANGE (2026-12-26) ─────────────
 * Switching pages replaces the page-scoped tag vocabulary. Each chip is a real
 * `<button>` with `v-motion` (motion-v directive) animating ONLY `opacity` and
 * `transform` (`y` + slight `scale`) — no layout animation, no sticky-position
 * impact, no DOM wrapper that would change the `.gv-chips` geometry.
 *
 * The key includes `animationEpoch`, bumped only when `store.page` changes
 * WITHOUT a tag/query filter change in the same tick. A pager page switch
 * therefore remounts the chips and replays the stagger; clicking a tag chip
 * (which filters and resets the page to 1) keeps existing chips mounted, so
 * keyboard focus and the DOM stay put.
 *
 * Disappearing chips unmount immediately (no AnimatePresence exit layer), so
 * they can never intercept clicks aimed at the new chips. `useReducedMotion()`
 * collapses the motion to duration 0 / `initial: false` and publishes
 * `data-motion="reduce"` on the root for CSS/tests; no `@media` block is added
 * (the file's stylesheet gate count stays pinned by `GalleryUiFxMotionGates`).
 */
const reduceMotion = useReducedMotion()
const animationEpoch = ref(0)
watch(
  () => [store.page, store.selectedTags.join('\u0000'), store.query] as const,
  ([page, tags, query], previous) => {
    if (previous === undefined) return
    const [prevPage, prevTags, prevQuery] = previous
    const filterChanged = tags !== prevTags || query !== prevQuery
    if (page !== prevPage && !filterChanged) animationEpoch.value += 1
  },
)

/** Last chip's combined group*3+chip slot, so its delay lands on the flight tail. */
const maxChipOrder = computed<number>(() => {
  const groupsList = groups.value
  if (groupsList.length === 0) return 0
  let max = 0
  groupsList.forEach((group, groupIndex) => {
    max = Math.max(max, groupIndex * 3 + Math.max(0, group.chips.length - 1))
  })
  return max
})

/**
 * Per-chip CSS animation timing, read into custom properties and played by the
 * `.gv-chip--enter` keyframes in `GallerySidebar.css`.
 *
 * WHY CSS ANIMATION NOW, NOT `v-motion`: the directive's `beforeUpdate` hook
 * re-ran `animateChanges()` on every component update and with a freshly
 * allocated options object the entrance played a SECOND time mid-flight (owner:
 * «сначала первая анимация, потом блюр и вторая анимация»). A keyed CSS
 * animation is bound to the DOM node: a parent re-render / phase change cannot
 * restart it, and re-keying on `animationEpoch` is the one and only trigger.
 */
function chipEnterStyle(order: number): Record<string, string> {
  const motion: SidebarChipMotionOptions = sidebarChipMotion(
    Boolean(reduceMotion.value),
    order,
    galleryPageFlightMs.value,
    maxChipOrder.value,
  )
  if (motion.initial === false) return {}
  return {
    '--gv-chip-duration': `${motion.transition.duration}s`,
    '--gv-chip-delay': `${motion.transition.delay ?? 0}s`,
  }
}
function chipKey(tag: string): string {
  return `${animationEpoch.value}:${tag}`
}

/*
 * ── WHY THE `phone` QUERY IS STILL READ HERE ────────────────────────────────
 * Only to decide whether this panel renders its SEARCH BLOCK. Below 600px the
 * phone bar mounts that same block (`MobileChrome.vue`), and rendering it twice
 * would put two `<input>`s and two listbox ids on one screen — the split brain
 * `GallerySidebarSearch.vue` exists to prevent. This is a read of a media query,
 * never a second holder of any state: the store still owns `sidebarOpen` and
 * `use-gallery-sidebar-toggle.ts` is still the only reader/writer seam.
 *
 * DESKTOP IS UNTOUCHED: above 599.98px `phone` is false, so the search block
 * renders here exactly as it always did.
 */
const phone = useMediaQuery('(max-width: 599.98px)', false)

/*
 * ── THE PANEL OWNS THE MIRROR, AND IT IS ONE HOOK ───────────────────────────
 * Every chip in this panel FILTERS the wall (`store.toggleTag`, persisted in
 * prefs) and MARKS the tag for the shared selection (`shared/tagSelect.ts`), the
 * one the lightbox and the tile captions read. Since 2026-11-10 those two holders
 * are mirrored in both directions instead of merely adjacent — a tile chip click
 * filters the wall in place — and `use-gallery-tag-selection.ts` is that mirror.
 *
 * It replaces what used to live here: an `onMounted` seed of the selection from
 * the persisted filter and a one-way watch that cleared the filter when the
 * selection emptied. Same two behaviours, plus the direction they were missing,
 * in one place a reader can point at.
 */
useGalleryTagSelection()

/*
 * ── THE FILTER IS AN ADDRESS TOO (2026-12-04) ───────────────────────────────
 * `?tags=a,b` is what the lightbox's «Поиск по галерее» points at, so a middle
 * click opens the same wall in a new tab. Mounted here because this panel owns
 * the tag filter for the view's whole life (the collapse is a class, never a
 * `v-if`), which is also why the mirror above lives here.
 */
useGalleryTagsUrl()

/*
 * ── THIS PANEL DOES NOT KNOW ABOUT SFW MODE ANY MORE, ON PURPOSE ────────────
 * The switch lives in the app header (`AppHeader.vue`, the fourth button): it
 * must be reachable from every mediavault route, it must not be hidden by
 * collapsing this panel, and two switches for one flag on one screen is two
 * owners for one state.
 *
 * This panel used to mirror that flag into a `:data-sfw` attribute so a
 * stylesheet could frost its chips. The owner removed the frosted chips on
 * 2026-11-06 — «хештеги можно показывать в gallery» — so the attribute had
 * nothing left to feed and went with the rule that read it. The mask now covers
 * the photograph, and a tag stays a tag: readable, and the only usable index of
 * the collection while the mode is on. See `GallerySidebar.css` and
 * `shared/sfw/index.ts` before giving this component a mask again.
 */

// THE VOCABULARY SEAM'S ONLY CALL SITE. The mockup read `tag -> family` out of
// the seed's closed vocabulary, which needs no request; the live taxonomy comes
// from `GET /api/categories`, so something has to ask for it. `sidebarGroups`
// stays pure and stays the only place groups are built — this is a one-line
// trigger for the module-level cache it reads through `categoryMap()`, not a
// second loader. Until it resolves every tag merges into `general`, which is the
// same answer an unknown tag gets and is a usable sidebar rather than an empty
// one.
onMounted(() => {
  void ensureCategoryMap()
})

function isSelected(tag: string): boolean {
  return isTagSelected(tag)
}

/*
 * ── ONE CLICK, TWO CONSEQUENCES, AND THEY ARE NOT THE SAME THING ────────────
 * A chip click in THIS panel has always filtered the wall (`store.toggleTag`,
 * persisted in prefs). Since 2026-11-09 it also MARKS the tag for the shared
 * selection, and since 2026-11-10 that mark is what the wall filters on — see
 * `use-gallery-tag-selection.ts`. Both writes happen here so the chip's
 * `aria-pressed`, the wall and the lightbox's count agree within the same tick
 * instead of a frame later; the mirror then finds nothing left to do.
 */
function onChipClick(tag: string): void {
  store.toggleTag(tag)
  toggleSelectedTag(tag)
}
</script>

<template>
  <!--
    The `data-slot` seam from `GalleryView.vue:34`, preserved on this component's
    ROOT so every probe written against the empty `<aside>` still finds the same
    element.

    The wrapper carries no geometry from `GalleryView.vue` at all: that file owns
    the row this box sits in and nothing about the box itself, so the whole of its
    geometry — column width, card — is declared once in `GallerySidebar.css`.
  -->
  <div
    class="gv-sidebar"
    :class="{ 'gv-sidebar--collapsed': !open }"
    data-slot="sidebar"
    :data-open="open"
    :data-motion="reduceMotion ? 'reduce' : undefined"
  >
    <aside
      id="gv-sidebar-panel"
      class="gv-panel"
      data-testid="sidebar-panel"
    >
      <!--
        THE SEARCH BLOCK IS DESKTOP-ONLY NOW. Below 600px the phone bar mounts the
        same component (`MobileChrome.vue`), so rendering it here as well would put
        two inputs and two listbox ids on one screen. The sidebar itself is
        `display: none` there and hosts nothing but the two mirror hooks.
      -->
      <GallerySidebarSearch v-if="!phone" />

      <p v-if="groups.length === 0" class="gv-empty" data-testid="sidebar-empty">{{ t('mv.gallery.tagsEmpty') }}</p>

      <section
        v-for="(group, groupIndex) in groups"
        :key="group.key"
        class="gv-group"
        data-testid="sidebar-group"
        :data-group="group.key"
      >
        <!--
          `fx-underline` RESTORED 2026-10-11. MediaVault's own sweep
          (`mediavault/style.css:272-294`), applied here for the reason
          `style.css:394-395` records as the build's DoD — "underline is NAV": a
          group title is the label a reader aims at to scan past a block of chips,
          so the bar that draws in under it on hover is the same "you are here"
          language the header nav and the pager now use. The colour is
          `currentColor`, so the sweep takes the heading's own bound colour rather
          than introducing a second accent (see `GallerySidebar.css`).

          The `<h3>` is one of only TWO heading surfaces in the ported gallery, and
          it is why it binds `--font-display` itself rather than inheriting the
          body face from `.gv-view` (`GalleryView.vue`). The other is
          `.gv-empty__title` in `GalleryEmptyState.css`. Everything else in this
          panel — the chips, the counts, the search field — is body text and takes
          `--font`, which is the owner's 2026-10-08 two-family decision.
        -->
        <h3
          class="gv-heading fx-underline"
          data-testid="sidebar-heading"
          :style="{ color: sidebarHeadingColour(group.key, store.categories) }"
        >
          {{ group.name }} <span class="gv-heading-count">({{ group.total }})</span>
        </h3>

        <div class="gv-chips">
          <!--
            A `<button>`, against the reference's span — see the header. The paint
            is `sidebarChipPaint`, verbatim from `useGallerySidebarGroups.ts:239-248`;
            everything else about the chip is base.css:241, in the stylesheet.
            `aria-pressed` IS the membership state, so it needs no second store
            read to stay honest.

            `chip.label` is the TEXT and `chip.tag` is everything else, and the
            split is the whole point of `tagDisplayName`: a chip reading
            `reiko kaneko` has to filter on `reiko_kaneko`, because that is the
            string in `files.tags`. `data-tag` and `toggleTag` both take the raw
            key — prettifying either one turns a click into a no-op that looks
            like an empty result set.
          -->
          <button
            v-for="(chip, chipIndex) in group.chips"
            :key="chipKey(chip.tag)"
            class="gv-chip"
            data-enter="true"
            type="button"
            data-testid="sidebar-chip"
            :data-tag="chip.tag"
            :title="chip.tag"
            :aria-pressed="isSelected(chip.tag)"
            :style="{
              ...sidebarChipPaint(chip, isSelected(chip.tag)),
              ...chipEnterStyle(groupIndex * 3 + chipIndex),
            }"
            @click="onChipClick(chip.tag)"
          >{{ chip.label }} <span class="gv-chip-count">({{ chip.count }})</span></button>
        </div>

        <!--
          `tags.js:173` verbatim — a NOTE, not a button, even though the chips
          around it are. `hidden` is everything past the 15-chip cap.
        -->
        <div v-if="group.hidden > 0" class="gv-more" data-testid="sidebar-more">{{ t('mv.gallery.tagsMore', { n: group.hidden }) }}</div>
      </section>
    </aside>
  </div>
</template>

<style scoped src="./GallerySidebar.css"></style>
