<template>
  <div class="gv4-toolbar" data-testid="gv4-toolbar">
    <div class="gv4-group gv4-group-grow">
      <label class="gv4-field">
        <span class="gv4-label">{{ t('mv.galleryV4.sideTagsLabel') }}</span>
        <input
          v-model="queryDraft"
          class="gv4-search"
          type="search"
          data-testid="gv4-search"
          :placeholder="t('mv.galleryV4.sideSearchPlaceholder')"
          @input="emit('update:query', queryDraft)"
        />
      </label>
    </div>
    <div v-if="!sidebarVisible" class="gv4-group">
      <button
        type="button"
        class="gv4-btn"
        data-testid="gv4-side-show"
        @click="emit('toggle-sidebar')"
      >
        <PhTag :size="20" aria-hidden="true" />{{ t('mv.galleryV4.sideShow') }}
      </button>
    </div>
    <div class="gv4-group">
      <label class="gv4-field">
        <span class="gv4-label">{{ t('mv.galleryV4.folderLabel') }}</span>
        <select class="gv4-select" data-testid="gv4-folder" :value="folder" @change="onFolderChange">
          <option v-for="o in folderOptions" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>
      </label>
    </div>
    <div class="gv4-group">
      <label class="gv4-field">
        <span class="gv4-label">{{ t('mv.galleryV4.sortLabel') }}</span>
        <select class="gv4-select" data-testid="gv4-sort" :value="sort" @change="onSortChange">
          <option value="name">{{ sortLabel.name }}</option>
          <option value="newest">{{ sortLabel.newest }}</option>
          <option value="oldest">{{ sortLabel.oldest }}</option>
        </select>
      </label>
    </div>
    <div class="gv4-group">
      <label class="gv4-field">
        <span class="gv4-label">{{ t('mv.galleryV4.pageSizeLabel') }}</span>
        <select class="gv4-select" data-testid="gv4-perpage" :value="String(perPage)" @change="onPerPageChange">
          <option v-for="n in PER_PAGE" :key="n" :value="String(n)">
            {{ n === PER_PAGE_ALL ? t('mv.galleryV4.pageSizeAll') : n }}
          </option>
        </select>
      </label>
    </div>
    <div class="gv4-group">
      <span class="gv4-label" aria-hidden="true">{{ t('mv.galleryV4.densityLabel') }}</span>
      <div class="gv4-seg" role="group" :aria-label="t('mv.galleryV4.densityLabel')">
        <button
          v-for="d in DENSITIES"
          :key="d"
          type="button"
          class="gv4-seg-btn"
          :class="{ 'gv4-seg-on': density === d }"
          :aria-pressed="density === d"
          data-testid="gv4-density"
          :data-density="d"
          @click="emit('update:density', d)"
        >{{ densityLabel[d] }}</button>
      </div>
    </div>
    <div class="gv4-group">
      <button type="button" class="gv4-btn" data-testid="gv4-reload" @click="emit('reload')">
        <PhArrowClockwise :size="20" aria-hidden="true" />{{ t('mv.galleryV4.reload') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowClockwise, PhTag } from '@phosphor-icons/vue'
import type { GallerySort } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'
import type { Gv4FolderId } from './types'

/* Controls, all store-backed except density (owner-held). Only the four
 * archetypes the system already has (desing-v2.md §10): text field,
 * dropdown, segmented switch, button. No checkbox, no slider, no toggle —
 * a new control archetype would have no states in §11 and no tokens.
 * 200 is the server's per_page ceiling (services/media_gallery.py:24), so
 * "All" is a first-class page size, not a client-side fetch-all. */

const PER_PAGE_ALL = 200
const PER_PAGE = [30, 60, 90, PER_PAGE_ALL]
const DENSITIES: Density[] = ['S', 'M', 'L']

const props = defineProps<{
  query: string
  density: Density
  sort: GallerySort
  folder: Gv4FolderId
  perPage: number
  sidebarVisible: boolean
}>()

const emit = defineEmits<{
  'update:query': [value: string]
  'update:density': [value: Density]
  'update:folder': [value: Gv4FolderId]
  'update:sort': [value: GallerySort]
  'update:perPage': [value: number]
  'reload': []
  'toggle-sidebar': []
}>()

const { t } = useI18n()

/* Local mirror so typing stays responsive: the store debounces the URL write,
 * so re-reading `query` per keystroke would fight the cursor. */
const queryDraft = ref<string>(props.query)
watch(() => props.query, (v) => { if (v !== queryDraft.value) queryDraft.value = v })

const sortLabel = computed<Record<GallerySort, string>>(() => ({
  name: t('mv.galleryV4.sortName'),
  newest: t('mv.galleryV4.sortNewest'),
  oldest: t('mv.galleryV4.sortOldest'),
}))

const densityLabel = computed<Record<Density, string>>(() => ({
  S: t('mv.galleryV4.densitySmall'),
  M: t('mv.galleryV4.densityMedium'),
  L: t('mv.galleryV4.densityLarge'),
}))

const folderOptions = computed<readonly { id: Gv4FolderId; label: string }[]>(() => [
  { id: 'all', label: t('mv.galleryV4.folderAll') },
  { id: 'gallery', label: t('mv.galleryV4.folderGallery') },
  { id: 'comics', label: t('mv.galleryV4.folderComics') },
  { id: 'downloads', label: t('mv.galleryV4.folderDownloads') },
])

const onFolderChange = (e: Event): void =>
  emit('update:folder', (e.target as HTMLSelectElement).value as Gv4FolderId)
const onSortChange = (e: Event): void =>
  emit('update:sort', (e.target as HTMLSelectElement).value as GallerySort)
const onPerPageChange = (e: Event): void =>
  emit('update:perPage', Number.parseInt((e.target as HTMLSelectElement).value, 10))
</script>

<style scoped>
.gv4-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 20px;
  padding: 16px 20px;
  /* The design doc allows the brand gradient ONLY as a decorative layer under
   * a header, never as a page base — a scrolling grid would show a seam. The
   * toolbar is that header, so it consumes --gv4-bg-decor here and nowhere
   * else. */
  background-color: var(--gv4-surface);
  background-image: var(--gv4-bg-decor);
  border-bottom: 1px solid var(--gv4-border);
  position: sticky;
  top: 0;
  z-index: 10;
}
.gv4-group { display: flex; align-items: center; min-width: 0; }
.gv4-group-grow { flex: 1 1 220px; }
.gv4-field { display: flex; align-items: center; gap: 8px; min-width: 0; width: 100%; }
.gv4-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--gv4-text-2);
}
.gv4-search,
.gv4-select {
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--gv4-border);
  border-radius: var(--gv4-radius-control);
  background: var(--input-bg);
  color: var(--gv4-text);
  font-family: inherit;
  font-size: 13px;
  transition: border-color var(--gv4-transition), box-shadow var(--gv4-transition);
}
.gv4-search { flex: 1; min-width: 0; }
.gv4-search:focus-visible,
.gv4-select:focus-visible {
  outline: none;
  border-color: var(--gv4-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--gv4-accent) 45%, transparent);
}
.gv4-seg {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--gv4-radius-control);
  background: var(--gv4-surface-2);
}
.gv4-seg-btn,
.gv4-btn {
  border: 1px solid var(--gv4-border);
  border-radius: var(--gv4-radius-control);
  color: var(--gv4-text);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--gv4-transition), border-color var(--gv4-transition),
    transform var(--gv4-ease-pop) 0.15s;
}
.gv4-seg-btn {
  min-height: 38px;
  padding: 6px 14px;
  border-color: transparent;
  background: transparent;
  color: var(--gv4-text-2);
  font-size: 12.5px;
  white-space: nowrap;
}
.gv4-seg-btn:hover { color: var(--gv4-text); }
.gv4-seg-btn.gv4-seg-on {
  background: var(--gv4-surface-3);
  color: var(--gv4-accent);
  box-shadow: inset 0 0 0 1px var(--gv4-accent);
}
.gv4-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 8px 16px;
  background: var(--gv4-surface-2);
}
.gv4-btn:hover { background: var(--gv4-surface-3); border-color: var(--gv4-accent-hover); }
/* Press = the design doc's spring step (§11), which is why these controls
 * carry --gv4-ease-pop while colour changes use the plain curve. */
.gv4-seg-btn:active,
.gv4-btn:active { transform: scale(0.96); }
.gv4-seg-btn:focus-visible,
.gv4-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--gv4-accent) 45%, transparent);
}
@media (prefers-reduced-motion: reduce) {
  .gv4-search,
  .gv4-select,
  .gv4-seg-btn,
  .gv4-btn {
    animation: none;
    transition: none;
  }
}
</style>
