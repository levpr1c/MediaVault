<script setup lang="ts">
// V2CmdPalette: read-only Ctrl+K palette for gallery-v2 (W3-1).
// Allowlist ONLY: search-apply (hero row), go-to-page, clear-query,
// density S/M/L, perPage, sort, layout. Editing rows from v1
// (tagging, clearing marks, folder re-read) are intentionally absent.
// Fuzzy + arrows/Enter/Esc/trap follow the v1 CmdPalette logic with
// markup and plain scoped CSS rewritten in v2 tokens. Density is owned
// by the view wrapper, so picks emit density-change (v1 idiom); every
// other row writes the shared gallery store directly + refetches.
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCommand, PhMagnifyingGlass, PhX } from '@phosphor-icons/vue'
import { GALLERY_SORT_CYCLE, useGallery } from '../../stores/useGallery'
import type { GalleryLayout, GallerySort } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'

const props = withDefaults(
  defineProps<{
    open?: boolean
  }>(),
  { open: false },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
  'density-change': [density: Density]
}>()

const { t } = useI18n()
const gallery = useGallery()

interface V2PaletteRow {
  id: string
  title: string
  keywords: string
  hint: string
  disabled: boolean
}

const DENSITIES: Density[] = ['S', 'M', 'L']
const PER_PAGES = [30, 60, 90, 200] as const

const DENSITY_TITLES = computed<Record<Density, string>>(() => ({
  S: t('mv.gallery.paletteDensityS'),
  M: t('mv.gallery.paletteDensityM'),
  L: t('mv.gallery.paletteDensityL'),
}))

const SORT_LABELS = computed<Record<GallerySort, string>>(() => ({
  name: t('mv.galleryV2.sortName'),
  newest: t('mv.galleryV2.sortNewest'),
  oldest: t('mv.galleryV2.sortOldest'),
}))

const LAYOUT_LABELS = computed<Record<GalleryLayout, string>>(() => ({
  masonry: t('mv.galleryV2.layoutMasonry'),
  bento: t('mv.galleryV2.layoutBento'),
}))

function perPageLabel(value: number): string {
  return value === 200 ? t('mv.galleryV2.pageSizeAll') : String(value)
}

function hintCurrent(isCurrent: boolean): string {
  return isCurrent ? t('mv.gallery.paletteHintCurrent') : t('mv.gallery.paletteHintSet')
}

/* Density letters come from the wrapper prop chain (view owns the ref),
 * so "current" here mirrors localStorage, the same value the wrapper
 * read on mount. */
function currentDensityLetter(): Density | null {
  try {
    const raw = localStorage.getItem('mediavault_thumb_size')
    if (raw === 'S' || raw === 'M' || raw === 'L') return raw
    if (raw === '160') return 'S'
    if (raw === '220') return 'M'
    if (raw === '300') return 'L'
    return 'M'
  } catch {
    return 'M'
  }
}

const commands = computed<V2PaletteRow[]>(() => [
  {
    id: 'v2-goto-page',
    title: t('mv.gallery.paletteV2GoToPage'),
    keywords: 'go page jump number paginate',
    hint: t('mv.gallery.paletteV2PageHint', { n: Math.max(1, gallery.pages) }),
    disabled: false,
  },
  {
    id: 'v2-clear-query',
    title: t('mv.gallery.paletteV2ClearQuery'),
    keywords: 'clear query reset empty q',
    hint: gallery.query ? gallery.query : t('mv.gallery.paletteHintSet'),
    disabled: gallery.query === '',
  },
  ...DENSITIES.map(
    (d): V2PaletteRow => ({
      id: `v2-density-${d.toLowerCase()}`,
      title: DENSITY_TITLES.value[d],
      keywords: `density size thumb thumbnails ${d} ${d === 'S' ? 'small' : d === 'M' ? 'medium' : 'large'}`,
      hint: hintCurrent(d === currentDensityLetter()),
      disabled: false,
    }),
  ),
  ...PER_PAGES.map(
    (n): V2PaletteRow => ({
      id: `v2-perpage-${n === 200 ? 'all' : n}`,
      title: t('mv.gallery.paletteV2PerPage', { label: perPageLabel(n) }),
      keywords: `per page size pics count ${n} ${n === 200 ? 'all' : ''}`,
      hint: hintCurrent(gallery.perPage === n),
      disabled: false,
    }),
  ),
  ...GALLERY_SORT_CYCLE.map(
    (s): V2PaletteRow => ({
      id: `v2-sort-${s}`,
      title: t('mv.gallery.paletteV2Sort', { label: SORT_LABELS.value[s] }),
      keywords: `sort order ${s} date name`,
      hint: hintCurrent(gallery.sort === s),
      disabled: false,
    }),
  ),
  ...(['masonry', 'bento'] as GalleryLayout[]).map(
    (l): V2PaletteRow => ({
      id: `v2-layout-${l}`,
      title: t('mv.gallery.paletteV2Layout', { label: LAYOUT_LABELS.value[l] }),
      keywords: `layout view grid ${l}`,
      hint: hintCurrent(gallery.layout === l),
      disabled: false,
    }),
  ),
])

