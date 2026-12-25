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
// SINCE VARIANT B (2026-11-14) THE INTRINSIC WIDTH IS 1890, NOT ~1.3k: the seven
// inline axis captions and seven dividers cost 288px of chrome and ~150px of extra
// gap, measured live at 1440x900 against the same 1088 clip box. Everything above
// still holds — the row still scrolls, still never wraps, and now says how much is
// out of sight — but the deficit went 352 → 802px and the clipped controls 7 → 11 of
// 23. `.slim/deepwork/foundation/tb-measure.mjs` is the probe; the numbers and the
// trade-off are in the toolbar's report, not in this file.
//
// ── WHY `role="group"` PER GROUP AND `aria-pressed` PER TOGGLE ────────────────
// Each group is a single-select set rendered as buttons. `aria-pressed` is the
// reference's own vocabulary for exactly this (`GalleryToolbar.vue:74, 88, 112`),
// and it is what a screen reader reads the selection from.
//
// EXCEPTION, ITEM 5 — REVERSED 2026-11-14: the `sort` group WAS one button plus a
// `role="menu"` of `menuitemradio` entries. The owner deleted that shape by name
// («я предлагаю убрать выпадающее меню, потому что у нас будет новая фича для всех
// кнопок, где больше одной штуки»), so `sort` is a disclosure with the same
// `aria-pressed` pills as everything else, and the strip speaks ONE vocabulary
// again. `site` and `per-page` folded into the same mechanism. See
// `THE COLLAPSING GROUPS` for the interaction and the measurement behind it.
//
// ── WHY NOTHING IN THIS ROW FLOATS ANY MORE (measurement kept, 2026-11-14) ─────
// Until this pass the sort menu and the site fly-out were `<Teleport>`ed to
// `<body>` and placed `fixed` from the trigger's rect, because an in-flow panel
// inside `.gv-toolbar`'s `overflow-x: auto` clip box is not paintable. Measured in
// Chromium at 1440x900, an open menu had blanked the whole strip: the strip
// computed `overflow: auto / auto` in a 39px box, `scrollTop` was 73, and the row
// had been scrolled out of its own frame by the browser's reveal-the-focused-item
// behaviour.
//
// Two of the three causes are still defended against at their own layer, and the
// third no longer has a subject:
//   1. `overflow-y: hidden` on the strip (`SettingsToolbar.css`) — an undeclared
//      `overflow-y` next to `overflow-x: auto` COMPUTES to `auto` (CSS Overflow §3),
//      which is what made the strip a two-axis scrollport. Pinned by a suite.
//   2. Every `focus()` here still passes `{ preventScroll: true }`, because
//      focusing something outside the visible part of a scroller is what scrolls it
//      — and the unfolding pills can sit past the right edge at narrow widths.
//   3. The floating panel itself is GONE. Its content now lives inside the group as
//      a clipped cell that animates its own `max-width`, so the strip gains no
//      overflowing descendant, no stacking context and no `position: fixed` box, and
//      nothing is ever placed outside the row it belongs to.
//
// THE ONE THING THE OLD SHAPE COULD DO AND THIS ONE CANNOT: show more pills than
// the row has room for at once. At 1440x900 the whole set still overflows the row
// (see the cue below); an unfolded `site` group brings five pills back into it,
// which is why the overflow cue is measured on both ends of the animation rather
// than only at mount.

import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComponentPublicInstance } from 'vue'

import type { FolderFilter, KindFilter, PerPage, SiteFilter } from '../core/store/prefs'
import { INLINE_PRIORITY, resolveInlineTier } from '../core/toolbar-tiers'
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

/**
 * ── TWO HOME SHAPES, ONE OWNER OF THE SETTINGS (2026-11-25) ──────────────────
 * `strip` is the desktop row this component has always been: one line, scrolls,
 * drawn on the chrome silhouette. `sheet` is the phone's filter sheet: the SAME
 * groups, the SAME store actions and the SAME `per-page` group, laid out as
 * stacked labelled pill sets instead of a row.
 *
 * WHY A PROP AND NOT A SECOND COMPONENT. The accessibility floor pins that the
 * page size has exactly one owner in the source (`GalleryUiAccessibilityFloor`,
 * "page size: exactly one control, and it is the toolbar group"): no other file
 * may even name the setter. A mobile component that rebuilt these groups would
 * either duplicate that owner or lose the setting on a phone. So the mobile bar
 * mounts THIS component with `variant="sheet"` and the setting stays where it is.
 *
 * The sheet is only ever mounted on a phone, and the strip only ever above
 * 599.98px, so the two never coexist in the DOM and the `gv-expand-*` ids cannot
 * collide.
 */
const props = defineProps<{
  variant?: 'strip' | 'sheet'
}>()

const sheet = props.variant === 'sheet'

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
  /** The accessible name of the group. Never shortened by `caption`. */
  readonly label: string
  /**
   * The axis as it is WRITTEN IN THE ROW, before the group's first control
   * (variant B, owner 2026-11-14). Empty for a group whose single control already
   * says the axis out loud — see `tagged`.
   */
  readonly caption: string
  readonly options: readonly ToolbarOption[]
  /**
   * TRUE for the four groups that unfold in place (`folder`, `kind`'s neighbour
   * `site`, `sort`, `per-page`).
   * A collapsible group renders as ONE trigger carrying the axis and the current
   * value, plus the clipped cell its other pills travel in — see
   * `THE COLLAPSING GROUPS`. Everything else is a plain row of pills.
   */
  readonly collapsible?: boolean
  /** TRUE only for `site`: a set, so its trigger is a summary and every pill stays
   * offered, including the one the trigger is showing. */
  readonly multi?: boolean
  /** The current value as the trigger prints it (`All`, `Name`, `30`). */
  readonly value?: string
  /** The same value as machine data, for `data-value` — never the display string. */
  readonly rawValue?: string
  /** Full text of a multi-value selection, for the trigger's `title`. */
  readonly valueTitle?: string
}

const store = useGalleryStore()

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

/**
 * What a collapsed `site` trigger prints after its axis.
 *
 * `rule34 +1` rather than `rule34, danbooru`: the trigger is one pill in a row that
 * has no room for a list, and the `+n` form is language-neutral — no new catalogue
 * key, no word order to get wrong in either locale. The full set rides the trigger's
 * `title` for the pointer reader who hovers a `+1`.
 */
const siteValueLabel = computed<string>(() => {
  const picked = store.site === 'all' ? [] : store.site.split(',').map((s) => s.trim()).filter(Boolean)
  if (picked.length === 0) return t('mv.gallery.siteAll')
  // EVERY pick, comma-joined. It used to be `danbooru +1`, and the owner rejected
  // the counter on sight: a `+n` hides exactly the state this control exists to
  // show. Truncation, when the row runs out of room, is CSS's job on this string
  // (`.gv-trigger__value`, `text-overflow: ellipsis`) — the LAST name goes short,
  // never the list.
  return picked.join(', ')
})

/** The collapsed `per-page` trigger's value: the ladder's number, or the sentinel's word. */
const perPageValueLabel = computed<string>(() =>
  store.perPage === PER_PAGE_ALL ? t('mv.gallery.pageSizeAll') : String(store.perPage),
)

/**
 * What the collapsed `folder` trigger prints after its axis.
 *
 * EVERY selected value, comma-joined, and never a count (owner, 2026-11-14: he
 * screenshotted `FOLDER Gallery +1` and said «тут должно быть не +1, а ещё 1 выбор,
 * который был сделан»). A `+n` answers "how many others", which is not the question a
 * filter control is asked; the names are.
 *
 * THE PLAIN LABELS, without the endpoint's counts — `Gallery (610)` is worth its
 * width on a pill the reader is choosing between, and the collapsed trigger is
 * answering a different question. The counts are still on every pill.
 *
 * When the names do not fit, `.gv-trigger__value` truncates the string with an
 * ellipsis, which shortens the LAST name and leaves the earlier ones readable — the
 * behaviour the owner asked for by name. The trigger's `aria-label` is built from
 * this same string, BEFORE any CSS truncation, so a screen reader hears the full
 * list even when the last glyphs are clipped.
 */
const folderValueLabel = computed<string>(() => {
  const picked = store.folder === 'all' ? [] : store.folder.split(',').map((s) => s.trim()).filter(Boolean)
  if (picked.length === 0) return folderLabels.value.all
  return picked.map((key) => folderLabels.value[key as FolderFilter] ?? key).join(', ')
})

