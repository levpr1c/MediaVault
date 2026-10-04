<template>
  <!-- V2Toolbar: six store-backed groups (T6). Renders into the T3
    `gv2-toolbar-slot`; the sticky shell around the slot lives in
    GalleryV2View. Labels come from the mv.galleryV2 block (T2 keys). -->
  <div class="gv2-toolbar-groups" data-testid="gv2-toolbar">
    <!-- W5-2 (D-HIDE): sidebar reopen lives here, visible only while hidden. -->
    <div v-if="sidebarHidden" class="gv2-tgroup" data-testid="gv2-group-reopen">
      <button
        type="button"
        class="gv2-reopen"
        data-testid="gv2-sidebar-reopen"
        @click="emit('show-sidebar')"
      >
        <PhList :size="14" aria-hidden="true" />{{ t('mv.galleryV2.sidebarReopen') }}
      </button>
    </div>
    <div class="gv2-tgroup" data-testid="gv2-group-layout">
      <span class="gv2-tlabel" aria-hidden="true">{{ t('mv.galleryV2.layoutLabel') }}</span>
      <div class="gv2-seg" role="group" :aria-label="t('mv.galleryV2.layoutLabel')">
        <button
          type="button"
          :class="{ on: gallery.layout === 'masonry' }"
          :aria-pressed="gallery.layout === 'masonry'"
          data-testid="gv2-mode-masonry"
          @click="setFlowVariant('masonry')"
        >
          {{ t('mv.galleryV2.layoutMasonry') }}
        </button>
        <button
          type="button"
          :class="{ on: gallery.layout === 'bento' }"
          :aria-pressed="gallery.layout === 'bento'"
          data-testid="gv2-mode-bento"
          @click="setFlowVariant('bento')"
        >
          {{ t('mv.galleryV2.layoutBento') }}
        </button>
      </div>
    </div>
    <div class="gv2-tgroup" data-testid="gv2-group-tags">
      <button
        type="button"
        class="gv2-pill"
        :class="{ on: gallery.fetchedOnly }"
        role="switch"
        :aria-checked="gallery.fetchedOnly"
        data-testid="gv2-fetched-pill"
        @click="toggleToolbarFetched"
      >
        <span class="dot" aria-hidden="true" />
        {{ gallery.fetchedOnly ? t('mv.galleryV2.tagsPillOnly') : t('mv.galleryV2.tagsPillAll') }}
      </button>
    </div>
    <div class="gv2-tgroup" data-testid="gv2-group-perpage">
      <span class="gv2-tlabel" aria-hidden="true">{{ t('mv.galleryV2.pageSizeLabel') }}</span>
      <div class="gv2-seg" role="group" :aria-label="t('mv.galleryV2.pageSizeLabel')">
        <button
          v-for="row in TOOLBAR_PAGE_SIZES"
          :key="row.id"
          type="button"
          :class="{ on: gallery.perPage === row.value }"
          :aria-pressed="gallery.perPage === row.value"
          data-testid="gv2-perpage"
          :data-perpage="row.id"
          @click="setToolbarPageSize(row.value)"
        >
          {{ row.id === 'all' ? t('mv.galleryV2.pageSizeAll') : row.id }}
        </button>
      </div>
    </div>
    <div class="gv2-tgroup" data-testid="gv2-group-preview">
      <span class="gv2-tlabel" aria-hidden="true">{{ t('mv.galleryV2.previewLabel') }}</span>
      <div class="gv2-seg" role="group" :aria-label="t('mv.galleryV2.previewLabel')">
        <button
          v-for="d in TOOLBAR_DENSITIES"
          :key="d"
          type="button"
          :class="{ on: density === d }"
          :aria-pressed="density === d"
          data-testid="gv2-density"
          :data-density="d"
          @click="selectToolbarDensity(d)"
        >
          {{ d }}
        </button>
      </div>
    </div>
    <div class="gv2-tgroup" data-testid="gv2-group-sort">
      <span class="gv2-tlabel" aria-hidden="true">{{ t('mv.galleryV2.sortLabel') }}</span>
      <div class="gv2-seg" role="group" :aria-label="t('mv.galleryV2.sortLabel')">
        <button
          v-for="s in GALLERY_SORT_CYCLE"
          :key="s"
          type="button"
          :class="{ on: gallery.sort === s }"
          :aria-pressed="gallery.sort === s"
          :data-sort="s"
          data-testid="gv2-sort"
          @click="setToolbarSort(s)"
        >
          {{ TOOLBAR_SORTS[s] }}
        </button>
      </div>
    </div>
    <div class="gv2-tgroup" data-testid="gv2-group-folder">
      <!-- D-FOLDER-ICON: real phosphor glyph on the GROUP label only, never per-pill. -->
      <span class="gv2-tlabel gv2-tlabel-ico" aria-hidden="true"><PhFolder :size="14" aria-hidden="true" />{{ t('mv.galleryV2.folderLabel') }}</span>
      <div class="gv2-seg" role="group" :aria-label="t('mv.galleryV2.folderLabel')">
        <button
          v-for="row in TOOLBAR_FOLDERS"
          :key="row.id"
          type="button"
          :class="{ on: isToolbarFolderActive(row.id) }"
          :aria-pressed="isToolbarFolderActive(row.id)"
          :data-folder="row.id"
          data-testid="gv2-folder"
          @click="selectToolbarFolder(row.id)"
        >
          {{ row.label }}
        </button>
      </div>
    </div>
    <div class="gv2-tgroup" data-testid="gv2-group-board">
      <span class="gv2-tlabel" aria-hidden="true">{{ t('mv.gallery.boardsLabel') }}</span>
      <div class="gv2-seg" role="group" :aria-label="t('mv.gallery.boardsLabel')">
        <button
          v-for="pill in boardPills"
          :key="pill.id"
          type="button"
          :class="{ on: pill.id === gallery.board }"
          :aria-pressed="pill.id === gallery.board"
          :data-board="pill.id"
          data-testid="gv2-board"
          @click="selectToolbarBoard(pill.id)"
        >
          {{ pill.label }}
          <span class="gv2-cnt">{{ pill.count }}</span>
        </button>
      </div>
    </div>
    <!-- W5-7 (D-DL) download matrix over loaded items: device iff preset
      ON, server iff role listed (disabled until a remote item exists —
      vault files are already on the server); hint iff neither visible. -->
    <div class="gv2-tgroup" data-testid="gv2-group-download">
      <button
        v-if="deviceVisible"
        type="button"
        class="gv2-dl-btn"
        data-testid="gv2-dl-device"
        @click="emit('download-device')"
      >
        <PhDownloadSimple :size="14" aria-hidden="true" />{{ t('mv.galleryV2.downloadDevice') }}
      </button>
      <button
        v-if="serverVisible"
        type="button"
        class="gv2-dl-btn gv2-dl-server"
        data-testid="gv2-dl-server"
        :disabled="!serverActionable"
        :title="t('mv.galleryV2.downloadServerIdle')"
        @click="emit('download-server')"
      >
        <PhDatabase :size="14" aria-hidden="true" />{{ t('mv.galleryV2.downloadServer') }}
      </button>
      <span v-if="hintVisible" class="gv2-dl-hint" data-testid="gv2-dl-hint">{{
        t('mv.galleryV2.downloadHint')
      }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhDatabase, PhDownloadSimple, PhFolder, PhList } from '@phosphor-icons/vue'
