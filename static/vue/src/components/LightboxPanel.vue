<script setup lang="ts">
import { inject, nextTick, onMounted, ref, computed, watch } from 'vue'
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
import { compareCategories } from '../shared/tagOrder'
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
  /**
   * ── KEPT FOR API COMPATIBILITY, NO LONGER FIRED BY A CLICK (2026-11-22) ──
   * `onSearchByTag` used to be called from `onTagChipClick`, together with the
   * two gallery callbacks below, which is exactly the "a click silently filters
   * the wall" behaviour the owner removed. `lightbox/mount.ts` still passes all
   * three (the shape is published and tested in `lb-api.test.ts`), and the two
   * destinations are now the two buttons — `galleryApplyFilterFn` is called by
   * «Поиск по галерее» only.
   */
  onSearchByTag?: ((tag: string) => void) | null
  gallerySetSearchFn?: ((tag: string) => void) | null
  /**
   * «Поиск по галерее» — called ONCE, by the button, never by a click. The host
   * that owns a wall supplies it (`core/lightbox/bridge.ts` → `store.setTags`);
   * a host without a wall (content-mgmt) leaves it out and the button is not
   * rendered at all.
   */
  galleryApplyFilterFn?: (() => void) | null
  prefix?: string
  isAdmin?: boolean
  /**
   * WHERE «Поиск по сайтам» GOES. Injected so a test can read the URL without a
   * real navigation, and so a host that owns a router (content-mgmt) can push
   * instead of assigning. Default: `window.location.assign`, which is the correct
   * behaviour for the lightbox IIFE — it has no router and never will.
   */
  onNavigate?: ((url: string) => void) | null
  /**
   * The bar's three labels, ALL optional, all defaulting to the page's own
   * language (`tagSelectCopy()`, in `shared/tagSelect.ts`): this panel compiles
   * into the lightbox IIFE, which registers no i18n, so the copy is read off
   * `<html lang>` and follows `languageChanged` there. A caller that owns an i18n
   * instance — content-mgmt's lightbox — may still pass its own `t()` strings.
   */
  galleryLabel?: string
  /** «Поиск по сайтам» — the `/mediavault/search?q=` action. Same default, same override. */
  sitesLabel?: string
  /** «Сбросить» — the selection reset beside it. Same default, same override. */
  resetLabel?: string
  /**
   * The type-ahead buffer from the viewer (`Lightbox.vue` `typeBuffer`).
   * The panel is the ONLY surface that knows which chips are actually
   * rendered, so it is also the only surface that may decide what "matches":
   * the viewer draws the word and asks back for the best match through
   * `applyTypeMatch()`.
   */
  typeQuery?: string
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
    for (const catName of Object.keys(tbc).sort(compareGalleryCategories)) {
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
  return { groups: [...groups].sort((a, b) => compareGalleryCategories(a.cat.name, b.cat.name)), noCat }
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
   * A CLICK IS A MARK, AND ONLY A MARK (owner, 2026-11-22).
   *
   * What used to be here: after `toggleTag(tag)`, an `if (props.onSearchByTag)`
   * branch that called `gallerySetSearchFn(tag)` and `galleryApplyFilterFn()` on
   * EVERY chip click. In this gallery both of those arrive as `null`, but the
   * shared selection does reach the wall through
   * `views/gallery/ui/use-gallery-tag-selection.ts`, so marking a chip while the
   * viewer stood open quietly filtered the wall behind it. The owner named that
   * as the defect: «сейчас серч просто плавает… picking a tag silently filters
   * the wall» — a click must only MARK. The two destinations are now two buttons
   * at the bottom of this panel ({@link runGallerySearch} / {@link runTagSearch}),
   * so nothing is applied until the reader says which search they meant.
   */
  toggleTag(tag)
}

/* ───── Type-ahead: which rendered chip does the word match? ───── */

