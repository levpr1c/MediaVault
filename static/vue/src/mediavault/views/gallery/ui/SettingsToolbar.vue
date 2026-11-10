<script setup lang="ts">
// The settings strip — seven groups, one row, drawn as CONTENT on the chrome
// silhouette (`GalleryChrome.vue`), which is where its surface and its hairline live.
//
// ── WHY THIS ROW PAINTS NOTHING ───────────────────────────────────────────────
// It used to be a glass card of its own, and that is exactly what made it impossible
// to read as one figure with the top pager: two boxes have two borders, and this
// card's 1px bottom edge ran the full width of the strip straight across the pager
// below it. Six attempts varying radius, masks and overlap could not remove a line
// that is a separate box's edge. The surface, the hairline, the blur and the drop
// shadow are now the silhouette's; what is left here is the row of controls and the
// 1px transparent ring that reserves the space its hairline occupies.
//
// ── WHY SEVEN GROUPS AND NO SEARCH FIELD ──────────────────────────────────────
// The reference's toolbar is five groups and carries the search box
// (`GalleryToolbar.vue:58-59`). Here the search box already lives in the sidebar
// (`GallerySidebarSearch.vue`, todo 12) and the reference's own reason for putting it
// there was that the sidebar is where filters are announced. Two search fields
// writing one `query` would be two homes for one state — the split brain
// `useGalleryWallTags.ts` was written to prevent. There is no downloads control
// either: `GalleryView.vue:56` bans it from this view, twice, by name.
//
// ── WHY THE ACTIVE STATE IS A PLATE (owner, 2026-11-05) ────────────────────────
// It used to be an accent OUTLINE on a transparent ground, transcribed from the
// deleted `GalleryToolbar.vue:193-198`. The owner replaced that call: the selected
// control now wears the same 12% `--v2c-primary-container` plate the pager's current
// page wears, and the argument for the outline ("a hairline, not a row of lozenges")
// went with the file it came from. The plate is right here for a reason the outline
// could not answer: the strip and the top pager are ONE silhouette fill, so they are
// literally the same surface, and they were stating the same claim in two dialects.
// The resting box is unchanged — `border: 1px solid transparent` is still there and
// only its COLOUR is repainted — so choosing a value cannot reflow the row. Measured
// ink: 10.9:1 dark, 8.4:1 light (`SettingsToolbar.css`, at the rule).
//
// ── DENSITY IS PRIMARY IN MOTION, NOT IN FILL ─────────────────────────────────
// The active density button used to be the build's second prism carrier — a
// `background-clip: text` rainbow. It is gone: a decorative gradient on a selection
// is the one thing that would re-fork the language the plate just unified, and it is
// technically exclusive with the plate (that clip applies to the colour layer too, so
// the wash would be clipped to the glyphs). Density still announces itself as the
// strip's primary control with `.fx-spring` on its toggles and `.fx-shine` on the
// pressed one, both gated by the layer at `mediavault/style.css:462-489` — motion is
// where a 33px control can afford to differ, and fill is where it cannot.
//
// ── WHY THE STRIP SCROLLS AND NEVER WRAPS ─────────────────────────────────────
// `flex-wrap` is left undeclared (nowrap is the default) because a declared wrap is
// the regression the reference's toolbar suite exists to prevent
// (`GalleryToolbar.vue:141-145`). Seven nowrap groups are ~1.3k of intrinsic width
// against ~1.1k of available column at 1440px with the sidebar open, so the strip
// carries `overflow-x: auto` and becomes its own scroll container. It never grows a
// second row at any width and it never produces page-level horizontal scroll —
// the strip, not the page, is what moves. The consequence is that this strip is a
// CLIP, and every control that has to escape it has to leave the subtree: see the
// teleported menu below, and `data-overflow` + `.gv-scroll-cue` for the row's own.
//
// ── WHY `role="group"` PER GROUP AND `aria-pressed` PER TOGGLE ────────────────
// Each group is a single-select set rendered as buttons. `aria-pressed` is the
// reference's own vocabulary for exactly this (`GalleryToolbar.vue:74, 88, 112`),
// and it is what a screen reader reads the selection from.
//
// EXCEPTION, ITEM 5: the `sort` group is one button + a `role="menu"` of three
// `menuitemradio` entries (`aria-checked`), because the owner asked for a button
// instead of a list. `aria-pressed` on a menu entry would be the wrong claim —
// a toggle that is always "pressed" rather than a value that is picked.
//
// ── WHY THE MENU IS TELEPORTED (ITEM 5b, measured in Chromium at 1440x900) ─────
// Opening the menu BLANKED the whole strip, and the menu was not painted either.
// Measured: `.gv-toolbar` computed `overflow: auto / auto` in a 39px box, the
// menu sat at y = 38..145, and `.gv-toolbar.scrollTop` was 73.
//
// It is a SCROLL, not an opacity/visibility/transform/filter/contain artefact:
// `openSortMenu` focuses a menu item on the next tick, that item lies 73px
// outside the strip's box, so the browser scrolled the nearest scrollport to
// reveal it — and the nearest scrollport WAS the strip, whose own content then
// left its 39px clip box. Nothing was hidden; the row was simply moved out of
// its own frame.
//
// Three things cause it, and all three are fixed here, each at its own layer:
//   1. `overflow-y` was never declared, so `overflow-x: auto` made it COMPUTE to
//      `auto` (CSS Overflow §3) — a two-axis scrollport in a 39px strip.
//      → `overflow-y: hidden` in `SettingsToolbar.css`.
//   2. An absolutely-positioned descendant of a scroll container joins its
//      scrollable overflow area, so the 107px menu gave the strip a vertical
//      scroll RANGE of its own even before anything focused it.
//      → the menu is `<Teleport>`ed to `<body>`, so the strip has no
//      overflowing descendant at all and `scrollTop` has nowhere to go.
//   3. Focusing an element outside the scrollport is the thing that scrolls it.
//      → every `focus()` here passes `{ preventScroll: true }`.
//
// Teleporting is forced, not chosen: `overflow-x: auto` on the strip is pinned
// twice (`GalleryUiSurfaceGeometry`, `GalleryUiSidebarToggle`) and is the whole
// reason the row stays one row, so the scroller cannot go; and an in-flow menu
// inside a 39px clip box cannot be visible. Out of the scroller is the only
// remaining answer. The cost is that the menu is no longer a descendant of the
// group, so every "is this node ours?" test below counts the menu too — see
// `isSortOwnNode`.

