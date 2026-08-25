<script setup lang="ts">
/**
 * FileBrowser — directory browser with breadcrumbs, search, sort, filter.
 * Browses via GET /api/browse, checks status via POST /api/check_status.
 */
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhFolder,
  PhFolderOpen,
  PhCaretUp,
  PhCaretRight,
  PhMagnifyingGlass,
  PhArrowsDownUp,
  PhFile,
  PhFileVideo,
  PhFileImage,
} from '@phosphor-icons/vue'
import type { BrowseEntry, BrowseResponse } from './auto-types'

type SortMode = 'name' | 'newest' | 'oldest'
type FilterMode = 'all' | 'no_tags' | 'not_found' | 'found' | 'db'

const props = defineProps<{
  mediaDir: string
}>()

const emit = defineEmits<{
  select: [file: BrowseEntry]
  hover: [path: string, name: string, row?: HTMLElement]
}>()

const { t } = useI18n()

const currentPath = ref(props.mediaDir)
const entries = ref<BrowseEntry[]>([])
const parentPath = ref<string | null>(null)
const loading = ref(false)
const search = ref('')
const sortMode = ref<SortMode>('name')

/** Status map for media files: rel_path → status. */
const statusMap = ref<Record<string, string>>({})

const SORT_CYCLE: SortMode[] = ['name', 'newest', 'oldest']

/** Sort label. */
const sortLabel = computed(() => {
  switch (sortMode.value) {
    case 'name': return t('cm.tagfetch.sortName')
    case 'newest': return t('cm.tagfetch.sortNewest')
    case 'oldest': return t('cm.tagfetch.sortOldest')
  }
})

const filterModeFilter = ref<FilterMode>('all')

const FILTER_CYCLE: FilterMode[] = ['all', 'no_tags', 'not_found', 'found', 'db']

function filterLabel(mode: FilterMode): string {
  switch (mode) {
    case 'all': return t('cm.tagfetch.filterAll')
    case 'no_tags': return t('cm.tagfetch.filterNoTags')
    case 'not_found': return t('cm.tagfetch.filterNotFound')
    case 'found': return t('cm.tagfetch.filterFound')
    case 'db': return t('cm.tagfetch.filterInDb')
  }
}

/** Breadcrumb segments from currentPath relative to mediaDir. */
const breadcrumbs = computed(() => {
  // mediaDir is empty/undefined until settings load, and currentPath (seeded
  // from mediaDir) stays undefined until navigate() resolves — bail out
  // instead of throwing TypeError from startsWith on an undefined receiver.
  if (!props.mediaDir || !currentPath.value) return []
  const relative = currentPath.value.startsWith(props.mediaDir)
    ? currentPath.value.slice(props.mediaDir.length)
    : currentPath.value
  return relative.split('/').filter(Boolean)
})

/** Media file extensions. */
const MEDIA_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.mp4', '.webm', '.mov', '.avi', '.mkv'])

function isMediaFile(name: string): boolean {
  const dot = name.lastIndexOf('.')
  return dot !== -1 && MEDIA_EXTS.has(name.slice(dot).toLowerCase())
}

function isVideoFile(name: string): boolean {
  const dot = name.lastIndexOf('.')
  return dot !== -1 && ['.mp4', '.webm', '.mov', '.avi', '.mkv'].includes(name.slice(dot).toLowerCase())
}

/** Filter + sort entries. */
const displayEntries = computed(() => {
  let result = entries.value

  // Search filter
  if (search.value) {
    const q = search.value.toLowerCase()
    result = result.filter(e => e.name.toLowerCase().includes(q))
  }

  // Sort directories first, then by sortMode
  const dirs = result.filter(e => e.is_dir).sort((a, b) => a.name.localeCompare(b.name))
  const files = result.filter(e => !e.is_dir)

  if (sortMode.value === 'name') {
    files.sort((a, b) => a.name.localeCompare(b.name))
  } else if (sortMode.value === 'newest') {
    files.sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
  } else {
    files.sort((a, b) => (a.size ?? 0) - (b.size ?? 0))
  }

  // Filter mode for files only
  const filteredFiles = files.filter(f => {
    if (filterModeFilter.value === 'all') return true
    const status = statusMap.value[f.rel_path]
    if (filterModeFilter.value === 'no_tags') return status === 'no_tags' || !status
    if (filterModeFilter.value === 'not_found') return status === 'not_found'
    if (filterModeFilter.value === 'found') return status === 'found'
    if (filterModeFilter.value === 'db') return status === 'db'
    return true
  })

  return [...dirs, ...filteredFiles]
})

