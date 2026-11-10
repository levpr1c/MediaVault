<script setup lang="ts">
/**
 * The tag typeahead — `/api/new/tags?q=`, debounced, keyboard-complete.
 *
 * ── WHY IT OWNS ITS OWN DEBOUNCE ────────────────────────────────────────────
 * `draft` is the PENDING WRITE, not a second source of truth: the parent holds
 * the chosen tag, this holds what is being typed. They legitimately differ for
 * exactly `DEBOUNCE_MS`, and nowhere else — when the parent's value moves
 * somewhere `draft` is not, this field follows it. That is the same rule
 * `GallerySidebarSearch.vue` records for the same reason, and it is what keeps
 * the field from disagreeing with the search that is actually running.
 *
 * ── WHY THE QUERY IS TOKEN-GUARDED ──────────────────────────────────────────
 * Two keystrokes can produce two overlapping requests, and the slower one is not
 * necessarily the earlier one. A response whose token is stale is dropped, so the
 * menu can never answer a needle the reader has already replaced — the failure
 * mode otherwise is a list that looks current and is not.
 *
 * ── WHY PICKING IS AN EVENT, NOT A MODEL ────────────────────────────────────
 * There is no "partially chosen" tag. Picking emits the raw tag (never the
 * display label — `reiko_kaneko` is a tag, `reiko kaneko` is nothing), the parent
 * starts the search, and the panel closes. Clearing emits `clear`, which is a
 * different event because "no tag" is a different state from "a tag".
 */

import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhMagnifyingGlass, PhX } from '@phosphor-icons/vue'

import { categoryColor } from '../tags'
import { formatCount } from '../format'
import type { TagStat } from '../types'

/** Trailing edge, in ms. Long enough to skip a keystroke, short enough to feel live. */
const DEBOUNCE_MS = 250
/** The listbox the input's `aria-controls` names. A literal: one field, one menu. */
const LISTBOX_ID = 'nw-tag-suggestions'

const props = defineProps<{
  /** The tag currently being searched, if any. */
  value: string | null
  /** `/api/new/tags` — injected so the field never builds its own client. */
  searchTags: (query: string) => Promise<TagStat[]>
  /**
   * Override for the field's caption. The feeds page uses this field to add an
   * ARTIST, and a field labelled «Тег» in a dialog headed «Добавить артиста» reads
   * as two different questions; the default is the old caption, so nothing that
   * already mounts this component changes.
   */
  label?: string | null
}>()

const emit = defineEmits<{
  pick: [tag: string]
  clear: []
}>()

const { t } = useI18n()

const draft = ref<string>(props.value ?? '')
const results = ref<TagStat[]>([])
const searching = ref<boolean>(false)
const open = ref<boolean>(false)
const active = ref<number>(-1)
const inputRef = ref<HTMLInputElement | null>(null)

let timer: ReturnType<typeof setTimeout> | null = null
let token = 0

const panelOpen = computed<boolean>(() => open.value && draft.value.trim() !== '')
const activeId = computed<string | undefined>(() =>
  panelOpen.value && active.value >= 0 ? `nw-tag-option-${active.value}` : undefined,
)

function cancelPending(): void {
  if (timer !== null) clearTimeout(timer)
  timer = null
}

/** One query, stale-guarded. `q` is trimmed here so trailing spaces never reach the API. */
async function query(raw: string): Promise<void> {
  const needle = raw.trim()
  const mine = (token += 1)
  if (needle === '') {
    results.value = []
    searching.value = false
    return
  }
  searching.value = true
  try {
    const rows = await props.searchTags(needle)
    if (mine !== token) return
    results.value = rows
  } catch {
    if (mine !== token) return
    // A dead typeahead is a dead entry point, but it is not a page failure: the
    // strip above still works, so this degrades to "no matches" and nothing more.
    results.value = []
  } finally {
    if (mine === token) searching.value = false
  }
}

function onInput(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  draft.value = target.value
  active.value = -1
  open.value = true
  cancelPending()
  timer = setTimeout(() => {
    timer = null
    void query(draft.value)
  }, DEBOUNCE_MS)
}

function pick(stat: TagStat): void {
  cancelPending()
  open.value = false
  active.value = -1
  draft.value = stat.tag
  emit('pick', stat.tag)
  inputRef.value?.focus()
}

function clear(): void {
  cancelPending()
  token += 1
  draft.value = ''
  results.value = []
  open.value = false
  active.value = -1
  emit('clear')
  inputRef.value?.focus()
}

function onKeydown(event: KeyboardEvent): void {
  const count = results.value.length
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      if (!panelOpen.value) open.value = true
      if (count > 0) active.value = Math.min(active.value + 1, count - 1)
      return
    case 'ArrowUp':
      event.preventDefault()
      if (!panelOpen.value) open.value = true
      active.value = Math.max(active.value - 1, 0)
      return
    case 'Enter': {
      if (!panelOpen.value) return
      event.preventDefault()
      const stat = active.value >= 0 ? results.value[active.value] : results.value[0]
      if (stat !== undefined) pick(stat)
      return
    }
    case 'Escape':
      if (!panelOpen.value) return
      event.preventDefault()
      open.value = false
      inputRef.value?.focus()
  }
}

// The parent is the authority. When it moves (a strip chip was clicked), the
// field follows — but a no-op write never fights the text being typed.
watch(
  () => props.value,
  (next) => {
    if (next === null) {
      if (draft.value !== '') draft.value = ''
      return
    }
    if (draft.value !== next) {
      draft.value = next
      open.value = false
    }
  },
)