import { computed, nextTick, onBeforeUnmount, onMounted, ref, type ComponentPublicInstance, type CSSProperties } from 'vue'

import type { FolderFilter, KindFilter, PerPage, SiteFilter } from '../core/store/prefs'
import {
  DENSITIES,
  DENSITY_TARGET_WIDTH,
  FITS,
  FOLDER_FILTERS,
  GRID_MODES,
  KIND_FILTERS,
  PER_PAGE_ALL,
  PER_PAGE_OPTIONS,
  SORT_KEYS,
  useGalleryStore,
} from '../../../stores/useGallery'
import type { Density, Fit, GridMode, SortKey } from '../core/types'
import { t } from './gallery-i18n'

interface ToolbarOption {
  readonly value: string
  readonly label: string
  readonly pressed: boolean
  /** Bound per option so the template never has to know which setter belongs to which group. */
  readonly select: () => void
  /** Present only where the reference published a numeric value alongside the letter. */
  readonly title?: string
}

interface ToolbarGroup {
  readonly key: string
  readonly label: string
  readonly options: readonly ToolbarOption[]
}

const store = useGalleryStore()

/** `aria-controls` target while the sort menu is open. One toolbar per screen, so a fixed id cannot collide. */
const SORT_MENU_ID = 'gv-sort-menu'

/**
 * `GalleryToolbar.vue:74` labels, resolved through the shared i18n instance since
 * the gallery's Russian locale pass. The note that used to sit here — «there is no
 * i18n layer here, so the strings are copied» — described a build that could not
 * reach `i18n/locales/*.json`; the gallery now ships inside the mediavault build,
 * which installs that instance (`src/i18n/index.ts`), so the copy is unnecessary.
 * For an English reader the labels are byte-identical, and `GallerySortMenu`
 * still sees the same `Name` / `Newest first` / `Oldest first` it pins.
 */
const sortLabels = computed<Readonly<Record<SortKey, string>>>(() => ({
  name: t('mv.gallery.sortNameShort'),
  newest: t('mv.gallery.sortNewestShort'),
  oldest: t('mv.gallery.sortOldestShort'),
}))

const gridLabels = computed<Readonly<Record<GridMode, string>>>(() => ({
  masonry: t('mv.gallery.gridMasonry'),
  fixed: t('mv.gallery.gridFixed'),
}))

const fitLabels = computed<Readonly<Record<Fit, string>>>(() => ({
  cover: t('mv.gallery.fitCover'),
  contain: t('mv.gallery.fitContain'),
}))

/**
 * «Photograph or drawing?» — the third classifier's pills.
 *
 * Only `All / Art / Real` are offered. The column has four values, but the two
 * left out are not reader choices: `comic` is a population never asked about and
 * `unknown` is «the model could not tell». Both stay under `All` and are excluded
 * by the other two pills (strict equality in the store's `onKind`), so `Real`
 * never shows an unclassified row.
 */
const kindLabels = computed<Readonly<Record<KindFilter, string>>>(() => ({
  all: t('mv.gallery.kindAll'),
  art: t('mv.gallery.kindArt'),
  real: t('mv.gallery.kindReal'),
}))

const folderLabels = computed<Readonly<Record<FolderFilter, string>>>(() => ({
  all: t('mv.gallery.folderAll'),
  gallery: t('mv.gallery.folderGallery'),
  downloads: t('mv.gallery.folderDownloads'),
  comics: t('mv.gallery.folderComics'),
}))

/**
 * ONLY the keys the endpoint actually returned. `siteCounts` excludes NULL-site rows
 * (`media_gallery.py:184-191`) and the live DB has ~64% of them, so this list is a
 * strict subset of the vocabulary. Offering a free-text site would be a dead end: it
 * matches zero rows and the user has no way back.
 */
const siteKeys = computed<readonly SiteFilter[]>(() => ['all', ...Object.keys(store.siteCounts)])