import { GALLERY_SORT_CYCLE, useGallery } from '../../stores/useGallery'
import type { GallerySort } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'

const props = withDefaults(
  defineProps<{
    density?: Density
    /* Panels are permanently docked: no pin/unpin toggle exists anywhere
     * in the app. Only sidebar visibility renders here. */
    sidebarHidden?: boolean
    /* W5-7 download matrix: pure visibility props (view owns gates);
     * serverActionable flips the server button enabled once a remote
     * item exists. Emits only, like density (W1-2 precedent). */
    deviceVisible?: boolean
    serverVisible?: boolean
    hintVisible?: boolean
    serverActionable?: boolean
  }>(),
  {
    density: 'M',
    sidebarHidden: false,
    deviceVisible: true,
    serverVisible: false,
    hintVisible: false,
    serverActionable: false,
  },
)

const emit = defineEmits<{
  'update:density': [density: Density]
  'show-sidebar': []
  'download-device': []
  'download-server': []
}>()

const gallery = useGallery()
const { t } = useI18n()

/* Page sizes mirror the v1 toolbar (D2: All = 200, the paged-API max). */
const TOOLBAR_PAGE_SIZES = [
  { id: '30', value: 30 },
  { id: '60', value: 60 },
  { id: '90', value: 90 },
  { id: 'all', value: 200 },
] as const

