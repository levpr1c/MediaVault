<template>
  <main
    ref="viewRoot"
    class="gv4"
    data-testid="gv4-root"
    :aria-label="t('mv.galleryV4.title')"
  >
    <Gv4Toolbar
      :query="gallery.query"
      :density="density"
      :sort="gallery.sort"
      :folder="activeFolder"
      :per-page="gallery.perPage"
      :sidebar-visible="sidebarVisible"
      @update:query="onQuery"
      @update:density="setDensity"
      @update:folder="onFolder"
      @update:sort="onSort"
      @update:per-page="onPerPage"
      @reload="onReload"
      @toggle-sidebar="toggleSidebar"
    />
    <div class="gv4-layout" :class="{ 'gv4-side-off': !sidebarVisible }">
      <aside
        v-if="sidebarVisible"
        class="gv4-side"
        data-testid="gv4-side"
        :aria-label="t('mv.galleryV4.sideTagsLabel')"
      >
        <div class="gv4-side-head">
          <span class="gv4-side-label">{{ t('mv.galleryV4.sideTagsLabel') }}</span>
          <button
            type="button"
            class="gv4-btn"
            data-testid="gv4-side-hide"
            @click="toggleSidebar"
          >{{ t('mv.galleryV4.sideHide') }}</button>
        </div>
        <div class="gv4-side-list">
          <button
            v-for="f in facets"
            :key="f.tag"
            type="button"
            class="gv4-facet"
            :class="{ 'gv4-facet-on': gallery.query === f.tag }"
            :data-tag="f.tag"
            @click="onFacet(f.tag)"
          >
            <span class="gv4-facet-tag">{{ f.tag }}</span>
            <span class="gv4-facet-count">{{ f.count }}</span>
          </button>
        </div>
      </aside>
      <div class="gv4-main">
        <Gv4Grid
          v-if="!gallery.error && (gallery.items.length > 0 || gallery.loading)"
          :items="gallery.items"
          :density="density"
          :loading="gallery.loading"
          @open="onOpen"
        />
        <Gv4Empty v-else :error="gallery.error" @retry="onRetry" />
        <Gv4Status
          :first="rangeFirst"
          :last="rangeLast"
          :total="gallery.total"
          :size="density"
          :folder="folderLabel"
          :sort="gallery.sort"
          :query="gallery.query"
        />
      </div>
    </div>
    <div
      v-if="paletteOpen"
      class="gv4-palette"
      data-testid="gv4-palette"
      role="dialog"
      aria-modal="true"
    >
      <input
        ref="paletteInput"
        v-model="paletteDraft"
        class="gv4-palette-input"
        type="search"
        data-testid="gv4-palette-search"
        :placeholder="t('mv.galleryV4.sideSearchPlaceholder')"
        @input="onPaletteInput"
      />
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { hasPerm } from '@/shared/perms'
import { useGallery } from '../../stores/useGallery'
import type { GalleryItem, GallerySort } from '../../stores/useGallery'
import { openGalleryLightbox } from '../../components/gallery/useLightboxBridge'
import { readShellAuth } from '../../utils/shellAuth'
import Gv4Grid from './Gv4Grid.vue'
import Gv4Toolbar from './Gv4Toolbar.vue'
import Gv4Status from './Gv4Status.vue'
import Gv4Empty from './Gv4Empty.vue'
import { useGv4State } from './useGv4State'
import type { Gv4FolderId, Gv4TagFacet } from './types'

/* gallery-v4 reads the shared read-only store (GET /api/gallery, server-side
 * pagination); only the visual layer is new. This file orchestrates: roving
 * focus, keyboard, lightbox hand-off, onMounted wiring. */
const GV4_TILE_SELECTOR = '.gv4-tile'
const GV4_FACET_LIMIT = 24

const { t } = useI18n()
const gallery = useGallery()
const {
  density,
  setDensity,
  sidebarVisible,
  toggleSidebar,
  paletteOpen,
  togglePalette,
  focusIdx,
} = useGv4State()

const viewRoot = ref<HTMLElement | null>(null)
const paletteInput = ref<HTMLInputElement | null>(null)
const paletteDraft = ref<string>('')

const activeFolder = computed<Gv4FolderId>(() => {
  const only = gallery.folders.length === 1 ? gallery.folders[0] : 'all'
  return only === 'gallery' || only === 'comics' || only === 'downloads' ? only : 'all'
})

const folderText = computed<Record<Gv4FolderId, string>>(() => ({
  all: t('mv.galleryV4.folderAll'),
  gallery: t('mv.galleryV4.folderGallery'),
  comics: t('mv.galleryV4.folderComics'),
  downloads: t('mv.galleryV4.folderDownloads'),
}))

const folderLabel = computed<string>(() => folderText.value[activeFolder.value])

