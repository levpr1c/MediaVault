<script setup lang="ts">
import { inject, onMounted, ref, computed } from 'vue'
import { MANGA_MODE_KEY } from '../composables/useMediaUrl'
import { FALLBACK_CAT_COLORS, hexToRgba } from '../shared/color'
import { esc, parseTags } from '../shared/tags'
// ONE selection for every surface — see `shared/tagSelect.ts` for why this is
// module state rather than a store, and why it is not persisted.
import {
  clearSelection,
  isSelected,
  selectedTags,
  selectionCount,
  tagSelectCopy,
  toggleTag,
} from '../shared/tagSelect'
// The chip's rest/selected paint, with the 4.5:1 floor computed rather than
// assumed. Literal colours only reach the DOM from here (hex is DATA), so this
// panel keeps compiling into the lightbox IIFE with no build tokens.
import { tagChipWash } from '../shared/tagChipStyle'
import type { ChipTheme } from '../shared/tagChipStyle'
// ONE order for every tag panel: artist → character → copyright → general →
// meta (see the file's header). Without it this panel rendered whatever order
// the payload happened to build, so the search lightbox showed GENERAL first
// while content-mgmt showed ARTIST first for the same file.
import { compareCategories, sortCategoryNames } from '../shared/tagOrder'
import { PhDownload } from '@phosphor-icons/vue'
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
  /**
   * WHERE «Искать» GOES. Injected so a test can read the URL without a real
   * navigation, and so a host that owns a router (content-mgmt) can push instead
   * of assigning. Default: `window.location.assign`, which is the correct
   * behaviour for the lightbox IIFE — it has no router and never will.
   */
  onNavigate?: ((url: string) => void) | null
  /**
   * «Искать» — the button label. OPTIONAL, and its default is the page's own
   * language (`tagSelectCopy()`, in `shared/tagSelect.ts`): this panel compiles
   * into the lightbox IIFE, which registers no i18n, so the copy is read off
   * `<html lang>` and follows `languageChanged` there. A caller that owns an i18n
   * instance — content-mgmt's lightbox — may still pass its own `t()` string.
   */
  searchLabel?: string
  /** «Сбросить» — the selection reset beside it. Same default, same override. */
  resetLabel?: string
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

const _hexToRgba = props.hexToRgba || hexToRgba

const _nameFn = props.nameFn || ((f: LightboxFile) => f.name || f.path.split('/').pop() || '')

const _getTagCategoryNameFn = props.getTagCategoryNameFn || (() => '')

const _getFilteredDataFn = props.getFilteredDataFn || (() => [] as LightboxFile[])

const p = computed(() => props.prefix || 'lb')

/* ───── Tag parsing ───── */

/**
 * ───── THE ASPECT-RATIO AUTO TAG IS META, NOT CONTENT ────────────────────────
 * A row derives `W:H` from its own `width`/`height` (`2979:4096` in the owner's
 * screenshot), and an earlier generation wrote the legacy `ratio:W:H` shape. The
 * server has decided what that token IS for years: `config.ASPECT_RATIO_TAG_RE`
 * (`^(?:ratio:)?\d+:\d+$`) behind `config.is_meta_tag()`, with
 * `media_helpers._TAG_SURVIVES_SQL` as its SQL twin and
 * `database._has_non_meta_tags` as the row-level reader. Every one of them says
 * META — so this panel was the odd surface out, listing the token as an
 * uncategorised CONTENT tag right under the META group (owner, 2026-11-10:
 * «тег соотношений сторон не ставится как мета»).
 *
 * It is hidden here rather than re-bucketed, because the panel already prints
 * the same fact in its header as `2979×4096`: a chip that repeats the geometry
 * is noise in a list that is meant to be the collection's index, and the owner
 * asked for it not to be treated as a tag at all. Measured on the live DB the
 * day this landed: 128 distinct aspect tags across 168 rows of `files.tags`, of
 * which 5 had ever received a category row — one of them `general`, i.e. wrong.
 * Dropping the SHAPE rather than the bucket is what also evicts that one.
 *
 * Do NOT widen this into a meta-tag filter: `photo` / `video` / `sound` /
 * `animated` / `gif` stay listed, because they are the only hint that the tile
 * is a video or a gif, and this is a display rule, not a filter of the file.
 */