const TOOLBAR_DENSITIES: Density[] = ['S', 'M', 'L']

/* Folder-only seg: four folder ids. Boards live in their own seg below
 * (W2-2 overrides the old folder-only rule per Q1=B). */

interface ToolbarBoardPill {
  id: string
  label: string
  count: number
}
type ToolbarFolderId = 'all' | 'gallery' | 'comics' | 'downloads'

const TOOLBAR_FOLDERS = computed(
  () =>
    [
      { id: 'all', label: t('mv.galleryV2.folderAll') },
      { id: 'gallery', label: t('mv.galleryV2.folderGallery') },
      { id: 'comics', label: t('mv.galleryV2.folderComics') },
      { id: 'downloads', label: t('mv.galleryV2.folderDownloadsShort') },
    ] as const,
)

const TOOLBAR_SORTS = computed<Record<GallerySort, string>>(() => ({
  name: t('mv.galleryV2.sortName'),
  newest: t('mv.galleryV2.sortNewest'),
  oldest: t('mv.galleryV2.sortOldest'),
}))

/* Preview letter: owned by the v2-local wrapper (useV2Gallery), this
 * seg renders props.density and emits update:density only. */
const density = computed<Density>(() => props.density)

/* Layout flip: same shape as the v1 flow-variant switch (mode guard +
 * setLayout, which writes layout= in the URL), plus a refetch so the
 * grid slot re-renders from the server on every toolbar action. */
function setFlowVariant(l: string): void {
  if (gallery.mode !== 'flow') gallery.setMode('flow')
  if (gallery.layout !== l) gallery.setLayout(l)
  void gallery.fetchPage()
}

function toggleToolbarFetched(): void {
  gallery.setFetched(!gallery.fetchedOnly)
  void gallery.fetchPage()
}

function setToolbarPageSize(value: number): void {
  if (gallery.perPage === value) return
  gallery.setPerPage(value)
  void gallery.fetchPage()
}

/* Preview is an owner-held pref: emit only, the wrapper persists. */
function selectToolbarDensity(d: Density): void {
  if (density.value === d) return
  emit('update:density', d)
}

function setToolbarSort(s: GallerySort): void {
  if (gallery.sort === s) return
  gallery.setSort(s)
  void gallery.fetchPage()
}

const isToolbarFolderActive = (id: ToolbarFolderId): boolean => gallery.folders.includes(id)

/* Single-select seg: exactly one folder id in the store. */
function selectToolbarFolder(id: ToolbarFolderId): void {
  if (gallery.folders.length === 1 && gallery.folders[0] === id) return
  gallery.setFolders([id])
  void gallery.fetchPage()
}

/* Board pills mirror the v1 derivation verbatim: All+total first, then live
 * sites alphabetical; zero-count sites never render. The counts object is
 * defensive ({} until the backend serves site_counts). */
const boardPills = computed<ToolbarBoardPill[]>(() => {
  const counts = gallery.siteCounts ?? {}
  const live: ToolbarBoardPill[] = Object.keys(counts)
    .filter((site) => (counts[site] ?? 0) > 0)
    .sort((a, b) => a.localeCompare(b))
    .map((site) => ({ id: site, label: site, count: counts[site] ?? 0 }))
  return [{ id: 'all', label: t('mv.gallery.boardsAll'), count: gallery.total }, ...live]
})