/* Tag facets of the LOADED page by count; the active one toggles the filter off. */
const facets = computed<Gv4TagFacet[]>(() => {
  const counts = new Map<string, number>()
  for (const it of gallery.items) {
    for (const raw of (it.tags || '').split(',')) {
      const tag = raw.trim()
      if (tag !== '') counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, GV4_FACET_LIMIT)
    .map(([tag, count]) => ({ tag, count }))
})

const rangeFirst = computed<number>(() =>
  gallery.total === 0 ? 0 : (gallery.page - 1) * gallery.perPage + 1,
)
const rangeLast = computed<number>(() =>
  Math.min(gallery.page * gallery.perPage, gallery.total),
)

/* ── Roving focus (v2 W1-5 parity) ──────────────────────────────────────────
 * Masonry deals items round-robin, so DOM order is NOT items order: every
 * lookup resolves by data-path, never by sibling index. */

function tiles(): HTMLElement[] {
  const root = viewRoot.value
  if (!root) return []
  return Array.from(root.querySelectorAll<HTMLElement>(GV4_TILE_SELECTOR))
}

function applyFocus(scroll: boolean): void {
  const list = tiles()
  if (list.length === 0) return
  focusIdx.value = Math.max(0, Math.min(focusIdx.value, list.length - 1))
  list.forEach((el, i) => el.setAttribute('tabindex', i === focusIdx.value ? '0' : '-1'))
  const target = list[focusIdx.value]
  if (!target) return
  target.focus({ preventScroll: true })
  if (!scroll) return
  try {
    target.scrollIntoView({ block: 'nearest', behavior: 'auto' })
  } catch {
    // scrollIntoView must never break keyboard nav.
  }
}

const itemByPath = (path: string | null): GalleryItem | null =>
  path ? (gallery.items.find((it) => it.path === path) ?? null) : null

const tileOf = (node: EventTarget | null): HTMLElement | null =>
  (node as HTMLElement | null)?.closest?.(GV4_TILE_SELECTOR) ?? null

function focusedItem(): GalleryItem | null {
  const list = tiles()
  if (focusIdx.value < 0 || focusIdx.value >= list.length) return null
  return itemByPath(list[focusIdx.value]!.getAttribute('data-path'))
}
const domFocusedItem = (): GalleryItem | null =>
  itemByPath(tileOf(document.activeElement)?.getAttribute('data-path') ?? null)

function syncFocusIdx(tile: HTMLElement | null): void {
  const path = tile?.getAttribute('data-path')
  if (!path) return
  const list = tiles()
  const idx = list.findIndex((el) => el.getAttribute('data-path') === path)
  if (idx < 0) return
  focusIdx.value = idx
  list.forEach((el, i) => el.setAttribute('tabindex', i === idx ? '0' : '-1'))
}

const onViewFocusIn = (e: FocusEvent): void => syncFocusIdx(tileOf(e.target))
const onViewClick = (e: MouseEvent): void => syncFocusIdx(tileOf(e.target))

/* ── Lightbox hand-off — the bridge owns the option bag, unchanged ──────── */

function onOpen(item: GalleryItem): void {
  const shell = readShellAuth()
  openGalleryLightbox(gallery.items, item, {
    canTag: hasPerm(shell.role, shell.permissions, 'tag'),
    onSearchByTag: (tag: string) => {
      gallery.setQuery(tag)
      void gallery.fetchPage()
    },
  })
}

const onRetry = (): void => void gallery.fetchPage()

/* ── Store actions: each re-requests; the store owns the page bump ──────── */
function onQuery(q: string): void {
  gallery.setQuery(q)
  void gallery.fetchPage()
}
const onFacet = (tag: string): void => onQuery(gallery.query === tag ? '' : tag)

function onFolder(folder: Gv4FolderId): void {
  if (gallery.folders.length === 1 && gallery.folders[0] === folder) return
  gallery.setFolders([folder])
  void gallery.fetchPage()
}
function onSort(sort: GallerySort): void {
  if (gallery.sort === sort) return
  gallery.setSort(sort)
  void gallery.fetchPage()
}
function onPerPage(n: number): void {
  if (gallery.perPage === n) return
  gallery.setPerPage(n)
  void gallery.fetchPage()
}

const onReload = (): void => void gallery.fetchPage()
const onPaletteInput = (): void => onQuery(paletteDraft.value)

/* ── Keyboard: palette → typing → isLbOpen, then j/k/Enter ─────────────── */

function isLbOpen(): boolean {
  try {
    return !!(window as unknown as { __lbState?: { isOpen?: boolean } }).__lbState?.isOpen
  } catch {
    return false
  }
}

function isTypingTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  if (!el) return false
  const tag = (el.tagName || '').toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable
}