// ── THE GAP `All` HIDES (2026-11-26) ─────────────────────────────────────────
// `All` is «everything that is NOT comics» (owner, 2026-11-04), so the resting
// wall is 1329 of the library's 3017 rows and the pager's «45 pages» describes
// only that slice. The store publishes the difference as `coverage.hidden`
// (`useGallery.ts:508`), and until now nothing in the chrome said it: a reader
// could finish the last page and never learn that 1688 files sit behind one
// chip. This marker is that sentence, in its shortest honest form.
//
// WHY `+N` AND NOT `All · 1329 из 3017`. The two-number sentence costs ~90px of
// a 1088px strip at 1440x900 — a third of a trigger — and it repeats a total no
// other control on the row prints. `+1688` costs 53px and states exactly the
// number the `Comics` pill already carries in its own badge (`folderLabel`), so
// opening the folder set confirms the marker instead of introducing a second
// figure. The accessible name is the catalogue's word plus that number
// (`Комиксы +1688`), so nothing here is a numeral without a subject.
//
// THE GUARD IS WHAT MAKES IT HONEST. `coverage.hidden` is deliberately general
// (it is whatever the ACTIVE filters exclude, not «comics»), and the sidebar's
// tag chips are CLIENT-side, so a tag filter would inflate it with non-comics
// rows that pressing `Comics` would not reveal. The marker therefore renders
// only while the hidden set is EXACTLY the population the endpoint advertises —
// `hidden === folderCounts.comics` — and no filter that could widen it is on.
// The number is still the store's; this equality is a validity check, never a
// second count.
const hiddenByAll = computed<number>(() => {
  const { hidden } = store.coverage
  const comics = store.folderCounts['comics'] ?? 0
  if (hidden <= 0 || comics <= 0 || hidden !== comics) return 0
  if (store.folder !== 'all' || store.site !== 'all' || store.kind !== 'all' || store.taggedOnly) return 0
  return hidden
})

/** The marker's accessible name — the visible `+N` is a substring, so 2.5.3 holds. */
const hiddenByAllLabel = computed<string>(() => `${t('mv.gallery.folderComics')} +${hiddenByAll.value}`)

/**
 * The SAME press the `Comics` pill performs (`store.toggleFolder('comics')` from
 * `all`), spelled as `setFolder` because that is the one call whose result does
 * not depend on the current CSV: the marker is a shortcut to the comics SET, not
 * a toggle. The trigger takes focus back because the marker is about to leave
 * the row (`hiddenByAll` drops to 0) and focus would otherwise fall to `<body>`.
 */
function showComics(): void {
  if (hiddenByAll.value === 0) return
  store.setFolder('comics')
  void nextTick(() => triggerNode('folder')?.focus({ preventScroll: true }))
}

// ── THE ORDER (owner, 2026-11-14) ────────────────────────────────────────────
// «Densité, Per page, Sort, Grid я бы в самый конец убрал… поставил Folder по
// центру, Kind как сейчас, и вот этот выдвигающий сайт».
//
//   FOLDER · KIND · SITE · TAGGED                — WHICH rows the wall holds
//   SORT · GRID · [FIT] · DENSITY · PER PAGE    — HOW those rows are drawn
//
// Two moves and no third one. The four CONTENT filters came to the head and kept
// their internal order (`kind` before `site` is the 2026-11-10 measurement that a
// filter nobody can reach does not exist); the four VIEW controls went to the
// tail, where `density` is deliberately the last of them — it is the one the
// owner named first out of the way, and the one whose effect is a column width,
// i.e. the last thing a reader wants to retune while choosing what to look at.
// A content filter appended AFTER the page size would break that reading, which
// is the rule `GallerySortMenu.test.ts` pins by name.
//
// `fit` did NOT move relative to `grid`: it exists only in Fixed mode and is a
// property OF the fixed grid, so the two can never be separated by a group that
// would then sit between a control and the thing it configures.
//
// WHAT FOLDING DID TO THE ROW'S WIDTH, in the order it happened. `site` went first
// (owner, 2026-11-14): its pills were `All` plus one per `siteCounts` key, 566px of
// a 1088px strip at 1440x900, which is why the tail was unreachable. `sort` and
// `per-page` followed with the same mechanism. `folder` came LAST and it is the
// biggest single win in the row — see the group itself, where the reversal of the
// owner's earlier «folder остаётся простой» is recorded.
const groups = computed<readonly ToolbarGroup[]>(() => {
  // ── WHICH ROWS ─────────────────────────────────────────────────────────────
  const folder: ToolbarGroup = {
    key: 'folder',
    label: t('mv.gallery.groupFolder'),
    caption: t('mv.gallery.groupFolder'),
    // ── COLLAPSIBLE SINCE 2026-11-14, AND THE REVERSAL IS DELIBERATE ────────
    // Until this round `folder` was the one group the owner had explicitly told to
    // stay plain — «Folder остаётся простой, четыре значения помещаются». That is
    // now REVERSED by him («давай folder тоже спрячем»), and the reason the earlier
    // call did not hold is a measurement, not a change of mind: with eight groups on
    // one row, `folder` alone was **438px of the 1088px strip at 1440x900** — 40% of
    // the row for a filter most readers set once. It is the fourth collapsible group
    // and the highest-value one.
    //
    // `multi`, like `site`: `store.toggleFolder` toggles a CSV, the trigger
    // summarises it, and every pill stays offered (including `All`).
    //
    // THE COUNTS STAY IN THE PILLS AND OUT OF THE TRIGGER: `Gallery (610)` is worth
    // a pill's width when the reader is CHOOSING, and is exactly the 140px that
    // would put the collapsed row back over the clip box if the trigger carried it.
    // The trigger prints the plain axis value (`FOLDER All`), which is what a
    // collapsed control has to answer; the counts arrive with the set.
    collapsible: true,
    multi: true,
    value: folderValueLabel.value,
    rawValue: store.folder,
    valueTitle: store.folder === 'all'
      ? undefined
      : store.folder.split(',').filter(Boolean).map((f) => folderLabels.value[f as FolderFilter]).join(', '),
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
    options: FOLDER_FILTERS.map((value: FolderFilter) => ({
      value,
      label: folderLabel(value),
      pressed: value === 'all'
        ? store.folder === 'all'
        : store.folder !== 'all' && store.folder.split(',').includes(value),
      select: () => store.toggleFolder(value),
    })),
  }

  const kind: ToolbarGroup = {
    key: 'kind',
    // «Type» / «Тип» since 2026-11-14 (owner). `Kind` is not a word a reader
    // reaches for, and it collided with `content_class` — the column that is not
    // this axis. The value set is unchanged (`KIND_FILTERS`), only its name is.
    label: t('mv.gallery.groupKind'),
    caption: t('mv.gallery.groupKind'),
    // Placed BEFORE the site group, and it kept that position through the
    // 2026-11-14 reorder. Measured at 1440x900 on the OLD strip: ten site pills
    // filled the row first, so the three kind buttons sat at x=1439..1526 — one
    // pixel of `Real` on screen and the rest past the right edge. A filter the
    // reader cannot reach is a filter that does not exist.
    //
    // It filters CLIENT-SIDE over the whole collection the gallery already
    // holds (`core/data/media.ts` fetches everything once), and `All` is a
    // value of the setting, not a toggled-off state — three mutually
    // exclusive values, one button each.
    options: KIND_FILTERS.map((value: KindFilter) => ({
      value,
      label: kindLabels.value[value],
      pressed: store.kind === value,
      select: () => store.setKind(value),
    })),
  }

  const site: ToolbarGroup = {
    key: 'site',
    label: t('mv.gallery.groupSite'),
    // NO STANDALONE CAPTION, because the axis moved INTO the control: an unfolded
    // group is one trigger that prints `SITE All` and unfolds the pills to its
    // right, so a `SITE` span in front of a control already carrying the word would
    // be the same word twice in 78px (see `THE COLLAPSING GROUPS`).
    //
    // MULTI, and that is the one structural difference from `sort` and `per-page`:
    // `store.toggleSite` writes a CSV, the trigger summarises it (`rule34 +1`) and
    // so EVERY pill stays offered — including `All`, which is a real choice here
    // and not a value the trigger is already showing.
    caption: t('mv.gallery.groupSite'),
    collapsible: true,
    multi: true,
    value: siteValueLabel.value,
    rawValue: store.site,
    valueTitle: store.site === 'all' ? undefined : store.site.split(',').filter(Boolean).join(', '),
    options: siteKeys.value.map((value: SiteFilter) => ({
      value,
      label: value === 'all' ? t('mv.gallery.siteAll') : value,
      pressed: value === 'all'
        ? store.site === 'all'
        : store.site !== 'all' && store.site.split(',').includes(value),
      select: () => store.toggleSite(value),
    })),
  }

  const tagged: ToolbarGroup = {
    key: 'tagged',
    label: t('mv.gallery.groupTagged'),
    // NO CAPTION: its single control is labelled `Tagged`, which IS the axis
    // name. A `TAG FILTER` caption in front of it would be the same words twice.
    caption: '',
    // ONE button, not a pair. This is a BOOLEAN — the backend's `?tagged=1`
    // (`media_gallery.py:141`) — so an "All / Tagged" set would offer a value the
    // setting does not have, and two buttons for a flag is the one shape a
    // toggle button cannot honestly wear. `aria-pressed` carries the state, the
    // same vocabulary every other group on this strip uses.
    //
    // LAST of the content filters (owner, 2026-11-14) and still last: it sits
    // after `site` and closes the run that decides WHICH rows are drawn.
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
  }

  // ── HOW THOSE ROWS ARE DRAWN ───────────────────────────────────────────────
  const sort: ToolbarGroup = {
    // ITEM 5 (owner, 2026-10-14) and REVERSED ON ITS MECHANISM (owner,
    // 2026-11-14: «я предлагаю убрать выпадающее меню, потому что у нас будет
    // новая фича для всех кнопок, где больше одной штуки»). The claim that
    // survives is the owner's: the sort control is ONE button showing the current
    // value, never three buttons at rest. What changed is where the other values
    // live — they are PILLS unfolding to the right of the trigger, exactly like
    // `site` and `per-page`, not a `<Teleport>`ed `role="menu"`.
    //
    // So this group has real OPTIONS again, and the selection is back on
    // `aria-pressed`, the vocabulary every other group speaks: there is no menu
    // left to promise `menuitemradio`.
    //
    // A single value, so the unfolded set is the values it is NOT (`visibleOptions`):
    // `SORT Name` unfolds to `Newest first` / `Oldest first`, and picking one folds
    // the group with focus back on the trigger.
    key: 'sort',
    label: t('mv.gallery.groupSort'),
    caption: t('mv.gallery.groupSort'),
    collapsible: true,
    value: sortLabels.value[store.sort],
    rawValue: store.sort,
    options: SORT_KEYS.map((value: SortKey) => ({
      value,
      label: sortLabels.value[value],
      pressed: store.sort === value,
      select: () => store.setSort(value),
    })),
  }

  const grid: ToolbarGroup = {
    key: 'grid',
    label: t('mv.gallery.groupGrid'),
    caption: t('mv.gallery.groupGrid'),
    options: GRID_MODES.map((value: GridMode) => ({
      value,
      label: gridLabels.value[value],
      pressed: store.gridMode === value,
      select: () => store.setGridMode(value),
    })),
  }

  const density: ToolbarGroup = {
    key: 'density',
    // «Tile size» / «Размер плитки» since 2026-11-14 (owner: «Непонятно»). The
    // group never set a density — it sets the target WIDTH of a tile
    // (`DENSITY_TARGET_WIDTH` S 160 / M 220 / L 300), and `density` is a name
    // borrowed from the JPEG of the wall rather than from what the reader does.
    // The VALUES are untouched: `S` / `M` / `L` still map to those three widths,
    // `store.setDensity` still writes the numeric string to
    // `mediavault_thumb_size`, and `title` still prints the pixel target.
    label: t('mv.gallery.groupDensity'),
    caption: t('mv.gallery.groupDensity'),
    options: DENSITIES.map((value: Density) => ({
      value,
      label: value.toUpperCase(),
      pressed: store.density === value,
      select: () => store.setDensity(value),
      // J2's target, read from the store's own table — never a second literal map.
      title: t('mv.gallery.densityTargetTitle', {
        density: value.toUpperCase(),
        width: DENSITY_TARGET_WIDTH[value],
      }),
    })),
  }

  const perPage: ToolbarGroup = {
    key: 'per-page',
    // The label is a CATALOGUE KEY now (2026-11-14): it used to be the literal
    // `Items per page`, which rendered in English inside the Russian build — the
    // one toolbar string this pass had deliberately left alone, and the owner
    // asked for «На странице» by name. `GalleryUiAccessibilityFloor` pins this
    // exact source line, so the pin moved with it.
    label: t('mv.gallery.groupPerPageLong'),
    // The WRITTEN axis is `Per page` (`groupPerPage`), and it is deliberately
    // shorter than the announced one: at 11px/.09em uppercase `ITEMS PER PAGE`
    // alone costs more than the whole `tagged` group. It rides the trigger, whose
    // accessible name is the LONG form, so nothing a screen reader hears is
    // shortened. What the eye needs is only «what are these numbers».
    caption: t('mv.gallery.groupPerPage'),
    // COLLAPSIBLE since 2026-11-14, and it is the group the owner named second
    // («то же самое надо сделать с PerPage»). Four values on a resting row that
    // show one — 30 — 224px of the strip for one number.
    collapsible: true,
    value: perPageValueLabel.value,
    rawValue: String(store.perPage),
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
  }

  const listed: ToolbarGroup[] = [folder, kind, site, tagged, sort, grid]

  // Fit exists ONLY in Fixed mode: `use-grid-layout.ts:139-150` — Fixed cells are
  // square by construction, and `object-fit` is the only thing `fit` can reach. In
  // Masonry every tile is `cover` and a Cover/Contain switch would be two settings
  // that render identically, which is a lie told by a control.
  if (store.gridMode === 'fixed') {
    listed.push({
      key: 'fit',
      label: t('mv.gallery.groupFit'),
      caption: t('mv.gallery.groupFit'),
      options: FITS.map((value: Fit) => ({
        value,
        label: fitLabels.value[value],
        pressed: store.fit === value,
        select: () => store.setFit(value),
      })),
    })
  }

  listed.push(density, perPage)

  return listed
})

