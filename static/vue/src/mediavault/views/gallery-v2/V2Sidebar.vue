<script lang="ts">
// Fetch + module cache moved to ./v2sidebar/sidebarApi.ts; re-exported here
// because the suites import resetV2SidebarCache straight from this SFC.
export { resetV2SidebarCache } from './v2sidebar/sidebarApi'
</script>

<script setup lang="ts">
/* ─── V2Sidebar — wrapping tag chips (legacy tags.js parity) ─────────────────
 * Endpoints mirror v1 TagSidebar: GET /api/categories plus GET /api/popular_tags
 * for raw counts; one GET per payload per session, offline -> empty. Split at
 * its seams, behaviour untouched: grouping/ranking + the top-20 expander
 * (useV2SidebarSections), the autocomplete (useV2SideSearch) and the leaf nodes
 * live in ./v2sidebar/. What stays here is the panel box, the focus-safe filter
 * input (never v-if'd — :value binds the store, so section updates can neither
 * destroy it nor move focus), the slot it renders in, and the CSS families the
 * suites assert by raw string against THIS source (the scroll box, the search
 * input, the tagrow + option rows, the motion gate). Mount contract: default
 * content of GalleryV2View's #sidebar (gv2-sidebar-slot). */
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGallery } from '../../stores/useGallery'
import type { CategoriesPayload, PopularTagsPayload } from './v2sidebar/sidebarApi'
import { loadV2Categories, loadV2PopularTags } from './v2sidebar/sidebarApi'
import { useV2SidebarSections } from './v2sidebar/useV2SidebarSections'
import { useV2SideSearch } from './v2sidebar/useV2SideSearch'
import V2SideClear from './v2sidebar/V2SideClear.vue'
import V2SideDropdown from './v2sidebar/V2SideDropdown.vue'
import V2SideNoMatch from './v2sidebar/V2SideNoMatch.vue'
import V2SideOption from './v2sidebar/V2SideOption.vue'
import V2SidebarHide from './v2sidebar/V2SidebarHide.vue'
import V2TagChip from './v2sidebar/V2TagChip.vue'
import V2TagGroup from './v2sidebar/V2TagGroup.vue'
import V2TagsStatus from './v2sidebar/V2TagsStatus.vue'

/* The panel is permanently docked — no pin/unpin toggle exists
 * anywhere in the app; this panel only renders + emits hide. */
const emit = defineEmits<{
  'hide-sidebar': []
}>()

const gallery = useGallery()
const { t: tt } = useI18n()

const cats = ref<CategoriesPayload>({})
const pop = ref<PopularTagsPayload>({})
const ready = ref<boolean>(false)

onMounted(async () => {
  const [c, p] = await Promise.all([loadV2Categories(), loadV2PopularTags()])
  cats.value = c
  pop.value = p
  ready.value = true
})

const { sections, visibleTags, moreCount, isExpanded, toggleExpand, toggleTag } =
  useV2SidebarSections(gallery, cats, pop)
const {
  input, open, highlighted, inputEl, suggestions, showDropdown,
  onSideInput, onSearchKeydown, onSearchBlur, pickSuggestion, clearSearch,
} = useV2SideSearch(gallery, pop)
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
          :aria-activedescendant="highlighted >= 0 ? `gv2-side-opt-${highlighted}` : undefined"
          autocomplete="off"
          @input="onSideInput"
          @keydown="onSearchKeydown"
          @focus="open = true"
          @blur="onSearchBlur"
        />
        <V2SideClear v-if="input" @clear="clearSearch" />
        <V2SideDropdown v-if="showDropdown" :label="tt('mv.gallery.searchSuggest')">
          <V2SideOption
            v-for="(s, i) in suggestions"
            :id="`gv2-side-opt-${i}`"
            :key="s.name"
            :name="s.name"
            :count="s.count"
            :active="i === highlighted"
            @pick="pickSuggestion"
            @hover="highlighted = i"
          />
        </V2SideDropdown>
        <V2SideNoMatch v-else-if="open && input.trim() && ready && suggestions.length === 0" />
        </div>
      </slot>
      <!-- Permanently docked: no pin/unpin toggle exists anywhere in the
        app. Only the hide control stays here, docked to the filter input. -->
      <V2SidebarHide @hide="emit('hide-sidebar')" />
    </div>
    <V2TagsStatus :pending="!ready" :empty="sections.length === 0" />
    <V2TagGroup
      v-for="s in sections"
      :key="s.name"
      :name="s.name"
      :color="s.color"
      :total="s.total"
      :more="moreCount(s)"
      :expanded="isExpanded(s.name)"
      @toggle="toggleExpand(s.name)"
    >
      <div class="gv2-chips">
        <V2TagChip
          v-for="row in visibleTags(s)"
          :key="row.name"
          :name="row.name"
          :count="row.count"
          :color="s.color"
          :active="gallery.query === row.name"
          @toggle="toggleTag"
        />
      </div>
    </V2TagGroup>
  </div>
</template>

<style scoped>
.gv2-tags {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  /* W5-2 (D-SCROLL): the inner scroll box — padding moved here from the view
   * shell (now the hidden-overflow frame), so the themed thumb stays inside the
   * panel radius. Slim top padding: the filter input sits first with no dead
   * space above it. Static only: zero transition/animation (T9 sweep). */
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
/* Side-search: compact input above the groups (legacy #searchPanel: 8px 10px, 12px, radius 8px). */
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
/* Option row — rows are slot content of V2SideDropdown, rendered here, so this
 * rule reaches them; .gv2-side-item-on and the spans live in the row. */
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
/* Wrapping chip flow — legacy tags.js:166 (flex + wrap + 4px gap). */
.gv2-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
/* Tag chips — legacy .tag-chip (base.css:241) + tags.js:169 inline recipe:
 * 12px/500, 3px 7px, count inside at half opacity. Pill radius (non-toolbar
 * chips are exempt from the 10px card/toolbar lock). Category color rides the
 * inline chipStyle. The chips stay parent-owned (slotted into V2TagGroup) so
 * this rule and the reduce gate below reach them; hover/on/focus and the two
 * inner spans are owned by V2TagChip. */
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
@media (prefers-reduced-motion: reduce) {
  .gv2-tagrow,
  .gv2-side-search {
    animation: none;
    transition: none;
  }
}
</style>
