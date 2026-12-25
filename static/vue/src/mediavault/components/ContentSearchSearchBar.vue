<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted } from 'vue'
import { PhMagnifyingGlass } from '@phosphor-icons/vue'
import i18n from '@/i18n'

/* ───────── Props / Emits ─────────
 * searchInput — two-way bound from the orchestrator (URL ?q= init + doSearch).
 * 'search' — user committed a query (Enter/click/autocomplete pick).
 * Autocomplete state (items / open / highlight) is local to this component.
 */
const props = defineProps<{
  searchInput: string
}>()

const emit = defineEmits<{
  'update:searchInput': [value: string]
  'search': [q: string]
}>()

/** `i18n.global` rather than `useI18n()`: this component is mounted bare by
 *  `__tests__/ContentSearch*.test.ts`, where the plugin is not installed. */
function t(key: string): string {
  return i18n.global.t(key)
}

const placeholder = computed<string>(() => t('mv.search.placeholder'))

// ── Local Autocomplete State ────────────────────────────────────

const inputWrap = ref<HTMLElement | null>(null)
const autocompleteList = ref<HTMLElement | null>(null)
const autocompleteItems = ref<string[]>([])
const showAutocomplete = ref(false)
const acIndex = ref(-1)

let autocompleteTimer: ReturnType<typeof setTimeout> | null = null

// ── Autocomplete ────────────────────────────────────────────────

async function fetchAutocomplete(q: string): Promise<void> {
  try {
    const res = await fetch('/api/tags/autocomplete?q=' + encodeURIComponent(q))
    if (!res.ok) { hideAutocomplete(); return }
    const tags: string[] = await res.json()
    if (!tags || !tags.length) { hideAutocomplete(); return }
    autocompleteItems.value = tags
    showAutocomplete.value = true
  } catch {
    hideAutocomplete()
  }
}

function hideAutocomplete(): void {
  // The pending debounce MUST die here too: it is armed by the last keystroke
  // and would fire ~150ms later, re-opening the dropdown over the results the
  // reader just asked for. Measured on the phone: press Enter, the list closes,
  // then the suggestions come back on their own.
  if (autocompleteTimer) {
    clearTimeout(autocompleteTimer)
    autocompleteTimer = null
  }
  acIndex.value = -1
  showAutocomplete.value = false
  autocompleteItems.value = []
}

function onSearchInput(e: Event): void {
  const val = (e.target as HTMLInputElement).value
  emit('update:searchInput', val)
  acIndex.value = -1
  if (autocompleteTimer) clearTimeout(autocompleteTimer)
  if (val.trim().length < 2) { hideAutocomplete(); return }
  autocompleteTimer = setTimeout(() => { fetchAutocomplete(val.trim()) }, 150)
}

function onSearchFocus(): void {
  const q = props.searchInput.trim()
  if (q.length >= 2) fetchAutocomplete(q)
}

function onSearchBlur(): void {
  setTimeout(hideAutocomplete, 200)
}

/**
 * Enter in the field.
 *
 * `preventDefault()` FIRST, on every Enter: the input sits in a `<form>`, so
 * the browser would otherwise fire an implicit submission on top of this
 * handler and the page would search twice.
 *
 * The composition guard is the other half: an IME user presses Enter to CONFIRM
 * a candidate, and `KeyboardEvent.isComposing` is true for exactly that
 * keystroke. `keyCode === 229` is the Safari fallback, where the confirming
 * keydown can arrive after `compositionend` has already reset `isComposing`.
 */
function onSearchKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
    e.preventDefault()
    if (e.isComposing || e.keyCode === 229) return
    if (acIndex.value >= 0 && autocompleteItems.value[acIndex.value]) {
      selectAutocomplete(autocompleteItems.value[acIndex.value])
      return
    }
    hideAutocomplete()
    const q = props.searchInput.trim()
    if (q) emit('search', q)
    return
  }
  if (e.key === 'Escape') {
    hideAutocomplete()
    return
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const len = autocompleteItems.value.length
    if (!len) return
    if (e.key === 'ArrowDown') {
      acIndex.value = (acIndex.value + 1) % len
    } else {
      acIndex.value = acIndex.value <= 0 ? len - 1 : acIndex.value - 1
    }
    // Keep the highlighted option inside the 320px scroll window.
    void nextTick(() => {
      const list = autocompleteList.value
      const item = list?.querySelector<HTMLElement>('.cs-autocomplete-highlight')
      item?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      // Never let reveal-on-keyboard pan the list sideways: the highlighted row
      // must keep its left padding flush with the rest of the list.
      if (list) list.scrollLeft = 0
    })
  }
}

