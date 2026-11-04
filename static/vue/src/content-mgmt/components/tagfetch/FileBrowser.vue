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
  PhFile,
  PhFileVideo,
  PhFileImage,
  PhCircleNotch,
} from '@phosphor-icons/vue'
import type { BrowseEntry, BrowseResponse } from './auto-types'

export type SortMode = 'name' | 'newest' | 'oldest'
export type FilterMode = 'all' | 'no_tags' | 'not_found' | 'found' | 'db'

const props = defineProps<{
  mediaDir: string
  /** Sort mode (lifted to the header via v-model:sort). */
  sort?: SortMode
  /** Filter mode (lifted to the header via v-model:filter). */
  filter?: FilterMode
}>()

const emit = defineEmits<{
  select: [file: BrowseEntry]
  hover: [path: string, name: string, row?: HTMLElement]
  'update:sort': [mode: SortMode]
  'update:filter': [mode: FilterMode]
}>()

const { t } = useI18n()

const currentPath = ref(props.mediaDir)
const entries = ref<BrowseEntry[]>([])
const parentPath = ref<string | null>(null)
const loading = ref(false)
const search = ref('')

/** Status map for media files: rel_path → status. */
const statusMap = ref<Record<string, string>>({})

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

  if (props.sort === 'name') {
    files.sort((a, b) => a.name.localeCompare(b.name))
  } else if (props.sort === 'newest') {
    files.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
  } else {
    files.sort((a, b) => (a.mtime ?? 0) - (b.mtime ?? 0))
  }

  // Filter mode for files only
  const filteredFiles = files.filter(f => {
    if (props.filter === 'all') return true
    const status = statusMap.value[f.rel_path]
    if (props.filter === 'no_tags') return status === 'no_tags' || !status
    if (props.filter === 'not_found') return status === 'not_found'
    if (props.filter === 'found') return status === 'found'
    if (props.filter === 'db') return status === 'db'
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

/**
 * rel_paths of the media files currently listed — post-search/sort/filter.
 * Exposed for TagFetchManualView's "save all from cache", which must post the
 * files actually visible in this list rather than the selected one. Read on
 * demand by the parent instead of emitted per filter change.
 */
const visibleFilePaths = computed(() =>
  displayEntries.value.filter(e => !e.is_dir).map(e => e.rel_path),
)

defineExpose({ visibleFilePaths })

// Initial load
watch(() => props.mediaDir, (dir) => {
  if (dir) void navigate(dir)
}, { immediate: true })
</script>

<template>
  <div class="fb glass-panel">
    <!-- Toolbar: search only (sort/filter controls live in the page header) -->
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
    <div v-if="loading" class="fb-loading">
      <PhCircleNotch :size="16" class="fb-spin" :aria-hidden="true" />
      <span>{{ t('cm.tagfetch.loadingDirs') }}</span>
    </div>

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
        <PhFolderOpen :size="20" :aria-hidden="true" />
        <span>{{ t('cm.tagfetch.emptyDir') }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fb {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-panel);
  overflow: hidden;
}

.fb-toolbar,
.fb-breadcrumbs {
  /* Inner hairlines read against a translucent panel now, so they stay
     --border rather than inheriting the glass hairline. */
  background: color-mix(in srgb, var(--surface) 40%, transparent);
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
  /* Inner control inside a glass card: 55% wash, same as .fp-root-btn and
     .afp-checkbox. An opaque var(--bg) would read as a cut-out. */
  background: color-mix(in srgb, var(--bg) 55%, transparent);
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
  border-radius: var(--radius-chip);
  white-space: nowrap;
  transition: background var(--transition);
}

.fb-crumb:hover {
  background: var(--accent-glow);
}

.fb-crumb:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.fb-sep {
  color: var(--text2);
  flex-shrink: 0;
}

.fb-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 24px;
  text-align: center;
  color: var(--text2);
  font-size: 13px;
}

.fb-spin {
  flex-shrink: 0;
  color: var(--accent);
  animation: fb-spin 0.8s linear infinite;
}

@keyframes fb-spin {
  to { transform: rotate(360deg); }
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
  /* Translucent, matching .afp-node-row:hover — the two lists sit in the
     same left rail and must not disagree on how a hover washes the glass. */
  background: color-mix(in srgb, var(--surface2) 55%, transparent);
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
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px 24px;
  text-align: center;
  color: var(--text2);
  font-size: 13px;
}

/* ── prefers-reduced-motion (idiom B): hover/focus feedback appears
   instantly (.action-btn is gated globally in style.css) ── */
@media (prefers-reduced-motion: reduce) {
  .fb-search,
  .fb-crumb,
  .fb-entry,
  .fb-spin {
    transition: none !important;
    animation: none !important;
  }
}
</style>