/** `folderCounts` is the ENDPOINT's, unfiltered (`media_gallery.py:176-180`). A zero count is not shown. */
function folderLabel(folder: FolderFilter): string {
  if (folder === 'all') return folderLabels.value.all
  const count = store.folderCounts[folder] ?? 0
  return count > 0 ? `${folderLabels.value[folder]} (${count})` : folderLabels.value[folder]
}

const groups = computed<readonly ToolbarGroup[]>(() => {
  const listed: ToolbarGroup[] = [
    {
      key: 'density',
      label: t('mv.gallery.groupDensity'),
      options: DENSITIES.map((density: Density) => ({
        value: density,
        label: density.toUpperCase(),
        pressed: store.density === density,
        select: () => store.setDensity(density),
        // J2's target, read from the store's own table — never a second literal map.
        title: t('mv.gallery.densityTargetTitle', {
          density: density.toUpperCase(),
          width: DENSITY_TARGET_WIDTH[density],
        }),
      })),
    },
    {
      // ITEM 5 (owner, 2026-10-14): «кнопка name newest lastest должна быть
      // кнопкой, а не списком как щас». The sort control is ONE button showing
      // the current value, opening a menu — never three buttons. So this entry
      // carries NO options: the template renders the menu branch for it (see
      // below), and the selection lives on `menuitemradio` + `aria-checked`,
      // NOT on `aria-pressed` (a toggle claim, wrong for a menu entry).
      key: 'sort',
      label: t('mv.gallery.groupSort'),
      options: [],
    },
    {
      key: 'grid',
      label: t('mv.gallery.groupGrid'),
      options: GRID_MODES.map((gridMode: GridMode) => ({
        value: gridMode,
        label: gridLabels.value[gridMode],
        pressed: store.gridMode === gridMode,
        select: () => store.setGridMode(gridMode),
      })),
    },
  ]

  // Fit exists ONLY in Fixed mode: `use-grid-layout.ts:139-150` — Fixed cells are
  // square by construction, and `object-fit` is the only thing `fit` can reach. In
  // Masonry every tile is `cover` and a Cover/Contain switch would be two settings
  // that render identically, which is a lie told by a control.
  if (store.gridMode === 'fixed') {
    listed.push({
      key: 'fit',
      label: t('mv.gallery.groupFit'),
      options: FITS.map((fit: Fit) => ({
        value: fit,
        label: fitLabels.value[fit],
        pressed: store.fit === fit,
        select: () => store.setFit(fit),
      })),
    })
  }

  listed.push(
    {
      key: 'folder',
      label: t('mv.gallery.groupFolder'),
      // FOUR, and the fourth is the comics axis (owner, 2026-11-04).
      //
      // `All` is «everything that is NOT a comics source», not «everything»:
      // comic frames appearing although no comics source had been chosen is the
      // complaint this chip set answers. A row is comics when its `source_site`
      // is one of `COMICS_SOURCE_IDS` (the mirror of the backend's
      // `sources.registry.comics_source_ids()`); NULL is NOT comics, and the three
      // non-comics chips exclude comics rows, so the four are mutually exclusive.
      //
      // The badge comes from `folderCounts['comics']`, which the endpoint now
      // counts on the SAME axis (`media_gallery.py`), so it cannot advertise rows
      // the chip would then not show.
      options: FOLDER_FILTERS.map((folder: FolderFilter) => ({
        value: folder,
        label: folderLabel(folder),
        pressed: folder === 'all'
          ? store.folder === 'all'
          : store.folder !== 'all' && store.folder.split(',').includes(folder),
        select: () => store.toggleFolder(folder),
      })),
    },
    {
      key: 'kind',
      label: t('mv.gallery.groupKind'),
      // Placed BEFORE the site group, not after it. Measured at 1440x900: the
      // strip is a single scrolling row and ten site pills fill it first, so the
      // three kind buttons sat at x=1439..1526 — one pixel of `Real` on screen
      // and the rest past the right edge. A filter the reader cannot reach is a
      // filter that does not exist, so the content KIND comes right after the
      // folder group and the site list (which the reader picks less often) keeps
      // its place further right.
      //
      // It filters CLIENT-SIDE over the whole collection the gallery already
      // holds (`core/data/media.ts` fetches everything once), and `All` is a
      // value of the setting, not a toggled-off state — three mutually
      // exclusive values, one button each.
      options: KIND_FILTERS.map((kind: KindFilter) => ({
        value: kind,
        label: kindLabels.value[kind],
        pressed: store.kind === kind,
        select: () => store.setKind(kind),
      })),
    },
    {
      key: 'site',
      label: t('mv.gallery.groupSite'),
      options: siteKeys.value.map((site: SiteFilter) => ({
        value: site,
        label: site === 'all' ? t('mv.gallery.siteAll') : site,
        pressed: site === 'all'
          ? store.site === 'all'
          : store.site !== 'all' && store.site.split(',').includes(site),
        select: () => store.toggleSite(site),
      })),
    },
    {
      key: 'tagged',
      label: t('mv.gallery.groupTagged'),
      // ONE button, not a pair. This is a BOOLEAN — the backend's `?tagged=1`
      // (`media_gallery.py:141`) — so an "All / Tagged" set would offer a value the
      // setting does not have, and two buttons for a flag is the one shape a
      // toggle button cannot honestly wear. `aria-pressed` carries the state, the
      // same vocabulary every other group on this strip uses.
      //
      // Placed AFTER `site` and BEFORE `per-page` on purpose: the first three
      // groups choose how the wall is BUILT (density, grid, fit), the next three
      // choose WHICH rows it holds (folder, site, tagged), and `per-page` is a view
      // setting about how many of them are shown. A content filter appended after
      // the page size would break that reading, and `GallerySortMenu.test.ts:296`
      // pins `per-page` as the strip's last group.
      options: [
        {
          value: 'tagged',
          label: t('mv.gallery.tagged'),
          pressed: store.taggedOnly,
          // The live corpus is tagged-majority (2728 of 2832 rows carry no real
          // tag, so most DO), which is exactly why the button needs a sentence
          // rather than a count: a number here would have to come from the
          // client's own collection, which `core/data/media.ts:204-208` is allowed
          // to leave TRUNCATED when a request fails mid-walk — so the badge could
          // advertise rows that are not there. `folderLabel` gets away with `(610)`
          // because that number is the endpoint's. The `title` states the rule and
          // points at the row's own flag instead.
          title: t('mv.gallery.taggedTitle'),
          select: () => store.setTaggedOnly(!store.taggedOnly),
        },
      ],
    },
    {
      key: 'per-page',
      // The label stays a LITERAL: `GalleryUiAccessibilityFloor` asserts this exact
      // source line, and the rendered name ('Items per page') is what
      // `GalleryUiChromeControls` reads off the group — the one toolbar string this
      // pass deliberately did not move into the catalogue.
      label: 'Items per page',
      // ITEM 6 (owner, 2026-10-14): the ladder PLUS the "All" sentinel. The
      // `options: PER_PAGE_OPTIONS.map` below is kept verbatim —
      // `GalleryUiAccessibilityFloor` pins that literal — and the sentinel rides
      // after it via `.concat`. "All" is an incremental feed (store `feed` /
      // `appendFeed`), never a fetch-all: the server's `per_page=0` path stays dead.
      options: PER_PAGE_OPTIONS.map((perPage: PerPage) => ({
        value: String(perPage),
        label: String(perPage),
        pressed: store.perPage === perPage,
        select: () => store.setPerPage(perPage),
      })).concat({
        value: PER_PAGE_ALL,
        label: t('mv.gallery.pageSizeAll'),
        pressed: store.perPage === PER_PAGE_ALL,
        select: () => store.setPerPage(PER_PAGE_ALL),
      }),
    },
  )

  return listed
})

