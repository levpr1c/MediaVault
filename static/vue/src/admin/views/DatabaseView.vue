<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowsClockwise,
  PhCopy,
  PhDownload,
  PhFingerprint,
  PhFloppyDisk,
  PhFolderOpen,
  PhGlobe,
  PhImage,
  PhMagnifyingGlass,
  PhDatabase,
  PhPlay,
  PhTag,
  PhTrash,
  PhTrashSimple,
  PhUpload,
  PhWarning,
  PhX,
} from '@phosphor-icons/vue'
import { useSSE } from '../composables/useSSE'

const { t } = useI18n()
const sse = useSSE()

// ─── Toast ───
interface ToastState {
  type: 'success' | 'error'
  message: string
}
const toast = ref<ToastState | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | null = null

function showToast(type: ToastState['type'], message: string): void {
  if (toastTimer !== null) clearTimeout(toastTimer)
  toast.value = { type, message }
  toastTimer = setTimeout(() => {
    toast.value = null
    toastTimer = null
  }, 3500)
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function readError(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string }
    return data.error || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

// ─── Tools grid (13 tools) ───
interface DbTool {
  id: string
  labelKey: string
  icon: Component
  danger?: boolean
  confirmKey?: string
  kind: 'post' | 'sse' | 'rehash' | 'findDup'
  endpoint?: string
}

const tools: DbTool[] = [
  { id: 'clear_thumb_cache', labelKey: 'admin.database.clearThumbCache', icon: PhImage, danger: true, confirmKey: 'admin.database.confirmClearThumbCache', kind: 'post', endpoint: '/api/clear_thumb_cache' },
  { id: 'regenerate_thumbnails', labelKey: 'admin.database.regenerateThumbnails', icon: PhArrowsClockwise, danger: true, confirmKey: 'admin.database.confirmRegenerateThumbnails', kind: 'sse' },
  { id: 'generate_missing_thumbnails', labelKey: 'admin.database.generateMissingThumbnails', icon: PhImage, kind: 'post', endpoint: '/api/generate_missing_thumbnails' },
  { id: 'clear_browser_cache', labelKey: 'admin.database.clearBrowserCache', icon: PhGlobe, danger: true, confirmKey: 'admin.database.confirmClearBrowserCache', kind: 'post', endpoint: '/api/clear_browser_cache' },
  { id: 'clear_tag_cache', labelKey: 'admin.database.clearTagCache', icon: PhTag, danger: true, confirmKey: 'admin.database.confirmClearTagCache', kind: 'post', endpoint: '/api/clear_tag_cache' },
  { id: 'clear_database', labelKey: 'admin.database.clearDatabase', icon: PhDatabase, danger: true, confirmKey: 'admin.database.confirmClearDatabase', kind: 'post', endpoint: '/api/clear_database' },
  { id: 'clear_all', labelKey: 'admin.database.clearAll', icon: PhTrash, danger: true, confirmKey: 'admin.database.confirmClearAll', kind: 'post', endpoint: '/api/clear_all' },
  { id: 'clear_tags', labelKey: 'admin.database.clearTags', icon: PhTag, danger: true, confirmKey: 'admin.database.confirmClearTags', kind: 'post', endpoint: '/api/clear_tags' },
  { id: 'delete_all', labelKey: 'admin.database.deleteAll', icon: PhTrashSimple, danger: true, confirmKey: 'admin.database.confirmDeleteAll', kind: 'post', endpoint: '/api/delete_all' },
  { id: 'deduplicate', labelKey: 'admin.database.deduplicate', icon: PhCopy, danger: true, confirmKey: 'admin.database.confirmDeduplicate', kind: 'post', endpoint: '/api/deduplicate' },
  { id: 'rehash', labelKey: 'admin.database.rehash', icon: PhFingerprint, kind: 'rehash' },
  { id: 'find_duplicates', labelKey: 'admin.database.findDuplicates', icon: PhMagnifyingGlass, kind: 'findDup' },
  { id: 'remove_duplicates', labelKey: 'admin.database.removeDuplicates', icon: PhX, danger: true, kind: 'findDup' },
]

const confirmTarget = ref<DbTool | null>(null)

function onToolClick(tool: DbTool): void {
  if (tool.confirmKey) {
    confirmTarget.value = tool
    return
  }
  executeTool(tool)
}

function confirmAction(): void {
  const tool = confirmTarget.value
  if (!tool) return
  confirmTarget.value = null
  executeTool(tool)
}

function executeTool(tool: DbTool): void {
  switch (tool.kind) {
    case 'sse':
      startRegen()
      break
    case 'rehash':
      startRehash()
      break
    case 'findDup':
      openFindDuplicates()
      break
    default:
      if (tool.endpoint) void runPost(tool.endpoint)
  }
}

async function runPost(endpoint: string): Promise<void> {
  try {
    const resp = await fetch(endpoint, { method: 'POST' })
    if (!resp.ok) throw new Error(await readError(resp))
    showToast('success', t('admin.database.done'))
  } catch (err) {
    showToast('error', errorText(err))
  }
}

// ─── Export / Import (вне сетки 13) ───
function exportDb(): void {
  window.open('/api/export_db', '_blank')
}

const importFile = ref<File | null>(null)

function onImportFile(e: Event): void {
  const input = e.target as HTMLInputElement
  importFile.value = input.files?.[0] ?? null
}

async function importDb(): Promise<void> {
  if (!importFile.value) {
    showToast('error', t('admin.database.chooseFile'))
    return
  }
  const fd = new FormData()
  fd.append('file', importFile.value)
  try {
    const resp = await fetch('/api/import_db', { method: 'POST', body: fd })
    if (!resp.ok) throw new Error(await readError(resp))
    showToast('success', t('admin.database.importOk'))
  } catch (err) {
    showToast('error', errorText(err))
  }
}

// ─── Regen SSE ───
interface RegenEvent {
  type: string
  current?: number
  total?: number
  generated?: number
  skipped?: number
  failed?: number
  message?: string
}

const regenActive = ref(false)
const regenBar = ref(0)
const regenText = ref('')
const regenError = ref('')

function startRegen(): void {
  void (async () => {
    try {
      const resp = await fetch('/api/regenerate_thumbnails', { method: 'POST' })
      if (!resp.ok) throw new Error(await readError(resp))
      regenActive.value = true
      regenError.value = ''
      regenBar.value = 0
      regenText.value = t('admin.database.running')
      sse.connect('/api/regenerate_thumbnails/stream', {
        onMessage: (d) => handleRegenEvent(d as RegenEvent),
        onError: () => {
          regenActive.value = false
          regenError.value = t('admin.database.connectionLost')
        },
      })
    } catch (err) {
      showToast('error', errorText(err))
    }
  })()
}

function handleRegenEvent(d: RegenEvent): void {
  if (d.type === 'start') {
    regenBar.value = 0
    regenText.value = `0 / ${d.total ?? 0}`
  } else if (d.type === 'progress') {
    regenBar.value = d.total && d.total > 0 ? Math.round(((d.current ?? 0) / d.total) * 100) : 0
    regenText.value = `${d.current ?? 0} / ${d.total ?? 0}`
  } else if (d.type === 'done') {
    regenBar.value = 100
    regenText.value = `${d.total ?? 0} ${t('admin.database.processed')}`
    regenActive.value = false
    sse.close()
    showToast('success', t('admin.database.done'))
  } else if (d.type === 'cancelled') {
    regenActive.value = false
    sse.close()
    showToast('success', t('admin.database.cancelled'))
  } else if (d.type === 'error') {
    regenActive.value = false
    regenError.value = d.message || t('admin.database.error')
    sse.close()
  }
}

function cancelRegen(): void {
  void runPost('/api/cancel_regen')
}

// ─── Rehash poll ───
const rehashActive = ref(false)
const rehashBar = ref(0)
const rehashText = ref('')
let rehashTimer: ReturnType<typeof setInterval> | null = null

function startRehash(): void {
  void (async () => {
    try {
      const resp = await fetch('/api/rehash', { method: 'POST' })
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as { total?: number }
      if ((data.total ?? 0) === 0) {
        showToast('success', t('admin.database.noDuplicates'))
        return
      }
      rehashActive.value = true
      rehashBar.value = 0
      rehashText.value = t('admin.database.rehashRunning')
      pollRehash()
    } catch (err) {
      showToast('error', errorText(err))
    }
  })()
}

function pollRehash(): void {
  if (rehashTimer) clearInterval(rehashTimer)
  rehashTimer = setInterval(() => {
    void (async () => {
      try {
        const resp = await fetch('/api/rehash-progress')
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
        const data = (await resp.json()) as { status?: string; done?: number; total?: number; error?: string }
        if (data.status === 'done') {
          stopRehashPoll()
          rehashActive.value = false
          showToast('success', t('admin.database.rehashDone'))
        } else if (data.status === 'error') {
          stopRehashPoll()
          rehashActive.value = false
          showToast('error', data.error || t('admin.database.error'))
        } else {
          rehashBar.value = data.total && data.total > 0 ? Math.round(((data.done ?? 0) / data.total) * 100) : 0
          rehashText.value = `${data.done ?? 0} / ${data.total ?? 0}`
        }
      } catch {
        stopRehashPoll()
        rehashActive.value = false
      }
    })()
  }, 1000)
}

function stopRehashPoll(): void {
  if (rehashTimer) {
    clearInterval(rehashTimer)
    rehashTimer = null
  }
}

// ─── Find duplicates modal ───
interface DupFile {
  path: string
  name: string
  size: number
  type: string
  folder_type: string
  tags: string
  is_sample?: boolean
  keeper?: boolean
  remove?: boolean
}
interface DupGroup {
  key: string
  files: DupFile[]
}

const dupModal = ref(false)
const dupLoading = ref(false)
const dupGroups = ref<DupGroup[]>([])

function openFindDuplicates(): void {
  dupModal.value = true
  dupLoading.value = true
  dupGroups.value = []
  void (async () => {
    try {
      const resp = await fetch('/api/find-duplicates', { method: 'POST' })
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as { groups?: DupGroup[] }
      dupGroups.value = data.groups ?? []
      if (dupGroups.value.length === 0) {
        dupModal.value = false
        showToast('success', t('admin.database.noDuplicates'))
      }
    } catch (err) {
      dupModal.value = false
      showToast('error', errorText(err))
    } finally {
      dupLoading.value = false
    }
  })()
}

function toggleDup(f: DupFile): void {
  f.remove = !f.remove
}

async function removeSelectedDup(): Promise<void> {
  const paths = dupGroups.value.flatMap((g) => g.files.filter((f) => f.remove).map((f) => f.path))
  if (paths.length === 0) {
    showToast('error', t('admin.database.noSelection'))
    return
  }
  try {
    const resp = await fetch('/api/remove-duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths }),
    })
    if (!resp.ok) throw new Error(await readError(resp))
    dupModal.value = false
    showToast('success', t('admin.database.done'))
  } catch (err) {
    showToast('error', errorText(err))
  }
}

