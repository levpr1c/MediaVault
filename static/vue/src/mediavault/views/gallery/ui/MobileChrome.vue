<script setup lang="ts">
// The phone's chrome — a compact bar where the desktop silhouette would be, and
// the sheet its filters open in.
//
// ── WHY THIS EXISTS AT ALL ────────────────────────────────────────────────────
// Below 600px the desktop chrome is not drawn: its silhouette was designed around
// a 442px pager, and on a 390px screen it reads as an accidental notch, while its
// eight-group row is a horizontal scroller whose tail (SITE, SORT, PER PAGE) a
// finger can never reach. The owner chose the second frame of
// `mobile-gallery-variants.html` §«Чем заменить notch»: a two-row bar — search +
// filters, then a chip row — with the filter groups in a sheet and the tag panel
// in a drawer. This component IS that frame.
//
// ── THE BREAKPOINT IS A MEDIA QUERY, NOT A WIDTH READ ────────────────────────
// `GalleryView.vue` mounts this on `useGalleryMobileView()`'s
// `(max-width: 599.98px)` — the SAME literal `GallerySidebar.css` switches its
// drawer on, and the 0.02 resolves to the desktop column. `window.innerWidth` is
// banned across this project and never read here.
//
// ── THE BAR LEAVES ON THE WAY DOWN, EXACTLY AS THE DESKTOP ONE DOES ──────────
// `use-gallery-chrome-autohide` is reused verbatim — the SAME hook the desktop
// chrome uses, not a second direction rule — and it publishes `hidden` here. The
// stylesheet answers with `data-hidden` (`MobileChrome.css`), so "away on down,
// back on the first upward pixel" is one mechanism on both form factors.
//
// ── EVERY CONTROL IS A 44px TARGET ───────────────────────────────────────────
// The desktop sidebar toggle is 32×32 and that is fine for a pointer. A finger
// needs 44 (WCAG 2.5.5; guide `form-factor-adaptation`, "at least 44×44 on touch
// screens"), so the menu, search and filter controls and every chip are 44 tall.
// The chips WRAP rather than scroll when the row runs out of room — a chip row
// that hides half its controls behind a swipe repeats the desktop defect the
// variants were drawn to fix (`form-factor-adaptation`, "let … toolbars that are
// already rows wrap").
//
// ── NOTHING HERE IS HOVER-ONLY ───────────────────────────────────────────────
// The filter state is announced by the always-visible chip row, never by a hover
// overlay (`natural-interactions`: controls "must also appear on keyboard focus
// and be visible by default on devices without hover").
//
// ── THE SHEET IS A `<dialog>`, DRIVEN BY THE SHARED MODAL SURFACE ─────────────
// A modal `<dialog>` gives focus trapping, Escape and focus restoration natively,
// so none of that is re-implemented (`navigation-drawer` applies the same rule to
// a drawer: use the element that already carries the modality). But "natively" is
// a browser promise only: the suite's DOM implements `showModal()` as
// `setAttribute('open')`, and the drawer on this same screen is not a `<dialog>`
// at all. So BOTH surfaces call `shared/modal/useModalSurface.ts` — one contract
// for inert, Tab, Escape and the Back marker — with the native dialog as this
// surface's container. The sheet only mounts the SAME `SettingsToolbar` the
// desktop row is, with `variant="sheet"`, so the page-size setting keeps its ONE
// owner in source and on a phone.
//
// ── THE SEARCH FIELD IS AN ENTRY POINT, NOT A SECOND BOX ────────────────────
// There is no second `<input>`: `GallerySidebarSearch.vue` hard-codes its listbox
// id and is documented as "one search block". The bar's field is the affordance
// the chosen frame draws — pressing it opens the drawer and focuses the existing
// field. Two inputs bound to one query would be the split brain that block exists
// to prevent.

import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { PhList, PhMagnifyingGlass, PhSlidersHorizontal } from '@phosphor-icons/vue'

import type { KindFilter } from '../core/store/prefs'
import { KIND_FILTERS, useGalleryStore } from '../../../stores/useGallery'
import { useModalSurface } from '@/shared/modal/useModalSurface'
import SettingsToolbar from './SettingsToolbar.vue'
import { t } from './gallery-i18n'
import { useGalleryChromeAutohide } from './use-gallery-chrome-autohide'
import { useGallerySidebarToggle } from './use-gallery-sidebar-toggle'

const store = useGalleryStore()
const { open: sidebarOpen, toggle: toggleSidebar } = useGallerySidebarToggle()

/**
 * The direction-aware bar, from the desktop chrome's own hook. Destructured
 * because a ref nested in a plain object is not unwrapped by `strictTemplates`.
 */
const root = useTemplateRef<HTMLElement>('root')
const { hidden: barHidden, reduceMotion } = useGalleryChromeAutohide(root)

/** The three kind values as the bar's chips — labels from the same catalogue keys. */
const kindLabels = computed<Readonly<Record<KindFilter, string>>>(() => ({
  all: t('mv.gallery.kindAll'),
  art: t('mv.gallery.kindArt'),
  real: t('mv.gallery.kindReal'),
}))
const kindChips = computed<readonly KindFilter[]>(() => [...KIND_FILTERS])

