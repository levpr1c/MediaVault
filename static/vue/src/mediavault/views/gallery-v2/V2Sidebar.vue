<script lang="ts">
// ── Module-scope fetch + cache (v1 TagSidebar.vue:26-44 shape, own copy) ──
// Same two endpoints, one GET per payload per session, offline -> empty.

interface CategoryEntry {
  name: string
  color: string
}

interface CategoriesPayload {
  categories?: CategoryEntry[]
  members?: Record<string, string[]>
  cat_colors?: Record<string, string>
  cat_map?: Record<string, string>
}

interface PopularTagEntry {
  name: string
  count: number
}

interface PopularTagsPayload {
  tags?: PopularTagEntry[]
}

let _catsCache: CategoriesPayload | null = null
let _catsInflight: Promise<CategoriesPayload> | null = null
let _tagsCache: PopularTagsPayload | null = null
let _tagsInflight: Promise<PopularTagsPayload> | null = null

/** Drop both module caches (tests / category CRUD invalidation). */
export function resetV2SidebarCache(): void {
  _catsCache = null
  _catsInflight = null
  _tagsCache = null
  _tagsInflight = null
}

async function loadV2Categories(): Promise<CategoriesPayload> {
  if (_catsCache) return _catsCache
  if (_catsInflight) return _catsInflight
  _catsInflight = (async (): Promise<CategoriesPayload> => {
    try {
      const res = await fetch('/api/categories')
      const data: CategoriesPayload = await res.json().catch(() => ({}))
      _catsCache = data && typeof data === 'object' ? data : {}
      return _catsCache
    } catch {
      // Offline -> empty, view stays alive (v1 contract).
      _catsCache = {}
      return _catsCache
    } finally {
      _catsInflight = null
    }
  })()
  return _catsInflight
}

async function loadV2PopularTags(): Promise<PopularTagsPayload> {
  if (_tagsCache) return _tagsCache
  if (_tagsInflight) return _tagsInflight
  _tagsInflight = (async (): Promise<PopularTagsPayload> => {
    try {
      const res = await fetch('/api/popular_tags')
      const data: PopularTagsPayload = await res.json().catch(() => ({}))
      _tagsCache = data && typeof data === 'object' ? data : {}
      return _tagsCache
    } catch {
      // Offline -> empty, view stays alive (v1 contract).
      _tagsCache = {}
      return _tagsCache
    } finally {
      _tagsInflight = null
    }
  })()
  return _tagsInflight
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhEyeClosed, PhX } from '@phosphor-icons/vue'
import { useGallery, GALLERY_QUERY_DEBOUNCE_MS } from '../../stores/useGallery'
import type { Ref } from 'vue'

/* The panel is permanently docked — no pin/unpin toggle exists
 * anywhere in the app; this panel only renders + emits hide. */
const emit = defineEmits<{
  'hide-sidebar': []
}>()

// ─── V2Sidebar — wrapping tag chips (legacy tags.js parity) ─────────────────
// Endpoints mirror v1 TagSidebar: GET /api/categories plus
// GET /api/popular_tags for raw counts; one GET per payload per session.
// Sections in server order, top-20 page tags per group by in-memory
// page frequency (D-TOP20); displayed counts are global popular counts
// with local page-count fallback. Full ranked lists stay in memory; the
// template shows the first V2_SIDEBAR_TOP20 with a "+N more" expander
// (legacy tags.js:162-174 maxShow + more line, here a toggle button).
// Side-search lives in a slot with a focus-safe default input: the input
// binds :value to the store (no local mirror to drift) and is never
// v-if'd, so section updates never destroy it or move focus.
// Mount contract: default content of GalleryV2View's #sidebar
// (gv2-sidebar-slot); parents/tests may still override the slot.
// Autocomplete (W2-1) ports v1 SearchBar.vue:72-177 logic verbatim in shape:
// local top-10 substring scan over loaded items, fallback over the sidebar's
// single mount GET of /api/popular_tags (W0-2 owner, module-cached: zero
// extra network, never per-keystroke), 150ms debounce to the store,
// ArrowUp/Down wrap + Enter pick + mousedown-fill + Esc refocus, clear-X,
// no-match hint, ARIA combobox. Markup/CSS below use v2 tokens only.

