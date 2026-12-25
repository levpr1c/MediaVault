<script setup lang="ts">
// The tag search block — the only writer of `query`, and the only caller of
// `clearTags`. It is the sidebar's child on desktop and the PHONE BAR's child
// below 600px (`MobileChrome.vue`); the two surfaces are mutually exclusive, so
// there is exactly one `<input>` and one listbox id in the DOM at any width.
// Since 2026-12-08 the phone has no drawer at all: this block IS the phone's tag
// search, with the tag menu opening under the field itself.
//
// A child of `GallerySidebar.vue` rather than part of it, for the same reason the
// reference has its own `GallerySearchField.vue`: this block owns the debounce, so
// it owns everything the debounce touches — the draft text, the timer, its
// teardown — and the sidebar itself then has no reason to know any of that exists.
//
// ── WHY A LOCAL `draft` EXISTS AT ALL ────────────────────────────────────────
// The reference binds `:value="store.query"` and calls a second holder a bug: "a
// second holder is how the sidebar's tag chip and the input end up disagreeing
// about what is being searched, with neither one wrong." That rule assumes a
// submit-on-Enter field, where the DOM value and the store value cannot diverge.
//
// Here they CAN, and must: `setQuery` writes straight through and the store does
// NOT debounce, so this component supplies the 300ms. For those 300ms the input
// legitimately holds text the store has not accepted. `draft` is therefore the
// PENDING WRITE, not a second source of truth — it is re-synced from the store
// whenever the store moves somewhere `draft` is not, so a `setQuery` from
// anywhere else (todo 11's toolbar) still reaches the box.
//
// ── WHY `commit()` GUARDS ON EQUALITY ────────────────────────────────────────
// `setQuery` resets the page to 1. Firing it for a value the store already holds
// would turn a blur after an unchanged submit into a page jump the reader never
// asked for.
//
// ── WHAT THE 2026-10-14 ADDITIONS ARE, AND WHAT THEY ARE NOT ─────────────────
// Two owner asks landed on this block: todo 7, a menu of tag suggestions while
// you type, and todo 8, «кнопка Reset all tags не вписывается» — replace it with
// removable chips.
//
// NEITHER ADDED A HOLDER. That is the whole design constraint, and the header
// above is why:
//   · The CHIPS are a `computed` projection of `store.selectedTags`, and the ✕
//     calls `store.toggleTag` — the same action a sidebar group chip's click
//     calls. There is no local list to fall out of step with the store, because
//     there is no local list. A chip can therefore never disagree with the group
//     chip for the same tag, which is precisely the failure the rule above names.
//   · A SUGGESTION calls that same `store.toggleTag`. It is not a privileged write
//     path and it is not a second way to filter; see the model note below.
//   · `open` and `active` below are VIEW state — a flag and an index. Neither is
//     persisted, neither is read outside this template, and neither outlives the
//     component.
//
// ── WHY A SUGGESTION IS A TAG AND NOT A QUERY (owner, 2026-10-14) ─────────────
// The owner's report: «когда я в поиске пишу тег и жму enter, выбираю в выпадающем
// меню, ОН ПОЧЕМУ НЕ ВЫБИРАЕТСЯ и НЕ ОТОБРАЖАЕТСЯ чуть ниже». `selectSuggestion`
// used to write `draft = chip.tag` and commit it as a TEXT QUERY, so the wall
// filtered on a substring while the chip row stayed empty — one panel, two
// answers. Clicking that same tag in the group list below already produced a chip
// (`GallerySidebar.vue:199` → `store.toggleTag`), which is exactly why the two
// felt like different features.
//
// The model is therefore (a): THE FIELD IS A PICKER. Choosing a suggestion toggles
// the tag in `selectedTags` and wipes the needle, so the basket is the one visible
// statement of what is filtering and the box is only ever what you are typing into
// it. Model (b) — tag equality PLUS a substring query — was rejected because it
// answers two questions at once, and a reader cannot tell which of them emptied the
// wall; this way the box is empty exactly when there is no text query, and the
// chips are exactly `selectedTags`. The invariant the owner cares about is
// therefore STRUCTURAL, not merely intended: the chip row is a `computed`, so the
// rendered state cannot be anything other than the applied state.
//
// The one asymmetry worth naming: the menu is computed from `draft`, NOT from
// `store.query`. For the 300ms of the debounce those differ by design, and a
// menu that waited for the store would lag the reader's own typing by 300ms.
//
// ── THE META GROUP (owner, 2026-11-29) ───────────────────────────────────────
// The owner typed `video` and `photo` into this field and got nothing. Both are
// META tags — `META_TAGS` in `src/app/config.py` names five — and the gate that
// keeps them out of the sidebar's chips (`countTags` drops `META_TAGS`, because a
// `photo` pill on 96% of the cards says nothing) was also keeping every one of
// the five out of this menu, i.e. none of them was selectable anywhere.
//
// They are offered here, one row at a time under their own heading, and they
// enter the filter through the SAME `store.toggleTag` every other pick uses: the
// key lands in `selectedTags`, so the chip, the persistence, «Clear all», the
// pager, the empty state and the AND with real tags are the machinery that
// already exists instead of a second path beside it. `core/meta-tags.ts` owns what
// each of the five means, each from the row's own fields, and the store's
// predicate reads it — which is also why nothing downstream has to know that some
// of the keys in the basket are not tags.
//
// THE CHIP SAYS SO TOO. A tag chip is a word on a wash; a META chip carries its
// own glyph, the panel's word for the kind («Мета-тег» / meta tag) and an
// `aria-label` that repeats it, because a chip in this row is the only thing left
// on screen once the menu has closed and `photo` alone cannot explain that it means
// «images without tags».
//
// EXACT WORD, trimmed, case-insensitive (`metaTagKeyOf`). NOT a prefix and NOT a
// plural: tag aliases were deleted from this project because nothing consumed
// them, so `videos` is a word this gallery does not reinterpret. The heading is
// the visible statement that the row is not a tag, and each row's `aria-label`
// says it in words for a reader who never sees the heading.