// ── THE COLLAPSING GROUPS (owner, 2026-11-14, replacing both fly-outs) ────────
// «нажимаю на кнопку "сайт", и у меня не снизу вылетает такой блок, а у меня
// справа вот эти кнопочки появляются в тулбаре… можно не нажимать, а наводить…
// но у меня ноутбук с сенсорным экраном, так что это не будет нормально
// работать с сенсором. Поэтому две вещи: нажатие на кнопку — вылетают сайты, и
// наведение — вылетают вправо эти пилсы, закрепляется, красивая анимация.»
//
// So an expandable group is ONE control that prints its axis and its current value
// (`SITE All`, `PER PAGE 30`, `SORT Name`) and, on hover or on press, unfolds its
// other pills TO THE RIGHT, in the same row: the row reflows, nothing is overlaid,
// nothing drops below. What it replaced — a `<Teleport>`ed panel hanging under the
// strip — was wrong on first contact for a reason the mockups never showed: a block
// appearing BELOW the row is not «вылетают вправо», and on a touchscreen it is a
// popup that a finger cannot dismiss by moving away.
//
// ── WHY THIS IS ALSO THE WIDTH FIX ──────────────────────────────────────────
// Measured at 1440x900 on the round before this mechanism: 1890px of content in a
// 1088px box, 11 of 23 controls clipped. FOUR of those groups are SETS nobody reads
// at rest — four folder pills with server counts, five site pills, four page sizes,
// three sorts — and they cost the row over 1100px while saying one value each.
// Collapsed they cost one trigger each; the reader opens the one they want, and the
// numbers are in the report.
//
// ── ONE OPEN AT A TIME ──────────────────────────────────────────────────────
// `expandedKey` is a single key, not a set. Two unfolded groups would put the row
// back past the clip box, and the reader would be reaching through a scroll for
// the second one — the defect this whole pass exists to close.
//
// ── HOVER AND TAP ARE TWO DIFFERENT GESTURES ────────────────────────────────
// Hover expands only when BOTH hold: the media query
// `(hover: hover) and (pointer: fine)` matches, AND the event's own
// `pointerType === 'mouse'`. The second test is not redundant. A hybrid laptop —
// the owner's — reports that media query as TRUE, because the MOUSE is its primary
// pointer, and a finger still fires `pointerenter`; without `pointerType` a tap
// would hover-expand and then never hover-leave, which is exactly the "stuck open"
// the owner is worried about. With it, a finger only ever takes the click path.
//
// A press PINS (`pinnedKey`); hover-open is provisional. Leaving the group
// collapses a hover-open group and leaves a pressed one alone — that is the
// «закрепляется» in the owner's sentence — and a second press, Escape, a press
// outside, or focus leaving the group collapses it. A press on a group that is
// ALREADY hover-open pins it rather than closing it, because the pointer is still
// on the control the reader just pressed.
//
// ── THE ANIMATION, AND WHY `max-width` IS MEASURED ──────────────────────────
// The cell is `overflow: clip; max-width: 0` while closed and animates to its
// MEASURED content width over 280ms (`--gv-expand-w`, written per group from
// `measureExpandWidths`). The usual `max-width: 9999px` interpolation would spend
// its first 4% doing all of the visible movement — for a 372px cell that is a
// ~26ms jump, worse than no animation — so the target is the real width, read from
// the cell's own `scrollWidth` and re-read whenever `groups` changes (the site
// list arriving, a sort chosen, a locale switch).
//
// The BOX's ramp is monotone and the SPRING lives on the pills' transform
// (`SettingsToolbar.css`, "THE JELLY LIVES HERE"): an overshooting `max-width`
// either pushes every group to its right or, closing, is clamped at 0 — which is a
// snap. Measured frame by frame, a press moves the row no further than its target
// (`layoutJitterPx 0`) and raises the strip's `scrollWidth` no higher than its
// settled value, so the overflow cue cannot be tripped by the bounce.
//
// THE TRIGGER'S WIDTH NEVER MOVES. It is a SIBLING of the cell, not its parent, so
// nothing inside the trigger shifts and the axis caption above the pills stays put;
// only the groups AFTER the open one travel, which is the reflow the owner asked
// for and the reason the pills may not be `position: absolute`.
//
// `visibility: hidden` (delayed by the transition's own duration on the way out)
// keeps a collapsed set out of the accessibility tree and out of the tab order;
// `aria-expanded` + `aria-controls` are the announced half of the same fact, and
// `aria-controls` is written only while the cell is open, so it can never dangle.

/** The four groups that unfold. Everything else is a plain pill row. */
type CollapsibleKey = 'folder' | 'site' | 'sort' | 'per-page'