const gallery = useGallery()
const { t: tt } = useI18n()

/** Dropdown cap — v1 SearchBar.vue SEARCH_SUGGEST_MAX (legacy gallery.js:703). */
const V2_SEARCH_SUGGEST_MAX = 10

interface V2Suggest {
  name: string
  count: number
}

const cats: Ref<CategoriesPayload> = ref<CategoriesPayload>({})
const pop: Ref<PopularTagsPayload> = ref<PopularTagsPayload>({})
const ready = ref<boolean>(false)

onMounted(async () => {
  const [c, p] = await Promise.all([loadV2Categories(), loadV2PopularTags()])
  cats.value = c
  pop.value = p
  ready.value = true
})

interface V2Section {
  name: string
  color: string
  total: number
  tags: PopularTagEntry[]
}

/** Per-group cap — legacy renderCategorizedTags maxShow (tags.js:162). */
const V2_SIDEBAR_TOP20 = 20

/** Expanded groups (show the full ranked list past the top-20 cap). */
const expanded: Ref<string[]> = ref<string[]>([])

const sections = computed<V2Section[]>(() => {
  const globalCounts = new Map<string, number>()
  for (const entry of pop.value.tags ?? []) {
    if (entry && typeof entry.name === 'string') globalCounts.set(entry.name, entry.count ?? 0)
  }
  const hasPopular = (pop.value.tags ?? []).length > 0
  const pageCounts = new Map<string, number>()
  for (const item of gallery.items) {
    for (const raw of (item.tags || '').split(',')) {
      const tag = raw.trim()
      if (!tag) continue
      pageCounts.set(tag, (pageCounts.get(tag) ?? 0) + 1)
    }
  }
  const members = cats.value.members ?? {}
  const catMap = cats.value.cat_map ?? {}
  const colors = cats.value.cat_colors ?? {}
  const listed = cats.value.categories ?? []
  const baseNames: string[] =
    listed.length > 0 ? listed.map((c) => c.name) : Object.keys(members).sort()
  if (baseNames.length === 0) return []
  const fallbackGroup = baseNames.includes('general') ? 'general' : baseNames[0]!
  const buckets = new Map<string, Map<string, number>>()
  for (const [tag, local] of pageCounts) {
    let group = catMap[tag]
    if (!group || (!members[group] && !baseNames.includes(group))) {
      let found = ''
      for (const name of baseNames) {
        if ((members[name] ?? []).includes(tag)) {
          found = name
          break
        }
      }
      group = found || fallbackGroup
    }
    let bucket = buckets.get(group)
    if (!bucket) {
      bucket = new Map<string, number>()
      buckets.set(group, bucket)
    }
    bucket.set(tag, local)
  }
  const names = [...baseNames]
  for (const key of [...buckets.keys()].sort()) {
    if (!names.includes(key)) names.push(key)
  }
  const out: V2Section[] = []
  for (const name of names) {
    const bucket = buckets.get(name)
    if (!bucket || bucket.size === 0) continue
    const ranked = [...bucket.entries()].sort(
      (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    )
    const color =
      colors[name] ?? listed.find((c) => c.name === name)?.color ?? '#8b8ba3'
    out.push({
      name,
      color,
      total: ranked.length,
      tags: ranked.map(([tag, local]) => ({
        name: tag,
        count: hasPopular ? (globalCounts.get(tag) ?? local) : local,
      })),
    })
  }
  return out
})

/** Inline chip style — server category color verbatim (v1 TagSidebar idiom). */
function chipStyle(color: string): Record<string, string> {
  return {
    color,
    'border-color': color,
    'background-color': `color-mix(in srgb, ${color} 12%, transparent)`,
  }
}

/** Visible rows: top-20 default, full list once expanded. */
function visibleTags(s: V2Section): PopularTagEntry[] {
  if (expanded.value.includes(s.name)) return s.tags
  return s.tags.slice(0, V2_SIDEBAR_TOP20)
}

/** Hidden remainder behind the "+N more" expander. */
function moreCount(s: V2Section): number {
  return Math.max(0, s.total - V2_SIDEBAR_TOP20)
}

function isExpanded(name: string): boolean {
  return expanded.value.includes(name)
}

function toggleExpand(name: string): void {
  expanded.value = isExpanded(name)
    ? expanded.value.filter((n) => n !== name)
    : [...expanded.value, name]
}

/** Tagrow click -> toggle store query filter, re-click resets. */
function toggleTag(tag: string): void {
  gallery.setQuery(gallery.query === tag ? '' : tag)
  void gallery.fetchPage()
}

/** Local input mirror; the store stays the source of truth for outsiders. */
const input: Ref<string> = ref<string>(gallery.query)
const open = ref<boolean>(false)
const highlighted = ref<number>(-1)
/** Input handle for Esc-returns-focus (v1 SearchBar.vue T17c pattern). */
const inputEl: Ref<HTMLInputElement | null> = ref<HTMLInputElement | null>(null)

// Store is the source of truth from outside (tagrow/palette write setQuery
// directly) — mirror it back into the input (v1 SearchBar.vue:65-70 idiom).
watch(
  () => gallery.query,
  (q) => {
    if (q !== input.value) input.value = q
  },
)

/** Local scan: substring over tags of loaded items + counters (v1 :72-90). */
const localMatches = computed<V2Suggest[]>(() => {
  const q = input.value.trim().toLowerCase()
  if (!q) return []
  const counts = new Map<string, number>()
  for (const item of gallery.items) {
    for (const raw of (item.tags || '').split(',')) {
      const tag = raw.trim()
      if (!tag) continue
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  const out: V2Suggest[] = []
  for (const [name, count] of counts) {
    if (name.toLowerCase().includes(q)) out.push({ name, count })
  }
  out.sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
  return out.slice(0, V2_SEARCH_SUGGEST_MAX)
})

/**
 * Server fallback: filter the sidebar's single mount GET of popular_tags
 * (W0-2 shape {tags:[{name,count}]}, module-cached in loadV2PopularTags).
 * Applied ONLY when the local scan is empty; empty/fail payloads degrade
 * to silent item-tags mode, never a retry loop, never per-keystroke fetch.
 */
const fallbackMatches = computed<V2Suggest[]>(() => {
  const q = input.value.trim().toLowerCase()
  if (!q || localMatches.value.length > 0) return []
  return (pop.value.tags ?? [])
    .filter((t) => t.name.toLowerCase().includes(q))
    .slice(0, V2_SEARCH_SUGGEST_MAX)
})

const suggestions = computed<V2Suggest[]>(() =>
  localMatches.value.length > 0 ? localMatches.value : fallbackMatches.value,
)

const showDropdown = computed<boolean>(
  () => open.value && input.value.trim().length > 0 && suggestions.value.length > 0,
)

let searchTimer: ReturnType<typeof setTimeout> | null = null

function clearSearchTimer(): void {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
}

/** Side-search wiring: debounced setQuery + fetchPage. */
function onSideInput(e: Event): void {
  input.value = (e.target as HTMLInputElement).value
  open.value = true
  highlighted.value = -1
  clearSearchTimer()
  searchTimer = setTimeout(() => {
    searchTimer = null
    gallery.setQuery(input.value)
    void gallery.fetchPage()
  }, GALLERY_QUERY_DEBOUNCE_MS)
}

function commit(value: string): void {
  clearSearchTimer()
  input.value = value
  open.value = false
  highlighted.value = -1
  gallery.setQuery(value)
  void gallery.fetchPage()
}

/** Mousedown-fill: fires before input blur (legacy gallery.js:711). */
function pickSuggestion(name: string): void {
  commit(name)
}

function onSearchKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    inputEl.value?.focus()
    open.value = false
    highlighted.value = -1
    return
  }
  if (!showDropdown.value) {
    if (e.key === 'Enter') commit(input.value)
    return
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    highlighted.value = (highlighted.value + 1) % suggestions.value.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    highlighted.value =
      (highlighted.value - 1 + suggestions.value.length) % suggestions.value.length
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const pick =
      highlighted.value >= 0 ? suggestions.value[highlighted.value]!.name : input.value
    commit(pick)
  }
}

function onSearchBlur(): void {
  // Delayed close — mousedown on an option fires first.
  setTimeout(() => {
    open.value = false
  }, 120)
}

function clearSearch(): void {
  commit('')
}

onBeforeUnmount(() => {
  clearSearchTimer()
})
</script>

<template>
  <div class="gv2-tags" data-testid="gv2-tags">
    <!-- Top row: compact filter input first (no dead space above it) with
      the sidebar-hide visibility control docked to its right edge. -->
    <div class="gv2-top-row" data-testid="gv2-top-row">
      <slot name="side-search">
        <div class="gv2-side-searchwrap" data-testid="gv2-side-searchwrap">
        <input
          ref="inputEl"
          class="gv2-side-search"
          data-testid="gv2-side-search"
          type="search"
          :value="input"
          :placeholder="tt('mv.galleryV2.sideSearchPlaceholder')"
          :aria-label="tt('mv.galleryV2.sideSearchPlaceholder')"
          role="combobox"
          aria-autocomplete="list"
          :aria-expanded="showDropdown"
          aria-controls="gv2-side-list"
          :aria-activedescendant="
            highlighted >= 0 ? `gv2-side-opt-${highlighted}` : undefined
          "
          autocomplete="off"
          @input="onSideInput"
          @keydown="onSearchKeydown"
          @focus="open = true"
          @blur="onSearchBlur"
        />
        <button
          v-if="input"
          type="button"
          class="gv2-side-clear"
          :aria-label="tt('mv.gallery.searchClear')"
          :title="tt('mv.gallery.searchClear')"
          data-testid="gv2-side-clear"
          @mousedown.prevent="clearSearch"
        >
          <PhX aria-hidden="true" />
        </button>
        <ul
          v-if="showDropdown"
          id="gv2-side-list"
          class="gv2-side-list"
          role="listbox"
          :aria-label="tt('mv.gallery.searchSuggest')"
          data-testid="gv2-side-list"
        >
          <li
            v-for="(s, i) in suggestions"
            :id="`gv2-side-opt-${i}`"
            :key="s.name"
            role="option"
            :aria-selected="i === highlighted"
            class="gv2-side-item"
            :class="{ 'gv2-side-item-on': i === highlighted }"
            data-testid="gv2-side-item"
            @mousedown.prevent="pickSuggestion(s.name)"
            @mousemove="highlighted = i"
          >
            <span class="gv2-side-name">{{ s.name }}</span>
            <span class="gv2-side-count">({{ s.count }})</span>
          </li>
        </ul>
        <div
          v-else-if="open && input.trim() && ready && suggestions.length === 0"
          class="gv2-side-empty"
          data-testid="gv2-side-empty"
        >
          {{ tt('mv.gallery.searchEmpty') }}
        </div>
      </div>
      </slot>
      <!-- Permanently docked: no pin/unpin toggle exists anywhere in the
        app. Only the hide control stays here, docked to the filter input. -->
      <button
        type="button"
        class="gv2-chrome-btn gv2-top-hide"
        data-testid="gv2-sidebar-hide"
        :aria-label="tt('mv.galleryV2.sidebarHide')"
        :title="tt('mv.galleryV2.sidebarHide')"
        @click="emit('hide-sidebar')"
      >
        <PhEyeClosed :size="14" aria-hidden="true" />
      </button>
    </div>
    <div v-if="!ready" class="gv2-tags-loading" data-testid="gv2-tags-loading">
      {{ tt('mv.gallery.tagsLoading') }}
    </div>
    <div v-else-if="sections.length === 0" class="gv2-tags-empty" data-testid="gv2-tags-empty">
      {{ tt('mv.gallery.tagsEmpty') }}
    </div>
    <section
      v-for="s in sections"
      :key="s.name"
      class="gv2-tags-group"
      :data-testid="`gv2-tags-group-${s.name}`"
    >
      <div class="gv2-cat-name" :style="{ color: s.color }">
        <span>{{ s.name }}</span><span class="gv2-cat-total">({{ s.total }})</span>
      </div>
      <div class="gv2-chips">
        <button
          v-for="row in visibleTags(s)"
          :key="row.name"
          type="button"
          class="gv2-tagrow"
          :class="{ on: gallery.query === row.name }"
          :style="chipStyle(s.color)"
          :data-tag="row.name"
          data-testid="gv2-tagrow"
          :aria-label="row.name"
          :aria-pressed="gallery.query === row.name"
          @click="toggleTag(row.name)"
        >
          <span class="gv2-tag-name">{{ row.name }}</span><span class="n">({{ row.count }})</span>
        </button>
      </div>
      <button
        v-if="moreCount(s) > 0"
        type="button"
        class="gv2-tags-more"
        :data-testid="`gv2-tags-more-${s.name}`"
        :aria-expanded="isExpanded(s.name)"
        @click="toggleExpand(s.name)"
      >
        {{
          isExpanded(s.name)
            ? tt('mv.galleryV2.tagsLess')
            : tt('mv.gallery.tagsMore', { n: moreCount(s) })
        }}
      </button>
    </section>
  </div>
</template>

<style scoped>
.gv2-tags {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  /* W5-2 (D-SCROLL): the inner scroll box — padding moved here from the view
   * shell (which is now the hidden-overflow frame), so the themed thumb stays
   * fully inside the panel radius. Slim top padding: the filter input sits
   * first with no dead space above it, lining up with the first card row.
   * Comfortable width, both themes free via --v2c-primary. Static only:
   * zero transition/animation (T9 sweep). */
  box-sizing: border-box;
  padding: 12px 14px 18px;
  overflow-y: auto;
  max-height: calc(100vh - 160px);
  border-radius: 12px;
  scrollbar-width: auto;
  scrollbar-color: var(--v2c-primary) transparent;
}
.gv2-tags::-webkit-scrollbar {
  width: 12px;
}
.gv2-tags::-webkit-scrollbar-thumb {
  background: var(--v2c-primary);
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: content-box;
}
.gv2-tags::-webkit-scrollbar-track {
  background: transparent;
}
/* Top row: compact filter input first, hide control docked right. */
.gv2-top-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.gv2-top-row .gv2-side-searchwrap {
  flex: 1;
  min-width: 0;
}
.gv2-top-row .gv2-top-hide {
  flex: none;
  padding: 7px 10px;
}
.gv2-chrome-btn {
  display: inline-flex;
  align-items: center;
  padding: 7px 13px;
  border-radius: 9999px;
  background: var(--v2c-surface-container);
  border: 1px solid transparent;
  color: var(--v2c-on-surface-variant);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.gv2-chrome-btn:hover {
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container-high);
}
.gv2-chrome-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
/* Side-search: compact full-width input above the groups
 * (legacy #searchPanel input: 8px 10px, 12px, radius 8px). */
.gv2-side-search {
  width: 100%;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: 8px;
  padding: 8px 34px 8px 10px;
  color: var(--v2c-on-surface);
  font-family: inherit;
  font-size: 12px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.gv2-side-search:focus {
  outline: none;
  border-color: var(--v2c-primary);
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
/* Autocomplete wrap: anchors the dropdown + clear-X to the input. */
.gv2-side-searchwrap {
  position: relative;
  width: 100%;
}
.gv2-side-clear {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--v2c-on-surface-variant);
  background: none;
  border: 0;
  border-radius: 8px;
  cursor: pointer;
}
.gv2-side-clear:hover {
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container-high);
}
.gv2-side-clear:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
.gv2-side-list {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 30;
  max-height: 240px;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  list-style: none;
  background: var(--v2c-surface-container-high);
  border: 1px solid var(--input-border);
  border-radius: 8px;
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.55);
}
.gv2-side-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 10px;
  font-size: 13px;
  color: var(--v2c-on-surface-variant);
  border-radius: 6px;
  cursor: pointer;
}
.gv2-side-item-on {
  color: var(--v2c-on-surface);
  background: var(--v2c-primary-container);
}
.gv2-side-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv2-side-count {
  margin-left: auto;
  font-size: 11px;
  opacity: 0.75;
}
.gv2-side-empty {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 30;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--v2c-on-surface-variant);
  background: var(--v2c-surface-container-high);
  border: 1px solid var(--input-border);
  border-radius: 8px;
}
.gv2-tags-loading,
.gv2-tags-empty {
  font-size: 11px;
  color: var(--v2c-on-surface-variant);
  opacity: 0.6;
}
.gv2-tags-group {
  display: flex;
  flex-direction: column;
}
/* Category header — legacy tags.js:164 verbatim recipe: 12px/700 in the
 * group color, section total inline in parens (opacity .5, weight 400). */