// ─── Folders ───
const folders = reactive({ media_dir: '', gallery_dir: '', comics_dir: '', downloads_dir: '' })
const mountState = ref<{ mounted: boolean; empty: boolean; message?: string } | null>(null)

async function loadSettings(): Promise<void> {
  try {
    const resp = await fetch('/api/settings')
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = (await resp.json()) as Record<string, unknown>
    folders.media_dir = typeof data.media_dir === 'string' ? data.media_dir : ''
    folders.gallery_dir = typeof data.gallery_dir === 'string' ? data.gallery_dir : 'Gallery'
    folders.comics_dir = typeof data.comics_dir === 'string' ? data.comics_dir : 'Comics'
    folders.downloads_dir = typeof data.downloads_dir === 'string' ? data.downloads_dir : 'Downloads'
  } catch (err) {
    showToast('error', errorText(err))
  }
}

async function checkMount(): Promise<void> {
  try {
    const resp = await fetch('/api/mount-check')
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    mountState.value = (await resp.json()) as { mounted: boolean; empty: boolean; message?: string }
  } catch (err) {
    mountState.value = { mounted: false, empty: true, message: errorText(err) }
  }
}

async function saveFolders(): Promise<void> {
  try {
    const resp = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...folders }),
    })
    if (!resp.ok) throw new Error(await readError(resp))
    showToast('success', t('admin.database.saved'))
  } catch (err) {
    showToast('error', errorText(err))
  }
}