import { computed, onBeforeUnmount, ref, watch, type Component } from 'vue'
import {
  PhFilmSlate,
  PhFilmStrip,
  PhGif,
  PhImage,
  PhMagnifyingGlass,
  PhSpeakerHigh,
} from '@phosphor-icons/vue'
import { useGalleryStore } from '../../../stores/useGallery'
import { countMetaTag, metaTagKeyOf, type MetaTagKey } from '../core/meta-tags'
import { t } from './gallery-i18n'
import {
  categoryMap,
  countTags,
  tagDisplayName,
  tagSuggestions,
  type SidebarChip,
} from './use-gallery-sidebar-groups'

/**
 * One glyph per META word — the chip's half of «this is not a tag».
 *
 * Word-specific rather than one generic badge because the five words are five
 * different questions (a media type, an extension, two tags, and «no tags at
 * all»); a single funnel icon would be a mark the reader has to be taught.
 */
const META_ICONS: Readonly<Record<MetaTagKey, Component>> = {
  video: PhFilmSlate,
  photo: PhImage,
  gif: PhGif,
  animated: PhFilmStrip,
  sound: PhSpeakerHigh,
}

/** Search debounce, in milliseconds. */
const SEARCH_DEBOUNCE_MS = 300

/** The listbox the input's `aria-controls` names. A literal: one search block. */
const LISTBOX_ID = 'gsb-suggestions'

const store = useGalleryStore()
const selectedCount = computed<number>(() => store.selectedTags.length)

const draft = ref<string>(store.query)
let searchTimer: ReturnType<typeof setTimeout> | null = null

// ── the suggestion vocabulary ───────────────────────────────────────────────
// `countTags` is memoised on `store.paged` because that computed depends on the
// current page/filter slice; the per-keystroke `tagSuggestions` call is a map
// walk plus a sort over the vocabulary. Passing the CURRENT PAGE is the owner's
// rule (2026-12-26): suggestions, like the sidebar groups, count the rows on
// screen, not the whole library — counts are page file counts.
const pageCounts = computed<ReadonlyMap<string, number>>(() => countTags(store.paged))
const suggestions = computed<readonly SidebarChip[]>(() => tagSuggestions(pageCounts.value, draft.value))

/**
 * How many rows each META word would keep — over `store.paged`, the CURRENT
 * PAGE, exactly like the tag counts beside it in the same menu.
 *
 * ONE BASIS FOR THE WHOLE MENU. Every counter in this panel answers "what is on
 * this page?", so a META word's number can never disagree with the tag chips
 * beside it about which rows are being described.
 *
 * Both keys are counted once per page slice change rather than once per
 * keystroke, so the menu costs a lookup on the typing path.
 */
const metaCounts = computed<Readonly<Record<MetaTagKey, number>>>(() => ({
  video: countMetaTag(store.paged, 'video'),
  photo: countMetaTag(store.paged, 'photo'),
  gif: countMetaTag(store.paged, 'gif'),
  animated: countMetaTag(store.paged, 'animated'),
  sound: countMetaTag(store.paged, 'sound'),
}))

/**
 * One row of the menu, from either vocabulary. `meta` is the discriminator the
 * template renders the heading and the hint from — a real tag can never carry
 * one, because `countTags` has already dropped every META key.
 */
interface SuggestionRow {
  /** The identity `store.toggleTag` receives, and the chip's `data-tag`. */
  readonly key: string
  readonly label: string
  readonly count: number
  readonly meta: MetaTagKey | null
}

/**
 * The rows, in render order: the META row first (when the needle names one),
 * then the tag suggestions.
 *
 * ONE list for the menu and for the keyboard is the point. Two lists would give
 * `active` two index spaces, and an `aria-activedescendant` that names the
 * wrong option is the one failure a combobox cannot recover from.
 */