const expandedKey = ref<CollapsibleKey | null>(null)
/** Set by a CLICK/TAP. A hover-opened group collapses when the pointer leaves. */
const pinnedKey = ref<CollapsibleKey | null>(null)
/** Natural width of each unfolding cell, in px — the `max-width` target. */
const expandWidths = ref<Readonly<Record<string, number>>>({})
/** The side each set last opened on — `[data-side]` drives the absolute anchor and slide. */
const expandSides = ref<Readonly<Record<string, 'right' | 'left'>>>({})
/** Which side the currently open set is unfolding on. */
const expandedSide = ref<'right' | 'left'>('right')
/** How far the row's neighbours travel to open room — the measured cell width. */
const expandShift = ref(0)
/** The strip's own gap (`SettingsToolbar.css`: `.gv-group { gap: 4px }`). */
const GROUP_GAP = 4
/** `(hover: hover) and (pointer: fine)` — half of the hover gate; the other half
 * is the event's `pointerType`, argued above. */
const hoverCapable = ref(false)

let hoverQuery: MediaQueryList | null = null
const HOVER_QUERY = '(hover: hover) and (pointer: fine)'

function isExpanded(key: string): boolean {
  return expandedKey.value === key
}

/** The cell's id, for `aria-controls`. One toolbar per screen, so a key is unique. */
function expandId(key: string): string {
  return `gv-expand-${key}`
}

function groupNode(key: string): HTMLElement | null {
  return stripEl.value?.querySelector<HTMLElement>(`.gv-group[data-group="${key}"]`) ?? null
}

function triggerNode(key: string): HTMLButtonElement | null {
  return groupNode(key)?.querySelector<HTMLButtonElement>('.gv-trigger') ?? null
}

function firstPill(key: string): HTMLButtonElement | null {
  return groupNode(key)?.querySelector<HTMLButtonElement>('.gv-expand .gv-btn') ?? null
}

function openGroup(key: string, pin: boolean): void {
  const target = key as CollapsibleKey
  if (expandedKey.value !== target) {
    placeExpanded(target)
    expandedKey.value = target
    // Hovering a NEW group drops the previous group's pin with it: only one
    // group is open, so a pin that outlived its own expansion would be a trap
    // for the next pointerleave.
    pinnedKey.value = pin ? target : null
    return
  }
  if (pin && pinnedKey.value !== target) {
    pinnedKey.value = target
  }
}

/**
 * ── ANCHORED, BIDIRECTIONAL EXPANSION (owner, 2026-12-26) ───────────────────
 * The old interaction expanded to the right and then SCROLLED the strip so the
 * pills could be seen (`revealCell`). That moved the trigger out from under the
 * pointer — the owner's complaint on a 16:9 laptop — and the wheel scroll was a
 * crutch for the same defect. This replaces it: the trigger never moves.
 *
 * Both sides use the SAME mechanism: the cell is taken out of the row's flow
 * (`position: absolute` anchored to the group's left or right edge), so opening it
 * changes no layout width and cannot reflow a centred row. The room is opened with
 * a transform on the neighbours:
 *   · `right` — the cell starts after the group's own 4px padding; every sibling
 *     to the right shifts right by the cell width;
 *   · `left`  — the cell is anchored to the group's left edge; every sibling to
 *     the left shifts left by the cell width.
 * The trigger, the strip's centring and the opposite side's geometry are untouched.
 *
 * The side is chosen from measured space: right if the whole cell fits before the
 * visible right edge (the sticky cue's width is reserved), else left if it fits
 * there, else whichever side has more room — the trigger still never moves and the
 * overflow is clipped at the strip's edge.
 */
function placeExpanded(key: CollapsibleKey): void {
  measureExpandWidths()
  const strip = stripEl.value
  const trigger = triggerNode(key)
  const width = expandWidths.value[key] ?? 0
  let side: 'right' | 'left' = 'right'
  if (strip !== null && trigger !== null && width > 0 && strip.clientWidth > 0) {
    const stripRect = strip.getBoundingClientRect()
    const cue = strip.querySelector<HTMLElement>('.gv-scroll-cue')
    const cueWidth = cue === null ? 0 : cue.getBoundingClientRect().width
    const visibleLeft = stripRect.left + strip.clientLeft
    const visibleRight = visibleLeft + strip.clientWidth - cueWidth
    const rect = trigger.getBoundingClientRect()
    // Right: 4px group padding + the measured cell. Left: the cell ends at the
    // group's left edge, so there is no external gap to account for.
    const rightSpace = visibleRight - (rect.right + GROUP_GAP)
    const leftSpace = rect.left - visibleLeft
    if (rightSpace >= width) {
      side = 'right'
    } else if (leftSpace >= width) {
      side = 'left'
    } else {
      side = rightSpace >= leftSpace ? 'right' : 'left'
    }
  }
  expandedSide.value = side
  expandShift.value = width
  expandSides.value = { ...expandSides.value, [key]: side }
}

/** The side a group's cell is positioned on; defaults to the resting right side. */
function sideOf(key: string): 'right' | 'left' {
  return expandSides.value[key] ?? 'right'
}

/**
 * Collapse, and hand focus back to the trigger when the reader was inside the set.
 *
 * `returnFocus` matters because the pills STAY MOUNTED (they are measured and
 * clipped, not unmounted): without it, collapsing while a pill has focus would
 * leave the focus ring on a hidden control and the next Tab would start from
 * somewhere invisible.
 */
function collapseGroup(key: string, returnFocus: boolean): void {
  if (expandedKey.value !== key) return
  expandedKey.value = null
  pinnedKey.value = null
  expandShift.value = 0
  if (returnFocus) triggerNode(key)?.focus({ preventScroll: true })
}

function toggleGroup(key: string): void {
  if (expandedKey.value === key && pinnedKey.value === key) {
    collapseGroup(key, false)
    return
  }
  openGroup(key, true)
}

function onGroupPointerEnter(event: PointerEvent, key: string): void {
  if (!hoverCapable.value) return
  if (event.pointerType !== 'mouse') return
  openGroup(key, false)
}

function onGroupPointerLeave(key: string): void {
  if (pinnedKey.value === key) return
  collapseGroup(key, false)
}

function isSpaceKey(key: string): boolean {
  return key === ' ' || key === 'Spacebar'
}

/** `Enter`/`Space` toggle, `ArrowDown`/`ArrowRight` open and step into the pills,
 * `Escape` is handled once for the whole strip (see `onStripKeydown`). */
function onTriggerKeydown(event: KeyboardEvent, key: string): void {
  const { key: pressed } = event
  if (pressed === 'Enter' || isSpaceKey(pressed)) {
    // Space would page the strip's scroll container; the click is prevented too.
    event.preventDefault()
    toggleGroup(key)
    return
  }
  if (pressed === 'ArrowDown' || pressed === 'ArrowRight') {
    event.preventDefault()
    openGroup(key, true)
    void nextTick(() => firstPill(key)?.focus({ preventScroll: true }))
  }
}

/**
 * A pick. `folder` and `site` are SETS (`store.toggleFolder` / `store.toggleSite`
 * over a CSV) so they stay open: closing on the first pick would make a second
 * value a re-open. `sort` and `per-page` are one value each, so the pick answers the
 * question, the trigger starts printing it, and the group folds — with focus handed
 * to the trigger, because the pill the reader pressed is about to become invisible.
 */
function selectOption(group: ToolbarGroup, option: ToolbarOption): void {
  option.select()
  if (group.collapsible === true && group.multi !== true) collapseGroup(group.key, true)
}

/** One Escape for the whole strip: focus returns to the trigger of the open group. */
function onStripKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  const key = expandedKey.value
  if (key === null) return
  event.preventDefault()
  collapseGroup(key, true)
}

/** Focus leaving the group collapses it, pressed or not — the menu contract this
 * replaces had the same rule, and it is what makes Tab a way OUT of a disclosure. */
function onGroupFocusOut(event: FocusEvent, key: string): void {
  if (!isExpanded(key)) return
  const next = event.relatedTarget as Node | null
  if (next !== null && groupNode(key)?.contains(next) === true) return
  collapseGroup(key, false)
}

/** Pointer dismissal. A press inside the open group is the group's own business. */
function onDocumentPointerDown(event: PointerEvent): void {
  const key = expandedKey.value
  if (key === null) return
  if (groupNode(key)?.contains(event.target as Node) === true) return
  collapseGroup(key, false)
}

/**
 * The pills a group shows when it unfolds.
 *
 * A SINGLE-VALUE group shows the values it is NOT: its trigger already prints the
 * current one (`SORT Name` → `Newest first` `Oldest first`), so rendering `Name`
 * again would offer the reader a button whose only effect is to be already true.
 * A MULTI-VALUE group (`folder`, `site`) shows the whole set, because its trigger
 * is a SUMMARY (`Folder: Gallery +1`, `Site: rule34 +1`) rather than one of the
 * values, and `All` is a real choice that has to stay reachable.
 */
function visibleOptions(group: ToolbarGroup): readonly ToolbarOption[] {
  return group.multi === true ? group.options : group.options.filter((option) => !option.pressed)
}