const ASPECT_RATIO_TAG_RE = /^(?:ratio:)?\d+:\d+$/i

/** Is this token the derived aspect-ratio auto tag? Mirrors `config.is_meta_tag()`. */
function isAspectRatioTag(tag: string): boolean {
  return ASPECT_RATIO_TAG_RE.test(tag.trim())
}

/* ───── Grouped tags (computed from file + category data) ───── */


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
    // Sorted, not `for…in`: the payload's key order is an accident of the
    // source's tag order. See `shared/tagOrder.ts`.
    for (const catName of sortCategoryNames(Object.keys(tbc))) {
      // The aspect tag is dropped from EVERY bucket, including the one it was
      // wrongly filed into (`general` on the live DB) — see `isAspectRatioTag`.
      const tags = (tbc[catName] || []).filter(Boolean).filter((t) => !isAspectRatioTag(t))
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
    // Same rule on the `file.tags` path: the aspect token is the row's own
    // geometry, not a tag, so it never reaches a bucket or `noCat`.
    if (isAspectRatioTag(t)) return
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
  return { groups: [...groups].sort((a, b) => compareCategories(a.cat.name, b.cat.name)), noCat }
})

/* ───── Tag input state ───── */

const tagInputValue = ref('')
const autocompleteItems = ref<{ tag: string; color: string }[]>([])
const showAutocomplete = ref(false)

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
    // Delete mode owns the chip: a click there collects tags to remove, and a
    // selection for search would be a second meaning on one gesture.
    toggleTagDeletion(tag)
    return
  }
  /*
   * THE OWNER'S INTERACTION, 2026-11-09: a click is a CHOICE, not an action. The
   * tag is marked, the chip saturates, and the search happens once — from the
   * button at the bottom of this panel, with every marked tag in it. Selections
   * survive closing and reopening the viewer because the state is the shared
   * module, not this component.
   */
  toggleTag(tag)
  // The gallery's older "filter the wall from the viewer" callback stays wired:
  // it is a different feature with its own host, and removing it here would break
  // a caller this change does not own.
  if (props.onSearchByTag) {
    if (props.gallerySetSearchFn) props.gallerySetSearchFn(tag)
    if (props.galleryApplyFilterFn) props.galleryApplyFilterFn()
  }
}

/* ───── The selection's one action ───── */

/** Local mirrors so the template reads a plain array/count, never a raw ref. */
const selectionTotal = computed<number>(() => selectionCount.value)
const selectionText = computed<string>(() => selectedTags.value.join(' '))

/** Where the prepared search lands. One address, the same one the wall uses. */
const SEARCH_PATH = '/mediavault/search'

/**
 * Run the prepared search: `?q=` with the marked tags, space-separated and
 * URL-encoded — the shape `ContentSearch` already parses on mount, so the deep
 * link survives a reload as well as a click.
 *
 * The selection is cleared BEFORE navigating. It has been spent: coming back to
 * the wall with three chips still lit and no search on screen would promise a
 * state this app no longer holds.
 */
function runTagSearch(): void {
  const query = selectionText.value
  if (!query) return
  const url = `${SEARCH_PATH}?q=${encodeURIComponent(query)}`
  clearSelection()
  const go = props.onNavigate
  if (go) go(url)
  else window.location.assign(url)
}

/** «Сбросить» — forget the marks without leaving the viewer. */
function resetSelection(): void {
  clearSelection()
}

/**
 * The chip's inline paint. NEVER `undefined` — that is the whole point of this
 * function's return type (owner, 2026-11-10: a chip with no category colour
 * rendered as «белый бейдж, чёрный текст», because `.tag-chip` declares no
 * `color`/`background` and a `<button>` with neither wears the UA's own face —
 * white in the light scheme, dark in the dark one, on any panel).
 *
 * An unresolved tag therefore falls back to the neutral `#888888`, pushed
 * through the SAME `tagChipWash` recipe as a categorised one, so rest/selected,
 * the desaturation and the 4.5:1 floor all apply to it identically. `#888888` is
 * the neutral `tagChipStyle.ts` already degrades to on an unreadable hex
 * (`NEUTRAL`, private to that module and not exported) — passing it in is the
 * same colour, reached through the public helper instead of being painted here.
 *
 * The old comment said "inventing a colour would read as a taxonomy the payload
 * never sent". It does not: grey is the absence of a hue, it is what the
 * `uncategorized` bucket's chips already looked like, and the alternative was a
 * chip that ignored the theme entirely.
 */