const rows = computed<readonly SuggestionRow[]>(() => {
  const meta = metaTagKeyOf(draft.value)
  const list: SuggestionRow[] = []
  if (meta !== null) list.push({ key: meta, label: meta, count: metaCounts.value[meta], meta })
  for (const chip of suggestions.value) {
    list.push({ key: chip.tag, label: chip.label, count: chip.count, meta: null })
  }
  return list
})

/** Whether the reader has asked for the menu. View state, never a stored value. */
const open = ref(false)
/** Index into `rows` — META row included — or `-1` for "nothing is pointed at". */
const active = ref(-1)

// The panel is open only when there is something in it. An empty field and an
// unmatched needle both produce no suggestions, so both leave `role="listbox"`
// out of the DOM rather than announcing an empty list.
const panelOpen = computed<boolean>(() => open.value && rows.value.length > 0)

/** The META row's hint, in the reader's language — «all video files», «images without tags». */
function metaHint(key: MetaTagKey): string {
  return t(`mv.gallery.metaHint.${key}`)
}

/**
 * The row's accessible name. A TAG row keeps the contract it had (named only
 * once it is already filtering, because the text content is its name until
 * then); a META row always states what it is, since the heading above it is
 * `role="presentation"` and a screen reader may never read it out.
 */
function optionLabel(row: SuggestionRow): string | undefined {
  if (row.meta === null) {
    return isFiltered(row.key)
      ? t('mv.gallery.suggestionFilteredLabel', { label: row.label, count: row.count })
      : undefined
  }
  const named = { label: row.label, hint: metaHint(row.meta), count: row.count }
  return isFiltered(row.key)
    ? t('mv.gallery.metaOptionFilteredLabel', named)
    : t('mv.gallery.metaOptionLabel', named)
}

/** The pointer tooltip: what a META pick keeps, or why a tag pick removes. */
function optionTitle(row: SuggestionRow): string | undefined {
  if (row.meta !== null) return metaHint(row.meta)
  return isFiltered(row.key) ? t('mv.gallery.suggestionFiltered') : undefined
}

/** The chips. A projection, never a copy that is written to. */
const selectedChips = computed<
  readonly {
    tag: string
    label: string
    hint: string | undefined
    icon: Component | undefined
    kind: string | undefined
    /** Whether this row is a LIBRARY FIELD rather than one of the reader's tags. */
    meta: boolean
    ariaLabel: string | undefined
  }[]
>(() =>
  store.selectedTags.map((tag) => {
    const meta = metaTagKeyOf(tag)
    // The LABEL stays `tagDisplayName`'s answer for every key, pseudo-tag or
    // not — one spelling of a chip in this panel, and `video` / `photo` are
    // already words. Everything else in the row is what makes a META chip
    // VISIBLY not a tag: its own glyph, the panel's word for the kind, an
    // `aria-label` that says the same in words, and the hint as the tooltip.
    //
    // ── A REAL TAG SHOWS ITS SOURCE (2026-12-04) ───────────────────────────
    // The owner's report: a tag picked from this menu is pinned here, and the
    // group heading that said where it came from is gone. The source is the
    // taxonomy family (`artist` / `copyright` / `general` / `character`) the
    // sidebar's groups are built from, so it rides the SAME quiet qualifier a
    // META chip uses for «Мета-тег» — one row, one vocabulary. Unknown family
    // (the map has not landed, or the tag is not in it) draws no qualifier
    // rather than inventing one.
    const family = meta === null ? categoryMap().get(tag) : undefined
    return {
      tag,
      label: tagDisplayName(tag),
      hint: meta === null ? family : metaHint(meta),
      icon: meta === null ? undefined : META_ICONS[meta],
      kind: meta === null ? family : t('mv.gallery.metaGroup'),
      meta: meta !== null,
      ariaLabel:
        meta === null ? undefined : t('mv.gallery.metaChipLabel', { label: tagDisplayName(tag) }),
    }
  }),
)

/**
 * Whether `tag` is already filtering. A READ of the one holder, not a copy of it:
 * a re-pick removes, so the menu has to be able to say so before the click.
 */
function isFiltered(tag: string): boolean {
  return store.selectedTags.includes(tag)
}

function optionId(index: number): string {
  return `gsb-suggestion-${index}`
}

function activeId(): string | undefined {
  return panelOpen.value && active.value >= 0 ? optionId(active.value) : undefined
}

function cancelPending(): void {
  if (searchTimer !== null) clearTimeout(searchTimer)
  searchTimer = null
}

function commit(): void {
  if (draft.value === store.query) return
  store.setQuery(draft.value)
}

function closePanel(): void {
  open.value = false
  active.value = -1
}

function onInput(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  draft.value = target.value
  // A new needle means a new menu: nothing carries over from the last one.
  active.value = -1
  open.value = true
  cancelPending()
  searchTimer = setTimeout(() => {
    searchTimer = null
    commit()
  }, SEARCH_DEBOUNCE_MS)
}

/**
 * Wipe the needle from BOTH holders or from neither.
 *
 * `draft` alone would leave the box empty while `store.query` still filtered —
 * the exact divergence the pick above exists to end — and `store.setQuery` alone
 * would leave the reader staring at a needle that no longer does anything. The
 * guard keeps a pick that changes nothing from writing the store at all, which is
 * the same reason `commit()` guards on equality.
 */