/** Navigate to a path. */
async function navigate(path: string): Promise<void> {
  loading.value = true
  currentPath.value = path
  statusMap.value = {}

  try {
    const resp = await fetch(`/api/browse?path=${encodeURIComponent(path)}`)
    if (!resp.ok) return
    const data = (await resp.json()) as BrowseResponse

    entries.value = data.entries
    parentPath.value = data.parent_path
    currentPath.value = data.current_path

    // Check status for media files
    const mediaFiles = data.entries.filter(e => !e.is_dir && isMediaFile(e.name))
    if (mediaFiles.length > 0) {
      await checkStatus(mediaFiles)
    }
  } catch {
    entries.value = []
    parentPath.value = null
  } finally {
    loading.value = false
  }
}

/** Check status for media files. */
async function checkStatus(files: BrowseEntry[]): Promise<void> {
  try {
    const resp = await fetch('/api/check_status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: files.map(f => f.rel_path) }),
    })
    if (!resp.ok) return
    const data = (await resp.json()) as Record<string, string>
    statusMap.value = { ...statusMap.value, ...data }
  } catch {
    // silently fail
  }
}

function cycleSort(): void {
  const idx = SORT_CYCLE.indexOf(sortMode.value)
  sortMode.value = SORT_CYCLE[(idx + 1) % SORT_CYCLE.length]
}

function cycleFilter(): void {
  const idx = FILTER_CYCLE.indexOf(filterModeFilter.value)
  filterModeFilter.value = FILTER_CYCLE[(idx + 1) % FILTER_CYCLE.length]
}

function goToParent(): void {
  if (parentPath.value) {
    void navigate(parentPath.value)
  }
}

/** /api/browse expects ABSOLUTE paths (silent '/' fallback otherwise —
 *  a rel_path would list the filesystem ROOT). Join with mediaDir like
 *  AutoFolderPicker does (9ca6421); fall back to the raw value when
 *  mediaDir is absent (pre-settings-load). */
function toAbsPath(rel: string): string {
  return props.mediaDir ? `${props.mediaDir.replace(/\/+$/, '')}/${rel}` : rel
}

function openDir(entry: BrowseEntry): void {
  if (entry.is_dir) {
    void navigate(toAbsPath(entry.rel_path))
  }
}

function clickFile(entry: BrowseEntry): void {
  emit('select', entry)
}

function hoverFile(entry: BrowseEntry, ev?: MouseEvent): void {
  const row = ev?.currentTarget instanceof HTMLElement ? ev.currentTarget : undefined
  emit('hover', entry.rel_path, entry.name, row)
}

function breadcrumbClick(index: number): void {
  const allParts = breadcrumbs.value.slice(0, index + 1)
  // segments are mediaDir-relative — same absolute-path contract as openDir
  void navigate(toAbsPath(allParts.join('/')))
}

// Initial load
watch(() => props.mediaDir, (dir) => {
  if (dir) void navigate(dir)
}, { immediate: true })
</script>