/* Click: setBoard (resets page, writes board= in the URL, omitted when all)
 * + fetchPage (sends site=<board>, 'all' = no key). Store already does both. */
function selectToolbarBoard(id: string): void {
  if (id === gallery.board) return
  gallery.setBoard(id)
  void gallery.fetchPage()
}
</script>

<style scoped>
/* Toolbar groups row: wraps onto new lines, never scrolls. */
.gv2-toolbar-groups {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  align-items: center;
}
.gv2-tgroup {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.gv2-tlabel {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--v2c-on-surface-variant);
}
/* Folder label icon row (D-FOLDER-ICON): static alignment only, no motion. */
.gv2-tlabel-ico {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
/* Segmented strip: pill container, buttons wrap as wholes. */
.gv2-seg {
  display: inline-flex;
  flex-wrap: wrap;
  background: var(--v2c-surface-container);
  border-radius: 10px;
  padding: 3px;
  gap: 2px;
  min-width: 0;
}
.gv2-seg button {
  border: 0;
  background: transparent;
  color: var(--v2c-on-surface-variant);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  padding: 6px 14px;
  border-radius: 10px;
  cursor: pointer;
  white-space: nowrap;
}
.gv2-seg button.on {
  background: var(--v2c-primary);
  color: #fff;
}
.gv2-seg button:not(.on):hover {
  color: var(--v2c-on-surface);
}
/* Count chip inside board seg buttons (v1 .cnt values on v2 tokens). */
.gv2-seg .gv2-cnt {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 10px;
  background: var(--v2c-primary-container);
  color: var(--v2c-on-primary-container);
}
.gv2-seg button.on .gv2-cnt {
  background: rgb(255 255 255 / 0.22);
  color: #fff;
}
/* Pill: tags toggle. */
.gv2-pill {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 7px 13px;
  border-radius: 10px;
  background: var(--v2c-surface-container);
  border: 1px solid transparent;
  color: var(--v2c-on-surface-variant);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  font-family: inherit;
}
.gv2-pill:hover {
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container-high);
}
.gv2-pill.on {
  border-color: var(--v2c-primary);
  color: var(--v2c-on-surface);
}
.gv2-pill .dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--v2c-primary);
  flex: none;
}
.gv2-seg button:focus-visible,
.gv2-pill:focus-visible,
.gv2-reopen:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
/* Reopen restores a hidden sidebar — it unpins nothing: the panels are
 * permanently docked and no pin/unpin toggle exists anywhere. Static
 * hover only (T9 sweep must see zero live motion decls here). */
.gv2-reopen {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 13px;
  border-radius: 10px;
  background: var(--v2c-primary);
  border: 0;
  color: #fff;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
/* W5-7 download buttons: pill recipe + primary server variant + dim
 * hint. Static hover only (no transition or animation — T9 sweep). */
.gv2-dl-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 13px;
  border-radius: 10px;
  background: var(--v2c-surface-container);
  border: 1px solid transparent;
  color: var(--v2c-on-surface-variant);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.gv2-dl-btn:hover {
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container-high);
}
.gv2-dl-server {
  background: var(--v2c-primary);
  color: #fff;
}
.gv2-dl-server:hover {
  color: #fff;
  background: var(--v2c-primary);
  opacity: 0.88;
}
.gv2-dl-server:disabled {
  opacity: 0.45;
  cursor: default;
}
.gv2-dl-hint {
  font-size: 12px;
  color: var(--v2c-on-surface-variant);
  white-space: nowrap;
}
/* No transitions or animations anywhere above, so there is nothing
 * that could move for a reduced-motion user to suppress. */
@media (prefers-reduced-motion: reduce) {
  .gv2-toolbar-groups,
  .gv2-seg,
  .gv2-seg .gv2-cnt,
  .gv2-pill,
  .gv2-dl-btn,
  .gv2-dl-hint {
    animation: none;
    transition: none;
  }
}
</style>