async function pickFolder(): Promise<void> {
  try {
    const resp = await fetch('/api/pick_folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    if (!resp.ok) throw new Error(await readError(resp))
    const data = (await resp.json()) as { path?: string }
    if (data.path) folders.media_dir = data.path
  } catch (err) {
    showToast('error', errorText(err))
  }
}

async function scanFolder(): Promise<void> {
  if (!folders.media_dir.trim()) {
    showToast('error', t('admin.database.selectFolder'))
    return
  }
  try {
    const resp = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ media_dir: folders.media_dir }),
    })
    if (!resp.ok) throw new Error(await readError(resp))
    const scanResp = await fetch('/api/scan_folder', { method: 'POST' })
    if (!scanResp.ok) throw new Error(await readError(scanResp))
    const data = (await scanResp.json()) as { skipped?: string }
    if (data.skipped === 'scan_in_progress') {
      showToast('error', t('admin.database.scanInProgress'))
      return
    }
    showToast('success', t('admin.database.scanStarted'))
  } catch (err) {
    showToast('error', errorText(err))
  }
}

async function createFolders(): Promise<void> {
  try {
    const resp = await fetch('/api/content-mgmt/search/create-folders', { method: 'POST' })
    if (!resp.ok) throw new Error(await readError(resp))
    const data = (await resp.json()) as { created?: string[]; existing?: string[] }
    const parts: string[] = []
    if (data.created?.length) parts.push(`${t('admin.database.created')}: ${data.created.join(', ')}`)
    if (data.existing?.length) parts.push(`${t('admin.database.existing')}: ${data.existing.join(', ')}`)
    showToast('success', parts.join('; ') || t('admin.database.created'))
    void checkMount()
  } catch (err) {
    showToast('error', errorText(err))
  }
}