/**
 * The words the reader is spelling, matched CASE-INSENSITIVELY as a SUBSTRING
 * over every category — general, character, copyright, meta, and the
 * uncategorised bucket — of THIS file, in the panel's own render order.
 *
 * It is computed here and nowhere else on purpose. `Lightbox.vue` owns the
 * string (it draws it over the photo) but it does not own the chip list: the
 * panel drops the derived `W:H` aspect token from every bucket, so a match
 * derived from the payload could name a tag this panel cannot highlight or
 * scroll to. Order is the panel's order, which is also the order the first match
 * is scrolled to.
 */
const typeMatches = computed<string[]>(() => {
  const needle = (props.typeQuery || '').trim().toLowerCase()
  if (needle === '') return []
  const all = [
    ...groupedTags.value.groups.flatMap((group) => group.tags),
    ...groupedTags.value.noCat,
  ]
  return all.filter((tag) => tag.toLowerCase().includes(needle))
})

const typeMatchSet = computed<ReadonlySet<string>>(() => new Set(typeMatches.value))

/** The tag Enter applies: the FIRST match in the panel's own order. */
const bestMatch = computed<string | null>(() => typeMatches.value[0] ?? null)

/**
 * Apply the best match — the SAME action as clicking that chip, through the same
 * function, so Enter and a click can never drift apart (delete mode included:
 * in that mode a click collects tags to remove, and Enter collects the same).
 *
 * Returns whether anything was applied, so the viewer can tell "Enter did
 * nothing" from "Enter marked a tag" without duplicating the matching rule.
 */
function applyTypeMatch(): boolean {
  const tag = bestMatch.value
  if (tag === null) return false
  onTagChipClick(tag)
  return true
}

defineExpose({ applyTypeMatch })

/**
 * Keep the FIRST match visible. `block: 'nearest'` because the chip may already
 * be in view and yanking a long tag list to the top on every keystroke would be
 * a fight, not a help. Guarded: happy-dom has no `scrollIntoView` at all, and a
 * suite must not crash on a layout method it cannot implement.
 */
watch(
  () => props.typeQuery,
  async (query) => {
    if (!query) return
    await nextTick()
    const el = panelRef.value?.querySelector<HTMLElement>('.tag-chip.match--best')
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
  },
)

/* ───── The selection's actions: TWO destinations and a reset ───── */

/** Local mirrors so the template reads a plain array/count, never a raw ref. */
const selectionTotal = computed<number>(() => selectionCount.value)
const selectionText = computed<string>(() => selectedTags.value.join(' '))

/**
 * The bar's copy, resolved LIVE in the template (the function reads the module's
 * language ref, so a `languageChanged` event re-labels a mounted panel).
 */
const copy = computed(() => tagSelectCopy())

/** A host that owns a wall supplies this; without one the gallery action is not rendered. */
const canSearchGallery = computed<boolean>(() => typeof props.galleryApplyFilterFn === 'function')

/** Where the prepared search lands. One address, the same one the wall uses. */
const SEARCH_PATH = '/mediavault/search'

/** The wall's own address — the same one the SPA is served from. */
const GALLERY_PATH = '/mediavault/gallery'

/**
 * ── THE TWO DESTINATIONS ARE REAL ADDRESSES (2026-12-04) ────────────────────
 * The owner asked for a middle click to open either action in a new tab, and a
 * middle click is the browser's gesture, not ours: it only works on an `<a
 * href>`. Both controls are therefore anchors wearing the button's own class —
 * a plain primary click still runs the in-app action below, and every other
 * gesture (middle click, Ctrl/Cmd+click, the context menu) is left to the
 * browser.
 *
 * The gallery address carries the marked tags as `?tags=…`; the wall reads that
 * parameter on a cold load (`use-gallery-tags-url.ts`), so the new tab opens on
 * the same filtered wall instead of an unfiltered one. Comma separates because
 * a tag key is one CSV element of `files.tags` and can never contain one.
 */
const galleryHref = computed<string>(() => {
  const tags = selectedTags.value.map((tag) => encodeURIComponent(tag)).join(',')
  return `${GALLERY_PATH}?tags=${tags}`
})

/** The sites search as an address: `?q=` with the marks, space-separated. */
const sitesHref = computed<string>(() => `${SEARCH_PATH}?q=${encodeURIComponent(selectionText.value)}`)

