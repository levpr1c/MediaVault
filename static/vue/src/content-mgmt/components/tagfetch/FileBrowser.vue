<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhFolder, PhFolderOpen, PhImage, PhVideo, PhArrowUp } from '@phosphor-icons/vue'
import { useTilt } from '../../composables/fx/tilt'

const { t } = useI18n()

/* ── Types ── */
interface BrowseEntry { name: string; path: string; rel_path: string; is_dir: boolean; mtime: number }
interface FileStatus { status: 'db' | 'found' | 'not_found' | 'no_tags'; saved: boolean }

/* ── Props / Emits ── */
const props = defineProps<{ modelValue: string; mediaDir: string }>()
const emit = defineEmits<{
  'update:modelValue': [path: string]
  select: [file: { path: string; rel_path: string; name: string }]
  hover: [data: { path: string; name: string } | null]
}>()

/* ── Constants ── */
const MEDIA_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'mp4', 'webm', 'mov', 'avi', 'mkv']
const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'avi', 'mkv']
const SORT_LABELS: Record<string, string> = { name: 'A→Z', newest: '↓New', oldest: '↑Old' }
type SortMode = 'name' | 'newest' | 'oldest'
type FilterMode = 'all' | 'no_tags' | 'not_found' | 'found' | 'db'

/* ── Status dot config ── */
const STATUS_DOTS: Record<string, { cls: string; title: string }> = {
  db: { cls: 'bg-[var(--success)]', title: 'In DB' },
  found: { cls: 'bg-amber-400', title: 'Found' },
  not_found: { cls: 'bg-[var(--danger)]', title: 'Not found' },
  no_tags: { cls: 'bg-[var(--text2)]', title: 'No tags' },
}

/* ── State ── */
const search = ref('')
const sortMode = ref<SortMode>('name')
const filterMode = ref<FilterMode>('all')
const entries = ref<BrowseEntry[]>([])
const parentPath = ref<string | null>(null)
const statuses = ref<Record<string, FileStatus>>({})
const error = ref('')

/* ── Helpers ── */
const extOf = (n: string) => n.split('.').pop()?.toLowerCase() ?? ''
const isMedia = (n: string) => MEDIA_EXTS.includes(extOf(n))
const isVideo = (n: string) => VIDEO_EXTS.includes(extOf(n))
const statusDot = (s: string | undefined) => STATUS_DOTS[s ?? ''] ?? STATUS_DOTS.no_tags

const filters = computed<{ key: FilterMode; label: string }[]>(() => [
  { key: 'all', label: t('cm.tagfetch.filterAll') },
  { key: 'no_tags', label: t('cm.tagfetch.filterNoTags') },
  { key: 'not_found', label: t('cm.tagfetch.filterNotFound') },
  { key: 'found', label: t('cm.tagfetch.filterFound') },
  { key: 'db', label: t('cm.tagfetch.filterInDb') },
])

/* ── Computed ── */
const crumbs = computed(() => {
  const parts = props.modelValue.split('/').filter(Boolean)
  const res: { label: string; path: string }[] = [{ label: '/', path: '/' }]
  let acc = ''
  for (const p of parts) { acc += '/' + p; res.push({ label: p, path: acc }) }
  return res
})

const displayEntries = computed(() => {
  const dirs = entries.value.filter(e => e.is_dir)
  let media = entries.value.filter(e => !e.is_dir && isMedia(e.name))
  if (search.value) {
    const q = search.value.toLowerCase()
    media = media.filter(e => e.name.toLowerCase().includes(q))
  }
  if (filterMode.value !== 'all') {
    media = media.filter(e => statuses.value[e.rel_path]?.status === filterMode.value)
  }
  if (sortMode.value === 'newest') media.sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
  else if (sortMode.value === 'oldest') media.sort((a, b) => (a.mtime || 0) - (b.mtime || 0))
  else media.sort((a, b) => a.name.localeCompare(b.name))
  return { dirs, media }
})

const hasContent = computed(() => entries.value.length > 0)

/* ── API ── */
async function browse(path: string) {
  error.value = ''
  try {
    const res = await fetch('/api/browse?path=' + encodeURIComponent(path))
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data: { path: string; parent: string | null; entries: BrowseEntry[] } = await res.json()
    entries.value = data.entries
    parentPath.value = data.parent
    const mediaPaths = data.entries
      .filter(e => !e.is_dir && isMedia(e.name) && e.rel_path).map(e => e.rel_path)
    if (mediaPaths.length) {
      const sr = await fetch('/api/check_status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: mediaPaths }),
      })
      statuses.value = sr.ok ? await sr.json() : {}
    } else { statuses.value = {} }
  } catch (e: unknown) { error.value = e instanceof Error ? e.message : t('cm.tagfetch.loadFailed') }
}