function chipPaint(colour: string | undefined, tag: string): Record<string, string> {
  const wash = tagChipWash(colour || CHIP_NEUTRAL, isSelected(tag), 0.08, panelTheme.value)
  // Re-keyed rather than returned as-is: `ChipWash` is an interface and Vue's
  // `:style` wants an index signature. Spelling the three declarations out keeps
  // the binding typed without a cast.
  return { color: wash.color, background: wash.background, WebkitTextStroke: wash.WebkitTextStroke }
}

/** The neutral a tag with no category colour is painted with. */
const CHIP_NEUTRAL = '#888888'

/**
 * ───── WHICH GROUND THE CHIPS ARE ON — READ, NOT ASSUMED ─────────────────────
 * `tagChipWash` needs the ground it measures its 4.5:1 floor against, and the
 * ground is THE PANEL, not the page: a rest chip's wash is 4.4% ink, so ~95% of
 * what sits behind its label is `.lb-metadata`'s own glass.
 *
 * So the theme is read off that glass (its computed background luminance) once
 * the panel is mounted, rather than off `<html data-theme>`. The page attribute
 * would be the wrong question here and a measurable regression: the panel keeps
 * its dark glass in BOTH themes, so a light page passed as `'light'` would
 * darken the neutral ink to ~`#686868` — 1.9:1 on this ground, against 5.1:1 for
 * the `'dark'` value. If the panel ever gains a light variant, this reads it and
 * the ink follows without another edit.
 */
const panelRef = ref<HTMLElement | null>(null)
const panelTheme = ref<ChipTheme>('dark')