function selectAutocomplete(tag: string): void {
  emit('update:searchInput', tag)
  hideAutocomplete()
  emit('search', tag)
}

/** The form's submit: the Search button, and any implicit submission path. */
function onSubmit(): void {
  hideAutocomplete()
  const q = props.searchInput.trim()
  if (q) emit('search', q)
}

// Click outside autocomplete → close (was a document listener in the monolith)
function onDocumentClick(e: MouseEvent): void {
  const wrap = inputWrap.value
  if (wrap && !wrap.contains(e.target as Node)) {
    hideAutocomplete()
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onDocumentClick)
})

onUnmounted(() => {
  document.removeEventListener('mousedown', onDocumentClick)
  if (autocompleteTimer) clearTimeout(autocompleteTimer)
})
</script>

<template>
  <!--
    ONE ROW, ALWAYS: field + the page's single primary action.

    It used to stack below 768px, which put a full-width "Search" button under
    a full-width field on exactly the screen where vertical room is scarcest —
    the owner's phone screenshot. A row is both shorter and the shape a phone
    user already expects from a search surface.

    `<form role="search">` is the platform's own semantics for this: a search
    landmark plus a real submit path, so Enter, the on-screen "go" key and the
    button all reach the same place without extra wiring. (`<search>` would be
    the newer element for the same role; the type layer in this build does not
    know it yet, and a landmark role is the identical accessibility contract.)
  -->
  <form class="cs-search cs-search-box" role="search" method="get" @submit.prevent="onSubmit">
    <label class="cs-search-label" for="cs-query">{{ t('mv.search.label') }}</label>
    <div ref="inputWrap" class="cs-input-wrap">
      <input
        id="cs-query"
        type="search"
        class="cs-input"
        name="q"
        :placeholder="placeholder"
        :value="searchInput"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        enterkeyhint="search"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="showAutocomplete && autocompleteItems.length > 0"
        :aria-controls="showAutocomplete && autocompleteItems.length > 0 ? 'cs-autocomplete-list' : undefined"
        :aria-activedescendant="acIndex >= 0 ? `cs-autocomplete-opt-${acIndex}` : undefined"
        @input="onSearchInput"
        @keydown="onSearchKeydown"
        @focus="onSearchFocus"
        @blur="onSearchBlur"
      />
      <!-- Autocomplete Dropdown: full-width under the field, scrollable to 320px -->
      <div
        v-if="showAutocomplete && autocompleteItems.length"
        id="cs-autocomplete-list"
        ref="autocompleteList"
        class="cs-autocomplete"
        role="listbox"
      >
        <div
          v-for="(item, i) in autocompleteItems"
          :id="`cs-autocomplete-opt-${i}`"
          :key="item"
          class="cs-autocomplete-item"
          :class="{ 'cs-autocomplete-highlight': i === acIndex }"
          role="option"
          :aria-selected="i === acIndex"
          :title="item"
          @mousedown.prevent="selectAutocomplete(item)"
        >
          <span class="cs-autocomplete-text">{{ item }}</span>
        </div>
      </div>
    </div>
    <button class="cs-search-btn" type="submit">
      <PhMagnifyingGlass :size="16" weight="bold" aria-hidden="true" />
      <span class="cs-search-btn-label">{{ t('mv.search.submit') }}</span>
    </button>
  </form>
</template>

<style scoped>
/* ── SearchBox: one row at every width ── */
.cs-search {
  display: block;
  margin-bottom: 12px;
}

.cs-search-box {
  display: flex;
  align-items: stretch;
  gap: 8px;
  position: relative;
}

/* The field's own name, for a screen reader and for the browser's autofill
   heuristics. Visually hidden with the canonical clip recipe rather than
   `display: none`, which would take it out of the accessibility tree — and it
   is NOT a placeholder stand-in: a label that disappears on first keystroke is
   not a label. */
.cs-search-label {
  position: absolute;
  clip-path: inset(50%);
  overflow: hidden;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  white-space: nowrap;
}

.cs-input-wrap {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
}