// ── ITEM 5 · THE SORT MENU STATE MACHINE ─────────────────────────────────────
// Six states, stated once (the suite `GallerySortMenu.test.ts` pins each):
//
//   closed + trigger focused
//     Enter | Space → OPEN on the item matching the current sort
//     ArrowDown     → OPEN on the first item
//     ArrowUp       → OPEN on the last item
//     Escape | Tab  → stays closed
//
//   open + an item focused
//     ArrowDown | ArrowUp → move one item, WRAPPING at both ends
//     Home | End          → jump to first / last
//     Enter | Space       → SELECT, close, focus returns to the trigger
//     Escape              → close WITHOUT selecting, focus returns to trigger
//     Tab                 → close WITHOUT selecting, focus is NOT stolen
//     focus leaves group  → close, focus is NOT stolen
//
//   open, pointer
//     click trigger     → toggle closed
//     pointerdown outside the group → close, focus is NOT stolen
//     click an item     → SELECT, close, focus returns to the trigger
//
// Selection goes through `store.setSort` — the same action the buttons used —
// so persistence and the page-1 reset are unchanged. The menu opens instantly:
// no fade, no caret rotation, no motion of any kind, hence no reduced-motion
// gate (`GalleryUiFxMotionGates` pins this file to zero).
const sortOpen = ref(false)
/** Roving tabindex: exactly one item carries `0`, the rest `-1`. */
const sortFocusIndex = ref(0)
const sortGroupEl = ref<HTMLElement | null>(null)
const sortTriggerEl = ref<HTMLButtonElement | null>(null)
const sortItemEls = ref<(HTMLButtonElement | null)[]>([])
/** The TELEPORTED menu. It is a sibling of nothing and a descendant of `<body>`. */
const sortMenuEl = ref<HTMLElement | null>(null)
/** Placement, written inline from the trigger's rect. `position: fixed` is CSS. */
const sortMenuStyle = ref<CSSProperties>({})

/** The 4px the menu sits clear of the trigger — the gap the sheet used to declare. */
const SORT_MENU_GAP = 4
/** Never nearer than this to a viewport edge, so the menu is always wholly visible. */
const SORT_MENU_EDGE = 8

const sortLabel = computed<string>(() => sortLabels.value[store.sort])

function sortIndexOf(value: SortKey): number {
  const found = SORT_KEYS.indexOf(value)
  return found < 0 ? 0 : found
}

function setSortGroupEl(el: Element | ComponentPublicInstance | null): void {
  sortGroupEl.value = el instanceof HTMLElement ? el : null
}

function setSortTriggerEl(el: Element | ComponentPublicInstance | null): void {
  sortTriggerEl.value = el instanceof HTMLButtonElement ? el : null
}

