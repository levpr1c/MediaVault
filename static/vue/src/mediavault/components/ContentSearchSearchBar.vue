<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { PhMagnifyingGlass } from '@phosphor-icons/vue'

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

// ── Local Autocomplete State ────────────────────────────────────

const inputWrap = ref<HTMLElement | null>(null)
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

function onSearchKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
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
  }
}

function selectAutocomplete(tag: string): void {
  emit('update:searchInput', tag)
  hideAutocomplete()
  emit('search', tag)
}

function onSearchButtonClick(): void {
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
  <!-- SearchBar -->
  <div class="cs-search-box">
    <div ref="inputWrap" class="cs-input-wrap">
      <input
        type="text"
        class="cs-input"
        placeholder="Search tags... (e.g. score:>500 wings)"
        :value="searchInput"
        autocomplete="off"
        @input="onSearchInput"
        @keydown="onSearchKeydown"
        @focus="onSearchFocus"
        @blur="onSearchBlur"
      />
      <!-- Autocomplete Dropdown -->
      <div v-if="showAutocomplete && autocompleteItems.length" class="cs-autocomplete">
        <div
          v-for="(item, i) in autocompleteItems"
          :key="item"
          class="cs-autocomplete-item"
          :class="{ 'cs-autocomplete-highlight': i === acIndex }"
          @mousedown.prevent="selectAutocomplete(item)"
        >
          {{ item }}
        </div>
      </div>
    </div>
    <button class="cs-search-btn" @click="onSearchButtonClick">
      <PhMagnifyingGlass :size="16" weight="bold" />
      <span>Search</span>
    </button>
  </div>
</template>

<style scoped>
/* ── SearchBox ── */
.cs-search-box {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.cs-input-wrap {
  position: relative;
  flex: 1;
}

.cs-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: var(--surface, #1a1a1a);
  color: var(--text, #e0e0e0);
  font-size: 14px;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.15s;
}

.cs-input:focus {
  border-color: var(--primary, #6366f1);
  box-shadow: 0 0 0 2px var(--primary-alpha, rgba(99, 102, 241, 0.08));
}

.cs-search-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border: none;
  border-radius: 8px;
  background: var(--primary, #6366f1);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  font-family: inherit;
  transition: background 0.15s;
}

.cs-search-btn:hover {
  background: var(--primary-hover, #5558e6);
}

/* ── Autocomplete ── */
.cs-autocomplete {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  z-index: 100;
  background: var(--surface, #1a1a1a);
  border: 1px solid var(--border, #333);
  border-radius: 0 0 8px 8px;
  max-height: 240px;
  overflow-y: auto;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
}

.cs-autocomplete-item {
  padding: 8px 12px;
  font-size: 13px;
  cursor: pointer;
  color: var(--text, #e0e0e0);
  transition: background 0.1s;
}

.cs-autocomplete-item:hover,
.cs-autocomplete-highlight {
  background: var(--surface2, #2a2a2a);
}

/* ── Responsive ── */
@media (max-width: 480px) {
  .cs-search-box {
    flex-direction: column;
  }

  .cs-search-btn {
    justify-content: center;
  }
}

@media (min-width: 481px) and (max-width: 768px) {
  .cs-search-box {
    flex-direction: column;
  }

  .cs-search-btn {
    justify-content: center;
  }
}
</style>