function clearNeedle(): void {
  if (draft.value === '' && store.query === '') return
  draft.value = ''
  store.setQuery('')
}

/**
 * Choosing a row is a TAG FILTER, not a submit — and it is the SAME tag filter
 * the group list below applies, because it is the same store action.
 *
 * The RAW key goes in, never `row.label`: `reiko_kaneko` filters and
 * `reiko kaneko` matches nothing, which is the same split `GallerySidebar.vue`
 * documents for a chip's label. For a META row the key is `video` / `photo`,
 * and it is the store's own predicate that reads it as one — this function does
 * not know the difference, which is what keeps the two vocabularies one path.
 *
 * Toggle, so a second pick of the same row REMOVES it. Idempotent-add was the
 * alternative and it was rejected: it would give one tag two meanings depending
 * on which of the two surfaces answered, and the group chip's own `toggleTag`
 * removes. Because the outcome differs by state, an option that is already
 * filtering is marked — `data-filtered` for the eye, an `aria-label` suffix for
 * the reader, since `aria-selected` is already spoken for by the ACTIVE option.
 *
 * The trailing debounce is cancelled rather than left to fire: it would write the
 * needle this pick just replaced, 300ms after the reader had already committed.
 */
function pick(key: string): void {
  cancelPending()
  closePanel()
  store.toggleTag(key)
  clearNeedle()
}

/** Enter submits immediately — a trailing debounce must not hold a submitted query. */
function onSubmit(): void {
  cancelPending()
  commit()
}

function clear(): void {
  cancelPending()
  closePanel()
  clearNeedle()
}

/**
 * The combobox keyboard. Six keys, and each one answers a question the reader can
 * ask of a menu; nothing here reaches the store except `selectSuggestion`.
 *
 * Enter is the subtle one. With an option pointed at, it PICKS that option and
 * does not also submit — two writes for one keypress is the race this block
 * exists to not have. With nothing pointed at, it is the plain submit it has
 * always been, so a keystroke is never hijacked by a menu the reader opened by
 * accident.
 *
 * Escape closes the MENU and leaves the field alone. It is a menu key here: the
 * ✕ in the row and the clear button are the field's own keys, and a reader who
 * meant to wipe a half-typed query and got a menu dismissed instead has lost
 * their text to a keystroke that advertised nothing else.
 */
function onKeydown(event: KeyboardEvent): void {
  const count = rows.value.length
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      if (!panelOpen.value) open.value = true
      active.value = Math.min(active.value + 1, count - 1)
      return
    case 'ArrowUp':
      event.preventDefault()
      if (!panelOpen.value) open.value = true
      active.value = Math.max(active.value - 1, 0)
      return
    case 'Enter':
      if (panelOpen.value && active.value >= 0 && active.value < count) {
        event.preventDefault()
        const row = rows.value[active.value]
        if (row !== undefined) pick(row.key)
        return
      }
      onSubmit()
      return
    case 'Escape':
      if (!panelOpen.value) return
      event.preventDefault()
      closePanel()
      inputRef.value?.focus()
  }
}

const inputRef = ref<HTMLInputElement | null>(null)

watch(
  () => store.query,
  (next) => {
    if (next === draft.value) return
    draft.value = next
    closePanel()
  },
)

// A pending debounce must not outlive the component it would write through.
onBeforeUnmount(cancelPending)
</script>