/* Fuzzy filter (v1 logic verbatim): subsequence, case-insensitive,
 * substring hits rank first. */
function fuzzyScore(hay: string, needle: string): number {
  if (!needle) return 1
  const h = hay.toLowerCase()
  const n = needle.toLowerCase().trim()
  if (!n) return 1
  if (h.includes(n)) return 2
  let hi = 0
  for (let ni = 0; ni < n.length; ni++) {
    hi = h.indexOf(n[ni], hi)
    if (hi === -1) return 0
    hi++
  }
  return 1
}

const filter = ref('')
const activeIndex = ref(0)
const mode = ref<'list' | 'page'>('list')
const pageRaw = ref('')
const status = ref('')

const visible = computed<V2PaletteRow[]>(() =>
  commands.value.filter((c) => fuzzyScore(`${c.title} ${c.keywords}`, filter.value) > 0),
)

/* Hero row: always first, applies the typed text as the gallery query. */
const hero = computed<V2PaletteRow>(() => ({
  id: 'v2-search',
  title: t('mv.gallery.paletteV2SearchTitle', { q: filter.value || gallery.query || '' }),
  keywords: '',
  hint: t('mv.gallery.paletteV2SearchHint'),
  disabled: false,
}))

const rows = computed<V2PaletteRow[]>(() => [hero.value, ...visible.value])

function move(delta: number): void {
  const n = rows.value.length
  if (n === 0) return
  activeIndex.value = (activeIndex.value + delta + n) % n
}

function close(): void {
  emit('update:open', false)
}

/* Focus trap (v1 logic verbatim): Tab cycles inside the dialog. */
const dialog = ref<HTMLElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const pageInput = ref<HTMLInputElement | null>(null)
const invoker = ref<HTMLElement | null>(null)

function focusables(): HTMLElement[] {
  if (!dialog.value) return []
  return Array.from(
    dialog.value.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null || el === document.activeElement)
}

function onTrapTab(e: KeyboardEvent): void {
  if (e.key !== 'Tab' || !dialog.value) return
  const items = focusables()
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

function onListKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    move(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    move(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    activate(rows.value[activeIndex.value])
  } else if (e.key === 'Escape') {
    e.preventDefault()
    close()
  }
}

function onPageKey(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
    e.preventDefault()
    applyPage()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    mode.value = 'list'
    void nextTick(() => searchInput.value?.focus())
  }
}

function applied(title: string): void {
  status.value = t('mv.gallery.paletteV2Applied', { t: title })
}

function applySearch(): void {
  gallery.setQuery(filter.value.trim())
  void gallery.fetchPage()
  close()
}

function applyPage(): void {
  const n = Number.parseInt(pageRaw.value.trim(), 10)
  const max = Math.max(1, gallery.pages)
  if (!Number.isFinite(n) || n < 1 || n > max) {
    status.value = t('mv.gallery.paletteV2PageInvalid', { n: max })
    return
  }
  mode.value = 'list'
  gallery.setPage(n)
  void gallery.fetchPage()
  close()
}