/**
 * ── «Поиск по галерее» (2026-11-22) ─────────────────────────────────────────
 * The LOCAL destination, and the one the owner actually asked for: the marks go
 * into the wall that is already behind the viewer, and the viewer closes so the
 * reader can see the result.
 *
 * The panel only CALLS the host. It has no store and no router (it compiles into
 * the lightbox chain, which owns neither), so `galleryApplyFilterFn` is the whole
 * contract: the gallery bridge reads the shared selection and applies it
 * (`core/lightbox/bridge.ts`), and closes the viewer, because closing is a
 * decision about the host's own overlay.
 *
 * THE MARKS ARE NOT CLEARED HERE, on purpose. They now DESCRIBE the filter that
 * is on screen: the wall's chip row shows the same tags, and clearing them would
 * leave the shared selection disagreeing with the store until the next mirror
 * ran. «Снять» is the way to drop them, and «Поиск по сайтам» clears them because
 * it leaves the app entirely.
 */
function runGallerySearch(): void {
  if (selectionTotal.value === 0) return
  props.galleryApplyFilterFn?.()
}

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

/** «Снять» — forget the marks without leaving the viewer. */
function resetSelection(): void {
  clearSelection()
}

/**
 * A PLAIN primary click is ours; every other gesture belongs to the browser.
 *
 * `button !== 0` covers a synthetic click that carries another button, and the
 * four modifier keys are the browser's own "open in a new tab/window" gestures.
 * Returning without `preventDefault()` lets the anchor's `href` do exactly what
 * the reader asked for — which is the whole point of the element being a link.
 */