<template>
  <div class="gsb-block">
    <div class="gsb-field" data-testid="sidebar-search-row">
      <div class="gsb-row" role="group" :aria-label="t('mv.gallery.searchLabel')">
        <!--
          The magnifier, LEADING and decorative. It is inside a positioned
          wrapper rather than in the row, so it overlays the field's own
          `padding-left` instead of taking width from it — the input keeps the
          whole row, which is what lets the clear button appear without the
          field's text column moving.

          `pointer-events: none` (in the sheet) is the whole contract: a click on
          the glyph must land on the input. `aria-hidden` is the other half — the
          field already has an accessible name, and a decorative icon read twice
          ("magnifying glass, Search, edit text") is noise.
        -->
        <div class="gsb-input-wrap">
          <PhMagnifyingGlass
            class="gsb-icon"
            :size="15"
            weight="bold"
            aria-hidden="true"
            focusable="false"
          />
          <input
            ref="inputRef"
            class="gsb-input"
            data-testid="sidebar-search"
            type="search"
            name="q"
            autocomplete="off"
            role="combobox"
            aria-autocomplete="list"
            :aria-label="t('mv.gallery.searchLabel')"
            :value="draft"
            :aria-expanded="panelOpen"
            :aria-controls="LISTBOX_ID"
            :aria-activedescendant="activeId()"
            :placeholder="t('mv.gallery.searchPlaceholder')"
            @input="onInput"
            @keydown="onKeydown"
            @blur="closePanel"
          />
        </div>
        <button
          v-if="draft !== ''"
          class="gsb-clear"
          type="button"
          data-testid="sidebar-search-clear"
          :aria-label="t('mv.gallery.searchClear')"
          @click="clear"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
        <!--
          THE ROW'S TAIL — one optional control AFTER the clear button.

          The phone bar needs the filter button on the field's own line (the
          drawer it used to sit beside is gone), and the alternative was a second
          `<input>` bound to the same `query` — the split brain this block's
          header exists to prevent. A slot keeps ONE field and lets the surface
          that mounts it add its own trailing control, exactly as a form's
          trailing submit button does. Nothing here is required, so the desktop
          sidebar renders the slot empty and its geometry is unchanged.
        -->
        <slot name="row-tail" />
      </div>

      <!--
        The menu. IN FLOW under the field rather than absolutely positioned: the
        card (`.gv-panel`) is `overflow: hidden auto`, so an abspos menu over it
        was clipped at the card's edge on short pages and the bottom rows were
        unreachable without scrolling the whole panel. In flow it is full width
        under the input, pushes the groups down, grows the panel's scrollable
        content, and its own `max-height` + `overflow-y: auto` bounds it while
        keeping every suggestion reachable. NOT `display: none` when shut: there
        is no element to render at all, so a closed menu is absent from the
        accessibility tree rather than an empty `listbox` a screen reader
        announces as one.

        `li`/`ul` with explicit roles rather than a `div` pair: the semantics are
        right already and the roles say so to a reader that never sees the tags.
      -->
      <ul
        v-if="panelOpen"
        :id="LISTBOX_ID"
        class="gsb-listbox"
        role="listbox"
        :aria-label="t('mv.gallery.searchSuggest')"
      >
        <template v-for="(row, index) in rows" :key="row.meta === null ? row.key : `meta:${row.key}`">
          <!--
            THE GROUP HEADINGS. Presentational, and the only thing that makes a
            META row look different from a tag in this menu: the owner's ask is
            that `video` / `photo` be offered without pretending to be tags, and
            a heading over their one row is the cheapest honest way to say so.

            A heading is a `li` with `role="presentation"` rather than a
            `role="group"` wrapper: the options stay DIRECT children of the
            listbox, so `aria-activedescendant` and every keyboard index keep
            addressing a flat list. The words are not lost to a screen reader
            either — a META option's own `aria-label` says what it is.
          -->
          <li
            v-if="row.meta !== null"
            class="gsb-group-head"
            role="presentation"
            data-testid="sidebar-suggestion-meta-head"
          >{{ t('mv.gallery.metaGroup') }}</li>
          <li
            v-else-if="rows[index - 1]?.meta != null"
            class="gsb-group-head"
            role="presentation"
            data-testid="sidebar-suggestion-tag-head"
          >{{ t('mv.gallery.searchSuggest') }}</li>
          <li
            :id="optionId(index)"
            class="gsb-option"
            role="option"
            :aria-selected="index === active"
            :data-tag="row.key"
            :data-meta="row.meta === null ? undefined : 'true'"
            :data-filtered="isFiltered(row.key) ? 'true' : undefined"
            :title="optionTitle(row)"
            :aria-label="optionLabel(row)"
            :data-testid="row.meta === null ? 'sidebar-suggestion' : 'sidebar-suggestion-meta'"
            @mousedown.prevent
            @click="pick(row.key)"
          >
            <!--
              The "this one is already filtering, choosing it removes it" mark.

              Its own class and its own glyph rather than a wash, because the wash is
              already the ACTIVE option's (`[aria-selected='true']` below) and a row
              can be both. Rendered on EVERY row and hidden by CSS until the row is
              marked, so no label is indented relative to its neighbours; `aria-hidden`
              throughout, so the `aria-label` above stays the row's description and a
              screen reader never reads a path.
            -->
            <svg
              class="gsb-option-mark"
              width="10"
              height="10"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="3"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M20 6 9 17l-5-5" />
            </svg>
            <span class="gsb-option-label">{{ row.label }}<span
              v-if="row.meta !== null"
              class="gsb-option-hint"
            >{{ metaHint(row.meta) }}</span></span>
            <span class="gsb-option-count">{{ row.count }}</span>
          </li>
        </template>
      </ul>
    </div>

    <!--
      The filter chips, which are what «Reset all tags» became.

      A `<span>` per chip with a `<button>` ✕ inside, never a button inside a
      button: the chip is not itself interactive — removing is the only action
      there is — and nesting interactive elements is what makes a chip's own
      keyboard behaviour undefined.

      `white-space: normal` + `overflow-wrap: anywhere` on the label, stated for
      the same reason `GallerySidebar.css:496-497` states them: `corners.css:69`
      puts a global `white-space: nowrap` on `.gv-chip`, and the owner's rule is
      that content is never dropped to fit. A tag wraps instead.
    -->
    <div v-if="selectedChips.length > 0" class="gsb-filters" data-testid="sidebar-filters">
      <span
        v-for="chip in selectedChips"
        :key="chip.tag"
        class="gsb-chip"
        data-testid="sidebar-filter-chip"
        :data-tag="chip.tag"
        :data-meta="chip.meta ? 'true' : undefined"
        :title="chip.hint"
      >
        <!--
          THE META MARK. A META chip carries its own glyph and the panel's word
          for the kind, so the row says «this is a library field, not one of my
          tags» without a colour the reader has to learn. Both are `aria-hidden`
          — the accessible name is the `aria-label` on the label span, which says
          it in words.

          A REAL TAG now carries the same quiet qualifier (2026-12-04), but with
          its SOURCE in it — the taxonomy family it was grouped under while it
          was still a suggestion. It reuses `.gsb-chip-kind` on purpose: one
          qualifier vocabulary in this row, so the eye does not have to tell two
          kinds of small caps apart. `data-meta` still means exactly one thing —
          «this is not a tag» — and a real tag never sets it.
        -->
        <component
          :is="chip.icon"
          v-if="chip.icon"
          class="gsb-chip-meta-icon"
          :size="11"
          weight="bold"
          aria-hidden="true"
          focusable="false"
        />
        <span
          class="gsb-chip-label"
          :aria-label="chip.ariaLabel"
        >{{ chip.label }}<span
          v-if="chip.kind !== undefined"
          class="gsb-chip-kind"
        >{{ ' ' + chip.kind }}</span></span>
        <button
          class="gsb-chip-x"
          type="button"
          data-testid="sidebar-filter-remove"
          :aria-label="t('mv.gallery.filterRemove', { label: chip.label })"
          @click="store.toggleTag(chip.tag)"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-linecap="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </span>

      <!--
        Clear-all, RESTYLED and MOVED. It used to be a line of 11px text under the
        field reading «Reset all tags (3)»; the owner read it as not fitting, and
        the reason is visible in the markup: a bare text line under a search box
        belongs to no other control in this panel.

        It is now the LAST item of the chip row — a ghost pill that borrows the
        row's 4px radius and its 12px type, so it reads as one more thing in the
        filter rather than a sentence about it. The count moved from the label to
        `aria-label`: with one chip per filter the reader can count, and a screen
        reader still gets the number.
      -->
      <button
        class="gsb-reset"
        type="button"
        data-testid="sidebar-clear-tags"
        :aria-label="t('mv.gallery.clearAllTags', { count: selectedCount })"
        @click="store.clearTags()"
      >{{ t('mv.gallery.clearAll') }}</button>
    </div>
  </div>