onBeforeUnmount(cancelPending)
</script>

<template>
  <div class="nw-field">
    <label class="nw-caps" for="nw-tag-input">{{ label ?? t('mv.new.tagLabel') }}</label>
    <div class="nw-field-box">
      <PhMagnifyingGlass class="nw-field-icon" :size="16" aria-hidden="true" />
      <input
        id="nw-tag-input"
        ref="inputRef"
        class="nw-field-input"
        data-testid="nw-tag-input"
        type="text"
        name="tag"
        autocomplete="off"
        spellcheck="false"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="panelOpen"
        :aria-controls="LISTBOX_ID"
        :aria-activedescendant="activeId"
        :aria-label="label ?? t('mv.new.tagLabel')"
        :placeholder="t('mv.new.tagPlaceholder')"
        :value="draft"
        @input="onInput"
        @keydown="onKeydown"
        @blur="open = false"
        @focus="open = true"
      />
      <button
        v-if="draft !== '' || value !== null"
        class="nw-field-clear"
        type="button"
        data-testid="nw-tag-clear"
        :aria-label="t('mv.new.tagClear')"
        @click="clear"
      >
        <PhX :size="13" aria-hidden="true" />
      </button>
    </div>

    <!--
      The menu. Rendered only while it has something to say about a non-empty
      needle, so a closed menu is ABSENT from the accessibility tree rather than
      an empty `listbox` announced as a list.
    -->
    <ul
      v-if="panelOpen"
      :id="LISTBOX_ID"
      class="nw-menu"
      role="listbox"
      data-testid="nw-tag-menu"
      :aria-label="t('mv.new.tagSuggestLabel')"
    >
      <li v-if="searching && results.length === 0" class="nw-menu-empty" role="presentation">
        {{ t('mv.new.tagSearching') }}
      </li>
      <li v-else-if="results.length === 0" class="nw-menu-empty" role="presentation">
        {{ t('mv.new.tagNoMatch') }}
      </li>
      <li
        v-for="(stat, index) in results"
        :id="`nw-tag-option-${index}`"
        :key="stat.tag"
        class="nw-menu-option"
        role="option"
        data-testid="nw-tag-option"
        :data-tag="stat.tag"
        :aria-selected="index === active"
        @mousedown.prevent
        @click="pick(stat)"
      >
        <span class="nw-dot" :style="{ background: categoryColor(stat.category) }" aria-hidden="true" />
        <span class="nw-menu-name">{{ stat.tag }}</span>
        <span class="nw-menu-count" data-testid="nw-tag-option-count">{{ formatCount(stat.count) }}</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
/* The field is the left rail's first object. Geometry: 36px tall, 8px radius
   from the token scale, hairline from `--input-border` so it survives both
   themes — the gallery's `color-mix(accent 8%)` hairline disappears on the
   light surface, and this is an input a reader has to see. */
.nw-field {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.nw-field-box {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px 0 10px;
  height: 36px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm);
  transition: border-color var(--transition), box-shadow var(--transition);
}

.nw-field-box:focus-within {
  border-color: var(--v2c-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--v2c-primary) 22%, transparent);
}

.nw-field-icon {
  flex-shrink: 0;
  color: var(--text2);
}

.nw-field-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  border: 0;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
}

.nw-field-input::placeholder {
  color: var(--text2);
}

/* The ring is on the BOX (`:focus-within`), so the input itself must not draw a
   second one — two rings on one control read as a bug. */
.nw-field-input:focus,
.nw-field-input:focus-visible {
  outline: none;
}

.nw-field-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
}

.nw-field-clear:hover {
  background: var(--surface2);
  color: var(--text);
}

.nw-field-clear:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 1px;
}

/* ---------- the menu ----------
   Opaque, no `backdrop-filter`: the gallery's ban is build-wide and the panel
   needs to be readable over the cards it covers anyway. It sits ONE STEP LIGHTER
   than the rail it hangs from (`--surface2` on `--surface`, `--border-light`):
   a flyout that shares the panel's exact color reads as a crop of the panel, and
   the reader cannot tell where the menu ends and the controls resume. */
.nw-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 5;
  max-height: 260px;
  overflow-y: auto;
  padding: 4px;
  margin: 0;
  list-style: none;
  background: var(--surface2);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-sm);
  box-shadow: 0 10px 24px -12px rgba(0, 0, 0, 0.55);
}

.nw-menu-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-chip);
  color: var(--text);
  font-size: 13px;
  cursor: pointer;
}

.nw-menu-option:hover {
  background: color-mix(in srgb, var(--text) 7%, transparent);
}

.nw-menu-option[aria-selected='true'] {
  background: var(--v2c-primary-container);
  color: var(--v2c-on-primary-container);
}

/* The tag name wraps rather than truncating: content is never dropped to fit. */
.nw-menu-name {
  flex: 1 1 auto;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}

/* The local count, right where the choice is made. Tabular figures keep the
   column of numbers from wobbling as the list changes. */
.nw-menu-count {
  flex-shrink: 0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.nw-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.nw-menu-empty {
  padding: 8px;
  font-size: 12px;
  color: var(--text2);
}

/* The caps label is a shared idiom, restated in each component that owns one
   rather than lifted into a global: this build has no utility layer, and a
   global `.nw-caps` would leak into the gallery's scoped world. */
.nw-caps {
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text2);
}
</style>