<template>
  <div class="fb">
    <!-- Toolbar -->
    <div class="fb-toolbar">
      <!-- Search -->
      <div class="fb-search">
        <PhMagnifyingGlass :size="14" class="fb-search-icon" />
        <input
          v-model="search"
          type="text"
          class="fb-search-input"
          :placeholder="t('cm.tagfetch.searchFiles')"
        />
      </div>

      <!-- Sort button -->
      <button class="action-btn" type="button" @click="cycleSort">
        <PhArrowsDownUp :size="14" />
        {{ sortLabel }}
      </button>

      <!-- Filter buttons -->
      <div class="fb-filters">
        <button
          v-for="fm in FILTER_CYCLE"
          :key="fm"
          class="action-btn"
          :class="{ active: filterModeFilter === fm }"
          type="button"
          @click="filterModeFilter = fm"
        >
          {{ filterLabel(fm) }}
        </button>
      </div>
    </div>

    <!-- Breadcrumbs -->
    <div class="fb-breadcrumbs">
      <button class="fb-crumb" type="button" @click="navigate(mediaDir)">
        <PhFolder :size="14" />
      </button>
      <template v-for="(seg, i) in breadcrumbs" :key="i">
        <PhCaretRight :size="12" class="fb-sep" />
        <button class="fb-crumb" type="button" @click="breadcrumbClick(i)">{{ seg }}</button>
      </template>
    </div>

    <!-- Loading -->
    <div v-if="loading" class="fb-loading">{{ t('cm.tagfetch.loadingDirs') }}</div>

    <!-- Entries list -->
    <div v-else class="fb-entries">
      <!-- Parent ".." -->
      <div v-if="parentPath" class="fb-entry fb-entry--parent" @click="goToParent">
        <PhCaretUp :size="14" class="fb-entry-icon" />
        <span class="fb-entry-name">..</span>
      </div>

      <!-- Directories -->
      <div
        v-for="entry in displayEntries.filter(e => e.is_dir)"
        :key="entry.rel_path"
        class="fb-entry"
        @click="openDir(entry)"
      >
        <PhFolderOpen :size="16" class="fb-entry-icon fb-entry-icon--dir" />
        <span class="fb-entry-name">{{ entry.name }}</span>
      </div>

      <!-- Media files -->
      <div
        v-for="entry in displayEntries.filter(e => !e.is_dir)"
        :key="entry.rel_path"
        class="fb-entry fb-entry--file"
        @click="clickFile(entry)"
        @mouseenter="hoverFile(entry, $event)"
      >
        <!-- Status dot -->
        <span class="fb-dot" :class="'fb-dot--' + (statusMap[entry.rel_path] ?? 'none')" />

        <!-- File icon -->
        <PhFileVideo v-if="isVideoFile(entry.name)" :size="16" class="fb-entry-icon" />
        <PhFileImage v-else-if="isMediaFile(entry.name)" :size="16" class="fb-entry-icon" />
        <PhFile v-else :size="16" class="fb-entry-icon" />

        <span class="fb-entry-name">{{ entry.name }}</span>
        <span v-if="entry.size" class="fb-entry-size">{{ (entry.size / 1024).toFixed(0) }}KB</span>
      </div>

      <!-- Empty state -->
      <div v-if="displayEntries.length === 0 && !loading" class="fb-empty">
        {{ t('cm.tagfetch.emptyDir') }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.fb {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
}

.fb-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}

.fb-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 120px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  transition: border-color var(--transition);
}

.fb-search:focus-within {
  border-color: var(--accent);
}

.fb-search-icon {
  color: var(--text2);
  flex-shrink: 0;
}

.fb-search-input {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  outline: none;
}

.fb-search-input::placeholder {
  color: var(--text2);
}

.fb-filters {
  display: flex;
  gap: 4px;
}

.fb-breadcrumbs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
}

.fb-crumb {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  white-space: nowrap;
  transition: background var(--transition);
}

.fb-crumb:hover {
  background: var(--accent-glow);
}

.fb-sep {
  color: var(--text2);
  flex-shrink: 0;
}

.fb-loading {
  padding: 24px;
  text-align: center;
  color: var(--text2);
  font-size: 13px;
}

.fb-entries {
  flex: 1;
  overflow-y: auto;
  max-height: 400px;
}

.fb-entry {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  cursor: pointer;
  transition: background var(--transition);
}

.fb-entry:hover {
  background: var(--surface2);
}

.fb-entry--parent {
  border-bottom: 1px solid var(--border);
}

.fb-entry-icon {
  color: var(--text2);
  flex-shrink: 0;
}

.fb-entry-icon--dir {
  color: var(--accent);
}

.fb-entry-name {
  font-size: 13px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.fb-entry-size {
  font-size: 11px;
  color: var(--text2);
  flex-shrink: 0;
}

.fb-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.fb-dot--db { background: var(--success); }
.fb-dot--found { background: var(--warning); }
.fb-dot--not_found { background: var(--danger); }
.fb-dot--no_tags { background: var(--text2); }
.fb-dot--none { background: var(--surface3); }

.fb-empty {
  padding: 24px;
  text-align: center;
  color: var(--text2);
  font-size: 14px;
}

/* ── prefers-reduced-motion (idiom B): hover/focus feedback appears
   instantly (.action-btn is gated globally in style.css) ── */
@media (prefers-reduced-motion: reduce) {
  .fb-search,
  .fb-crumb,
  .fb-entry {
    transition: none !important;
  }
}
</style>