</template>

<style scoped>
/* Geometry is `GallerySearchField.vue` from the reference, with THREE owner
   changes on top of it (2026-11-14): the pill radius, the leading magnifier and
   the type. Unchanged from the reference: `gap: 4px`, `padding: 6px 8px` on the
   clear button, a 12px clear glyph, and `outline: 2px solid …; outline-offset:
   -1px` on the input. Colours map onto the M3 tokens; the reference's `--accent`
   ring is `--v2c-primary` here.

   No `margin: 0` anywhere: tokens.css's reset already zeroes every margin, so the
   reference's "load-bearing" `margin: 0` on the note is dead code in this build. */

/* ---------- the field ----------
   A plain block holding the row and the in-flow menu. No positioning context is
   needed any more: the menu below is in flow (see `.gsb-listbox`). */
.gsb-field {
  min-width: 0;
}

/* ---------- the row ---------- */
.gsb-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.gsb-input {
  width: 100%;
  min-width: 0;
  /* 30px on the left is the ICON's column, not spacing: 9px inset + 15px glyph
     + 6px before the first character. Stated as padding and not as a sibling
     box so the field keeps the row's full width and the clear button can appear
     without the text column shifting. */
  padding: 6px 8px 6px 30px;
  /* ONE STEP UP FROM THE REFERENCE, both axes (owner, 2026-11-14:
     «шрифт очень херовый — сделал бы потолще чуть-чуть»). The reference's 12px
     at 400 read thin next to the 12px/500 chips below it, in a field whose
     whole job is a tag name. 13px at 500 keeps it on the panel's weight ladder
     (chips are 500, headings 700) instead of inventing a 600. */
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  /* THE HEADER PILL'S RADIUS, not a new number. Measured live in Firefox at
     1440×900 on 2026-11-14: every pill in the header strip and every control in
     the toolbar computes `border-radius: 8px` (`.app-btn` and `.gv-btn` both read
     `--radius-sm` through `corners.css`), so this reads the SAME token rather
     than the literal that would drift from it. 8px, NOT a full round: no pill in
     this build is a `9999px` capsule — that value is banned outright and counted
     at zero by `MediaVaultCorners.test.ts`. */
  border-radius: var(--radius-sm, 8px);
  appearance: none;
}