function isPlainClick(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

/** «Поиск по галерее»: narrow the wall behind the viewer, in place. */
function onGalleryClick(event: MouseEvent): void {
  if (!isPlainClick(event)) return
  event.preventDefault()
  runGallerySearch()
}

/** «Поиск по сайтам»: spend the marks, then leave for `?q=`. */
function onSitesClick(event: MouseEvent): void {
  if (!isPlainClick(event)) return
  event.preventDefault()
  runTagSearch()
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
  if (isObsidianTheme()) {
    // Gallery Obsidian: byte-for-byte the sidebar chip recipe (`sidebarChipPaint`,
    // `use-gallery-sidebar-groups.ts:584-592`): same 0.12 alpha, same 12px box,
    // same 3px 7px padding, same stroke — so the panel under the photo and the
    // sidebar read as one tag system.
    const wash = tagChipWash(colour || CHIP_NEUTRAL, isSelected(tag), 0.12, panelTheme.value)
    return {
      cursor: 'pointer',
      fontSize: '12px',
      padding: '3px 7px',
      color: wash.color,
      background: wash.background,
      WebkitTextStroke: wash.WebkitTextStroke,
    }
  }
  const wash = tagChipWash(colour || CHIP_NEUTRAL, isSelected(tag), 0.08, panelTheme.value)
  // Re-keyed rather than returned as-is: `ChipWash` is an interface and Vue's
  // `:style` wants an index signature. Spelling the three declarations out keeps
  // the binding typed without a cast.
  return { color: wash.color, background: wash.background, WebkitTextStroke: wash.WebkitTextStroke }
}

/** Gallery route carries `data-gv-theme="obsidian"` on <html>; other routes do not. */
function isObsidianTheme(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.gvTheme === 'obsidian'
}

/**
 * Gallery Obsidian category order: copyright → character → artist → general →
 * meta (then the secondary families). Other routes keep `shared/tagOrder.ts`'s
 * artist-first order, which its tests pin.
 */
const OBSIDIAN_CATEGORY_ORDER = [
  'copyright',
  'character',
  'artist',
  'general',
  'meta',
  'translator',
  'language',
  'category',
] as const

function compareGalleryCategories(a: string, b: string): number {
  if (!isObsidianTheme()) return compareCategories(a, b)
  const rank = (name: string): number => {
    const i = OBSIDIAN_CATEGORY_ORDER.indexOf(name as (typeof OBSIDIAN_CATEGORY_ORDER)[number])
    return i === -1 ? OBSIDIAN_CATEGORY_ORDER.length : i
  }
  const diff = rank(a) - rank(b)
  return diff !== 0 ? diff : a.localeCompare(b)
}

/** Category ink for the panel's section header and dot; monochrome under Obsidian. */
function categoryInk(colour: string): string {
  // Sidebar's `sidebarHeadingColour` falls back to --v2c-on-surface-variant; in
  // the gallery Obsidian scope that is --ob-muted, so the section heads match.
  return isObsidianTheme() ? 'var(--ob-muted)' : colour
}

/** Autocomplete row paint: category-tinted normally, monochrome under Obsidian. */
function autocompletePaint(colour: string): Record<string, string> {
  if (isObsidianTheme()) {
    return {
      color: 'var(--ob-muted)',
      borderLeft: '3px solid var(--ob-rule)',
      paddingLeft: '9px',
      background: 'var(--ob-raise)',
    }
  }
  return {
    color: colour,
    borderLeft: '3px solid ' + colour,
    paddingLeft: '9px',
    background: _hexToRgba(colour, 0.08),
  }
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
        <div class="lb-section-header" :style="{ color: categoryInk(g.cat.color) }">
          <span class="lb-cat-dot" :style="{ background: categoryInk(g.cat.color) }"></span>
          {{ g.cat.name }}
        </div>
        <div class="lb-section-tags">
          <button
            v-for="tag in g.tags"
            :key="tag"
            type="button"
            :class="['tag-chip', { sel: deleteSelected.includes(tag), match: typeMatchSet.has(tag), 'match--best': bestMatch === tag }]"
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
          :class="['tag-chip', { sel: deleteSelected.includes(tag), match: typeMatchSet.has(tag), 'match--best': bestMatch === tag }]"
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
          :style="item.color ? autocompletePaint(item.color) : {}"
          @mousedown.prevent="onAutocompleteSelect(item.tag)"
        >{{ item.tag }}</div>
      </div>
    </div>

    <!--
      ── THE SELECTION'S ACTIONS: TWO DESTINATIONS AND A RESET ────────────────
      The owner, 2026-11-22: «Я бы не добавил Shift+click. Сделал бы две кнопки:
      поиск по галерее и поиск по тегам, и кнопку снятия.» One button became
      three, and marking a chip no longer runs anything by itself.

      THE PLATE. Until 2026-11-22 this bar was `position: sticky; bottom: 0` with
      `background: inherit`, and `inherit` on `.lb-metadata` resolves to the
      panel's TRANSLUCENT glass — so the tag list showed straight through the
      buttons («серч просто плавает над тегами, некоторые теги перекрывает») and
      the panel's 16px bottom padding left an open strip under it («промежуток
      снизу надо закрыть»). It is now an opaque surface in the panel's own
      palette, full-bleed to both edges and flush to the bottom edge, with a
      separating rule on top. See `.lb-tagsel` in the stylesheet for the margins
      that do it inside a 16px-padded scroller.

      THE LAYOUT. Two rows, because one does not fit: at the panel's 320px with
      its 16px gutters the content box is 288px, and the three labels need ~322px
      at this size — the overflow is real, not a guess (measured in Firefox,
      2026-11-22). Row 1 is the local search on its own (it is the one the owner
      asked for, and it is the only conditional one), row 2 is the sites action
      plus «Снять · N», where the count lives because it is the button that
      describes how many marks the reader is about to drop.
    -->
    <div v-if="selectionTotal > 0" class="lb-tagsel" data-testid="lightbox-tag-search">
      <!--
        BOTH DESTINATIONS ARE ANCHORS, NOT BUTTONS (2026-12-04). The owner asked
        for a middle click to open them in a new tab, and that gesture is the
        browser's: it exists only for `<a href>`. They keep the button's class and
        look; `onGalleryClick` / `onSitesClick` intercept ONLY a plain primary
        click, so left click still filters the wall / leaves for `?q=` exactly as
        before, while middle click, Ctrl/Cmd+click and the context menu get the
        address the reader expects.
      -->
      <a
        v-if="canSearchGallery"
        class="lb-tagsel__btn lb-tagsel__gallery"
        data-testid="lightbox-tag-search-gallery"
        :href="galleryHref"
        :title="selectionText"
        @click="onGalleryClick"
      >{{ galleryLabel || copy.gallery }}</a>
      <a
        class="lb-tagsel__btn lb-tagsel__sites"
        data-testid="lightbox-tag-search-go"
        :href="sitesHref"
        :title="selectionText"
        @click="onSitesClick"
      >{{ sitesLabel || copy.sites }}</a>
      <button
        type="button"
        class="lb-tagsel__btn lb-tagsel__reset"
        data-testid="lightbox-tag-search-reset"
        @click="resetSelection"
      >{{ (resetLabel || copy.reset) + ' \u00B7 ' + selectionTotal }}</button>
    </div>
  </div>
</template>

<style scoped>
/* ─── Metadata panel (right side) ─── */

.lb-metadata {
  width: 300px;
  flex: 0 0 300px;
  min-width: 300px;
  background: var(--ob-well, rgba(32, 32, 32, 0.85));
  backdrop-filter: var(--ob-lb-backdrop, blur(16px));
  -webkit-backdrop-filter: var(--ob-lb-backdrop, blur(16px));
  box-shadow: var(--ob-lb-panel-shadow, none);
  padding: 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--ob-ink, #e0e0e0);
}

/* Manga mode: solid background, no blur, correct z-index */
.lb-metadata--manga {
  background: var(--ob-well, rgba(24, 24, 24, 0.98));
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  position: relative;
  z-index: 15;
}

.lb-metadata h3 {
  font-family: var(--ob-lb-title-font, inherit);
  font-size: var(--ob-lb-title-size, 14px);
  font-weight: var(--ob-lb-title-weight, 600);
  line-height: var(--ob-lb-title-line, 1.5);
  letter-spacing: var(--ob-lb-tracking, normal);
  text-transform: var(--ob-lb-transform, none);
  color: var(--ob-ink, inherit);
  word-break: break-all;
  flex: 1;
  margin: 0;
}

.lb-metadata .meta {
  font-size: 12px;
  color: var(--ob-muted, #888);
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
  color: var(--ob-muted, #888);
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
  color: var(--ob-ink-bright, #ff4444);
}

.lb-del-btn:hover {
  opacity: 1;
}

/* ─── Delete warning ─── */

.lb-del-warn {
  font-size: 11px;
  color: var(--ob-ink-bright, #ff4444);
  margin-bottom: 6px;
}

/* ─── Delete bar ─── */

.lb-del-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  padding: 6px 0;
  border-top: 1px solid var(--ob-rule, #444);
}

.lb-del-count {
  font-size: 12px;
  color: var(--ob-muted, #888);
  flex: 1;
}

.lb-del-confirm {
  background: var(--ob-accent, #ff4444);
  color: var(--ob-accent-ink, #fff);
  border: none;
  padding: 4px 12px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.lb-del-cancel {
  background: var(--ob-raise, #333);
  color: var(--ob-ink, #eee);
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
  margin: var(--ob-chip-margin, 0);
  padding: var(--ob-chip-pad, 4px 10px);
  border: none;
  border-radius: var(--ob-chip-radius, 6px);
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: var(--ob-chip-size, 13px);
  line-height: var(--ob-chip-line, 1.6);
  max-width: var(--ob-chip-maxw, none);
  white-space: var(--ob-chip-ws, normal);
  overflow-wrap: anywhere;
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
  opacity: var(--ob-chip-hover, 0.85);
}

.tag-chip:focus-visible {
  outline: 2px solid var(--ob-focus, #8ab4f8);
  outline-offset: 1px;
}

/* Selected: ring + weight, so the state is never carried by colour alone. The
   INK is set inline by `chipPaint` (the category hex, or its muted rest pair). */
.tag-chip[aria-pressed='true'] {
  outline: var(--ob-chip-outline, 2px solid currentColor);
  outline-offset: var(--ob-chip-outline-offset, 1px);
  box-shadow: var(--ob-chip-ring, none);
  font-weight: 700;
}

/*
 * MATCHED BY THE TYPE-AHEAD — a THIRD state, never to be confused with either
 * of the other two (owner, 2026-11-22: matching chips must light up while the
 * word is being spelled). It is drawn in a colour the panel uses for nothing
 * else (`--warning`, the build's amber), and its shape says which it is:
 *
 *   · `match`      — dashed amber ring: "the word also matches this one";
 *   · `match--best`— SOLID amber ring plus the amber wash: "Enter applies THIS".
 *
 * The rule is declared after `[aria-pressed]` so a chip that is both marked and
 * matched wears the transient ring — the reader is looking for what Enter will
 * do, and the selected ring is still there the moment the word is cleared. It is
 * also why the ring is amber and not `currentColor`: on a marked chip the two
 * would be indistinguishable. An outline never changes the chip's box, so
 * matching cannot reflow the list under the reader's cursor.
 */
.tag-chip.match {
  outline: 2px dashed var(--ob-warning, var(--warning, #ffc107));
  outline-offset: 2px;
}

.tag-chip.match--best {
  outline: 2px solid var(--ob-warning, var(--warning, #ffc107));
  outline-offset: 2px;
  /* `background-image`, not `background`: the chip's wash is written INLINE by
     `chipPaint`, and an inline declaration beats any rule in this stylesheet. A
     gradient is a property the inline style never sets, so it layers over the
     wash instead of fighting it — the amber tells the truth on a marked chip too. */
  background-image: var(--ob-lb-match-wash, linear-gradient(rgba(255, 193, 7, 0.16), rgba(255, 193, 7, 0.16)));
}

/* Delete mode's own selection, unchanged. */
.tag-chip.sel {
  outline: 2px solid var(--ob-ink, #ff4444);
  outline-offset: 1px;
  background: var(--ob-accent-wash, rgba(255, 68, 68, 0.15));
}

/* ─── The tag selection's action bar ─── */

/*
 * AN OPAQUE PLATE, NOT `inherit`.
 *
 * `background: inherit` on this element resolved to `.lb-metadata`'s glass
 * (`rgba(32,32,32,.85)` + blur), so the chips scrolled THROUGH the buttons.
 * `--surface` is the build's first opaque step in the same family (`#1e1e1e` in
 * mediavault, the panel's own near-black), and the fallback spells the same
 * colour for a build that does not declare the token.
 *
 * FLUSH TO THE PANEL'S EDGES: the scroller is `.lb-metadata` with `padding: 16px`
 * and `overflow-y: auto`, so the bar cancels that padding on the two axes that
 * matter — `-16px` left/right for full width, `-16px` bottom so its own box ends
 * where the panel ends. `margin-top: auto` still pins it under a short tag list,
 * and `position: sticky; bottom: -16px` pins it to the visible bottom edge when
 * the list is long — the offset is the panel's own padding, because a sticky
 * element is positioned against the scrollport's content box, not its border
 * box. Measured in Firefox at 1440x900: `bottom: 0` left a 16px strip of glass
 * under the plate (839 vs the panel's 855), `-16px` is flush.
 *
 * TWO ROWS: `1fr` for the primary action, then the sites action and the reset
 * share the second row. At the panel's 320px the content box is 288px and the
 * three labels need ~322px on one line — they do not fit, and wrapping inside a
 * button is worse than a second row (see the template comment).
 *
 * NO ANIMATION. There is nothing here to gate for `prefers-reduced-motion`; the
 * bar appears with the first mark and that is a DOM insert, not a transition.
 */
.lb-tagsel {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: stretch;
  margin: auto -16px -16px;
  padding: 12px 16px;
  position: sticky;
  /* NOT `0`. A sticky element's offset is measured from the scrollport, which
     for `.lb-metadata` is its CONTENT box — i.e. 16px above the visible bottom
     edge. `-16px` is that padding: it lets the plate reach the panel's real
     bottom instead of parking on a strip of glass above it. Measured in Firefox
     at 1440x900: with `0` the plate ended 16px short (839 vs the panel's 855);
     with `-16px` it is flush. */
  bottom: -16px;
  z-index: 2;
  background: var(--surface, #1e1e1e);
  border-top: 1px solid var(--ob-rule, var(--border, #333));
}

/* Row 1 on its own, both columns: the local search is the owner's ask and the
   only conditional button, so it never shares a row with a shorter label that
   would leave the rest of the width empty. Auto-placement then puts the sites
   action and the reset side by side on row 2 — and with no gallery action at
   all, those two simply share row 1. No `:has()` needed. */
.lb-tagsel__gallery {
  grid-column: 1 / -1;
}

.lb-tagsel__btn {
  /* The controls are ANCHORS since 2026-12-04 (middle click → new tab), so the
     element's own defaults are reset here: no underline, no inline baseline, and
     the label centred exactly as the `<button>`s had it. */
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  text-align: center;
  text-decoration: none;
  border: none;
  border-radius: 6px;
  padding: 8px 12px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  cursor: pointer;
  /* A label that wraps inside a 28px-tall button is a broken control: the bar
     is laid out in rows precisely so that `nowrap` here is honest. */
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  min-width: 0;
}

/* The local search — the owner's ask. */
.lb-tagsel__gallery {
  background: var(--ob-accent, var(--accent, #64b5f6));
  color: var(--ob-accent-ink, #08111c);
  font-weight: 700;
}

/* Leaving the app for `?q=`: secondary, but still a real surface. */
.lb-tagsel__sites {
  background: var(--ob-raise, var(--surface2, #2a2a2a));
  color: var(--ob-ink, var(--text, #e0e0e0));
  font-weight: 500;
}

/* Dropping the marks: quietest of the three, bordered rather than filled. */
.lb-tagsel__reset {
  background: transparent;
  color: var(--ob-muted, var(--text2, #999));
  border: 1px solid var(--ob-rule, var(--border, #333));
  font-weight: 500;
}

.lb-tagsel__btn:hover {
  filter: brightness(1.12);
}

.lb-tagsel__btn:focus-visible {
  outline: 2px solid var(--ob-focus, var(--accent, #64b5f6));
  outline-offset: 2px;
}

/* ─── Section groups ─── */

.lb-section-header {
  font-family: var(--ob-lb-section-font, inherit);
  font-size: var(--ob-lb-section-size, 10px);
  font-weight: 700;
  text-transform: var(--ob-lb-section-transform, uppercase);
  letter-spacing: var(--ob-lb-section-tracking, 0.5px);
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
  color: var(--ob-muted, #888);
}

/* ─── Category dot ─── */

.lb-cat-dot {
  display: var(--ob-lb-cat-dot-display, inline-block);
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
  border: 1px solid var(--ob-field-edge, var(--border, #444));
  border-radius: 4px;
  background: var(--ob-ground, var(--bg, #1a1a1a));
  color: var(--ob-ink, var(--text, #eee));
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
  background: var(--ob-well, #222);
  border: 1px solid var(--ob-rule, #444);
  border-radius: 4px;
  z-index: 10;
  max-height: 200px;
  overflow-y: auto;
}

.ac-item {
  padding: 6px 10px;
  font-size: 13px;
  color: var(--ob-ink, inherit);
  cursor: pointer;
  transition: background 0.1s;
}

.ac-item:hover {
  background: var(--ob-raise, rgba(255, 255, 255, 0.08));
}

/* ─── Download button ─── */

.lb-download-btn {
  background: var(--ob-raise, #333);
  border: 1px solid var(--ob-rule, #444);
  border-radius: 6px;
  padding: 4px 10px;
  cursor: pointer;
  color: var(--ob-ink, #eee);
  font-size: 16px;
  line-height: 1;
  transition: all 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lb-download-btn:hover {
  background: var(--ob-accent, #4a9eff);
  color: var(--ob-accent-ink, #fff);
  border-color: var(--ob-accent, #4a9eff);
}

/* ─── Open source button ─── */

.lb-open-source-btn {
  background: var(--ob-raise, #333);
  border: 1px solid var(--ob-rule, #444);
  border-radius: 6px;
  padding: 4px 10px;
  cursor: pointer;
  color: var(--ob-ink, #eee);
  font-size: 13px;
  line-height: 1;
  transition: all 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lb-open-source-btn:hover {
  background: var(--ob-accent, #4a9eff);
  color: var(--ob-accent-ink, #fff);
  border-color: var(--ob-accent, #4a9eff);
}
</style>