function setSortMenuEl(el: Element | ComponentPublicInstance | null): void {
  sortMenuEl.value = el instanceof HTMLElement ? el : null
}

function setSortItemEl(el: Element | ComponentPublicInstance | null, index: number): void {
  sortItemEls.value[index] = el instanceof HTMLButtonElement ? el : null
}

/**
 * A menu item lies OUTSIDE the strip's 39px box, so a bare `focus()` makes the
 * browser scroll the nearest scrollport to bring it into view — which was the
 * strip, and that scroll is what blanked the row. `preventScroll` is the fix at
 * the source rather than a mitigation of its consequence, and it is applied at
 * every focus this component performs, including the one that returns focus to
 * the trigger, which can scroll the same way horizontally.
 */
function focusSortItem(index: number): void {
  const count = SORT_KEYS.length
  sortFocusIndex.value = ((index % count) + count) % count
  sortItemEls.value[sortFocusIndex.value]?.focus({ preventScroll: true })
}

/**
 * Placement, in one pass, from `getBoundingClientRect()` — which is why the menu
 * is `position: fixed`: a fixed box is placed in the same coordinate space the
 * rect is measured in, so no scroll offset has to be added back and none can go
 * stale.
 *
 * The width is DECIDED here rather than left to `min-width: 100%`: at `fixed`
 * with no explicit width that percentage resolves against the INITIAL CONTAINING
 * BLOCK, so the menu would stretch to the whole viewport. Reading the natural
 * `offsetWidth` once and writing a concrete `width` means the placement below and
 * the box that is measured are the same box.
 *
 * The height is read the same way and assumed independent of the width: three
 * `white-space: nowrap` rows, so no item can re-wrap between measuring and
 * placing. That assumption is why this is one pass and not two.
 */
function placeSortMenu(): void {
  const trigger = sortTriggerEl.value
  const menu = sortMenuEl.value
  if (trigger === null || menu === null) return

  const rect = trigger.getBoundingClientRect()
  const viewportWidth = document.documentElement.clientWidth
  const viewportHeight = document.documentElement.clientHeight
  const maxWidth = Math.max(SORT_MENU_EDGE, viewportWidth - SORT_MENU_EDGE * 2)
  const width = Math.min(Math.max(menu.offsetWidth, rect.width), maxWidth)

  const maxLeft = Math.max(SORT_MENU_EDGE, viewportWidth - width - SORT_MENU_EDGE)
  const maxTop = Math.max(SORT_MENU_EDGE, viewportHeight - menu.offsetHeight - SORT_MENU_EDGE)

  let top = rect.bottom + SORT_MENU_GAP
  if (top > maxTop) {
    const above = rect.top - SORT_MENU_GAP - menu.offsetHeight
    top = above >= SORT_MENU_EDGE ? above : maxTop
  }

  sortMenuStyle.value = {
    width: `${width}px`,
    left: `${Math.min(Math.max(rect.left, SORT_MENU_EDGE), maxLeft)}px`,
    top: `${Math.min(Math.max(top, SORT_MENU_EDGE), maxTop)}px`,
  }
}

/**
 * The trigger is still the control this menu belongs to?
 *
 * NOT a rect intersection between the trigger and the menu: the menu is placed
 * `SORT_MENU_GAP` clear of the trigger, so at rest the two rects do not touch
 * and such a test would fire on the tick after opening. What must actually hold
 * is that the trigger is still ON SCREEN — once the page scrolls past it the
 * menu is a list of sort values attached to nothing, and leaving it open is
 * worse than closing it. Focus is not stolen on the way out, for the same
 * reason `Tab` does not steal it.
 */
function sortTriggerOnScreen(): boolean {
  const trigger = sortTriggerEl.value
  if (trigger === null) return false
  const rect = trigger.getBoundingClientRect()
  return (
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < document.documentElement.clientWidth &&
    rect.top < document.documentElement.clientHeight
  )
}

/** Re-anchor on scroll and resize, and close when the trigger has gone. */
function reanchorSortMenu(): void {
  if (!sortOpen.value) return
  if (!sortTriggerOnScreen()) {
    closeSortMenu(false)
    return
  }
  placeSortMenu()
}

function attachSortMenuListeners(): void {
  window.addEventListener('scroll', reanchorSortMenu, { passive: true, capture: true })
  window.addEventListener('resize', reanchorSortMenu)
}

function detachSortMenuListeners(): void {
  window.removeEventListener('scroll', reanchorSortMenu, { capture: true })
  window.removeEventListener('resize', reanchorSortMenu)
}

function openSortMenu(at: number): void {
  sortOpen.value = true
  sortFocusIndex.value = at
  attachSortMenuListeners()
  // The menu is `v-if`'d, so its buttons do not exist until the next flush.
  // Focusing there (rather than synchronously) is what makes "Enter opens on
  // the current value" true for keyboard readers AND for click readers alike:
  // focus always lands in the menu, never stays behind on the trigger.
  // Placing it happens in the same tick, so the menu is never painted at the
  // default `top: 0 / left: 0` and then moved under the reader.
  void nextTick(() => {
    placeSortMenu()
    focusSortItem(sortFocusIndex.value)
  })
}

