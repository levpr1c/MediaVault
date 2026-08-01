<script setup lang="ts">
import { inject, ref, computed } from 'vue'
import { MANGA_MODE_KEY } from '../composables/useMediaUrl'
import { PhDownloadSimple } from '@phosphor-icons/vue'
import type { LightboxFile, CatItem } from './Lightbox.vue'

/* ───── Types ───── */

export interface GroupedTags {
  groups: { cat: CatItem; tags: string[] }[]
  noCat: string[]
}

/* ───── Props ───── */

const props = defineProps<{
  file: LightboxFile | null
  readonly?: boolean
  hexToRgba?: (hex: string, a: number) => string
  getCatListFn?: () => CatItem[]
  getTagCategoryNameFn?: (tag: string) => string
  getFilteredDataFn?: () => LightboxFile[]
  downloadLabelFn?: ((file: LightboxFile) => string) | null
  nameFn?: ((f: LightboxFile) => string) | null
  onDownload?: ((file: LightboxFile) => void) | null
  onOpenSource?: ((file: LightboxFile) => string | null) | null
  onTagClick?: ((tag: string) => void) | null
  onSearchByTag?: ((tag: string) => void) | null
  gallerySetSearchFn?: ((tag: string) => void) | null
  galleryApplyFilterFn?: (() => void) | null
  prefix?: string
  isAdmin?: boolean
  /** Category → tags source of truth (Content Search `_tagsByCategory`); overrides file.tags grouping */
  tagsByCategory?: Record<string, string[]>
}>()

/* ───── Emits ───── */

const emit = defineEmits<{
  'add-tag': [tag: string]
  'remove-tag': [tag: string]
  'download': [file: LightboxFile]
  'open-source': [file: LightboxFile]
}>()

/* ───── Manga mode injection ───── */

const mangaMode = inject(MANGA_MODE_KEY, ref(false))

/* ───── Default helpers ───── */