function onKeydown(e: KeyboardEvent): void {
  if (paletteOpen.value) {
    if (e.key === 'Escape') paletteOpen.value = false
    return
  }
  const isPaletteKey = (e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')
  if (!isPaletteKey && isTypingTarget(e)) return
  if (isLbOpen()) return
  if (isPaletteKey) {
    e.preventDefault()
    togglePalette()
    return
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return
  switch (e.key) {
    case 'j':
    case 'k': {
      e.preventDefault()
      const n = tiles().length
      if (n === 0) return
      const step = e.key === 'j' ? 1 : -1
      const next =
        focusIdx.value < 0
          ? step > 0 ? 0 : n - 1
          : Math.min(n - 1, Math.max(0, focusIdx.value + step))
      if (next === focusIdx.value) return
      focusIdx.value = next
      applyFocus(true)
      return
    }
    case 'Enter': {
      const item = domFocusedItem() ?? focusedItem()
      if (!item) return
      e.preventDefault()
      onOpen(item)
    }
  }
}

/* ── Reduced motion ─────────────────────────────────────────────────────────
 * The theme swap rides a CSS custom property, so a per-selector media query
 * cannot reach the initial paint — that needs a JS gate (fx/themeWave.ts:35-41
 * idiom, desing-v2.md §9). */
function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

watch(paletteOpen, async (open) => {
  if (!open) return
  paletteDraft.value = gallery.query
  await nextTick()
  paletteInput.value?.focus()
})

watch(
  () => gallery.items.length,
  (n) => {
    if (n === 0) {
      focusIdx.value = -1
      return
    }
    if (focusIdx.value < n) return
    focusIdx.value = n - 1
    tiles().forEach((el, i) => el.setAttribute('tabindex', i === focusIdx.value ? '0' : '-1'))
  },
  { flush: 'post' },
)

onMounted(async () => {
  gallery.readFromURL()
  await gallery.fetchPage()
  if (prefersReducedMotion()) viewRoot.value?.classList.add('gv4-motion-off')
  window.addEventListener('keydown', onKeydown)
  viewRoot.value?.addEventListener('focusin', onViewFocusIn as EventListener)
  viewRoot.value?.addEventListener('click', onViewClick as EventListener)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  viewRoot.value?.removeEventListener('focusin', onViewFocusIn as EventListener)
  viewRoot.value?.removeEventListener('click', onViewClick as EventListener)
})

defineExpose({ onOpen, onRetry, focusIdx, paletteOpen })
</script>

<style scoped>
.gv4 {
  /* desing-v2 §8 rule 2: an alias declared and consumed on the SAME element is
   * legal. A :root-level self-reference would be a cyclic
   * var() (the portal:655 bug class). */
  --gv4-card-radius: var(--gv4-radius-tile);
  color: var(--gv4-text);
  font-size: 15px;
  line-height: 1.5;
  background: var(--gv4-bg);
  overflow-x: clip;
  max-width: 100%;
  transition: background var(--gv4-theme-transition);
}
.gv4.gv4-motion-off { transition: none; }
.gv4-layout {
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  max-width: 2000px;
  margin: 0 auto;
  padding: 20px;
  transition: grid-template-columns var(--gv4-transition), gap var(--gv4-transition);
}
.gv4-layout.gv4-side-off { grid-template-columns: 0 minmax(0, 1fr); gap: 0; }
.gv4-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--gv4-border);
  border-radius: var(--gv4-card-radius);
  background: var(--gv4-surface);
  position: sticky;
  top: 96px;
  max-height: calc(100vh - 116px);
  overflow-y: auto;
  transition: opacity var(--gv4-transition), transform var(--gv4-transition);
}
.gv4-side-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.gv4-side-list { display: flex; flex-direction: column; gap: 8px; }
.gv4-side-label,
.gv4-facet-count { font-size: 11px; font-weight: 700; }
.gv4-side-label { letter-spacing: 0.14em; text-transform: uppercase; color: var(--gv4-text-2); }
.gv4-facet-count { flex: none; color: var(--gv4-accent); }
.gv4-facet {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--gv4-border);
  border-radius: var(--gv4-radius-chip);
  background: var(--gv4-surface-2);
  color: var(--gv4-text-2);
  font-family: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: background var(--gv4-transition), border-color var(--gv4-transition);
}
.gv4-facet:hover { background: var(--gv4-surface-3); color: var(--gv4-text); }
.gv4-facet:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--gv4-accent) 45%, transparent);
}
.gv4-facet-on { border-color: var(--gv4-accent); color: var(--gv4-text); }
.gv4-facet-tag { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gv4-main { min-width: 0; }
.gv4-palette {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 120px;
  background: color-mix(in srgb, var(--gv4-bg) 55%, transparent);
  transition: opacity var(--gv4-transition);
}
.gv4-palette-input {
  width: min(560px, calc(100% - 40px));
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--gv4-border);
  border-radius: var(--gv4-radius-control);
  background: var(--gv4-surface);
  box-shadow: var(--gv4-shadow-lg);
  color: var(--gv4-text);
  font-family: inherit;
  font-size: 13px;
}
/* The ONE width breakpoint: the filter panel leaves the two-track layout.
 * The grid tracks are already fluid, so nothing else has to move. */
@media (max-width: 900px) {
  .gv4-layout { grid-template-columns: minmax(0, 1fr); gap: 0; padding: 14px; }
  .gv4-side { position: static; max-height: none; }
}
@media (prefers-reduced-motion: reduce) {
  .gv4,
  .gv4.gv4-motion-off,
  .gv4-layout,
  .gv4-side,
  .gv4-facet,
  .gv4-palette {
    animation: none;
    transition: none;
  }
}
</style>