function closeSortMenu(returnFocus: boolean): void {
  sortOpen.value = false
  detachSortMenuListeners()
  if (returnFocus) sortTriggerEl.value?.focus({ preventScroll: true })
}

function toggleSortMenu(): void {
  if (sortOpen.value) {
    closeSortMenu(false)
    return
  }
  openSortMenu(sortIndexOf(store.sort))
}

function selectSort(value: SortKey): void {
  store.setSort(value)
  closeSortMenu(true)
}

function isSpaceKey(key: string): boolean {
  return key === ' ' || key === 'Spacebar'
}

/** Key handling on the closed/open trigger. */
function onSortTriggerKeydown(event: KeyboardEvent): void {
  const { key } = event
  if (key === 'Enter' || isSpaceKey(key)) {
    // Space would page the strip's scroll container — it must not.
    event.preventDefault()
    if (!sortOpen.value) openSortMenu(sortIndexOf(store.sort))
    else closeSortMenu(false)
    return
  }
  if (key === 'ArrowDown') {
    event.preventDefault()
    if (!sortOpen.value) openSortMenu(0)
    return
  }
  if (key === 'ArrowUp') {
    event.preventDefault()
    if (!sortOpen.value) openSortMenu(SORT_KEYS.length - 1)
    return
  }
  if (key === 'Escape') {
    if (sortOpen.value) closeSortMenu(false)
    return
  }
  if (key === 'Tab') {
    // Close WITHOUT stealing the focus the reader just handed on: no
    // `preventDefault`, no refocus. A closed trigger ignores Tab entirely.
    if (sortOpen.value) closeSortMenu(false)
  }
}

/** Key handling on a menu item. Focus is already inside the menu here. */
function onSortItemKeydown(event: KeyboardEvent, index: number): void {
  const { key } = event
  if (key === 'ArrowDown') {
    event.preventDefault()
    focusSortItem(index + 1)
    return
  }
  if (key === 'ArrowUp') {
    event.preventDefault()
    focusSortItem(index - 1)
    return
  }
  if (key === 'Home') {
    event.preventDefault()
    focusSortItem(0)
    return
  }
  if (key === 'End') {
    event.preventDefault()
    focusSortItem(SORT_KEYS.length - 1)
    return
  }
  if (key === 'Enter' || isSpaceKey(key)) {
    event.preventDefault()
    selectSort(SORT_KEYS[index] as SortKey)
    return
  }
  if (key === 'Escape') {
    closeSortMenu(true)
    return
  }
  if (key === 'Tab') {
    // Same contract as the trigger: close, hand nothing back.
    closeSortMenu(false)
  }
}

/**
 * Every node that belongs to this control: the group inside the strip, AND the
 * teleported menu beside it.
 *
 * Both, because the teleport moved the menu out of the group's subtree. Reading
 * only the group — as this did before — made two handlers wrong in the same way:
 * `focusout` treated the trigger → item move as focus LEAVING and closed the menu
 * on the tick it opened, and `pointerdown` treated a press on an item as a press
 * OUTSIDE and closed it before the click could select. The press that arrives
 * first is `pointerdown`, so the selection was lost outright.
 */
function isSortOwnNode(node: Node | null): boolean {
  if (node === null) return false
  return (
    sortGroupEl.value?.contains(node) === true || sortMenuEl.value?.contains(node) === true
  )
}

/** Tabbing out of the menu moves focus to `relatedTarget` — which is outside
 * the control — so the menu must close behind it rather than linger detached.
 *
 * Heard on the GROUP root, not on the trigger or the menu: `focusout` bubbles,
 * so the root sees a move between the trigger and an item as well as a move out,
 * and the `relatedTarget` check tells the two apart. Heard any lower, a probe
 * that dispatches the event on `[data-group="sort"]` itself would never reach it. */
function onSortFocusOut(event: FocusEvent): void {
  if (!sortOpen.value) return
  if (isSortOwnNode(event.relatedTarget as Node | null)) return
  closeSortMenu(false)
}

function onGroupFocusOut(event: FocusEvent, key: string): void {
  if (key !== 'sort') return
  onSortFocusOut(event)
}

/** Pointer dismissal. Inside the control (the trigger, or the menu itself) this
 * is a no-op: the click that follows is what selects, and closing here would make
 * that click land on nothing. */
function onDocumentPointerDown(event: PointerEvent): void {
  if (!sortOpen.value) return
  if (isSortOwnNode(event.target as Node | null)) return
  closeSortMenu(false)
}

// ── ITEM 5 · THE OVERFLOW CUE ─────────────────────────────────────────────────
// Measured at 1440x900: `.gv-toolbar` had `scrollWidth 1164` against `clientWidth
// 1088`, so the `All` per-page button (x = 1453, 36 wide) sat past the clip.
// Reachable by scrolling, and that is exactly the problem — nothing said so.
//
// The 76px CANNOT be reclaimed: the deficit is spread over 7 groups × 8px of
// reference-verbatim group gap plus 25 buttons × 16px of padding, and the two
// knobs that could take it — the horizontal inset and the 14px type — are pinned
// by `GalleryUiSidebarToggle`, `GalleryUiSurfaceGeometry` and
// `GalleryUiFormControlFonts`, with the strip's 41px height and `--gsb-top`
// derived from the first two. So the strip keeps scrolling and the overflow is
// made INTENTIONAL: an attribute that states which edge is cut, and a control
// that takes the reader there. `ResizeObserver`, never `window.innerWidth` —
// which is banned project-wide and asserted by 11 suites.
type StripOverflow = 'none' | 'start' | 'end' | 'both'

