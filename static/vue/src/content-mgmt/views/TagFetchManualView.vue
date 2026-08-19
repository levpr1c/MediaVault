<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import { PhFloppyDisk } from '@phosphor-icons/vue'
import FolderPicker from '../components/tagfetch/FolderPicker.vue'
import FileBrowser from '../components/tagfetch/FileBrowser.vue'
import FilePreview from '../components/tagfetch/FilePreview.vue'
import TagPanel from '../components/tagfetch/TagPanel.vue'
import type { TagPanelFile, TagPanelFetchedData } from '../components/tagfetch/TagPanel.vue'

const { t } = useI18n()

/* ── Types ── */
interface ApiFetchedData {
  r34: string[]
  dan: string[]
  r34_image?: string
  r34_preview?: string
  dan_image?: string
  dan_preview?: string
  dan_artist?: string[]
  dan_character?: string[]
  dan_copyright?: string[]
  dan_meta?: string[]
  dan_general?: string[]
  db_tags?: string[]
  tag_categories?: Record<string, string[]>
}

/* ── State ── */
const mediaDir = ref('')
const currentPath = ref('/')
const selectedFile = ref<{ path: string; rel_path: string; name: string } | null>(null)
const hoverData = ref<{ path: string; name: string } | null>(null)
const fetchedData = ref<ApiFetchedData | null>(null)
const loading = ref(false)
const fetchError = ref('')

/* ── Computed: type adapters ── */
const tagPanelFile = computed<TagPanelFile | null>(() => {
  const f = selectedFile.value
  return f ? { path: f.path, rel_path: f.rel_path, name: f.name } : null
})

const tagPanelData = computed<TagPanelFetchedData | null>(() => {
  const d = fetchedData.value
  if (!d) return null
  return {
    r34: d.r34 ?? [],
    dan: d.dan ?? [],
    dan_artist: d.dan_artist ?? [],
    dan_character: d.dan_character ?? [],
    dan_copyright: d.dan_copyright ?? [],
    dan_meta: d.dan_meta ?? [],
    dan_general: d.dan_general ?? [],
    r34_image: d.r34_image ?? d.r34_preview ?? null,
    dan_image: d.dan_image ?? d.dan_preview ?? null,
    db_tags: Array.isArray(d.db_tags) ? d.db_tags.join(', ') : '',
    tag_categories: d.tag_categories
      ? Object.fromEntries(Object.entries(d.tag_categories).map(([k, v]) => [k, Array.isArray(v) ? v[0] ?? '' : String(v)]))
      : {},
  }
})

const hoverFileForPreview = computed(() => {
  const h = hoverData.value
  return h ? { path: h.path, rel_path: '', name: h.name } : null
})

/* ── API ── */
async function fetchTags(absPath: string) {
  loading.value = true
  fetchError.value = ''
  fetchedData.value = null
  try {
    const res = await fetch(`/api/fetch_file?path=${encodeURIComponent(absPath)}`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    fetchedData.value = await res.json() as ApiFetchedData
  } catch (e: unknown) {
    fetchError.value = e instanceof Error ? e.message : 'Fetch failed'
  } finally {
    loading.value = false
  }
}

function onSelectFile(file: { path: string; rel_path: string; name: string }) {
  selectedFile.value = file
  fetchTags(file.path)
}

async function onSave(source: 'r34' | 'dan' | 'both') {
  if (!selectedFile.value) return
  try {
    await fetch('/api/save_file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: selectedFile.value.rel_path, source }),
    })
  } catch { /* silent */ }
}

async function onClearCache() {
  if (!selectedFile.value) return
  try {
    await fetch('/api/clear_cache', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: selectedFile.value.rel_path }),
    })
    fetchedData.value = null
  } catch { /* silent */ }
}

async function onSaveAll() {
  try {
    const res = await fetch('/api/browse?path=' + encodeURIComponent(currentPath.value))
    if (!res.ok) return
    const data = await res.json() as { entries: Array<{ rel_path: string; is_dir: boolean }> }
    const mediaPaths = data.entries.filter(e => !e.is_dir).map(e => e.rel_path)
    if (!mediaPaths.length) return
    const sr = await fetch('/api/check_status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: mediaPaths }),
    })
    if (!sr.ok) return
    const statuses = await sr.json() as Record<string, { status: string; saved: boolean }>
    const toSave = mediaPaths.filter(p => statuses[p]?.status === 'found' && !statuses[p]?.saved)
    if (!toSave.length) return
    await fetch('/api/save_all_fetched', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: toSave }),
    })
  } catch { /* silent */ }
}

/* ── Init ── */
void (async () => {
  try {
    const res = await fetch('/api/settings')
    if (res.ok) { const d = await res.json() as { media_dir: string }; mediaDir.value = d.media_dir }
  } catch { /* silent */ }
})()
</script>

<template>
  <motion.div
    class="flex flex-col h-full relative tf-grain"
    :initial="{ opacity: 0, y: 8 }"
    :animate="{ opacity: 1, y: 0 }"
    :transition="{ duration: 0.25 }"
    :reduced-motion="'user'"
  >
    <div class="cm-page-header">
      <h1 class="cm-page-title">{{ t('cm.tagfetch.manual', 'TagFetch Manual') }}</h1>
      <motion.button
        class="action-btn"
        :while-tap="{ scale: 0.97 }"
        @click="onSaveAll"
      >
        <PhFloppyDisk :size="14" /> {{ t('cm.tagfetch.saveAll') }}
      </motion.button>
    </div>

    <div class="tf-layout">
      <!-- Sidebar: file browser -->
      <div class="tf-sidebar">
        <FolderPicker v-model="currentPath" :media-dir="mediaDir" />
        <FileBrowser v-model="currentPath" :media-dir="mediaDir" @select="onSelectFile" @hover="hoverData = $event" />
      </div>

      <!-- Main area: preview + tags -->
      <div class="tf-main">
        <div class="tf-preview">
          <FilePreview :file="selectedFile" :fetched-data="fetchedData" :hover-file="hoverFileForPreview" />
          <div v-if="loading" class="tf-status">{{ t('cm.tagfetch.fetching') }}</div>
          <div v-else-if="fetchError" class="tf-status tf-error">{{ fetchError }}</div>
        </div>

        <div class="tf-tags">
          <TagPanel
            :file="tagPanelFile"
            :fetched-data="tagPanelData"
            can-tag
            @fetch="selectedFile && fetchTags(selectedFile.path)"
            @save="onSave"
            @clear-cache="onClearCache"
          />
        </div>
      </div>
    </div>
  </motion.div>
</template>

<style scoped>
.tf-layout { display: flex; gap: 12px; flex: 1; min-height: 0; }
.tf-sidebar { width: 380px; flex-shrink: 0; display: flex; flex-direction: column; gap: 8px; }
.tf-main { flex: 1; display: flex; gap: 12px; min-width: 0; }
.tf-preview { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.tf-tags { flex: 1; min-width: 0; overflow-y: auto; }
.tf-status { text-align: center; font-size: 12px; color: var(--text2); padding: 8px; }
.tf-error { color: var(--danger); }

.tf-grain { position: relative; }
.tf-grain::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.65' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
  background-size: 128px 128px;
  opacity: 0.03;
  pointer-events: none;
  z-index: 0;
}

@media (prefers-reduced-motion: reduce) {
  .tf-status { transition: none !important; }
}
</style>