/**
 * Read each unfolding cell's natural width, off the DOM, in one pass.
 *
 * Never off a hard-coded table: a site list is the server's `GROUP BY source_site`,
 * the sort labels come from the catalogue, and `per-page` gains/loses the `All`
 * sentinel with the store — three lists that change for three unrelated reasons, so
 * the only honest measurement is the rendered one.
 *
 * A closed cell still has a layout: `max-width: 0` does not collapse its CONTENT,
 * so the inner row keeps its scroll width — which is exactly the number the
 * `max-width` transition needs, and the reason the lock is `overflow: hidden`
 * rather than `display: none`.
 */
function measureExpandWidths(): void {
  const strip = stripEl.value
  if (strip === null) return
  const next: Record<string, number> = {}
  let changed = false
  for (const group of strip.querySelectorAll<HTMLElement>('.gv-group[data-collapsible="true"]')) {
    const key = group.dataset['group']
    const inner = group.querySelector<HTMLElement>('.gv-expand__inner')
    if (key === undefined || inner === null) continue
    const width = Math.ceil(inner.scrollWidth)
    next[key] = width
    if (expandWidths.value[key] !== width) changed = true
  }
  for (const key of Object.keys(expandWidths.value)) {
    if (next[key] === undefined) changed = true
  }
  if (changed) expandWidths.value = next
}

/** The `max-width` target a closed cell animates towards. */
function expandWidth(key: string): string {
  return `${expandWidths.value[key] ?? 0}px`
}

// ── THE INLINE TIERS (owner, 2026-11-18: «у меня монитор 21:9… можно открыть
// и сорт, и page») ────────────────────────────────────────────────────────────
// The collapsing groups above are the answer to ONE width — 1440x900 with the
// sidebar open, where four collapsed triggers were the only way to keep the row
// on screen. On a 21:9 monitor the same strip has ~2.5× the room, and collapsing
// there HIDES sets the row can afford to show. So the strip now decides, from
// the width it ACTUALLY HAS, how many of the four sets render as plain pill rows
// (`kind`'s shape: caption, every value, `aria-pressed`) instead of disclosures.
//
// The decision is MEASURED, NEVER SNIFFED: no `window.innerWidth` — banned
// project-wide and asserted absent by 12 suites — and no media query, because
// the strip's width is not the window's width (the sidebar takes its share).
// The tier comes from `resolveInlineTier` (`core/toolbar-tiers.ts`, pure, unit
// tested without layout) fed with the strip's client box and the MEASURED
// intrinsic width of each group in BOTH shapes. The measurement is the RAIL
// rendered at the end of the strip: the four sets, flat AND collapsed, inside a
// 0×0 `overflow: hidden` box that takes no part in the row, re-read on the same
// triggers every other measurement here already trusts (`groups`, the
// `ResizeObserver`, the webfont).
//
// Everything about a flat set is the flat path this file already ships — all
// options as pills, the axis caption in front of them, the plate on the pressed
// one, the first pill naming the axis. No third shape was invented, and no
// `<select>` came back: the owner deleted the sort dropdown by name
// (2026-11-14) and the flat pill row is exactly the shape he kept.
//
// UNFOLDING NEVER MAKES A SECOND ROW OR A SCROLL: the upgrade step needs
// `TIER_SLACK_PX` of measured headroom and the downgrade fires on the first
// pixel of overflow, so the row is either in the tier it fits in or the one
// below — never between them.

/** How many of `INLINE_PRIORITY` are flat right now — the tier. */
const inlineTier = ref(0)
/** Measured natural width of each set rendered FLAT (the rail's pill rows). */
const flatWidths = ref<Readonly<Record<string, number>>>({})
/** Measured natural width of each set rendered COLLAPSED (the rail's triggers). */
const triggerWidths = ref<Readonly<Record<string, number>>>({})
/**
 * The measured width of the part that never changes shape — the flat groups,
 * the dividers, the gaps. Solved from the LIVE row (its measured content span
 * minus the measured current shapes of the four sets) rather than rendered a
 * second time, so one row render answers for every tier. Re-solved only while
 * nothing is expanded: an open cell replaces its trigger's footprint and would
 * poison the equation.
 */
const baseWidth = ref(0)

/** The keys that are flat at the current tier. */
const inlineKeys = computed<ReadonlySet<string>>(
  () => new Set(INLINE_PRIORITY.slice(0, inlineTier.value)),
)

function isInline(key: string): boolean {
  return inlineKeys.value.has(key)
}

/** A collapsible group that still renders its disclosure at this tier. */
function isDisclosure(group: ToolbarGroup): boolean {
  // The sheet has no tier and no clip box: it shows every option of every group
  // as a flat pill set, exactly as the frame's sheet does. `sheet` first, so a
  // stored `expandedKey` can never leave a trigger standing in a sheet.
  if (sheet) return false
  return group.collapsible === true && !isInline(group.key)
}

/** The sets the rail prices — every collapsible group, in the row's own order. */
const railGroups = computed<readonly ToolbarGroup[]>(() =>
  groups.value.filter((group) => group.collapsible === true),
)

/**
 * The ONE group that is expanded — but only while it is still a disclosure.
 * A set that flattens while its cell is open loses its trigger in that same
 * render; publishing `data-expanded-group` for a group without a trigger would
 * announce an expansion that no longer exists. The stale state itself is
 * dropped in `measureInlineTier`, on the tick after.
 */
const expandedGroupKey = computed<CollapsibleKey | null>(() => {
  const key = expandedKey.value
  if (key === null || isInline(key)) return null
  return key
})

/** Natural width of an element, rounded UP — the rail, never a table. */
function measuredWidth(el: HTMLElement | null): number {
  if (el === null) return 0
  return Math.ceil(el.getBoundingClientRect().width)
}

function railGroupNode(key: string): HTMLElement | null {
  return stripEl.value?.querySelector<HTMLElement>(
    `.gv-measure__group[data-measure-flat="${key}"]`,
  ) ?? null
}

function railTriggerNode(key: string): HTMLElement | null {
  return stripEl.value?.querySelector<HTMLElement>(
    `.gv-measure__trigger[data-measure-trigger="${key}"]`,
  ) ?? null
}

/**
 * The rail's measurements, and whether they can be believed at all.
 *
 * happy-dom has no layout engine: every rect there is 0, and a 0-width "flat
 * sort" would look infinitely cheap to the tier arithmetic — the strip would go
 * flat while carrying nothing. So a pass with any zero-width part is DISCARDED
 * and the tier holds where it is. That is also the first paint's behaviour: the
 * rail renders with the strip and is measured on the tick after mount, never
 * before there is something to read.
 */
function measureRail(): {
  flats: Record<string, number>
  triggers: Record<string, number>
  usable: boolean
} {
  const flats: Record<string, number> = {}
  const triggers: Record<string, number> = {}
  let usable = true
  for (const key of INLINE_PRIORITY) {
    const flat = measuredWidth(railGroupNode(key))
    const trigger = measuredWidth(railTriggerNode(key))
    flats[key] = flat
    triggers[key] = trigger
    if (flat <= 0 || trigger <= 0) usable = false
  }
  return { flats, triggers, usable }
}

/**
 * The strip's own content span, measured off the row's first and last children.
 *
 * `scrollWidth` cannot do this: it is `max(content, client)`, so a row that
 * FITS reports the client width and the solved base would drift. First-to-last
 * is exact whether the row is centred (`justify-content: safe center` moves
 * both edges equally) or scrolled (both edges move by `scrollLeft`).
 *
 * The rail and the cue are excluded: the rail is out of flow, and the cue is
 * the row's own affordance rather than its content — the same subtraction
 * `measureStripOverflow` already makes for the same reason.
 */
function contentSpanPx(strip: HTMLElement): number {
  let first: Element | null = null
  let last: Element | null = null
  // `Array.from`, not `for…of`: the live DOM's `HTMLCollection` is iterable, but
  // the suite DOM is not guaranteed to implement the iterator, and this runs in
  // every environment the component mounts in.
  for (const child of Array.from(strip.children)) {
    const el = child as HTMLElement
    if (el.hasAttribute('data-measure-rail')) continue
    if (el.classList.contains('gv-scroll-cue')) continue
    if (first === null) first = el
    last = el
  }
  if (first === null || last === null) return 0
  return last.getBoundingClientRect().right - first.getBoundingClientRect().left
}

/** The strip's client box minus its own horizontal inset — the room the row lays out in. */
function availableWidthPx(strip: HTMLElement): number {
  const style = getComputedStyle(strip)
  const left = Number.parseFloat(style.paddingLeft)
  const right = Number.parseFloat(style.paddingRight)
  const padLeft = Number.isFinite(left) ? left : 0
  const padRight = Number.isFinite(right) ? right : 0
  return strip.clientWidth - padLeft - padRight
}

/**
 * One measurement pass: rail widths, the solved base, and the tier decision.
 *
 * The base is solved from the LIVE row against its CURRENT composition — the
 * four sets' shapes as rendered right now — so one render answers for every
 * tier: `base = span − Σ (current shape widths)`. It is skipped while a cell is
 * open, where the live span includes the unfolded set and the equation would be
 * wrong; the previous base holds until the collapse re-measures.
 *
 * The decision runs on every pass but acts only when the verdict differs, and
 * the verdict is stable by construction (`resolveInlineTier`'s header), so the
 * watch this feeds cannot loop.
 */