/** WCAG relative luminance of a computed `rgb()` / `rgba()` colour. */
function cssLuminance(css: string): number | null {
  const m = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(css)
  if (!m) return null
  const channels = [m[1], m[2], m[3]].map((raw) => {
    const c = Number(raw) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}

onMounted(() => {
  const el = panelRef.value
  if (!el) return
  const luminance = cssLuminance(getComputedStyle(el).backgroundColor)
  if (luminance !== null) panelTheme.value = luminance > 0.5 ? 'light' : 'dark'
})

/* ───── Actions ───── */

function handleDownload(): void {
  if (props.file) emit('download', props.file)
}

/* ───── Date helper ───── */

/* ───── Escape helper ───── */

</script>

<template>
  <div
    v-if="file"
    :id="p + 'Panel'"
    ref="panelRef"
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
        <PhDownload :size="18" weight="bold" />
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
          <button
            v-for="tag in g.tags"
            :key="tag"
            type="button"
            :class="['tag-chip', { sel: deleteSelected.includes(tag) }]"
            :style="chipPaint(g.cat.color, tag)"
            :data-tag="tag"
            :title="tag"
            :aria-pressed="isSelected(tag)"
            @click.stop="onTagChipClick(tag)"
          >{{ (deleteMode ? (deleteSelected.includes(tag) ? '\u2713 ' : '\u25CB ') : '') + tag }}</button>
        </div>
      </div>
      <div v-if="groupedTags.noCat.length" class="lb-section-grp" style="margin-bottom:8px">
        <button
          v-for="tag in groupedTags.noCat"
          :key="tag"
          type="button"
          :class="['tag-chip', { sel: deleteSelected.includes(tag) }]"
          :style="chipPaint(undefined, tag)"
          :data-tag="tag"
          :title="tag"
          :aria-pressed="isSelected(tag)"
          @click.stop="onTagChipClick(tag)"
        >{{ (deleteMode ? (deleteSelected.includes(tag) ? '\u2713 ' : '\u25CB ') : '') + tag }}</button>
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

    <!--
      ── THE SELECTION'S ONE ACTION ──────────────────────────────────────────
      The owner's ask, verbatim: «нажал на тег — снизу в лайтбоксе кнопка
      "поиск", плюс тег выделяется … Можно выбрать несколько». So the button is
      at the BOTTOM, it appears only when something is marked, and it prints the
      count — «Искать · 3» — because a control that acts on three things and says
      nothing about them is a control the reader has to remember.

      `margin-top: auto` + `position: sticky` keep it at the bottom of the panel
      whatever the tag list does: this column scrolls (a heavy post has 60 tags),
      and a button that scrolls away is a button nobody finds.
    -->
    <div v-if="selectionTotal > 0" class="lb-tagsel" data-testid="lightbox-tag-search">
      <button
        type="button"
        class="lb-tagsel__go"
        data-testid="lightbox-tag-search-go"
        :title="selectionText"
        @click="runTagSearch"
      >{{ (searchLabel || tagSelectCopy().label) + ' \u00B7 ' + selectionTotal }}</button>
      <button
        type="button"
        class="lb-tagsel__reset"
        data-testid="lightbox-tag-search-reset"
        @click="resetSelection"
      >{{ resetLabel || tagSelectCopy().reset }}</button>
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

/* A chip is a real `<button type="button">` with `aria-pressed` (2026-11-09): the
   click marks the tag for the search selection, so it has to be a control a
   keyboard can reach and a screen reader can announce as pressed. The UA's
   border/background/text-align are all repaired here — this panel's chips were
   `<span>`s before, so nothing depended on the old box.

   `background` and `color` are the belt for the one case `chipPaint` cannot
   reach: a `<button>` that declares neither wears the UA's OWN face —
   `background: ButtonFace`, `color: ButtonText` — which is light-on-dark in the
   dark scheme and BLACK ON WHITE in the light one, wherever the panel sits. That
   pair is exactly the «белый бейдж, чёрный текст» the owner reported on an
   unstyled chip. Every chip now gets its wash inline (`chipPaint`'s return type
   has no `undefined`); this keeps a future caller from shipping the UA face
   again, by making an unpainted chip a transparent piece of text that inherits
   the panel's ink. */
.tag-chip {
  display: inline-block;
  padding: 4px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.6;
  text-align: left;
  cursor: pointer;
  /* Selectable on purpose: a tag is the collection's index, and the owner had to
     retype one into a search box to read it while the SFW mask frosted the panel
     («теги НЕ НАДО БЛЮРИТЬ», 2026-11-10). Nothing here is masked any more, so
     nothing here is unselectable either — a chip can be highlighted and copied
     like any other text. */
  user-select: text;
  transition: opacity 0.15s;
}

.tag-chip:hover {
  opacity: 0.85;
}

.tag-chip:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 1px;
}

/* Selected: ring + weight, so the state is never carried by colour alone. The
   INK is set inline by `chipPaint` (the category hex, or its muted rest pair). */
.tag-chip[aria-pressed='true'] {
  outline: 2px solid currentColor;
  outline-offset: 1px;
  font-weight: 700;
}

/* Delete mode's own selection, unchanged. */
.tag-chip.sel {
  outline: 2px solid #ff4444;
  outline-offset: 1px;
  background: rgba(255, 68, 68, 0.15);
}

/* ─── The tag selection's action bar ─── */

.lb-tagsel {
  display: flex;
  gap: 8px;
  align-items: stretch;
  margin-top: auto;
  padding-top: 10px;
  position: sticky;
  bottom: 0;
  background: inherit;
}

.lb-tagsel__go,
.lb-tagsel__reset {
  border: none;
  border-radius: 6px;
  padding: 8px 14px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1.4;
}

.lb-tagsel__go {
  flex: 1;
  background: #4a9eff;
  color: #08111c;
}

.lb-tagsel__reset {
  background: #333;
  color: #eee;
  font-weight: 500;
}

.lb-tagsel__go:hover,
.lb-tagsel__reset:hover {
  filter: brightness(1.12);
}

.lb-tagsel__go:focus-visible,
.lb-tagsel__reset:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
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