// ─── Scan progress SSE ───
interface ScanEvent {
  status?: string
  total_folders?: number
  folders_done?: number
  current_folder?: string
  error?: string
}

const scanActive = ref(false)
const scanBar = ref(0)
const scanText = ref('')
const scanError = ref('')

function startScanProgress(): void {
  sse.connect('/api/scan-progress', {
    onMessage: (d) => handleScanProgress(d as ScanEvent),
    onError: () => {
      scanError.value = t('admin.database.connectionLost')
    },
  })
}

function handleScanProgress(d: ScanEvent): void {
  if (d.status === 'scanning' || d.status === 'full_scan') {
    scanActive.value = true
    scanError.value = ''
    const pct = d.total_folders && d.total_folders > 0 ? Math.round(((d.folders_done ?? 0) / d.total_folders) * 100) : 50
    scanBar.value = Math.min(pct, 100)
    scanText.value = d.current_folder || t('admin.database.scanRunning')
  } else if (d.status === 'done') {
    scanBar.value = 100
    scanText.value = t('admin.database.scanDone')
    scanActive.value = false
  } else if (d.status === 'error') {
    scanActive.value = false
    scanError.value = d.error || t('admin.database.scanError')
  } else if (d.status === 'idle') {
    scanActive.value = false
    scanBar.value = 0
    scanText.value = ''
  }
}

onMounted(() => {
  void loadSettings()
  void checkMount()
  startScanProgress()
})

onBeforeUnmount(() => {
  stopRehashPoll()
})
</script>

