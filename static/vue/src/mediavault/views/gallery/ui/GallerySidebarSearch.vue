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

import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { PhMagnifyingGlass } from '@phosphor-icons/vue'
import { useGalleryStore } from '../../../stores/useGallery'
import { countMetaTag, metaTagKeyOf, type MetaTagKey } from '../core/meta-tags'
import { t } from './gallery-i18n'
import {
  countTags,
  decodeTagEntities,
  tagSuggestions,
  type SidebarChip,
} from './use-gallery-sidebar-groups'

/** The listbox the field's `aria-controls` names. A literal: one search block. */
const LISTBOX_ID = 'gsb-suggestions'

const store = useGalleryStore()

/** Display spelling: decoded entities, underscores kept (`big_breasts`). */
function displayTag(tag: string): string {
  return decodeTagEntities(tag)
}

function joinTags(tags: readonly string[]): string {
  return tags.map(displayTag).join(' ')
}

/**
 * THE FIELD IS A BOORU-STYLE TAG QUERY (owner, 2026-12-26):
 *   «Теги должны быть в поисковом табле, а не как приклеенные штуки, которые
 *   можно отсоединить».
 * So there are no removable pill tokens at all. The applied tags ARE the text of
 * one auto-growing textarea (`big_ass big_breasts`), edited like any query; the
 * box wraps and grows downward as more tags are typed. Enter commits the tokens
 * into `store.selectedTags` (exact tag filter), suggestions are driven by the
 * token under the caret / at the end, and clicking a suggestion toggles that tag
 * in the same text.
 */
const draft = ref<string>(joinTags(store.selectedTags))
const focused = ref(false)
const inputRef = ref<HTMLTextAreaElement | null>(null)

/** The token currently being typed — after the last space/comma. */
const typingToken = computed<string>(() => {
  const parts = draft.value.trim().split(/[\s,]+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] ?? '' : ''
})

/** Split a whole field text into raw token strings (spaces and commas divide). */
function tokensOf(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

// ── the suggestion vocabulary ───────────────────────────────────────────────
const pageCounts = computed<ReadonlyMap<string, number>>(() => countTags(store.paged))
const suggestions = computed<readonly SidebarChip[]>(() =>
  tagSuggestions(pageCounts.value, typingToken.value),
)

/** How many rows each META word would keep — over `store.paged`, the current page. */
const metaCounts = computed<Readonly<Record<MetaTagKey, number>>>(() => ({
  video: countMetaTag(store.paged, 'video'),
  photo: countMetaTag(store.paged, 'photo'),
  gif: countMetaTag(store.paged, 'gif'),
  animated: countMetaTag(store.paged, 'animated'),
  sound: countMetaTag(store.paged, 'sound'),
}))

interface SuggestionRow {
  readonly key: string
  readonly label: string
  readonly count: number
  readonly meta: MetaTagKey | null
}

const rows = computed<readonly SuggestionRow[]>(() => {
  const meta = metaTagKeyOf(typingToken.value)
  const list: SuggestionRow[] = []
  if (meta !== null) list.push({ key: meta, label: meta, count: metaCounts.value[meta], meta })
  for (const chip of suggestions.value) {
    list.push({ key: chip.tag, label: chip.label, count: chip.count, meta: null })
  }
  return list
})

const open = ref(false)
const active = ref(-1)

const panelOpen = computed<boolean>(() => open.value && rows.value.length > 0)

function metaHint(key: MetaTagKey): string {
  return t(`mv.gallery.metaHint.${key}`)
}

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

function optionTitle(row: SuggestionRow): string | undefined {
  if (row.meta !== null) return metaHint(row.meta)
  return isFiltered(row.key) ? t('mv.gallery.suggestionFiltered') : undefined
}

function isFiltered(tag: string): boolean {
  return store.selectedTags.includes(tag)
}

function optionId(index: number): string {
  return `gsb-suggestion-${index}`
}

function activeId(): string | undefined {
  return panelOpen.value && active.value >= 0 ? optionId(active.value) : undefined
}

function closePanel(): void {
  open.value = false
  active.value = -1
}

function autoGrow(): void {
  const el = inputRef.value
  if (!el) return
  el.style.height = 'auto'
  const next = el.scrollHeight
  if (next > 0) el.style.height = `${next}px`
}

function onInput(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLTextAreaElement)) return
  draft.value = target.value
  active.value = -1
  open.value = typingToken.value.trim() !== ''
  nextTick(autoGrow)
}

/**
 * Resolve a typed/displayed token to the canonical DB key when the corpus knows
 * one. Spaces in a multi-word tag are the booru shorthand for underscores and
 * display-decoded entities map back to the raw key (`lana's_mother` →
 * `lana&#039;s_mother`).
 */
function canonicalTag(raw: string): string | null {
  const norm = raw.trim().replace(/\s+/g, '_').toLowerCase()
  if (norm === '') return null
  for (const key of pageCounts.value.keys()) {
    if (key.toLowerCase() === norm || displayTag(key).toLowerCase() === norm) return key
  }
  for (const item of store.items) {
    for (const part of item.tags.split(',')) {
      const tag = part.trim()
      if (tag.toLowerCase() === norm || displayTag(tag).toLowerCase() === norm) return tag
    }
  }
  return null
}