const stripEl = ref<HTMLElement | null>(null)
const stripOverflow = ref<StripOverflow>('none')

function setStripEl(el: Element | ComponentPublicInstance | null): void {
  stripEl.value = el instanceof HTMLElement ? el : null
}

function measureStripOverflow(): void {
  const strip = stripEl.value
  if (strip === null) return
  const max = Math.max(0, strip.scrollWidth - strip.clientWidth)
  const atStart = strip.scrollLeft <= 0
  const atEnd = strip.scrollLeft >= max
  stripOverflow.value =
    atStart && atEnd ? 'none' : atStart ? 'end' : atEnd ? 'start' : 'both'
}

function revealStripEnd(): void {
  const strip = stripEl.value
  if (strip === null) return
  // `behavior: 'auto'`, INSTANT. A smooth scroll is motion, and this file ships
  // zero reduced-motion gates precisely because it has nothing that moves.
  strip.scrollTo({ left: strip.scrollWidth, behavior: 'auto' })
  measureStripOverflow()
}

function onStripScroll(): void {
  measureStripOverflow()
}

function onWindowResize(): void {
  measureStripOverflow()
}

let stripObserver: ResizeObserver | null = null

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  const strip = stripEl.value
  if (strip !== null) {
    strip.addEventListener('scroll', onStripScroll, { passive: true })
    measureStripOverflow()
    // Content the owner cannot see can change the overflow without any event
    // that fires here: a folder label gaining its `(610)`, a site appearing, the
    // `Fit` group arriving in Fixed mode. The observer is the only thing that
    // hears about all three at once.
    if (typeof ResizeObserver === 'function') {
      stripObserver = new ResizeObserver(measureStripOverflow)
      stripObserver.observe(strip)
    }
  }
  window.addEventListener('resize', onWindowResize)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('resize', onWindowResize)
  stripEl.value?.removeEventListener('scroll', onStripScroll)
  stripObserver?.disconnect()
  stripObserver = null
})
</script>