.gv2-cat-name {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  margin: 6px 0 4px;
  font-size: 12px;
  font-weight: 700;
}
.gv2-cat-total {
  font-weight: 400;
  opacity: 0.5;
}
/* Wrapping chip flow — legacy tags.js:166 (flex + wrap + 4px gap). */
.gv2-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
/* Tag chips — legacy .tag-chip (base.css:241) + tags.js:169 inline recipe:
 * 12px/500, 3px 7px, count inside at half opacity. Pill radius (non-toolbar
 * chips are exempt from the 10px card/toolbar lock). Category color rides
 * the inline chipStyle (color-mix 12% wash, v1 TagSidebar idiom). */
.gv2-tagrow {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: auto;
  max-width: 100%;
  padding: 3px 7px;
  border: 1px solid transparent;
  border-radius: 9999px;
  background: none;
  color: var(--v2c-on-surface-variant);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: filter 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}
.gv2-tagrow:hover {
  filter: brightness(1.25);
  color: var(--v2c-on-surface);
}
.gv2-tagrow.on {
  color: var(--v2c-on-surface);
  background: var(--v2c-primary-container);
  border-color: var(--v2c-primary);
}
.gv2-tagrow:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
.gv2-tag-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv2-tagrow .n {
  font-size: 11px;
  opacity: 0.5;
}
/* "+N more" expander — legacy tags.js:173 recipe (10px, half opacity,
 * 2px 0 0 4px) as a keyboard-focusable toggle button. */
.gv2-tags-more {
  margin: 2px 0 0 4px;
  padding: 0;
  align-self: flex-start;
  font-family: inherit;
  font-size: 10px;
  color: var(--v2c-on-surface-variant);
  opacity: 0.5;
  background: none;
  border: 0;
  cursor: pointer;
}
.gv2-tags-more:hover {
  opacity: 1;
}
.gv2-tags-more:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
@media (prefers-reduced-motion: reduce) {
  .gv2-tagrow,
  .gv2-tags-more,
  .gv2-side-search {
    animation: none;
    transition: none;
  }
}
</style>