function measureInlineTier(): void {
  const strip = stripEl.value
  if (strip === null) return
  const rail = measureRail()
  if (!rail.usable) return
  if (expandedKey.value === null) {
    const span = contentSpanPx(strip)
    if (span > 0) {
      let known = 0
      for (const key of INLINE_PRIORITY) {
        known += isInline(key) ? rail.flats[key] ?? 0 : rail.triggers[key] ?? 0
      }
      baseWidth.value = span - known
    }
  }
  flatWidths.value = rail.flats
  triggerWidths.value = rail.triggers
  const next = resolveInlineTier({
    availablePx: availableWidthPx(strip),
    flatPx: rail.flats,
    triggerPx: rail.triggers,
    basePx: baseWidth.value,
    currentTier: inlineTier.value,
  })
  if (next === inlineTier.value) return
  inlineTier.value = next
  // A set that flattens while open loses its trigger in this render; the stale
  // disclosure state is dropped with it (see `expandedGroupKey`).
  if (expandedKey.value !== null && isInline(expandedKey.value)) {
    expandedKey.value = null
    pinnedKey.value = null
  }
}

/**
 * The transition finishing is the only event that tells the overflow cue the row
 * has stopped moving, so the count it prints is taken after the animation, not
 * during it. Filtered to `.gv-expand` because every `.gv-btn` colour transition in
 * the strip bubbles through here too.
 */
function onStripTransitionEnd(event: TransitionEvent): void {
  const target = event.target as Element | null
  if (target === null || !target.classList.contains('gv-expand')) return
  measureStripOverflow()
}

