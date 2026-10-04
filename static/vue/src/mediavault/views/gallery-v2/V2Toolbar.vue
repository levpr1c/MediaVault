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
    <!-- Режим тегов выбирается ЗДЕСЬ, а не в настройках (пользовательское
      решение): два варианта seg-группы, тот же визуальный язык, что S/M/L и
      By name/Newest. Подписи обязаны читаться без словаря, поэтому «На плитке»
      (чипы видны всегда) и «По наведению» (чипы только под курсором). -->
    <div class="gv2-tgroup" data-testid="gv2-group-tagmode">
      <span class="gv2-tlabel" aria-hidden="true">{{ t('mv.galleryV2.tagModeLabel') }}</span>
      <div class="gv2-seg" role="group" :aria-label="t('mv.galleryV2.tagModeLabel')">
        <button
          v-for="row in tagModes"
          :key="row.id"
          type="button"
          :class="{ on: tagsVisible === row.value }"
          :aria-pressed="tagsVisible === row.value"
          :data-tagmode="row.id"
          data-testid="gv2-tagmode"
          @click="selectTagMode(row.value)"
        >
          {{ row.label }}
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
    <!-- Скачиваний в галерее нет (пользовательское решение): остаётся только
      лайтбокс. -->
  </div>
</template>

<script setup lang="ts">
import { PhFolder, PhList } from '@phosphor-icons/vue'
import { GALLERY_SORT_CYCLE } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'
import { useV2Toolbar } from './useV2Toolbar'

const props = withDefaults(
  defineProps<{
    density?: Density
    /* Panels are permanently docked: no pin/unpin toggle exists anywhere. */
    sidebarHidden?: boolean
    /* Режим тегов: true = чипы видны всегда, false (дефолт) = по наведению. */
    tagsVisible?: boolean
  }>(),
  {
    density: 'M',
    sidebarHidden: false,
    tagsVisible: false,
  },
)

const emit = defineEmits<{
  'update:density': [density: Density]
  'show-sidebar': []
  'update:tags-visible': [tagsVisible: boolean]
}>()

const {
  t, gallery, density, TOOLBAR_PAGE_SIZES, TOOLBAR_DENSITIES, TOOLBAR_FOLDERS, TOOLBAR_SORTS,
  tagModes, boardPills, isToolbarFolderActive, setFlowVariant, toggleToolbarFetched,
  setToolbarPageSize, selectToolbarDensity, setToolbarSort, selectTagMode, selectToolbarFolder,
  selectToolbarBoard,
} = useV2Toolbar(props, {
  onDensity: (d) => emit('update:density', d),
  onTagsVisible: (v) => emit('update:tags-visible', v),
})
</script>

<style scoped>
/* Пин-контракт: .gv2-toolbar-groups/.gv2-seg/.gv2-pill и reduce-гейт читают
 * тесты сырым текстом — остальные правила в gv2Toolbar.css. */
.gv2-toolbar-groups {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  align-items: center;
}
.gv2-seg {
  display: inline-flex;
  flex-wrap: wrap;
  background: var(--v2c-surface-container);
  border-radius: 10px;
  padding: 3px;
  gap: 2px;
  min-width: 0;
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
/* No motion above, so there is nothing a reduced-motion user could need. */
@media (prefers-reduced-motion: reduce) {
  .gv2-toolbar-groups,
  .gv2-seg,
  .gv2-seg .gv2-cnt,
  .gv2-pill {
    animation: none;
    transition: none;
  }
}
</style>
<style scoped src="./gv2Toolbar.css"></style>