/* ---------- the field's icon ----------
   Overlaid, never in flow: an icon in the flex row would take its 15px out of
   the input's own width, so the field would be 15px narrower than the one the
   row was sized for.

   `pointer-events: none` is the contract, not a nicety — the glyph sits on top
   of the input's own leading padding, so a click aimed at the box must pass
   through it and land on the INPUT. Verified with `elementFromPoint` at the
   glyph's centre in both themes: the topmost element there is the `<input>`.

   Centred by `top/bottom: 0` + `margin: auto 0` rather than by a transform: this
   file declares no motion, and a static `transform` here would be one more line
   for `GalleryUiFxMotionGates` to reason about for no gain. */
.gsb-input-wrap {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
}

.gsb-icon {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 9px;
  width: 15px;
  height: 15px;
  margin: auto 0;
  color: var(--v2c-on-surface-variant);
  pointer-events: none;
}

.gsb-input::placeholder {
  /* The field's own weight, inherited: `::placeholder` is a child of the input
     and takes its `font-weight`, so 500 here would be a second answer to the
     same question. Measured contrast against `--v2c-surface-container`:
     5.44:1 dark (`#9395a6` on `#1e2030`), 5.17:1 light (`#62627f` on `#eef0fa`) —
     both above the 4.5:1 floor for text this size. */
  color: var(--v2c-on-surface-variant);
}

.gsb-input:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: -1px;
}

.gsb-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--v2c-on-surface-variant);
  cursor: pointer;
}

/* ---------- the menu ----------
   IN FLOW under the field, full width of the panel's content box, and NOT
   `position: absolute`. The card (`.gv-panel`) is `overflow: hidden auto` with a
   `max-height`, so an absolutely positioned menu was clipped at the card's edge
   whenever the page's tag groups were short, and its bottom rows were reachable
   only by scrolling the whole panel. In flow the menu pushes the groups down and
   becomes part of the panel's own scrollable content, so every suggestion is
   reachable; `max-height` + `overflow-y: auto` bounds the menu itself while long
   wrapped labels stay inside it.

   NO `backdrop-filter`: banned across the gallery surfaces, and unnecessary — the
   menu is opaque `--v2c-surface-container-high`, so nothing behind it needs to
   bleed through.

   The 8-row cap (`MAX_TAG_SUGGESTIONS`) keeps the shortlist compact; 360px holds
   all eight rows with wrapped labels and scrolls only for a taller vocabulary. */
.gsb-listbox {
  margin: 6px 0 0;
  padding: 4px;
  list-style: none;
  max-height: 360px;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--v2c-surface-container-high);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: var(--radius-sm, 8px);
  box-shadow:
    0 1px 2px var(--v2c-shadow),
    0 4px 8px var(--v2c-shadow);
}

.gsb-option {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  font-size: 12px;
  line-height: 1.35;
  border-radius: 4px;
  color: var(--v2c-on-surface);
  cursor: pointer;
}

/* Hover FIRST, selected AFTER: the active option is a WASH in the primary
   container pair, and a row can be both hovered and pointed at — the active
   declaration must win the equal-specificity cascade rather than being replaced
   by the neutral hover tint. */
.gsb-option:hover {
  background: color-mix(in srgb, var(--v2c-on-surface-variant) 12%, transparent);
}

.gsb-option[aria-selected='true'] {
  background: var(--v2c-primary-container);
  color: var(--v2c-on-primary-container);
}

/* The label wraps rather than truncating, for the same reason the panel's chip
   does: `corners.css:69` declares a global `white-space: nowrap` on `.gv-chip`,
   and the owner's rule is that content is never dropped to fit. `flex: 1` lets
   the label take the row's slack while the count stays right-aligned. */
.gsb-option-label {
  flex: 1 1 auto;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.35;
}

/* ---------- the META group ----------
   `video` / `photo` are not tags, and the menu has to SAY so rather than rely on
   a colour the reader has to learn. Two marks, both quiet: a heading over the
   group, and a hint after the word itself (`all video files`, `images without
   tags`). No accent colour and no badge — an accent would read as a category the
   taxonomy does not have.

   `role="presentation"` on the heading (see the template), so it is a caption to
   the eye and NOT a list item to the keyboard: the options stay the listbox's
   own children and `active` stays one flat index. */
.gsb-group-head {
  padding: 4px 8px 2px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--v2c-on-surface-variant);
  opacity: 0.7;
  list-style: none;
  cursor: default;
}

/* The hint sits INSIDE `.gsb-option-label`, so a long word wraps the pair
   together instead of leaving the hint stranded on its own line. */
.gsb-option-hint {
  margin-left: 6px;
  font-family: var(--font, 'Medeo Sans', sans-serif);
  font-size: 11px;
  opacity: 0.65;
}

/* The count states the body token itself, the way `GallerySidebar.css:552` does
   for the sidebar's own chip counter — a `<span>` inside a control inherits that
   control's computed family, which is correct today only because
   `GalleryView.vue:371-376` reaches form controls through a `:deep()` type
   selector. Right-aligned by the row's `space-between`, never wrapping. */
.gsb-option-count {
  flex: 0 0 auto;
  align-self: baseline;
  font-family: var(--font, 'Medeo Sans', sans-serif);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1.35;
  white-space: nowrap;
  opacity: 0.6;
}