function applyDensity(row: V2PaletteRow): void {
  const d = row.id.slice('v2-density-'.length).toUpperCase() as Density
  emit('density-change', d)
  status.value = t('mv.gallery.paletteDensitySaved', { d })
}

function activate(row: V2PaletteRow | undefined): void {
  if (!row || row.disabled) return
  if (row.id === 'v2-search') {
    applySearch()
  } else if (row.id === 'v2-goto-page') {
    mode.value = 'page'
    pageRaw.value = ''
    status.value = ''
    void nextTick(() => pageInput.value?.focus())
  } else if (row.id === 'v2-clear-query') {
    gallery.setQuery('')
    void gallery.fetchPage()
    applied(row.title)
  } else if (row.id.startsWith('v2-density-')) {
    applyDensity(row)
  } else if (row.id.startsWith('v2-perpage-')) {
    const raw = row.id.slice('v2-perpage-'.length)
    gallery.setPerPage(raw === 'all' ? 200 : Number.parseInt(raw, 10))
    void gallery.fetchPage()
    applied(row.title)
  } else if (row.id.startsWith('v2-sort-')) {
    gallery.setSort(row.id.slice('v2-sort-'.length))
    void gallery.fetchPage()
    applied(row.title)
  } else if (row.id.startsWith('v2-layout-')) {
    gallery.setLayout(row.id.slice('v2-layout-'.length))
    void gallery.fetchPage()
    applied(row.title)
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      invoker.value = document.activeElement as HTMLElement | null
      filter.value = ''
      activeIndex.value = 0
      mode.value = 'list'
      pageRaw.value = ''
      status.value = ''
      void nextTick(() => searchInput.value?.focus())
    } else if (invoker.value) {
      /* Return focus to whoever opened the palette (Ctrl+K invoker). */
      const back = invoker.value
      invoker.value = null
      if (document.contains(back)) {
        try {
          back.focus()
        } catch {
          // Focus restore must never break teardown.
        }
      }
    }
  },
)

watch([filter, visible], () => {
  activeIndex.value = 0
})
</script>

