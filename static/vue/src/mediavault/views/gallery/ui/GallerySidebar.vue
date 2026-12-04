<script setup lang="ts">
// The tag panel — search and five tag groups, a glass card floating in the left
// column of the gallery on desktop and a fixed drawer on a phone. The collapse is
// triggered from the bar above it, not from here; see below.
//
// ── THE COLLAPSE POLICY, AND THE TWO WORLDS IT HAS TO SPAN ──────────────────
// The sidebar is an in-flow flex column above 599.98px, so its width IS the wall's
// width to subtract: opening and closing it moves the wall's column count —
// measured on the running app at 1920px, 7 masonry columns open and 8 collapsed —
// and the trailing-debounce apparatus in `useGridLayout` exists to hide that from
// the reader for the 350ms the width takes to travel. That is the same contract
// this component had before the panel was floated, and it is the contract
// `use-grid-layout.ts:31-44` still documents.
//
// Below 599.98px none of it applies: the box is `position: fixed`, the wall is
// full-bleed, and collapsing is a `translateX` + `opacity` on the card with no
// width to hand back. An in-flow 276px column at 375px would leave the wall about
// 100px, which is not a wall — so the drawer is modal, it has a scrim, and the
// desktop repack stops at the same breakpoint the drawer starts.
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

import { computed, onMounted, useTemplateRef } from 'vue'
import { PhX } from '@phosphor-icons/vue'

import { useGalleryStore } from '../../../stores/useGallery'
import { useMediaQuery } from '../../../../composables/useMediaQuery'
import { useModalSurface } from '@/shared/modal/useModalSurface'
import { isSelected as isTagSelected, toggleTag as toggleSelectedTag } from '@/shared/tagSelect'
import GallerySidebarSearch from './GallerySidebarSearch.vue'
import { t } from './gallery-i18n'
import { useGalleryTagSelection } from './use-gallery-tag-selection'
import { useGalleryTagsUrl } from './use-gallery-tags-url'
import {
  ensureCategoryMap,
  sidebarChipPaint,
  sidebarGroups,
  sidebarHeadingColour,
} from './use-gallery-sidebar-groups'

const store = useGalleryStore()
const open = computed<boolean>(() => store.sidebarOpen)
const groups = computed(() => sidebarGroups(store.items, store.categories))

/*
 * ── THE DRAWER IS A MODAL SURFACE, AND IT IS THE SHEET'S CONTRACT ────────────
 * On a phone this panel is an overlay, not a column: it wears a scrim, it covers
 * the wall, and the reader is meant to deal with it before the wall. Until this
 * pass it was only *drawn* as one — a `position: fixed` box with no role, no
 * `aria-modal`, no inert background and no Tab trap, so a keyboard walked straight
 * into the tiles behind it, and Back left the gallery while the drawer stayed on
 * the screen it belonged to.
 *
 * The fix reuses the contract the filter sheet already calls
 * (`shared/modal/useModalSurface.ts`) instead of inventing a second mechanism:
 *   · `role="dialog" aria-modal="true"` while the drawer is modal (phone + open),
 *     so the panel announces itself as the modal it now is;
 *   · the page behind gets `inert` for exactly as long as it is open;
 *   · Tab cycles the panel, Escape closes, focus returns to the trigger;
 *   · `useOverlayHistory` pushes ONE marker on open and consumes it on a UI
 *     close, so browser Back closes the drawer instead of the gallery.
 *
 * WHY THE `phone` QUERY LIVES HERE AND NOT AS A PROP. This component takes no
 * props by contract (see the header), and `use-gallery-mobile-view.ts` is a HOOK
 * WITH A WRITE — it closes a drawer restored from desktop prefs. Calling it a
 * second time would be a second consumer of that write for no gain. This is a
 * read of the SAME media query, never a second holder of the drawer state: the
 * store still owns `sidebarOpen` and `use-gallery-sidebar-toggle.ts` is still the
 * only reader/writer seam.
 *
 * DESKTOP IS UNTOUCHED: above 599.98px `drawerModal` is false, so no role, no
 * aria-modal, no inert, no history marker, and the in-flow column behaves exactly
 * as it did.
 */