/* ── Actions ── */
function navigateTo(path: string) { search.value = ''; emit('update:modelValue', path) }
function selectFile(e: BrowseEntry) { emit('select', { path: e.path, rel_path: e.rel_path, name: e.name }) }
function cycleSort() {
  const m: SortMode[] = ['name', 'newest', 'oldest']
  sortMode.value = m[(m.indexOf(sortMode.value) + 1) % 3]
}

/* ── Lifecycle ── */
const rootEl = ref<HTMLElement | null>(null)
useTilt(rootEl, { maxDeg: 2, restX: 25, restY: 45 })

watch(() => props.modelValue, browse, { immediate: true })
</script>

<template>
  <div ref="rootEl" class="fb tf-glass tf-glass-lg">
    <!-- Toolbar -->
    <div class="fb-toolbar">
      <nav class="fb-crumb">
        <template v-for="(c, i) in crumbs" :key="c.path">
          <span v-if="i > 0" class="fb-crumb-sep">›</span>
          <button class="fb-crumb-btn" @click="navigateTo(c.path)">{{ c.label }}</button>
        </template>
      </nav>
      <input v-model="search" class="fb-search" :placeholder="t('cm.tagfetch.searchFiles')" />
      <button class="action-btn" @click="cycleSort" :title="sortMode">{{ SORT_LABELS[sortMode] }}</button>
    </div>
    <!-- Filters -->
    <span class="tf-eyebrow">Filter</span>
    <div class="fb-filters">
      <button v-for="f in filters" :key="f.key" class="action-btn"
        :class="{ active: filterMode === f.key }" @click="filterMode = f.key">{{ f.label }}</button>
    </div>
    <!-- Empty / error states -->
    <div v-if="error" class="fb-empty fb-error">{{ error }}</div>
    <div v-else-if="!props.mediaDir" class="fb-empty">{{ t('cm.tagfetch.noMediaDir') }}</div>
    <div v-else-if="!hasContent" class="fb-empty">{{ t('cm.tagfetch.emptyDir') }}</div>
    <!-- Entries -->
    <div v-else class="fb-list fx-stagger">
      <button v-if="parentPath" class="fb-item fb-item--dir" @click="navigateTo(parentPath)">
        <span class="fb-icon"><PhArrowUp class="w-4 h-4 text-[var(--text2)]" /></span><span>..</span>
      </button>
      <button v-for="d in displayEntries.dirs" :key="d.path" class="fb-item fb-item--dir"
        @click="navigateTo(d.path)">
        <span class="fb-icon"><PhFolder class="w-4 h-4 text-[var(--accent)]" :weight="'fill'" /></span><span>{{ d.name }}</span>
      </button>
      <button v-for="m in displayEntries.media" :key="m.rel_path || m.path"
        class="fb-item fb-item--file" @click="selectFile(m)"
        @mouseenter="emit('hover', { path: m.path, name: m.name })"
        @mouseleave="emit('hover', null)">
        <span class="fb-status" :class="statusDot(statuses[m.rel_path]?.status).cls" :title="statusDot(statuses[m.rel_path]?.status).title" />
        <span class="fb-icon">
          <PhVideo v-if="isVideo(m.name)" class="w-4 h-4 text-[var(--text2)]" />
          <PhImage v-else class="w-4 h-4 text-[var(--text2)]" />
        </span>
        <span class="fb-name">{{ m.name }}</span>
      </button>
      <div v-if="!displayEntries.dirs.length && !displayEntries.media.length" class="fb-empty">
        {{ t('cm.tagfetch.emptyDir') }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.fb { display: flex; flex-direction: column; gap: 6px; padding: 10px; font-size: 13px; position: relative; overflow: hidden; }
.fb-toolbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.fb-crumb { display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text2); min-width: 0; flex-shrink: 1; }
.fb-crumb-sep { opacity: .4; }
.fb-crumb-btn { background: none; border: none; color: var(--text2); cursor: pointer; padding: 0; font: inherit; white-space: nowrap; }
.fb-crumb-btn:hover { color: var(--accent); }
.fb-search { flex: 1; min-width: 120px; padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface2); color: var(--text); font: inherit; outline: none; }
.fb-search:focus { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-glow); }
.fb-filters { display: flex; gap: 4px; flex-wrap: wrap; }
.fb-list { display: flex; flex-direction: column; gap: 1px; max-height: 260px; overflow-y: auto; }
.fb-item { display: flex; align-items: center; gap: 6px; padding: 5px 8px; border: none; border-radius: 8px; background: none; color: var(--text); cursor: pointer; font: inherit; text-align: left; width: 100%; }
.fb-item:hover { background: color-mix(in srgb, var(--accent) 4%, transparent); }
.fb-item--dir { color: var(--text2); }
.fb-icon { flex-shrink: 0; font-size: 14px; }
.fb-status { flex-shrink: 0; width: 8px; height: 8px; border-radius: 50%; margin-right: -2px; }
.fb-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fb-empty { color: var(--text2); text-align: center; padding: 16px 8px; }
.fb-error { color: var(--danger); }
</style>