function normalizeTagList(tags: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of tags) {
    const tag = canonicalTag(raw) ?? raw.trim().replace(/\s+/g, '_').toLowerCase()
    if (tag !== '' && !out.includes(tag)) out.push(tag)
  }
  return out
}

/** Write the tag set to the store and mirror it back into the field text. */
function commitTags(tags: readonly string[]): void {
  const next = normalizeTagList(tags)
  if (store.query !== '') store.setQuery('')
  store.setTags(next)
  draft.value = joinTags(next)
  nextTick(autoGrow)
}

/**
 * Choosing a suggestion edits the field text and applies the result. A second
 * pick of a tag already present removes it (same toggle meaning as the sidebar
 * chip); otherwise the token being typed is replaced by the raw key, or the key
 * is appended when the field ends in whitespace.
 */
function pick(key: string): void {
  closePanel()
  // Already an applied filter → the pick removes it (same toggle meaning as the
  // sidebar chip); draft text (including a half-typed needle) is replaced by the
  // remaining applied tags.
  if (isFiltered(key)) {
    commitTags(store.selectedTags.filter((tag) => tag !== key))
    return
  }
  const tags = tokensOf(draft.value)
  if (typingToken.value.trim() !== '') {
    tags[tags.length - 1] = key
  } else {
    tags.push(key)
  }
  commitTags(tags)
}

/**
 * Enter applies the field text as tags (exact filter), not as a substring query.
 * A whole multi-word draft that resolves to one known tag (`Big Breasts`) is
 * accepted as that tag; otherwise spaces/commas separate tags.
 */
function applyDraft(): void {
  const raw = draft.value.trim()
  closePanel()
  if (raw === '') return
  const whole = raw.includes(',') ? null : canonicalTag(raw.replace(/\s+/g, '_'))
  const tags = whole !== null ? [whole] : tokensOf(raw)
  commitTags(tags)
}

function clear(): void {
  closePanel()
  draft.value = ''
  if (store.query !== '') store.setQuery('')
  store.setTags([])
  nextTick(autoGrow)
}

function onFocus(): void {
  focused.value = true
}

function onBlur(): void {
  focused.value = false
  closePanel()
}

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
    case 'Enter': {
      event.preventDefault()
      if (panelOpen.value && active.value >= 0 && active.value < count) {
        const row = rows.value[active.value]
        if (row !== undefined) pick(row.key)
        return
      }
      applyDraft()
      return
    }
    case 'Escape':
      if (!panelOpen.value) return
      event.preventDefault()
      closePanel()
      inputRef.value?.focus()
  }
}

// External writes (sidebar chips, tile chips, empty-state clear, deep links)
// update the field text when the reader is not editing it.
watch(
  () => store.selectedTags,
  (tags) => {
    if (focused.value) return
    const next = joinTags(tags)
    if (draft.value === next) return
    draft.value = next
    nextTick(autoGrow)
  },
  { immediate: true },
)

// The toolbar/lightbox `query` sink still reaches the box when no tag filter owns it.
watch(
  () => store.query,
  (next) => {
    if (next === '' || next === draft.value || focused.value) return
    draft.value = next
    closePanel()
    nextTick(autoGrow)
  },
)

onMounted(autoGrow)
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
          <textarea
            ref="inputRef"
            class="gsb-input"
            data-testid="sidebar-search"
            name="q"
            rows="1"
            autocomplete="off"
            spellcheck="false"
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
            @focus="onFocus"
            @blur="onBlur"
          ></textarea>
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
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
}

/* THE TAGGED SEARCH FIELD, BOORU-STYLE. The field itself is an auto-growing
   textarea: applied tags live as plain text inside it (`big_ass big_breasts`),
   no removable pill boxes. It wraps and therefore grows DOWNWARD with more
   tags; `field-sizing: content` is the CSS half and `autoGrow()` sets the pixel
   height from scrollHeight as the fallback. No height cap and no inner scroll. */
.gsb-input-wrap {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
}

.gsb-input {
  display: block;
  width: 100%;
  min-width: 0;
  /* 30px on the left is the ICON's column: 9px inset + 15px glyph + 6px gap. */
  padding: 6px 8px 6px 30px;
  /* ONE STEP UP FROM THE REFERENCE, both axes (owner, 2026-11-14:
     «шрифт очень херовый — сделал бы потолще чуть-чуть»). */
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  line-height: 1.35;
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: var(--radius-sm, 8px);
  appearance: none;
  resize: none;
  overflow-y: hidden;
  field-sizing: content;
}

/* ---------- the field's icon ----------
   Overlaid, never in flow, on the FIRST text line: as the textarea grows downward
   with wrapped tags the glyph stays beside the start of the query. No transform:
   this file declares no motion. */
.gsb-icon {
  position: absolute;
  top: 9px;
  left: 9px;
  width: 15px;
  height: 15px;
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

/* One focus rule for every small control in this block. */
.gsb-clear:focus-visible {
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
}

</style>