const _hexToRgba = props.hexToRgba || ((hex: string, a: number) => {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r},${g},${b},${a})`
})

const _nameFn = props.nameFn || ((f: LightboxFile) => f.name || f.path.split('/').pop() || '')

const _getTagCategoryNameFn = props.getTagCategoryNameFn || (() => '')

const _getFilteredDataFn = props.getFilteredDataFn || (() => [] as LightboxFile[])

const p = computed(() => props.prefix || 'lb')

/* ───── Tag parsing ───── */

function parseTags(str: string): string[] {
  if (!str || !str.trim()) return []
  return str.split(',').map(t => t.trim()).filter(Boolean)
}

/* ───── Grouped tags (computed from file + category data) ───── */

const FALLBACK_CAT_COLORS: Record<string, string> = {
  artist: '#ff4444',
  character: '#44cc44',
  copyright: '#4488ff',
  translator: '#ff8800',
  general: '#cccccc',
  meta: '#999999',
  language: '#aa66cc',
  category: '#ffaa00',
  uncategorized: '#666666',
}

const groupedTags = computed<GroupedTags>(() => {
  if (!props.file) return { groups: [], noCat: [] }
  const catList = props.getCatListFn?.() || []
  const catLookup: Record<string, CatItem> = {}
  catList.forEach(c => { catLookup[c.name] = c })

  // tagsByCategory prop is the source of truth when present and non-empty:
  // group order + colors come from it, including tags absent from file.tags.
  const tbc = props.tagsByCategory
  if (tbc && Object.keys(tbc).length) {
    const groups: { cat: CatItem; tags: string[] }[] = []
    const noCat: string[] = []
    for (const catName in tbc) {
      const tags = (tbc[catName] || []).filter(Boolean)
      if (!tags.length) continue
      if (catName === 'uncategorized') {
        noCat.push(...tags)
      } else {
        groups.push({
          cat: catLookup[catName] || { name: catName, color: FALLBACK_CAT_COLORS[catName] || '#888' },
          tags,
        })
      }
    }
    return { groups, noCat }
  }

  const tags = parseTags(props.file.tags || '')
  const groups: { cat: CatItem; tags: string[] }[] = []
  const groupMap: Record<string, string[]> = {}
  const noCat: string[] = []
  tags.forEach(t => {
    const catName = _getTagCategoryNameFn(t)
    if (catName && catLookup[catName]) {
      if (!groupMap[catName]) {
        groupMap[catName] = []
        groups.push({ cat: catLookup[catName], tags: groupMap[catName] })
      }
      groupMap[catName].push(t)
    } else {
      noCat.push(t)
    }
  })
  return { groups, noCat }
})

/* ───── Tag input state ───── */

const tagInputValue = ref('')
const autocompleteItems = ref<{ tag: string; color: string }[]>([])
const showAutocomplete = ref(false)
const tagInputRef = ref<HTMLInputElement | null>(null)

/* ───── Delete mode state ───── */

const deleteMode = ref(false)
const deleteSelected = ref<string[]>([])

/* ───── Autocomplete ───── */

function showAutocompleteDropdown(query: string): void {
  if (!props.file) return
  if (!query) { showRelatedTags(); return }
  const q = query.trim().toLowerCase()
  const matches: { tag: string; color: string }[] = []
  const allData = _getFilteredDataFn()
  for (let i = 0; i < allData.length && matches.length < 20; i++) {
    const tags = parseTags(allData[i].tags || '')
    for (const t of tags) {
      if (t.toLowerCase().includes(q) && !matches.find(m => m.tag === t)) {
        const cat = _getTagCategoryNameFn(t)
        matches.push({ tag: t, color: cat || '' })
      }
    }
  }
  matches.sort((a, b) => a.tag.localeCompare(b.tag))
  autocompleteItems.value = matches.slice(0, 10)
  showAutocomplete.value = autocompleteItems.value.length > 0
}

function showRelatedTags(): void {
  if (!props.file) return
  const fileTags = parseTags(props.file.tags || '')
  const allData = _getFilteredDataFn()
  const tagCounts: Record<string, number> = {}
  for (const item of allData) {
    for (const t of parseTags(item.tags || '')) {
      if (!fileTags.includes(t)) tagCounts[t] = (tagCounts[t] || 0) + 1
    }
  }
  const sorted = Object.keys(tagCounts).sort((a, b) => tagCounts[b] - tagCounts[a]).slice(0, 10)
  autocompleteItems.value = sorted.map(tag => ({ tag, color: _getTagCategoryNameFn(tag) || '' }))
  showAutocomplete.value = autocompleteItems.value.length > 0
}

function onTagInputFocus(): void {
  if (!tagInputValue.value) showRelatedTags()
}

/* ───── Add tag ───── */

function addTag(tagStr?: string): void {
  const tag = (tagStr || tagInputValue.value).trim()
  if (!tag) return
  tagInputValue.value = ''
  showAutocomplete.value = false
  emit('add-tag', tag)
}

function addTagFromInput(): void {
  tagInputValue.value = tagInputValue.value.trim()
  addTag()
}

function onAutocompleteSelect(tag: string): void {
  tagInputValue.value = tag
  addTag(tag)
}

/* ───── Delete mode ───── */

function toggleDeleteMode(): void {
  deleteMode.value = !deleteMode.value
  if (!deleteMode.value) deleteSelected.value = []
}

function toggleTagDeletion(tag: string): void {
  const idx = deleteSelected.value.indexOf(tag)
  if (idx !== -1) { deleteSelected.value.splice(idx, 1) }
  else { deleteSelected.value.push(tag) }
}

function deleteSelectedTags(): void {
  if (!deleteSelected.value.length || !props.file) return
  deleteSelected.value.forEach(tag => emit('remove-tag', tag))
  deleteMode.value = false
  deleteSelected.value = []
}

/* ───── Tag chip click ───── */

function onTagChipClick(tag: string): void {
  props.onTagClick?.(tag)
  if (deleteMode.value && props.isAdmin && !props.readonly) {
    toggleTagDeletion(tag)
  } else if (props.onSearchByTag) {
    if (props.gallerySetSearchFn) props.gallerySetSearchFn(tag)
    if (props.galleryApplyFilterFn) props.galleryApplyFilterFn()
  }
}

/* ───── Actions ───── */

function handleDownload(): void {
  if (props.file) emit('download', props.file)
}

function handleOpenSource(): void {
  if (props.file) emit('open-source', props.file)
}

/* ───── Date helper ───── */

function formatDate(date: string): string {
  if (!date) return ''
  const d = new Date(date)
  return !isNaN(d.getTime())
    ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
    : date
}

/* ───── Escape helper ───── */

function esc(str: string): string {
  if (!str) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}
</script>

<template>
  <div
    v-if="file"
    :id="p + 'Panel'"
    class="lb-metadata"
    :class="{ 'lb-metadata--manga': mangaMode }"
  >
    <!-- Header -->
    <div class="lb-header">
      <h3>{{ esc(_nameFn(file)) }}</h3>
      <button
        v-if="isAdmin && !readonly"
        :class="['lb-del-btn', { active: deleteMode }]"
        :title="deleteMode ? 'Exit delete mode' : 'Delete tags'"
        @click="toggleDeleteMode"
      >&#x2715;</button>
    </div>

    <!-- Download button -->
    <div v-if="onDownload && file.path" style="margin-bottom:4px">
      <button
        :id="p + 'DownloadBtn'"
        class="lb-download-btn"
        title="Download"
        @click="handleDownload"
      >
        <PhDownloadSimple :size="18" weight="bold" />
        <span v-if="downloadLabelFn">{{ downloadLabelFn(file) }}</span>
      </button>
    </div>

    <!-- Meta (dimensions) -->
    <div class="meta">{{ file.width && file.width > 0 ? file.width + '\u00D7' + file.height : '' }}</div>

    <!-- Delete mode warning -->
    <div
      v-if="deleteMode && isAdmin && !readonly"
      class="lb-del-warn"
    >Select tags to delete</div>

    <!-- Delete bar -->
    <div v-if="deleteMode && isAdmin && !readonly" class="lb-del-bar">
      <span class="lb-del-count">{{ deleteSelected.length }} selected</span>
      <button
        v-if="deleteSelected.length > 0"
        class="btn-sm lb-del-confirm"
        @click="deleteSelectedTags"
      >Delete</button>
      <button
        class="btn-sm lb-del-cancel"
        @click="deleteMode = false; deleteSelected = []"
      >Done</button>
    </div>

    <!-- Tag chips grouped by category -->
    <template v-if="groupedTags.groups.length || groupedTags.noCat.length">
      <div
        v-for="g in groupedTags.groups"
        :key="g.cat.name"
        class="lb-section-grp"
        style="margin-bottom:10px"
      >
        <div class="lb-section-header" :style="{ color: g.cat.color }">
          <span class="lb-cat-dot" :style="{ background: g.cat.color }"></span>
          {{ g.cat.name }}
        </div>
        <div class="lb-section-tags">
          <span
            v-for="tag in g.tags"
            :key="tag"
            :class="['tag-chip', { sel: deleteSelected.includes(tag) }]"
            :style="{
              color: g.cat.color,
              background: _hexToRgba(g.cat.color, 0.08),
              WebkitTextStroke: '0.5px ' + g.cat.color,
              userSelect: deleteMode ? 'none' : 'auto',
            }"
            :data-tag="tag"
            @click="onTagChipClick(tag)"
          >{{ (deleteMode ? (deleteSelected.includes(tag) ? '\u2713 ' : '\u25CB ') : '') + tag }}</span>
        </div>
      </div>
      <div v-if="groupedTags.noCat.length" class="lb-section-grp" style="margin-bottom:8px">
        <span
          v-for="tag in groupedTags.noCat"
          :key="tag"
          :class="['tag-chip', { sel: deleteSelected.includes(tag) }]"
          :style="{ userSelect: deleteMode ? 'none' : 'auto' }"
          :data-tag="tag"
          @click="onTagChipClick(tag)"
        >{{ (deleteMode ? (deleteSelected.includes(tag) ? '\u2713 ' : '\u25CB ') : '') + tag }}</span>
      </div>
    </template>
    <div v-else class="lb-meta-text">No tags</div>

    <!-- Tag input -->
    <div v-if="!readonly && isAdmin" class="lb-input-row">
      <input
        ref="tagInputRef"
        :id="p + 'TagInput'"
        type="text"
        placeholder="Add tag"
        v-model="tagInputValue"
        @input="showAutocompleteDropdown(tagInputValue)"
        @focus="onTagInputFocus"
        @keydown.enter="addTagFromInput"
      />
    </div>

    <!-- Autocomplete dropdown -->
    <div :id="p + 'Autocomplete'" class="lb-autocomplete-wrap">
      <div
        v-if="showAutocomplete && autocompleteItems.length"
        class="lb-autocomplete-dropdown"
      >
        <div
          v-for="item in autocompleteItems"
          :key="item.tag"
          class="ac-item"
          :data-tag="item.tag"
          :style="item.color ? {
            color: item.color,
            borderLeft: '3px solid ' + item.color,
            paddingLeft: '9px',
            background: _hexToRgba(item.color, 0.08),
          } : {}"
          @mousedown.prevent="onAutocompleteSelect(item.tag)"
        >{{ item.tag }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ─── Metadata panel (right side) ─── */

.lb-metadata {
  width: 300px;
  flex: 0 0 300px;
  min-width: 300px;
  background: rgba(32, 32, 32, 0.85);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  padding: 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: #e0e0e0;
}

/* Manga mode: solid background, no blur, correct z-index */
.lb-metadata--manga {
  background: rgba(24, 24, 24, 0.98);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  position: relative;
  z-index: 15;
}

.lb-metadata h3 {
  font-size: 14px;
  font-weight: 600;
  word-break: break-all;
  flex: 1;
  margin: 0;
}

.lb-metadata .meta {
  font-size: 12px;
  color: #888;
}

/* ─── Header ─── */

.lb-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

/* ─── Delete button ─── */

.lb-del-btn {
  background: none;
  border: none;
  color: #888;
  cursor: pointer;
  font-size: 14px;
  padding: 4px;
  border-radius: 4px;
  display: flex;
  opacity: 0.4;
  transition: opacity 0.15s;
}

.lb-del-btn.active {
  opacity: 1;
  color: #ff4444;
}

.lb-del-btn:hover {
  opacity: 1;
}

/* ─── Delete warning ─── */

.lb-del-warn {
  font-size: 11px;
  color: #ff4444;
  margin-bottom: 6px;
}

/* ─── Delete bar ─── */

.lb-del-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  padding: 6px 0;
  border-top: 1px solid #444;
}

.lb-del-count {
  font-size: 12px;
  color: #888;
  flex: 1;
}

.lb-del-confirm {
  background: #ff4444;
  color: #fff;
  border: none;
  padding: 4px 12px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.lb-del-cancel {
  background: #333;
  color: #eee;
  border: none;
  padding: 4px 12px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

/* ─── Tag chips ─── */

.tag-chip {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 13px;
  line-height: 1.6;
  cursor: pointer;
  transition: opacity 0.15s;
}

.tag-chip:hover {
  opacity: 0.85;
}

.tag-chip.sel {
  outline: 2px solid #ff4444;
  outline-offset: 1px;
  background: rgba(255, 68, 68, 0.15);
}

/* ─── Section groups ─── */

.lb-section-header {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 4px;
  display: flex;
  align-items: center;
  gap: 4px;
}

.lb-section-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.lb-section-grp {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.lb-meta-text {
  margin-bottom: 10px;
  font-size: 13px;
  color: #888;
}

/* ─── Category dot ─── */

.lb-cat-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

/* ─── Input ─── */

.lb-input-row {
  display: flex;
  gap: 6px;
}

.lb-metadata input[type="text"] {
  flex: 1;
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--border, #444);
  border-radius: 4px;
  background: var(--bg, #1a1a1a);
  color: var(--text, #eee);
  font-size: 13px;
}

/* ─── Autocomplete ─── */

.lb-autocomplete-wrap {
  position: relative;
}

.lb-autocomplete-dropdown {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  margin-bottom: 4px;
  background: #222;
  border: 1px solid #444;
  border-radius: 4px;
  z-index: 10;
  max-height: 200px;
  overflow-y: auto;
}

.ac-item {
  padding: 6px 10px;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.1s;
}

.ac-item:hover {
  background: rgba(255, 255, 255, 0.08);
}

/* ─── Download button ─── */

.lb-download-btn {
  background: #333;
  border: 1px solid #444;
  border-radius: 6px;
  padding: 4px 10px;
  cursor: pointer;
  color: #eee;
  font-size: 16px;
  line-height: 1;
  transition: all 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lb-download-btn:hover {
  background: #4a9eff;
  color: #fff;
  border-color: #4a9eff;
}

/* ─── Open source button ─── */

.lb-open-source-btn {
  background: #333;
  border: 1px solid #444;
  border-radius: 6px;
  padding: 4px 10px;
  cursor: pointer;
  color: #eee;
  font-size: 13px;
  line-height: 1;
  transition: all 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lb-open-source-btn:hover {
  background: #4a9eff;
  color: #fff;
  border-color: #4a9eff;
}
</style>