/**
 * How many filter groups the sheet holds besides the three chips the row already
 * shows. The chosen frame's `+2` is this number — it counts what the row is NOT
 * showing, not a magic constant — so it stays honest when the fixed grid adds its
 * `fit` group. Order and membership mirror `SettingsToolbar.vue`'s `groups`.
 */
const moreGroupCount = computed<number>(() => {
  const always = 7 // folder · site · tagged · sort · grid · tile size · per page
  return store.gridMode === 'fixed' ? always + 1 : always
})

/**
 * ── THE GAP `All` HIDES, ON THE PHONE (2026-11-26) ──────────────────────────
 * The same number and the same guard as the desktop marker
 * (`SettingsToolbar.vue`, `hiddenByAll` — read the long argument there): `All`
 * means «not comics», so `coverage.hidden` is the 1688 rows the phone's chrome
 * would otherwise never mention. The phone has NO folder chip on the bar (the
 * folder axis lives in the sheet), so the marker rides the CONTROL row
 * immediately before the filter button — the control that opens that axis.
 *
 * WHY NOT THE CHIP ROW, where the `All` chip lives: measured at 390x844, that
 * row carries 307.6px of chips in a 340px box. A `+1688` chip is 65px, so the
 * row's wrap contract would put it on a second 44px line and grow the bar
 * 114 → 164px. The control row has the search field's flexible width to spend
 * instead: the field goes 236 → 163px, the bar stays 114, and the shortcut sits
 * next to the button that owns the folder axis. Tapping it performs the
 * `Comics` pill's own press; it navigates nowhere else.
 *
 * The number is the store's. The guard is not repeated in prose: the hidden set
 * must be EXACTLY the endpoint's comics population, or the shortcut could
 * promise rows the `Comics` chip would not show.
 */
const hiddenByAll = computed<number>(() => {
  const { hidden } = store.coverage
  const comics = store.folderCounts['comics'] ?? 0
  if (hidden <= 0 || comics <= 0 || hidden !== comics) return 0
  if (store.folder !== 'all' || store.site !== 'all' || store.kind !== 'all' || store.taggedOnly) return 0
  return hidden
})

/** The chip's accessible name — the visible `+N` is inside it (WCAG 2.5.3). */
const hiddenByAllLabel = computed<string>(() => `${t('mv.gallery.folderComics')} +${hiddenByAll.value}`)

/**
 * The `Comics` pill's press, in one call: `setFolder`, not `toggleFolder`,
 * because the marker is a shortcut to the SET and must not depend on whatever
 * CSV the sheet happens to hold.
 */
function showComics(): void {
  if (hiddenByAll.value === 0) return
  store.setFolder('comics')
}

const sheetOpen = ref(false)
const sheetEl = useTemplateRef<HTMLDialogElement>('sheet')

/** Open the drawer and put the caret in its one search field. */
async function openSearch(): Promise<void> {
  if (!sidebarOpen.value) toggleSidebar()
  // The drawer flips `visibility` with no delay on open (`GallerySidebar.css`), so
  // the field is focusable on the tick after the state change. `preventScroll`
  // keeps the focus from being used as a scroll request.
  await nextTick()
  document
    .querySelector<HTMLInputElement>('[data-testid="sidebar-search"]')
    ?.focus({ preventScroll: true })
}

function openSheet(): void {
  if (sheetEl.value === null) return
  sheetOpen.value = true
}

/** The one close path: state first, so the element's `@close` cannot outlive it. */
function closeSheet(): void {
  if (sheetOpen.value) sheetOpen.value = false
}

function toggleSheet(): void {
  if (sheetOpen.value) closeSheet()
  else openSheet()
}

/** Escape and the Done button both land here, so the state cannot go stale. */
function onSheetClose(): void {
  sheetOpen.value = false
}

/** A press on the dialog's own box — i.e. its backdrop — is a light dismiss. */
function onSheetPress(event: MouseEvent): void {
  if (event.target === sheetEl.value) closeSheet()
}

/*
 * THE ONE MODALITY CONTRACT. `root` and `panel` are the same element here: the
 * `<dialog>` IS the overlay. The hook shows it modally, makes the rest of the page
 * inert, traps Tab, closes on Escape and owns the history marker, so this
 * component keeps only the sheet's own gesture (`toggleSheet`, backdrop press).
 */
useModalSurface({
  open: () => sheetOpen.value,
  close: closeSheet,
  root: sheetEl,
  initialFocus: () => sheetEl.value?.querySelector<HTMLElement>('[autofocus]') ?? null,
})
</script>