<template>
  <div
    v-if="open"
    class="gv2-cmdp-overlay"
    data-testid="gv2-cmdp-overlay"
    @mousedown.self="close"
  >
    <div
      ref="dialog"
      class="gv2-cmdp-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="t('mv.gallery.paletteLabel')"
      data-testid="gv2-cmdp-dialog"
      @keydown="onTrapTab"
    >
      <div class="gv2-cmdp-head">
        <PhCommand class="gv2-cmdp-ico" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="filter"
          type="text"
          class="gv2-cmdp-search"
          :placeholder="t('mv.gallery.paletteFilterPlaceholder')"
          :aria-label="t('mv.gallery.paletteFilterLabel')"
          data-testid="gv2-cmdp-search"
          @keydown="onListKey"
        />
        <button
          type="button"
          class="gv2-cmdp-x"
          :aria-label="t('mv.gallery.paletteClose')"
          :title="t('mv.gallery.paletteClose')"
          data-testid="gv2-cmdp-close"
          @click="close"
        >
          <PhX aria-hidden="true" />
        </button>
      </div>

      <div v-if="mode === 'page'" class="gv2-cmdp-page" data-testid="gv2-cmdp-page-wrap">
        <PhMagnifyingGlass class="gv2-cmdp-ico" aria-hidden="true" />
        <input
          ref="pageInput"
          v-model="pageRaw"
          type="text"
          inputmode="numeric"
          class="gv2-cmdp-search"
          :placeholder="t('mv.gallery.paletteV2PagePlaceholder')"
          :aria-label="t('mv.gallery.paletteV2GoToPage')"
          data-testid="gv2-cmdp-page"
          @keydown="onPageKey"
        />
      </div>

      <ul
        v-else
        class="gv2-cmdp-list"
        role="listbox"
        :aria-label="t('mv.gallery.paletteListLabel')"
        :aria-activedescendant="`gv2-cmdp-row-${activeIndex}`"
        data-testid="gv2-cmdp-list"
      >
        <li
          v-for="(row, i) in rows"
          :id="`gv2-cmdp-row-${i}`"
          :key="row.id"
          :aria-current="i === activeIndex ? 'true' : undefined"
          class="gv2-cmdp-item"
          :class="{ 'gv2-cmdp-item--active': i === activeIndex, 'gv2-cmdp-item--disabled': row.disabled }"
          data-testid="gv2-cmd"
          :data-cmd="row.id"
          @click="activate(row)"
          @mousemove="activeIndex = i"
        >
          <span class="gv2-cmdp-title">{{ row.title }}</span>
          <span class="gv2-cmdp-hint">{{ row.hint }}</span>
        </li>
        <li
          v-if="visible.length === 0"
          class="gv2-cmdp-empty"
          data-testid="gv2-cmdp-empty"
        >
          {{ t('mv.gallery.paletteEmpty') }}
        </li>
      </ul>

      <div class="gv2-cmdp-foot" data-testid="gv2-cmdp-foot">
        <span class="gv2-cmdp-keys">{{ t('mv.gallery.paletteFoot') }}</span>
        <span
          v-if="status"
          class="gv2-cmdp-status"
          role="status"
          data-testid="gv2-cmdp-status"
        >
          {{ status }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Read-only palette on v2 tokens. Motion-free by construction (no
 * transition/animation anywhere below), so no reduce gate is needed. */
.gv2-cmdp-overlay {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 12vh;
  background: rgba(10, 11, 18, 0.62);
}
.gv2-cmdp-dialog {
  width: min(560px, calc(100vw - 32px));
  overflow: hidden;
  border-radius: var(--gv2-card-radius, 10px);
  background: var(--v2c-surface);
  border: 1px solid var(--glass-border);
  color: var(--v2c-on-surface);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
}
.gv2-cmdp-head,
.gv2-cmdp-page {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--v2c-surface-container);
}
.gv2-cmdp-ico {
  flex: none;
  font-size: 18px;
  color: var(--v2c-on-surface-variant);
}
.gv2-cmdp-search {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--v2c-on-surface);
  font-size: 14px;
  outline: none;
}
.gv2-cmdp-search::placeholder {
  color: var(--v2c-on-surface-variant);
}
.gv2-cmdp-x {
  display: inline-flex;
  padding: 4px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--v2c-on-surface-variant);
  font-size: 16px;
  cursor: pointer;
}
.gv2-cmdp-list {
  max-height: 320px;
  overflow-y: auto;
  margin: 0;
  padding: 6px;
  list-style: none;
}
.gv2-cmdp-item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
}
.gv2-cmdp-item:hover {
  background: var(--v2c-surface-container-high);
}
.gv2-cmdp-item--active {
  background: var(--v2c-primary);
  color: #fff;
}
.gv2-cmdp-item--active .gv2-cmdp-hint {
  color: rgb(255 255 255 / 0.75);
}
.gv2-cmdp-item--disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.gv2-cmdp-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--v2c-on-surface);
}
.gv2-cmdp-hint {
  flex: none;
  font-size: 11px;
  color: var(--v2c-on-surface-variant);
}
.gv2-cmdp-empty {
  padding: 16px;
  text-align: center;
  font-size: 13px;
  color: var(--v2c-on-surface-variant);
}
.gv2-cmdp-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-top: 1px solid var(--v2c-surface-container);
  font-size: 11px;
  color: var(--v2c-on-surface-variant);
}
.gv2-cmdp-keys {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv2-cmdp-status {
  flex: none;
  color: var(--v2c-on-surface);
}
.gv2-cmdp-x:focus-visible,
.gv2-cmdp-search:focus-visible {
  outline: none;
  border-color: var(--v2c-primary);
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
html[data-theme="light"] .gv2-cmdp-dialog {
  border-color: rgba(18, 18, 36, 0.1);
  box-shadow: 0 24px 64px rgba(28, 28, 51, 0.18);
}
html[data-theme="light"] .gv2-cmdp-head,
html[data-theme="light"] .gv2-cmdp-page,
html[data-theme="light"] .gv2-cmdp-foot {
  border-color: rgba(18, 18, 36, 0.1);
}
</style>