/* ---------- the already-filtering mark ----------
   Reserved on EVERY row and revealed by the parent's `data-filtered`, never
   `v-if`ed per row: a row that grew 18px only when it had something to say would
   indent its own label, which is the "some chips flush left, some indented"
   defect `GalleryUiSidebarChipTextAlignment.test.ts` exists to keep out of the
   SIDEBAR. Reserving the slot keeps every label on one left edge.

   `align-self` keeps the glyph on the first line of a wrapped label rather than
   stretching to the row's full height.

   No wash of its own — the wash is the ACTIVE option's, and a row can be both. */
.gsb-option-mark {
  flex-shrink: 0;
  align-self: center;
  width: 10px;
  height: 10px;
  visibility: hidden;
  color: var(--v2c-primary);
}

.gsb-option[data-filtered='true'] .gsb-option-mark {
  visibility: visible;
}

/* ---------- the filter chips ---------- */
.gsb-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 6px 0 0;
}

/* The panel's own chip vocabulary and nothing else: `GallerySidebar.css:489-499`
   gives a sidebar chip `border-radius: 4px`, `font-weight: 500` and 12px type
   with the paint inline. A third chip shape in the same 260px panel would be a
   thing the reader has to learn.

   `max-width: 100%` is the constraint; the failure mode it used to cause —
   ellipsis — is gone with the label's own wrapping rules. `display: inline-flex`
   is here (the panel's chips do not declare one) because the ✕ is a child and
   needs to sit on the label's baseline row. */
.gsb-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 4px 2px 8px;
  font-size: 12px;
  font-weight: 500;
  border-radius: 4px;
  color: var(--v2c-on-surface);
  background: color-mix(in srgb, var(--v2c-on-surface-variant) 12%, transparent);
}

.gsb-chip-label {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}

/* ---------- the META chip's two marks ----------
   The glyph sits on the label's own baseline row and takes its colour from the
   chip, so it cannot become a second accent in a 260px panel. The kind is the
   panel's word for «this is not a tag», at 10px against the chip's 12px: a
   qualifier, not a second label. */
.gsb-chip-meta-icon {
  flex-shrink: 0;
  opacity: 0.75;
}

.gsb-chip-kind {
  margin-left: 4px;
  font-size: 10px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  opacity: 0.55;
}

.gsb-chip-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  opacity: 0.6;
  cursor: pointer;
}

.gsb-chip-x:hover {
  opacity: 1;
}

/* ---------- clear-all ----------
   A ghost pill, last in the chip row. The 4px radius and the 12px type are the
   panel's; what makes it read as a CONTROL rather than a fifth tag is the
   outline, which no chip in this panel has, and the verb, which no tag has.
   There is no transition on it, so nothing here owes a motion gate. */
.gsb-reset {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  font-size: 12px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 4px;
  background: transparent;
  color: var(--v2c-on-surface-variant);
  cursor: pointer;
}

.gsb-reset:hover {
  color: var(--v2c-on-surface);
}

/* One focus rule for every small control in this block. */
.gsb-clear:focus-visible,
.gsb-chip-x:focus-visible,
.gsb-reset:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 1px;
}

/* No transition on any control here, so no reduced-motion gate is owed — and
   `GalleryUiFxMotionGates` pins this file's gate count at exactly 0. */

/* ---------- the phone: a menu row is a finger target ----------
   One component on both surfaces, but a 26px row is a POINTER row. In the phone
   bar (below 600px, `MobileChrome.vue`) the reader is a thumb, so the field, an
   option and a filter chip all take the 44px floor `MobileChrome.css` sets for
   every other control on that screen. The listbox's own `max-height` is
   unchanged in principle — it grows to 280px and SCROLLS, which is exactly what
   the owner asked of the popular-tags menu: «выпадает менюшка с популярными
   тегами, которые можно скроллить». No width is sniffed: the bar's own
   breakpoint is the query. */
@media (max-width: 599.98px) {
  .gsb-input {
    min-height: 44px;
  }

  .gsb-option {
    min-height: 44px;
    align-items: center;
    padding: 6px 8px;
  }

  /* The bar's menu opens over a wall it must leave readable: 400px holds all
     eight 44px rows plus headings and scrolls inside the menu if wrapped labels
     make it taller, instead of growing the sticky bar to the whole viewport. */
  .gsb-listbox {
    max-height: min(65dvh, 400px);
  }

  .gsb-group-head {
    padding-top: 8px;
  }

  /* A chip's ✕ is the chip's only action, so it grows with the row instead of
     staying a 16px pointer target. 28px inside a 44px chip: the chip itself is
     the touch target and the glyph does not become a second 44px plate in a row
     of tags (`form-factor-adaptation`: 44×44 for controls, and this one is inside
     one). */
  .gsb-chip {
    min-height: 44px;
    padding: 4px 6px 4px 12px;
  }

  .gsb-chip-x {
    width: 28px;
    height: 28px;
  }
}

</style>