const phone = useMediaQuery('(max-width: 599.98px)', false)
const sidebarRoot = useTemplateRef<HTMLElement>('sidebarRoot')
const panelEl = useTemplateRef<HTMLElement>('panel')
const drawerModal = computed<boolean>(() => phone.value && open.value)

/** Close only — never a toggle, so a stray Back cannot reopen a closed drawer. */
function closeDrawer(): void {
  if (open.value) store.toggleSidebar()
}

useModalSurface({
  open: () => drawerModal.value,
  close: closeDrawer,
  root: sidebarRoot,
  panel: panelEl,
  initialFocus: () =>
    panelEl.value?.querySelector<HTMLElement>('[data-testid="sidebar-search"]') ?? null,
})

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
    geometry — column width, drawer insets, card, scrim — is declared once in
    `GallerySidebar.css`.
  -->
  <div
    ref="sidebarRoot"
    class="gv-sidebar"
    :class="{ 'gv-sidebar--collapsed': !open }"
    data-slot="sidebar"
    :data-open="open"
    :data-modal="drawerModal ? 'true' : undefined"
  >
    <!--
      Drawer scrim. `display: none` above 600px — the sidebar is a column beside
      the wall there, the wall keeps being used, and a scrim would dim and block
      that wall to dismiss nothing — so it costs nothing and intercepts nothing
      outside the drawer. It is rendered only while the panel is open, so it
      cannot outlive the state it exists for; `GallerySidebar.css` owns the rest.

      It sits INSIDE the modal surface's root and OUTSIDE the dialog box: the
      inert walk starts at `.gv-sidebar`, so the scrim stays clickable while the
      page behind it is inert, and the Tab ring stays on the panel.
    -->
    <button
      v-if="open"
      class="gv-scrim"
      type="button"
      data-testid="sidebar-scrim"
      :aria-label="t('mv.gallery.sidebarClose')"
      @click="closeDrawer"
    />

    <aside
      id="gv-sidebar-panel"
      ref="panel"
      class="gv-panel"
      data-testid="sidebar-panel"
      :role="drawerModal ? 'dialog' : undefined"
      :aria-modal="drawerModal ? 'true' : undefined"
      :aria-labelledby="drawerModal ? 'gv-drawer-title' : undefined"
    >
      <!--
        THE DRAWER'S HEAD, PHONE ONLY. A modal needs a name and a way out that is
        not the browser's Back button; the bar's own toggle is behind the inert
        layer while this is open, so the one control that can close it has to live
        inside the dialog. It mirrors the filter sheet's head (title + a 44px
        button), which is the same modality on the same screen.
      -->
      <div v-if="phone" class="gv-drawer-head">
        <h2 id="gv-drawer-title" class="gv-drawer-title">{{ t('mv.gallery.tagsTitle') }}</h2>
        <button
          class="gv-drawer-close"
          type="button"
          data-testid="drawer-close"
          :aria-label="t('mv.gallery.sidebarClose')"
          @click="closeDrawer"
        >
          <PhX :size="18" aria-hidden="true" focusable="false" />
        </button>
      </div>

      <GallerySidebarSearch />

      <p v-if="groups.length === 0" class="gv-empty" data-testid="sidebar-empty">{{ t('mv.gallery.tagsEmpty') }}</p>

      <section
        v-for="group in groups"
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
            v-for="chip in group.chips"
            :key="chip.tag"
            class="gv-chip"
            type="button"
            data-testid="sidebar-chip"
            :data-tag="chip.tag"
            :title="chip.tag"
            :aria-pressed="isSelected(chip.tag)"
            :style="sidebarChipPaint(chip, isSelected(chip.tag))"
            @click="onChipClick(chip.tag)"
          >{{ chip.label }} <span class="gv-chip-count">({{ chip.count }})</span></button>
        </div>

        <!-- `tags.js:173` verbatim — a NOTE, not a button, even though the chips around it are. -->
        <div v-if="group.hidden > 0" class="gv-more" data-testid="sidebar-more">{{ t('mv.gallery.tagsMore', { n: group.hidden }) }}</div>
      </section>
    </aside>
  </div>
</template>

<style scoped src="./GallerySidebar.css"></style>