<template>
  <!--
    `data-slot="toolbar"` is the seam `GalleryView.vue:44` published. It is on this
    component's ROOT so every probe written against the empty `<div>` still finds it.

    `data-density-width` publishes J2's target for the current step, exactly as the
    reference's density switch publishes `data-column-width`
    (`GalleryDensitySwitch.vue:47`) — the store owns `density` and the layout owns
    nothing, and this is the single seam between them.
  -->
  <div
    :ref="setStripEl"
    class="gv-toolbar"
    data-slot="toolbar"
    role="toolbar"
    :aria-label="t('mv.gallery.toolbarLabel')"
    :data-density-width="DENSITY_TARGET_WIDTH[store.density]"
    :data-overflow="stripOverflow"
  >
    <div
      v-for="group in groups"
      :key="group.key"
      class="gv-group"
      role="group"
      :aria-label="group.label"
      :data-group="group.key"
      @focusout="onGroupFocusOut($event, group.key)"
    >
      <!--
        ── THE RESTORED `fx-*` TREATMENT (2026-10-11) ─────────────────────────────
        Two MediaVault classes that live in this build's own token layer
        (`mediavault/style.css`) and that the ported gallery referenced ZERO times.
        The mapping follows the DoD the layer itself records at `style.css:394-395`
        — "buttons get SHINE + SPRING; underline is NAV" — so nothing here is a
        new effect invented for the gallery.

        `fx-spring` on the TWO GEOMETRY GROUPS. Density is the first group and the
        one the wall's own column count answers to; grid mode is the other control
        that changes how the wall is built. In the sibling builds the class rides
        the ICON inside a nav item (`admin/AdminApp.vue:92`,
        `content-mgmt/ContentMgmtApp.vue:149`, `content-mgmt/views/TagFetchView.vue:33`)
        and the hover is scoped to the PARENT, so the whole control reads as sprung
        rather than only its glyph. These toggles are text-only — there is no icon
        child to hang it on — so the class rides the button itself, which is the
        same 0.45s `cubic-bezier(0.34, 1.56, 0.64, 1)` spring at `scale(1.15)` /
        `scale(0.9)` the nav icons get (`style.css:297-307`).

        `transform` does not reflow, so a sprung button cannot move its neighbours
        or change `--gsb-top`, which the drawer inset is derived from.

        The other five groups (sort, folder, site, per-page, and `fit` when Fixed is
        on) deliberately stay plain. Sprung pills in every group would be a row of
        seven bouncing labels competing with each other, and none of them decides
        the wall's geometry.

        `fx-shine` on the ACTIVE DENSITY CONTROL, and only there. Density is the
        strip's primary control — the first group, and the one that decides the
        wall's geometry — and this is the single most prominent action surface in
        the gallery, which is precisely where `style.css:394-395` puts the shine.
        The class is applied only while the option is pressed, because a shine on
        every density button would be a highlight with no meaning. It is also what
        is left of density's specialness as a SELECTION: the rainbow prism that used
        to ride this button is gone, and the pressed fill is now the pager's plate on
        every group alike (this file's header). A hover glint differs; a state
        language must not.

        ZERO new CSS, and ZERO new `@media` blocks, ship with either class.
        `.fx-shine`, `.fx-shine::after`, `.fx-spring` are all already inside the
        single reduced-motion gate at `mediavault/style.css:462-489`, so nothing
        here can animate for a reader who asked it not to. The toolbar's own single
        remaining gate (`SettingsToolbar.css`, "reduced motion") gates the strip's
        colour/plate transition; the second one went with the prism.
      -->
      <!--
        ITEM 5: the `sort` group is ONE button + a menu, not a button set.
        Every other group keeps the reference's single-select button set with
        `aria-pressed` (the minimal change: only `sort` became a menu).
      -->
      <template v-if="group.key === 'sort'">
        <div :ref="setSortGroupEl" class="gv-sort-wrap">
          <button
            :ref="setSortTriggerEl"
            class="gv-btn"
            type="button"
            data-group="sort"
            :data-value="store.sort"
            aria-haspopup="menu"
            :aria-expanded="sortOpen ? 'true' : 'false'"
            :aria-controls="sortOpen ? SORT_MENU_ID : undefined"
            @click="toggleSortMenu()"
            @keydown="onSortTriggerKeydown"
          >{{ sortLabel }}<svg
            class="gv-sort-caret"
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M6 9l6 6 6-6" />
          </svg></button>
        </div>
      </template>
      <template v-else>
      <button
        v-for="option in group.options"
        :key="option.value"
        class="gv-btn"
        :class="{
          'fx-spring': group.key === 'density' || group.key === 'grid',
          'fx-shine': group.key === 'density' && option.pressed,
        }"
        type="button"
        :data-group="group.key"
        :data-value="option.value"
        :aria-pressed="option.pressed"
        :title="option.title"
        @click="option.select()"
      >{{ option.label }}</button>
      </template>
    </div>

    <!--
      ITEM 5's overflow cue. Last child, `position: sticky`, `right: 0` — so it
      rides the visible right edge of the scrolling strip instead of travelling
      off with the content, which is the whole point: the control that says
      "there is more of the strip over there" is the one control that must NOT be
      over there.

      NO `data-group`: it is a navigation affordance for the strip, not one of the
      owner's filter groups, and `GallerySortMenu` reads the group order straight
      off those attributes.

      Rendered only while an edge is actually cut, so a strip that fits shows no
      button and no plate.
    -->
    <button
      v-if="stripOverflow === 'end' || stripOverflow === 'both'"
      class="gv-scroll-cue"
      type="button"
      data-scroll-cue="end"
      :aria-label="t('mv.gallery.toolbarMore')"
      :title="t('mv.gallery.toolbarMore')"
      @click="revealStripEnd"
    >
      <svg
        width="10"
        height="10"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M9 6l6 6-6 6" />
      </svg>
    </button>
  </div>

  <!--
    ITEM 5b: the menu is TELEPORTED to `<body>`.

    Inside the strip it was a descendant of `overflow-x: auto`, so it was clipped
    to a 39px box it could not fit in, AND it enlarged that scroller's vertical
    overflow range until focusing an item scrolled the whole row out of frame.
    Neither is reachable from here. The cost of leaving is that this is no longer
    inside `role="group"` — which is why `isSortOwnNode` counts the menu, and why
    `aria-controls` matters more than usual: it is now the ONLY thing connecting
    the trigger to a menu in a different part of the document, and it is set only
    while the menu exists.

    Motion, not an instant swap (owner, 2026-11-08: «анимацию выдвижения, выбора
    и сворачивания … оч резкие, сделай их плавнее»). This used to open instantly,
    and the reason recorded here was screen-reader announcement timing. That risk
    is handled by the ARIA contract, not by refusing to animate: `role="menu"` /
    `aria-controls` are set the moment the element mounts (before the 180ms
    entrance finishes), and the focused item is the caller's own next-tick focus —
    a short opacity/transform transition neither delays the node nor hides it from
    the accessibility tree (it is never `display: none` / `visibility: hidden`).

    The motion is opacity + a 4px lift, so nothing reflows and the menu's `fixed`
    geometry (set inline by `placeSortMenu`) is untouched. Enter is 180ms, leave
    130ms, both gated in `SettingsToolbar.css`'s single reduced-motion block.
  -->
  <Teleport to="body">
    <Transition name="gv-sort-menu">
      <div
        v-if="sortOpen"
        :id="SORT_MENU_ID"
        :ref="setSortMenuEl"
        :style="sortMenuStyle"
        class="gv-menu"
        role="menu"
        :aria-label="t('mv.gallery.groupSort')"
      >
      <button
        v-for="(key, index) in SORT_KEYS"
        :key="key"
        :ref="(el) => setSortItemEl(el, index)"
        class="gv-btn gv-menu-item"
        type="button"
        role="menuitemradio"
        :data-value="key"
        :aria-checked="store.sort === key ? 'true' : 'false'"
        :tabindex="index === sortFocusIndex ? 0 : -1"
        @click="selectSort(key)"
        @keydown="onSortItemKeydown($event, index)"
      >{{ sortLabels[key] }}</button>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped src="./SettingsToolbar.css"></style>