<template>
  <div class="db-page">
    <div class="db-header">
      <h1 class="db-title">{{ t('admin.title.database') }}</h1>
    </div>

    <!-- File actions (export / import) -->
    <div class="db-card db-file-card">
      <div class="db-card-title">{{ t('admin.database.file') }}</div>
      <div class="db-file-actions">
        <button class="db-btn db-export" @click="exportDb">
          <PhDownload class="db-btn-icon" />
          {{ t('admin.database.export') }}
        </button>
        <label class="db-btn db-import">
          <PhUpload class="db-btn-icon" />
          {{ t('admin.database.import') }}
          <input type="file" accept=".db,.sqlite,.sqlite3" class="db-import-input" @change="onImportFile" />
        </label>
        <button class="db-btn db-btn-primary" :disabled="!importFile" @click="importDb">
          {{ t('admin.database.importOk') }}
        </button>
      </div>
    </div>

    <!-- Tools grid (13) -->
    <div class="db-card">
      <div class="db-card-title">{{ t('admin.database.tools') }}</div>
      <div class="db-tools">
        <button
          v-for="tool in tools"
          :key="tool.id"
          class="db-tool"
          :class="{ 'db-tool-danger': tool.danger }"
          :data-tool="tool.id"
          @click="onToolClick(tool)"
        >
          <component :is="tool.icon" class="db-tool-icon" />
          <span>{{ t(tool.labelKey) }}</span>
        </button>
      </div>
    </div>

    <!-- Regen progress -->
    <div v-if="regenActive || regenError" class="db-card db-progress-card">
      <div class="db-card-title">{{ t('admin.database.regenerateThumbnails') }}</div>
      <div v-if="regenError" class="db-error-text">
        <PhWarning class="db-error-icon" />
        {{ regenError }}
      </div>
      <template v-else>
        <div class="db-progress-track">
          <div class="db-progress-fill db-regen-bar" :style="{ width: regenBar + '%' }"></div>
        </div>
        <div class="db-progress-row">
          <span class="db-progress-text">{{ regenText }}</span>
          <button class="db-btn db-btn-sm db-cancel-regen" @click="cancelRegen">
            {{ t('admin.database.cancel') }}
          </button>
        </div>
      </template>
    </div>

    <!-- Rehash progress -->
    <div v-if="rehashActive" class="db-card db-progress-card">
      <div class="db-card-title">{{ t('admin.database.rehash') }}</div>
      <div class="db-progress-track">
        <div class="db-progress-fill db-rehash-bar" :style="{ width: rehashBar + '%' }"></div>
      </div>
      <div class="db-progress-text">{{ rehashText }}</div>
    </div>

    <!-- Folders -->
    <div class="db-card">
      <div class="db-card-title">
        {{ t('admin.database.folders') }}
        <span v-if="mountState" class="db-mount" :class="mountState.mounted && !mountState.empty ? 'db-mount-ok' : 'db-mount-fail'">
          <span class="db-mount-dot"></span>
          {{ mountState.mounted && !mountState.empty ? t('admin.database.mountOk') : t('admin.database.mountFail') }}
        </span>
      </div>
      <div class="db-folder-grid">
        <label class="db-field">
          <span class="db-field-label">{{ t('admin.database.mediaDir') }}</span>
          <div class="db-field-row">
            <input v-model="folders.media_dir" class="db-input" type="text" />
            <button class="db-btn db-btn-sm" @click="pickFolder">
              <PhFolderOpen class="db-btn-icon" />
              {{ t('admin.database.pickFolder') }}
            </button>
          </div>
        </label>
        <label class="db-field">
          <span class="db-field-label">{{ t('admin.database.galleryDir') }}</span>
          <input v-model="folders.gallery_dir" class="db-input" type="text" />
        </label>
        <label class="db-field">
          <span class="db-field-label">{{ t('admin.database.comicsDir') }}</span>
          <input v-model="folders.comics_dir" class="db-input" type="text" />
        </label>
        <label class="db-field">
          <span class="db-field-label">{{ t('admin.database.downloadsDir') }}</span>
          <input v-model="folders.downloads_dir" class="db-input" type="text" />
        </label>
      </div>
      <div class="db-folder-actions">
        <button class="db-btn db-btn-primary db-folder-save" @click="saveFolders">
          <PhFloppyDisk class="db-btn-icon" />
          {{ t('admin.database.save') }}
        </button>
        <button class="db-btn" @click="scanFolder">
          <PhPlay class="db-btn-icon" />
          {{ t('admin.database.scan') }}
        </button>
        <button class="db-btn" @click="createFolders">
          {{ t('admin.database.createFolders') }}
        </button>
      </div>

      <!-- Scan progress -->
      <div v-if="scanActive || scanError" class="db-scan-progress">
        <div v-if="scanError" class="db-error-text">
          <PhWarning class="db-error-icon" />
          {{ scanError }}
        </div>
        <template v-else>
          <div class="db-progress-track">
            <div class="db-progress-fill db-scan-bar" :style="{ width: scanBar + '%' }"></div>
          </div>
          <div class="db-progress-text">{{ scanText }}</div>
        </template>
      </div>
    </div>

    <!-- Confirm modal -->
    <div v-if="confirmTarget" class="db-modal">
      <div class="db-modal-box">
        <div class="db-modal-header">
          <h3 class="db-modal-title">{{ t('admin.database.confirmTitle') }}</h3>
          <button class="db-modal-close" @click="confirmTarget = null"><PhX /></button>
        </div>
        <div class="db-modal-body">
          <p class="db-modal-text">{{ t(confirmTarget.confirmKey ?? '') }}</p>
        </div>
        <div class="db-modal-actions">
          <button class="db-btn" @click="confirmTarget = null">{{ t('common.cancel') }}</button>
          <button class="db-btn db-btn-danger db-confirm" @click="confirmAction">
            <PhTrash class="db-btn-icon" />
            {{ t('common.delete') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Find duplicates modal -->
    <div v-if="dupModal" class="db-modal">
      <div class="db-modal-box db-modal-wide">
        <div class="db-modal-header">
          <h3 class="db-modal-title">{{ t('admin.database.findDuplicates') }}</h3>
          <button class="db-modal-close" @click="dupModal = false"><PhX /></button>
        </div>
        <div class="db-modal-body">
          <div v-if="dupLoading" class="db-empty">{{ t('common.loading') }}</div>
          <div v-else-if="dupGroups.length === 0" class="db-empty">{{ t('admin.database.noDuplicates') }}</div>
          <div v-else class="db-dup-groups">
            <div v-for="g in dupGroups" :key="g.key" class="db-dup-group">
              <div class="db-dup-key">{{ g.key }} ({{ g.files.length }})</div>
              <div v-for="f in g.files" :key="f.path" class="db-dup-file" @click="toggleDup(f)">
                <input type="checkbox" class="db-dup-cb" :checked="!!f.remove" @click.stop="toggleDup(f)" />
                <span class="db-dup-name">{{ f.name }}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="db-modal-actions">
          <button class="db-btn" @click="dupModal = false">{{ t('common.cancel') }}</button>
          <button class="db-btn db-btn-danger" @click="removeSelectedDup">
            {{ t('admin.database.removeSelected') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Toast -->
    <transition name="db-toast">
      <div v-if="toast" class="db-toast" :class="toast.type === 'error' ? 'db-toast-error' : 'db-toast-success'">
        {{ toast.message }}
      </div>
    </transition>
  </div>
</template>

<style scoped>
.db-page {
  --surface: var(--surface, #1e1e1e);
  --surface2: var(--surface2, #2a2a2a);
  --text: var(--text, #e0e0e0);
  --text2: var(--text2, #999);
  --accent: var(--accent, #64b5f6);
  --accent-hover: var(--accent-hover, #42a5f5);
  --border: var(--border, #333);
  --danger: var(--danger, #ef5350);
  --success: var(--success, #66bb6a);
  --font: var(--font, 'IBM Plex Sans', sans-serif);
  --radius: var(--radius, 8px);
  --transition: var(--transition, 0.2s ease);

  padding: 28px 32px;
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  height: 100%;
  overflow-y: auto;
}

.db-header {
  margin-bottom: 20px;
}

.db-title {
  font-size: 22px;
  font-weight: 700;
  color: var(--text);
  margin: 0;
}

.db-card {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  padding: 18px 20px;
  margin-bottom: 16px;
}

.db-card-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.4px;
  margin-bottom: 14px;
}

.db-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 9px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: var(--font);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all var(--transition);
  white-space: nowrap;
}

.db-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.db-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.db-btn-primary {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  color: var(--accent);
}

.db-btn-danger {
  border-color: color-mix(in srgb, var(--danger) 40%, transparent);
  color: var(--danger);
}

.db-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-color: var(--danger);
}

.db-btn-sm {
  padding: 6px 12px;
  font-size: 12px;
  gap: 6px;
}

.db-btn-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

/* ─── File actions ─── */
.db-file-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.db-import {
  position: relative;
  cursor: pointer;
}

.db-import-input {
  display: none;
}

/* ─── Tools grid ─── */
.db-tools {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 10px;
}

.db-tool {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  font-family: var(--font);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all var(--transition);
  text-align: left;
}

.db-tool:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.db-tool-danger:hover {
  border-color: var(--danger);
  color: var(--danger);
}

.db-tool-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

/* ─── Progress ─── */
.db-progress-track {
  background: var(--surface2);
  border-radius: 8px;
  height: 8px;
  overflow: hidden;
  margin: 8px 0;
}

.db-progress-fill {
  height: 100%;
  background: var(--accent);
  border-radius: 8px;
  transition: width 0.3s ease;
}

.db-progress-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.db-progress-text {
  color: var(--text2);
  font-size: 13px;
}

.db-error-text {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--danger);
  font-size: 13px;
}

.db-error-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

/* ─── Folders ─── */
.db-folder-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-bottom: 16px;
}

.db-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.db-field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.4px;
}

.db-field-row {
  display: flex;
  gap: 8px;
}

.db-input {
  flex: 1;
  padding: 9px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  transition: border-color var(--transition);
}

.db-input:focus {
  outline: none;
  border-color: var(--accent);
}

.db-folder-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.db-mount {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  text-transform: none;
  letter-spacing: 0;
  padding: 3px 10px;
  border-radius: 20px;
}

.db-mount-ok {
  background: color-mix(in srgb, var(--success) 18%, transparent);
  color: var(--success);
}

.db-mount-fail {
  background: color-mix(in srgb, var(--danger) 18%, transparent);
  color: var(--danger);
}

.db-mount-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
}

.db-scan-progress {
  margin-top: 16px;
}

/* ─── Modal ─── */
.db-modal {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.6);
  padding: 16px;
}

.db-modal-box {
  width: 100%;
  max-width: 420px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
}

.db-modal-wide {
  max-width: 720px;
}

.db-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border);
}

.db-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text);
}

.db-modal-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: all var(--transition);
}