/** Re-read the hover capability when a tablet is docked or a mouse is unplugged. */
function syncHoverCapability(): void {
  hoverCapable.value = hoverQuery?.matches === true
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
//
// ── WHY THIS USED TO LIE, AND WHAT MEASURES IT NOW (2026-11-14) ──────────────
// Audited on the live app at 1440x900: `scrollWidth 1440` against `clientWidth
// 1088` — 352px cut, SEVEN buttons clipped — and `data-overflow="none"` with no
// cue anywhere. The state was not a constant; it was measured ONCE, at mount,
// when the strip was still empty, and then never again:
//
//   · `ResizeObserver` fires on the ELEMENT's box. The strip's box does not change
//     when its content grows — it is `width: 100%` of the chrome panel — so the
//     observer was deaf to the one event that matters.
//   · `scroll` only fires once the reader is already scrolling, which is after the
//     point the cue exists to prevent, and `resize` does not fire at all when the
//     strip widens itself.
//
// What grows the strip is CONTENT arriving after mount, and it arrives through
// `groups`: the folder badges gain `(610)`, the site pills appear once
// `siteCounts` lands, `Fit` joins in Fixed mode. So `groups` is watched — it is a
// `computed`, so it re-runs exactly when one of those inputs changes and not once
// per frame — and the measure runs on the tick after the DOM is patched. The
// final measurement is the WEBFONT one: `Medeo Sans` swapping in from the fallback
// moves every label 9-26px (the mockup's own note), which can both create and
// remove overflow, so `document.fonts.ready` gets a measure too.
//
// `data-clipped` publishes the COUNT of controls that are not wholly inside the
// strip's client box, and the cue prints it (`+9 ›`). A count is the honest form
// of "there is more": a fade alone says an edge is soft, a number says how much of
// the row the reader has not seen.
type StripOverflow = 'none' | 'start' | 'end' | 'both'

const stripEl = ref<HTMLElement | null>(null)
const stripOverflow = ref<StripOverflow>('none')
const stripClipped = ref(0)

function setStripEl(el: Element | ComponentPublicInstance | null): void {
  stripEl.value = el instanceof HTMLElement ? el : null
}

/**
 * Controls that sit wholly outside the visible box, on EITHER side.
 *
 * Measured with `getBoundingClientRect()` against the strip's client rect: an
 * element's own `offsetLeft` is relative to its offset parent, and a rect
 * intersection is what the reader's eye is doing anyway.
 *
 * PILLS INSIDE A CLOSED CELL DO NOT COUNT, and that is the difference between a
 * number and a lie: a folded set stays mounted at its natural width so it can be
 * measured (`measureExpandWidths`), clipped by the cell's own `overflow: hidden`,
 * which means its buttons have real rects far outside the strip while being
 * invisible. `+9` has to mean nine controls the reader cannot see, not nine
 * controls plus the ones that are deliberately folded away.
 *
 * One `read` per button, no writes between them, so this cannot thrash layout: the
 * page is already laid out when it is called (mount, scroll, resize, content
 * change), and reading geometry does not invalidate it.
 */
function countClipped(strip: HTMLElement): number {
  const box = strip.getBoundingClientRect()
  const left = box.left + strip.clientLeft
  const right = left + strip.clientWidth
  let clipped = 0
  for (const button of strip.querySelectorAll<HTMLElement>('.gv-btn')) {
    // The measuring rail's pills have real rects (they lay out at natural width
    // inside their clipped box) but are not the row's controls — counting them
    // would print a phantom `+n` on every overflow.
    if (button.closest('[data-measure-rail]') !== null) continue
    const cell = button.closest('.gv-expand')
    if (cell !== null && cell.getAttribute('data-open') !== 'true') continue
    const rect = button.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    if (rect.left < left - 0.5 || rect.right > right + 0.5) clipped += 1
  }
  return clipped
}

function measureStripOverflow(): void {
  const strip = stripEl.value
  if (strip === null) return
  // THE CUE'S OWN WIDTH IS NOT OVERFLOW, and leaving it in was a hysteresis: the cue
  // is the strip's LAST flex child, so rendering it grew `scrollWidth` by its own
  // ~32px — which kept the row overflowing, which kept the cue up. Measured at
  // 1440x900 with three folder values picked: `scrollWidth 1119` against `clientWidth
  // 1088`, of which 32px WAS the cue; without it the row is 1087 and fits.
  //
  // Subtracting it makes the decision about the CONTENT, which is what the reader
  // would see if the affordance were not there, so `none` and the cue's absence are
  // a stable state instead of a self-fulfilling one.
  const cue = strip.querySelector<HTMLElement>('.gv-scroll-cue')
  const ownWidth = cue === null ? 0 : cue.getBoundingClientRect().width
  const content = Math.max(0, strip.scrollWidth - ownWidth)
  const max = Math.max(0, content - strip.clientWidth)
  const atStart = strip.scrollLeft <= 0
  const atEnd = strip.scrollLeft >= max
  stripOverflow.value =
    atStart && atEnd ? 'none' : atStart ? 'end' : atEnd ? 'start' : 'both'
  stripClipped.value = max === 0 ? 0 : countClipped(strip)
}

/**
 * The FIRST control of a set says its axis again, in its own accessible name.
 *
 * The visible caption is `aria-hidden` (the group carries the same string), so
 * without this the four `All` buttons would still be four identical names to a
 * screen reader: `role="group"` names the SET, and a reader who lands on the
 * button directly — by Tab, by the rotor, by a form-control list — never hears it.
 * `Density: S`, `Folder: All`, `Site: All` contain the visible label, so WCAG
 * 2.5.3 (label in name) holds while the axis becomes part of the name.
 *
 * Only the first: the rest of a set is a value on an axis that has just been
 * announced, and repeating `Folder:` on all four would be a sentence read four
 * times — the same reason the mockup keeps the axis to one control per group.
 * A single-option group is exempt: its one label IS the axis (`tagged`).
 */
function optionAxis(group: ToolbarGroup, index: number): string | undefined {
  const first = group.options[0]
  if (index !== 0 || first === undefined || group.options.length < 2) return undefined
  return `${group.label}: ${first.label}`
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

/**
 * The strip's horizontal scroll, moved onto the wheel (2026-12-26).
 *
 * The native scrollbar under the row is hidden (`SettingsToolbar.css`), so a
 * vertical wheel over the strip is translated into horizontal travel. A dominant
 * `deltaX` (trackpad horizontal swipe) is used as-is. `preventDefault()` is called
 * ONLY when the strip can still move in that direction, so at either edge the page
 * takes over and keeps scrolling — the strip never traps the wheel. The listener is
 * a Vue template handler (non-passive), which is what lets `preventDefault` work.
 */
function onStripWheel(event: WheelEvent): void {
  const strip = stripEl.value
  if (strip === null) return
  const max = strip.scrollWidth - strip.clientWidth
  if (max <= 0) return
  const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (raw === 0) return
  // `deltaMode`: 0 = pixels, 1 = lines, 2 = pages.
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1
  const delta = raw * unit
  const atStart = strip.scrollLeft <= 0
  const atEnd = strip.scrollLeft >= max - 0.5
  if ((delta < 0 && atStart) || (delta > 0 && atEnd)) return
  event.preventDefault()
  strip.scrollLeft = Math.min(max, Math.max(0, strip.scrollLeft + delta))
  measureStripOverflow()
}

function onWindowResize(): void {
  measureStripOverflow()
  measureInlineTier()
}

let stripObserver: ResizeObserver | null = null

/**
 * The strip's BOX moved — the drawer, the sidebar toggle, the window. Both
 * measurements live on that event: the cue re-counts what is clipped, and the
 * tier re-decides from the new width (the box is the one input
 * `measureInlineTier` cannot hear from `groups`, which is why the observer that
 * sees the box drives both).
 */
function onStripResize(): void {
  measureStripOverflow()
  measureInlineTier()
}

/**
 * Content, not the box — see the header. `flush: 'post'` so the callback runs
 * AFTER Vue has patched the DOM the measurement is about; measuring on the
 * pre-patch tick would read the previous width and publish a stale answer, which
 * is the defect this whole section exists to close. No extra `nextTick` inside:
 * `post` already means "the DOM is patched", and stacking a second hop on top
 * made the republished value arrive one microtask after the test's last await.
 *
 * `expandedKey` is watched for the second half of the same claim: unfolding a
 * group changes the row's width without changing a single entry of `groups`, and a
 * cue that kept printing the collapsed count while a group was open would be
 * the same lie in a new place.
 */
watch([groups, expandedKey], () => void nextTick(measureExpandWidths), { flush: 'post' })
// The tier rides the same three triggers the cue does — content (`groups`), an
// open cell (`expandedKey`) — plus ITSELF: a tier change reflows the row, and the
// next pass must re-solve the base against the new composition. Stable by
// construction, so this cannot loop (see `resolveInlineTier`).
watch([groups, expandedKey, inlineTier], () => void nextTick(measureInlineTier), { flush: 'post' })
watch([groups, expandedKey, inlineTier], measureStripOverflow, { flush: 'post' })

onMounted(() => {
  // The sheet is not a scroller, has no tier and no overflow cue: every option is
  // already visible in it. Nothing below measures anything the sheet renders, so
  // none of it is wired for this variant.
  if (sheet) return
  document.addEventListener('pointerdown', onDocumentPointerDown)
  // The hover half of the gate. Guarded because `matchMedia` is not guaranteed in
  // every environment this component is mounted in, and because the older
  // `addListener` shape is still what some engines ship.
  if (typeof window.matchMedia === 'function') {
    hoverQuery = window.matchMedia(HOVER_QUERY)
    syncHoverCapability()
    hoverQuery.addEventListener?.('change', syncHoverCapability)
  }
  const strip = stripEl.value
  if (strip !== null) {
    strip.addEventListener('scroll', onStripScroll, { passive: true })
    measureStripOverflow()
    // Kept even though it cannot see content growth: it is the one thing that
    // hears the strip's own BOX move (the drawer opening at the mobile
    // breakpoint, the sidebar toggle at any width), which changes clientWidth
    // while `groups` stays identical.
    if (typeof ResizeObserver === 'function') {
      stripObserver = new ResizeObserver(onStripResize)
      stripObserver.observe(strip)
    }
  }
  window.addEventListener('resize', onWindowResize)
  // The pills are measured, not guessed: the first paint is the only moment their
  // natural widths exist without the collapsed `max-width` in the way.
  void nextTick(measureExpandWidths)
  // The tier decides from the first real measurement too — the rail renders with
  // the strip, so the first tick after mount is the first width it can trust.
  void nextTick(measureInlineTier)
  // The webfont is the last thing that can move a label. Guarded because
  // `document.fonts` is absent in the happy-dom suites, and a rejected
  // `fonts.ready` on a broken font is not an error worth propagating.
  if (typeof document.fonts?.ready?.then === 'function') {
    document.fonts.ready.then(measureStripOverflow, () => undefined)
    document.fonts.ready.then(measureExpandWidths, () => undefined)
    document.fonts.ready.then(measureInlineTier, () => undefined)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('resize', onWindowResize)
  hoverQuery?.removeEventListener?.('change', syncHoverCapability)
  hoverQuery = null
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
    :class="{ 'gv-toolbar--sheet': sheet }"
    data-slot="toolbar"
    role="toolbar"
    :aria-label="t('mv.gallery.toolbarLabel')"
    :data-density-width="DENSITY_TARGET_WIDTH[store.density]"
    :data-overflow="stripOverflow"
    :data-clipped="stripClipped"
    :data-expanded-group="expandedGroupKey ?? undefined"
    :data-expand-side="expandedKey === null ? undefined : expandedSide"
    :data-inline-tier="inlineTier"
    :style="{ '--gv-expand-shift': `${expandShift}px` }"
    @keydown="onStripKeydown"
    @transitionend="onStripTransitionEnd"
    @wheel="onStripWheel"
  >
    <!--
      ── VARIANT B: SEGMENTS WITH A REAL DIVIDER AND THE AXIS IN THE ROW ────────
      Owner, 2026-11-14: «вариант Б с этой… с артиклем мне нравится, я бы его
      попробовал» — chosen against a mockup of four shapes
      (`.slim/deepwork/foundation/mockups/toolbar-groups.{html,md}`), where B is the
      one row with a 1×18px rule between groups and the axis written inline.

      What it fixes, and it is a measured complaint, not a taste one: the strip
      carried FOUR buttons whose whole label was `All` (folder, kind, site and the
      page-size sentinel) and nothing in the row said which was which. Reading
      `FOLDER All │ KIND All │ SITE All │ PER PAGE 30 60 90 All` is the fix: the
      divider says where a group begins and ends, and the caption in front of its
      first control says what the group is.

      The caption is a SIBLING of the buttons, never their text. Three suites assert
      a button's `textContent` is exactly `All` / `30` / `Comics (488)`
      (`GalleryComicsFolder`, `GalleryUiChromeControls`, `GallerySortMenu`), and a
      caption folded into the pill would have made every one of those labels a lie.
      Splitting them also keeps the axis OUT of the hit target, which is what an
      11px letterspaced caption should be.

      IT IS `aria-hidden`, and that is the whole accessibility design here: the same
      words are already the group's `aria-label` (`:aria-label="group.label"`), so
      exposing the span too would make a screen reader say `Folder, group, Folder,
      All` on every entry. The axis is still AUDIBLE twice over — once as the group's
      name, and once on the control itself: the first button of each set carries
      `aria-label="Folder: All"` (`optionAxis`), which is the name a hearing user
      gets by eye from caption + label together. WCAG 2.5.3 holds, because the
      visible text is a substring of the accessible name.

      The caption is `aria-hidden` TYPOGRAPHY, so it may be shorter than the group's
      announced name where the row cannot afford the long form — `Per page` against
      `Items per page` is the one case, argued at the group itself.

      ONE `tagged` GROUP HAS NO CAPTION: its single control is labelled `Tagged`,
      which is the axis. See the group.

      Why `v-for` over a `<template>` with the divider as a SIBLING of the group
      rather than the group's first child: the strip's own `gap: 8px` then spaces
      the rule evenly on both sides (8 + 1 + 8), where nesting it inside the group
      would have put 8px on the left and the group's 4px gap on the right — an
      off-centre line in every one of the seven boundaries.
    -->
    <template v-for="(group, index) in groups" :key="group.key">
      <!-- THE DIVIDER. Decorative by definition: `aria-hidden`, no text, no role. -->
      <i v-if="index > 0" class="gv-divider" aria-hidden="true"></i>
      <div
        class="gv-group"
        role="group"
        :aria-label="group.label"
        :data-group="group.key"
        :data-collapsible="group.collapsible === true ? 'true' : 'false'"
        :data-disclosure="isDisclosure(group) ? 'true' : 'false'"
        :data-side="sideOf(group.key)"
        :data-expanded="expandedGroupKey === group.key ? 'true' : 'false'"
        @focusout="onGroupFocusOut($event, group.key)"
        @pointerenter="isDisclosure(group) && onGroupPointerEnter($event, group.key)"
        @pointerleave="isDisclosure(group) && onGroupPointerLeave(group.key)"
      >
      <!--
        THE AXIS, WRITTEN IN THE ROW — for the flat groups as variant B drew them,
        and SINCE 2026-11-18 for the sets the tier has unfolded: a set rendering
        flat wears the same caption a flat group always did, because at that width
        it IS a flat group (`SORT Name | Newest first | Oldest first` reads exactly
        like `TYPE All | Art | Real`).
      -->
      <span
        v-if="group.caption !== '' && !isDisclosure(group)"
        class="gv-axis"
        aria-hidden="true"
      >{{ group.caption }}</span>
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
        FOUR GROUPS UNFOLD IN PLACE: `folder`, `site`, `sort`, `per-page`. Each is one
        trigger that prints its axis and its value, plus the pills it folded —
        see `THE COLLAPSING GROUPS` for why this replaced a menu and a fly-out.
        Everything else keeps the reference's plain single-select button set with
        `aria-pressed`, and that includes `folder` (four values fit, owner's own
        conclusion) and `tagged` (one).
      -->
      <!--
        FOUR GROUPS UNFOLD IN PLACE — but only while the tier keeps them folded.
        `isDisclosure` is the seam: at narrow tiers `folder`, `site`, `sort` and
        `per-page` render the trigger + folding cell below; from their tier up
        they fall through to the FLAT branch, where they render exactly like
        `kind` — the whole set as pills with the axis written in front of them.
        The owner's 21:9 request is that second shape, at the widths that can
        afford it; the first shape is unchanged at the widths that cannot.
      -->
      <template v-if="isDisclosure(group)">
        <!--
          ONE TRIGGER, AND THE PILLS FOLD OUT OF IT TO ITS RIGHT.

          The trigger carries the axis as the same 11px caption every flat group
          wears (`SITE`, `SORT`, `PER PAGE`), then the current value, then a caret —
          so a collapsed row still answers "what is this set to", which is the
          question the old `All` × 4 strip could not.

          `aria-expanded` + `aria-controls` are the disclosure contract, and
          `aria-controls` is written ONLY while the cell is open, so it can never
          point at nothing. `aria-haspopup` is deliberately ABSENT: the pills are
          `aria-pressed` toggles in the same row, not a menu — the vocabulary the
          rest of the strip speaks.
        -->
        <button
          class="gv-btn gv-trigger"
          type="button"
          :data-group="group.key"
          :data-value="group.rawValue"
          :aria-label="`${group.label}: ${group.value}`"
          :aria-expanded="isExpanded(group.key) ? 'true' : 'false'"
          :aria-controls="isExpanded(group.key) ? expandId(group.key) : undefined"
          :title="group.valueTitle"
          @click="toggleGroup(group.key)"
          @keydown="onTriggerKeydown($event, group.key)"
        ><span class="gv-axis" aria-hidden="true">{{ group.caption }}</span><span class="gv-trigger__value">{{ group.value }}</span><svg
          class="gv-caret"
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
        <!--
          THE FOLDING CELL. `max-width` animates from 0 to the measured content
          width, `overflow: hidden` makes that a real clip rather than a paint
          effect, and the pills keep their own `flex: none` so they cannot be
          compressed on the way in. `visibility` is delayed by the transition so a
          closed set leaves the accessibility tree and the tab order at the END of
          the collapse, not at the start of it.
        -->
        <div
          :id="expandId(group.key)"
          class="gv-expand"
          :data-open="isExpanded(group.key) ? 'true' : 'false'"
          :data-side="sideOf(group.key)"
          :style="{ '--gv-expand-w': expandWidth(group.key) }"
        >
          <div class="gv-expand__inner">
            <button
              v-for="(option, index) in visibleOptions(group)"
              :key="option.value"
              class="gv-btn"
              :style="{ '--i': String(Math.min(index, 6)) }"
              type="button"
              :data-group="group.key"
              :data-value="option.value"
              :aria-pressed="option.pressed"
              :title="option.title"
              @click="selectOption(group, option)"
            >{{ option.label }}</button>
          </div>
        </div>
      </template>
      <template v-else>
        <button
          v-for="(option, index) in group.options"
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
          :aria-label="optionAxis(group, index)"
          :title="option.title"
          @click="option.select()"
        >{{ option.label }}</button>
      </template>
      </div>

      <!--
        ── THE `All` GAP, ON THE FOLDER SEGMENT'S RIGHT ───────────────────────
        A SIBLING of `.gv-group`, deliberately, and that is not cosmetic: the
        group's own membership is pinned by suites (`GalleryUiToolbarInline`
        counts `group('folder').querySelectorAll('button')` at exactly four; the
        first button of a set carries the axis in its name), so a fifth control
        inside it would be a different control set. Outside it, with no
        `data-group` and no `role="group"`, this is chrome that belongs to the
        folder SEGMENT without pretending to be a folder VALUE.

        Placed between the group and the next divider, so it reads as
        `FOLDER All · +1688 │ TYPE All …` at the collapsed tier, and as the tail
        of the four folder pills when a wide tier unfolds them.

        HIDDEN WHILE THE SET IS OPEN: the `Comics (1688)` pill is showing the
        same figure two buttons away, and a second copy beside it would be the
        row saying one thing twice. The ~61px it gives back also buys the pills
        room to unfold.
      -->
      <button
        v-if="!sheet && group.key === 'folder' && hiddenByAll > 0 && expandedKey !== 'folder'"
        class="gv-gap"
        type="button"
        data-gap="comics"
        :aria-label="hiddenByAllLabel"
        :title="hiddenByAllLabel"
        @click="showComics"
      ><span aria-hidden="true">+{{ hiddenByAll }}</span></button>
    </template>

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
      button and no plate — and since 2026-11-14 that condition is the MEASURED
      one rather than a mount-time opinion (`measureStripOverflow`'s header): at
      1440x900 the live app published `none` with 352px cut and showed no cue at
      all.

      IT PRINTS THE COUNT (`+9 ›`), because a fade alone is ambiguous — a soft edge
      can be a gradient or a cut — while `data-clipped`'s number is the reader's
      answer to "how much of this row have I not seen". Measured on the same pass,
      so the number and the fade can never disagree.
    -->
    <button
      v-if="!sheet && (stripOverflow === 'end' || stripOverflow === 'both')"
      class="gv-scroll-cue"
      type="button"
      data-scroll-cue="end"
      :aria-label="stripClipped > 0 ? `${t('mv.gallery.toolbarMore')} · +${stripClipped}` : t('mv.gallery.toolbarMore')"
      :title="t('mv.gallery.toolbarMore')"
      @click="revealStripEnd"
    >
      <span v-if="stripClipped > 0" class="gv-scroll-cue__count" aria-hidden="true">+{{ stripClipped }}</span>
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

    <!--
      ── THE MEASURING RAIL (owner, 2026-11-18) ────────────────────────────────
      The four sets, rendered in BOTH of their shapes, inside a 0×0
      `overflow: hidden` box that takes no part in the row. This is where the
      tier's numbers come from — `measureInlineTier` reads each child's rect and
      feeds `resolveInlineTier` (`core/toolbar-tiers.ts`, pure) — and nothing
      else: `visibility: hidden` keeps it out of the accessibility tree and the
      tab order, `aria-hidden` states the same fact again, and the strip's
      `overflow-x: auto` clip never sees it (a clipped child propagates no
      scrollable overflow to its ancestor).

      BOTH shapes are rendered because both are priced: the tier arithmetic is
      `span(tier) = base + Σ (flat for the first `tier` groups, trigger for the
      rest)`, so each set needs its width in either state, measured — never
      guessed from a table. The site list is the server's `GROUP BY`, the labels
      are the catalogue's, and the webfont moves every one of them; the same
      watchers that re-measure the folding cells (`groups`, the `ResizeObserver`,
      `document.fonts.ready`) re-read this rail.

      The rail's pills carry `aria-pressed` even in a hidden subtree because the
      pressed one draws `font-weight: 600` — a pixel or two of width that the
      flat measurement must include to stay honest.
    -->
    <div v-if="!sheet" class="gv-measure" data-measure-rail aria-hidden="true">
      <template v-for="group in railGroups" :key="`measure-${group.key}`">
        <div class="gv-measure__group" :data-measure-flat="group.key">
          <span v-if="group.caption !== ''" class="gv-axis">{{ group.caption }}</span>
          <button
            v-for="option in group.options"
            :key="option.value"
            class="gv-btn"
            type="button"
            tabindex="-1"
            :aria-pressed="option.pressed"
          >{{ option.label }}</button>
        </div>
        <div class="gv-btn gv-measure__trigger" :data-measure-trigger="group.key">
          <span v-if="group.caption !== ''" class="gv-axis">{{ group.caption }}</span>
          <span v-if="group.value !== undefined" class="gv-trigger__value">{{ group.value }}</span>
        </div>
      </template>
    </div>
  </div>

</template>

<style scoped src="./SettingsToolbar.css"></style>

<style scoped>
/* ── THE `All` GAP MARKER (2026-11-26) — see `hiddenByAll` in the SFC ─────────
   NO MOTION, deliberately. A colour transition here would need its own
   reduced-motion block, and this file already carries exactly one
   (`SettingsToolbar.css`, "reduced motion"); a second gate for a 24px badge is
   the tail wagging the dog. The hover swaps ink in one frame instead.

   24px tall and ~53px wide: WCAG 2.5.8's pointer floor, and measured at
   1440x900 it spends slack the EN strip already had — `scrollWidth` stays at
   1088 against a 1088 box, `data-overflow` stays `none`. In RU, where longer
   labels already overflow the same strip by 288px, it adds 62px of scroll
   without clipping one extra control (4 clipped before and after). The INK is
   `--v2c-on-surface` and never `--v2c-primary`: at 11px the accent is 4.19:1 on
   the dark ground, and this project does not set small text in it. The accent
   stays on the plate and the outline, where it carries no reading — the same
   split the selected pill uses. */
.gv-gap {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 30%, transparent);
  /* Owner (2026-12-26): the count frame must be the SAME rounded square as the
     toolbar's `Все` button, not a capsule — one radius (`--radius-sm` / 8px) for
     every control in the strip. */
  border-radius: var(--radius-sm, 8px);
  background: color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  color: var(--v2c-on-surface);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
}

.gv-gap:hover {
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 48%, transparent);
  background: color-mix(in srgb, var(--v2c-primary, #6366f1) 16%, transparent);
}

.gv-gap:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}
</style>