<template>
  <!-- The bar is the sticky box; the sheet is a sibling because a modal dialog is
       promoted to the top layer and has no business inheriting this box's slide. -->
  <div
    ref="root"
    class="gvm"
    data-slot="mobile-chrome"
    :data-hidden="barHidden ? 'true' : 'false'"
    :data-motion="reduceMotion ? 'reduce' : undefined"
  >
    <div class="gvm__bar" role="group" :aria-label="t('mv.gallery.toolbarLabel')">
      <div class="gvm__row">
        <button
          class="gvm__icon"
          type="button"
          data-testid="mobile-drawer-toggle"
          :aria-expanded="sidebarOpen"
          aria-controls="gv-sidebar-panel"
          :aria-label="t('mv.gallery.tagsTitle')"
          @click="toggleSidebar()"
        >
          <PhList :size="20" aria-hidden="true" focusable="false" />
        </button>

        <button
          class="gvm__field"
          type="button"
          data-testid="mobile-search"
          :aria-label="t('mv.gallery.searchLabel')"
          @click="openSearch"
        >
          <PhMagnifyingGlass :size="16" aria-hidden="true" focusable="false" />
          <span class="gvm__field-text">{{ t('mv.gallery.searchPlaceholder') }}</span>
        </button>

        <!-- THE GAP `All` HIDES — see `hiddenByAll` above. It rides the CONTROL
             row, immediately before the filter button: that button is where the
             folder axis opens on a phone, so the number stands next to the
             control that changes it. A chip row gets wrapped by its own contract
             (six chips do not fit 340px), and a lone chip on a second line is
             50px of chrome this row does not spend. -->
        <button
          v-if="hiddenByAll > 0"
          class="gvm__chip gvm__chip--gap"
          type="button"
          data-testid="mobile-coverage"
          :aria-label="hiddenByAllLabel"
          @click="showComics"
        ><span aria-hidden="true">+{{ hiddenByAll }}</span></button>

        <button
          class="gvm__icon gvm__icon--accent"
          type="button"
          data-testid="mobile-filters"
          aria-haspopup="dialog"
          aria-controls="gvm-filters"
          :aria-expanded="sheetOpen"
          :aria-label="t('mv.gallery.filtersTitle')"
          @click="toggleSheet"
        >
          <PhSlidersHorizontal :size="20" aria-hidden="true" focusable="false" />
        </button>
      </div>

      <!-- THE CHIP ROW. The page readout is OF THE IMAGE in the frame: a span, not a
           button, because it reports a state and changes nothing. Everything else
           is a real control with `aria-pressed` or an expanded dialog behind it. -->
      <div class="gvm__row gvm__row--chips">
        <span class="gvm__chip gvm__chip--count" data-testid="mobile-page" aria-live="polite">
          {{ t('mv.gallery.mobilePage', { page: store.page, pages: store.pageCount }) }}
        </span>
        <button
          v-for="kind in kindChips"
          :key="kind"
          class="gvm__chip"
          type="button"
          :data-kind="kind"
          :aria-pressed="store.kind === kind"
          :aria-label="`${t('mv.gallery.groupKind')}: ${kindLabels[kind]}`"
          @click="store.setKind(kind)"
        >{{ kindLabels[kind] }}</button>
        <button
          class="gvm__chip gvm__chip--ghost"
          type="button"
          data-testid="mobile-more-filters"
          aria-haspopup="dialog"
          aria-controls="gvm-filters"
          :aria-expanded="sheetOpen"
          :aria-label="t('mv.gallery.toolbarMore')"
          @click="openSheet"
        >+{{ moreGroupCount }}</button>
      </div>
    </div>
  </div>

  <!-- Dialog content is always in the DOM: a closed `<dialog>` is `display: none`
       by the UA, so it costs nothing and `showModal()` never has to wait for a
       mount. `@close` is the native close event (Escape included). -->
  <dialog
    id="gvm-filters"
    ref="sheet"
    class="gvm__sheet"
    :data-motion="reduceMotion ? 'reduce' : undefined"
    aria-labelledby="gvm-sheet-title"
    @close="onSheetClose"
    @click="onSheetPress"
  >
    <div class="gvm__sheet-grab" aria-hidden="true"><i /></div>
    <div class="gvm__sheet-head">
      <h2 id="gvm-sheet-title" class="gvm__sheet-title">{{ t('mv.gallery.filtersTitle') }}</h2>
      <button class="gvm__sheet-done" type="button" autofocus @click="closeSheet">
        {{ t('mv.gallery.filtersDone') }}
      </button>
    </div>
    <div class="gvm__sheet-body">
      <SettingsToolbar variant="sheet" />
    </div>
  </dialog>
</template>

<style scoped src="./MobileChrome.css"></style>

<style scoped>
/* ── THE `All` GAP CHIP (2026-11-26) — see `hiddenByAll` in the SFC ──────────
   The badge treatment is the desktop marker's (`SettingsToolbar.vue`): an 8%
   accent plate with a 30% outline and `--v2c-on-surface` ink, never the accent
   as text. Solid, where the chip row's `+7` below is dashed — one opens the
   sheet, the other leaves the current population, and the two must not read as
   one kind of control.
   NOTHING ABOUT SIZE IS OVERRIDDEN: `.gvm__chip`'s 44px floor and its reduced-
   motion gate (`.gvm[data-motion='reduce']`) are inherited as they are. */
.gvm__chip--gap {
  padding: 0 10px;
  border-style: solid;
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 30%, transparent);
  background: color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  color: var(--v2c-on-surface);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
</style>