.db-modal-close:hover {
  background: var(--surface2);
  color: var(--text);
}

.db-modal-body {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.db-modal-text {
  margin: 0;
  color: var(--text);
  font-size: 14px;
}

.db-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 20px;
  border-top: 1px solid var(--border);
}

.db-empty {
  padding: 24px 16px;
  text-align: center;
  color: var(--text2);
  font-style: italic;
}

.db-dup-groups {
  max-height: 50vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.db-dup-group {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
}

.db-dup-key {
  font-size: 12px;
  color: var(--text2);
  font-weight: 600;
  margin-bottom: 8px;
}

.db-dup-file {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border-radius: 6px;
  cursor: pointer;
}

.db-dup-file:hover {
  background: var(--accent-glow);
}

.db-dup-cb {
  flex-shrink: 0;
}

.db-dup-name {
  font-size: 13px;
  color: var(--text);
  word-break: break-all;
  line-height: 1.3;
}

/* ─── Toast ─── */
.db-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 200;
  max-width: 360px;
  padding: 12px 18px;
  border-radius: var(--radius);
  font-size: 13px;
  font-weight: 600;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}

.db-toast-success {
  background: color-mix(in srgb, var(--success) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--success) 40%, transparent);
  color: var(--success);
}

.db-toast-error {
  background: color-mix(in srgb, var(--danger) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
  color: var(--danger);
}

.db-toast-enter-active,
.db-toast-leave-active {
  transition: all 0.25s ease;
}

.db-toast-enter-from,
.db-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

/* ─── Responsive ─── */
@media (max-width: 768px) {
  .db-page {
    padding: 16px;
  }

  .db-title {
    font-size: 18px;
  }

  .db-folder-grid {
    grid-template-columns: 1fr;
  }
}
</style>