.cs-input {
  width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  border: 1px solid var(--input-border);
  border-radius: 8px;
  background: var(--input-bg);
  color: var(--text, #e0e0e0);
  /* `max(16px, 1em)`: below 16px a phone browser zooms the page on focus, which
     would leave the wall of results scrolled sideways for the rest of the
     session. The floor is an absolute 16px on purpose — this build's root
     font-size is 15px, so a bare `1rem` floor lands under the threshold and
     guards nothing. */
  font-family: inherit;
  font-size: max(16px, 1em);
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.15s;
}

.cs-input:focus-visible {
  border-color: var(--v2c-primary, #6366f1);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
}

.cs-search-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: 0 0 auto;
  min-width: 44px;
  min-height: 44px;
  padding: 0 18px;
  border: none;
  border-radius: 8px;
  background: var(--v2c-primary, #6366f1);
  color: var(--ob-accent-ink, #fff);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  font-family: inherit;
  transition: background 0.15s;
}

.cs-search-btn:hover {
  background: color-mix(in srgb, var(--v2c-primary, #6366f1) 84%, var(--ob-ground, #000));
}

.cs-search-btn:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

/* ── Autocomplete ──
   Anchored directly under the field, full width, no layout shift (absolute).
   Rows are comfortable (40px) with the full tag text on one line: ellipsis only
   kicks in for a tag wider than the field, and `title` keeps the rest readable.
   The list scrolls inside a 320px cap so every returned item is reachable. */
.cs-autocomplete {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: auto;
  /* Content-sized, not stretched across an entire desktop input: a handful of
     short tag suggestions should read as a compact list, not a 1500px sheet of
     empty rows. Grows to fit the longest tag; only a phone-width cap forces
     wrapping — text is never clipped (title keeps the full key too). */
  width: max-content;
  min-width: min(100%, 260px);
  max-width: 100%;
  z-index: 100;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  max-height: 320px;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  background: var(--ob-well, var(--surface, #1a1a1a));
  border: 1px solid var(--ob-rule, var(--border, #333));
  border-radius: var(--radius-md, 12px);
  box-shadow: 0 10px 28px var(--ob-shadow, rgba(0, 0, 0, 0.32));
}

.cs-autocomplete-item {
  display: flex;
  align-items: center;
  align-self: stretch;
  flex: 0 0 auto;
  box-sizing: border-box;
  min-width: 0;
  min-height: 36px;
  padding: 8px 12px;
  border-radius: var(--radius-sm, 8px);
  font-size: 14px;
  line-height: 1.35;
  cursor: pointer;
  color: var(--ob-ink, var(--text, #e0e0e0));
  transition:
    background-color 0.12s ease,
    color 0.12s ease,
    box-shadow 0.12s ease;
}

.cs-autocomplete-text {
  flex: 1 1 auto;
  min-width: 0;
  /* Wrap instead of truncating: a long tag is the whole point of the row. */
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.35;
}

.cs-autocomplete-item:hover {
  background: var(--ob-raise, var(--surface2, #2a2a2a));
}

.cs-autocomplete-highlight,
.cs-autocomplete-highlight:hover {
  /* Same quiet plate as the gallery sidebar search (`gsb-option`): a fill only,
     no side stripe — the bar read as a stray white line and shifted the glyph. */
  background: var(--ob-accent-wash, var(--v2c-primary-container, rgba(255, 255, 255, 0.12)));
  color: var(--ob-ink-bright, var(--ob-ink, var(--text, #e0e0e0)));
}

.cs-autocomplete-item:focus-visible {
  outline: 2px solid var(--ob-focus, var(--v2c-primary, #6366f1));
  outline-offset: -2px;
}

/* ── Phone ──
   The row stays; only the padding shrinks, so the field keeps its width and the
   button keeps its 44px target. The label is dropped visually (the magnifier
   is the affordance) but the button still carries an accessible name. */
@media (max-width: 599.98px) {
  .cs-search {
    margin-bottom: 10px;
  }

  .cs-search-box {
    gap: 6px;
  }

  .cs-input {
    padding: 10px 12px;
    min-height: 44px;
  }

  .cs-search-btn {
    padding: 0 14px;
  }

  .cs-search-btn-label {
    /* Keeps the accessible name, removes the pixels. */
    position: absolute;
    clip-path: inset(50%);
    overflow: hidden;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    border: 0;
    white-space: nowrap;
  }
}

/* Coarse pointers get a taller target than the 44px floor. */
@media (pointer: coarse) {
  .cs-input,
  .cs-search-btn {
    min-height: 48px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cs-input,
  .cs-search-btn,
  .cs-autocomplete-item {
    transition: none;
  }
}
</style>
