<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowsClockwise,
  PhDownload,
  PhFloppyDisk,
  PhFolderOpen,
  PhPlay,
  PhTrash,
  PhUpload,
  PhWarning,
  PhX,
} from '@phosphor-icons/vue'
import { useSSE } from '../composables/useSSE'
import { useRegenThumbnails } from '../composables/useRegenThumbnails'
import { useRehash } from '../composables/useRehash'
import { useDbTools } from '../composables/useDbTools'
import { DISTRIBUTION_KEYS, RATING_KEYS, useSfwClassify } from '../composables/useSfwClassify'
import DuplicatesModal from '../components/DuplicatesModal.vue'
import SamplesModal from '../components/SamplesModal.vue'
import VaultCard from '../components/VaultCard.vue'
import { useNotify } from '../../shared/notify'

const { t } = useI18n()
const sse = useSSE()
const { notify } = useNotify()
const { regenActive, regenBar, regenText, regenError, startRegen, cancelRegen } =
  useRegenThumbnails({ t, notify, readError, errorText, sse })
const { rehashActive, rehashBar, rehashText, startRehash, stopRehashPoll } =
  useRehash({ t, notify, readError, errorText })
const {
  tools, confirmTarget, onToolClick, confirmAction,
  exportDb, importFile, onImportFile, importDb,
} = useDbTools({
  t, notify, errorText, readError,
  onStartRegen: () => startRegen(),
  onStartRehash: () => startRehash(),
  onOpenDuplicates: () => dupModalRef.value?.open(),
  onOpenSamples: () => samplesModalRef.value?.open(),
})
const dupModalRef = ref<InstanceType<typeof DuplicatesModal> | null>(null)
const samplesModalRef = ref<InstanceType<typeof SamplesModal> | null>(null)

// ─── SFW/NSFW classification ───
// Модель грузится на сервере в фоне, поэтому здесь только поллинг статуса.
const {
  status: sfwStatus, busy: sfwBusy, error: sfwError, running: sfwRunning,
  percent: sfwPercent, progressText: sfwProgress, etaText: sfwEta,
  counts: sfwCounts, tagger: sfwTagger,
  distribution: sfwDistribution, hasDistribution: sfwHasDistribution,
  runReadout: sfwRunReadout,
  startRun: startSfw, cancelRun: cancelSfw,
  setAuto: setSfwAuto, startPolling: startSfwPoll, stopPolling: stopSfwPoll,
} = useSfwClassify({ t, notify, readError, errorText })

/* Ключи рендерятся фиксированным списком: порядок словаря с сервера — не
   контракт, а «general/sensitive/questionable/explicit» — он. */
const sfwRatingKeys = RATING_KEYS
const sfwDistributionKeys = DISTRIBUTION_KEYS

const sfwSourceLabel = computed(() => {
  const { model = 0, tags = 0 } = sfwStatus.value.sources
  if (model && tags) return t('admin.database.sfwSourceMixed')
  if (tags) return t('admin.database.sfwSourceTags')
  if (model) return t('admin.database.sfwSourceModel')
  return ''
})

function onSfwAutoChange(event: Event): void {
  void setSfwAuto((event.target as HTMLInputElement).checked)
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

// ─── Tools grid (15 tools) ───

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
    notify(errorText(err), 'error')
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
    notify(t('admin.database.saved'), 'success')
  } catch (err) {
    notify(errorText(err), 'error')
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
    const data = (await resp.json()) as { path?: string | null }
    if (data.path) {
      folders.media_dir = data.path
    } else {
      // GUI picker unavailable (headless host / no desktop / timeout) → manual input.
      // The entered path is saved through the same POST /api/settings flow and
      // validated server-side via _safe_media_path (F-7 hybrid fix).
      manualDirValue.value = folders.media_dir
      manualDirModal.value = true
    }
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

const manualDirModal = ref(false)
const manualDirValue = ref('')

function submitManualDir(): void {
  const path = manualDirValue.value.trim()
  if (path) folders.media_dir = path
  manualDirModal.value = false
}

function cancelManualDir(): void {
  manualDirModal.value = false
}

async function scanFolder(): Promise<void> {
  if (!folders.media_dir.trim()) {
    notify(t('admin.database.selectFolder'), 'error')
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
      notify(t('admin.database.scanInProgress'), 'error')
      return
    }
    notify(t('admin.database.scanStarted'), 'success')
  } catch (err) {
    notify(errorText(err), 'error')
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
    notify(parts.join('; ') || t('admin.database.created'), 'success')
    void checkMount()
  } catch (err) {
    notify(errorText(err), 'error')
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
      // Do not let a lost stream pin the full-rescan button shut forever.
      fullRescanLaunched.value = false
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
    fullRescanLaunched.value = false
  } else if (d.status === 'error') {
    scanActive.value = false
    fullRescanLaunched.value = false
    scanError.value = d.error || t('admin.database.scanError')
  } else if (d.status === 'idle') {
    scanActive.value = false
    fullRescanLaunched.value = false
    scanBar.value = 0
    scanText.value = ''
  }
}

// ─── Full library rescan (POST /api/rescan/full) ───
// NOT a duplicate of the Scan button: quick_scan(force=True) only ADDS new files,
// while full_scan() reconciles the whole library — updates changed rows, inserts new
// ones, follows phash moves and DELETES DB rows for files that are gone from disk.
// Nothing on disk is deleted. Progress arrives on the same /api/scan-progress SSE
// (full_scan publishes status 'full_scan'), so no extra stream is opened here.
const fullRescanModal = ref(false)
const fullRescanBusy = ref(false)      // POST in flight
const fullRescanLaunched = ref(false)  // accepted; cleared when the SSE reports done/error/idle
const scanBusy = computed(() => scanActive.value || fullRescanBusy.value || fullRescanLaunched.value)

function openFullRescan(): void {
  if (scanBusy.value) return
  fullRescanModal.value = true
}

async function confirmFullRescan(): Promise<void> {
  if (fullRescanBusy.value) return
  fullRescanModal.value = false
  fullRescanBusy.value = true
  try {
    const resp = await fetch('/api/rescan/full', { method: 'POST' })
    if (!resp.ok) {
      // 400 {'ok': false, 'error': 'no media_dir'} — surface it instead of a silent no-op.
      const msg = await readError(resp)
      notify(msg === 'no media_dir' ? t('admin.database.fullRescanNoDir') : msg, 'error')
      return
    }
    const data = (await resp.json()) as { ok?: boolean; async?: boolean; skipped?: string }
    if (data.skipped === 'scan_in_progress') {
      notify(t('admin.database.scanInProgress'), 'error')
      return
    }
    fullRescanLaunched.value = true
    notify(t('admin.database.fullRescanStarted'), 'success')
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    fullRescanBusy.value = false
  }
}

onMounted(() => {
  void loadSettings()
  void checkMount()
  startScanProgress()
  // Опрос статуса живёт, пока открыта вью: прогон может стартовать НЕ отсюда
  // (авто-старт сервера, соседняя вкладка), и снимок «один раз при открытии»
  // показывал бы устаревшие числа — ровно этот дефект и увидел владелец.
  startSfwPoll()
})

onBeforeUnmount(() => {
  stopRehashPoll()
  stopSfwPoll()
})
</script>

<template>
  <div class="db-page fx-stagger">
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

    <!-- Tools grid (15) -->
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

    <!-- SFW/NSFW classification -->
    <div class="db-card db-sfw-card" data-sfw-classify>
      <div class="db-card-title">
        {{ t('admin.database.sfw') }}
        <span v-if="sfwSourceLabel" class="db-sfw-source">{{ sfwSourceLabel }}</span>
      </div>
      <p class="db-sfw-hint">{{ t('admin.database.sfwHint') }}</p>

      <div v-if="!sfwTagger.available" class="db-sfw-warn">
        <PhWarning class="db-error-icon" />
        <span>
          {{ t('admin.database.sfwNoExtra') }}
          <code class="db-sfw-cmd">{{ sfwTagger.hint }}</code>
        </span>
      </div>

      <div class="db-sfw-actions">
        <button
          class="db-btn db-btn-primary db-sfw-run"
          :disabled="sfwBusy || sfwRunning"
          @click="startSfw"
        >
          <PhPlay class="db-btn-icon" />
          {{ t('admin.database.sfwRun') }}
        </button>
        <button class="db-btn db-sfw-cancel" :disabled="!sfwRunning" @click="cancelSfw">
          <PhX class="db-btn-icon" />
          {{ t('admin.database.cancel') }}
        </button>
        <label class="db-sfw-auto">
          <input
            type="checkbox"
            class="db-sfw-auto-box"
            :checked="sfwStatus.auto_classify"
            @change="onSfwAutoChange"
          />
          {{ t('admin.database.sfwAuto') }}
        </label>
      </div>

      <div v-if="sfwRunning" class="db-sfw-progress">
        <div class="db-progress-track">
          <div class="db-progress-fill db-sfw-bar" :style="{ width: sfwPercent + '%' }"></div>
        </div>
        <div class="db-progress-row">
          <span class="db-progress-text db-sfw-count">{{ sfwProgress }}</span>
          <span class="db-progress-text db-sfw-eta">{{ sfwEta }}</span>
        </div>
      </div>

      <div v-if="sfwError" class="db-error-text db-sfw-error">
        <PhWarning class="db-error-icon" />
        {{ sfwError }}
      </div>

      <!-- Что в БД ПРЯМО СЕЙЧАС: живой GROUP BY files.content_rating с сервера.
           Рисуется всегда, независимо от прогона, — именно этой строки не хватало,
           и панель показывала нули прогона как будто это состояние библиотеки. -->
      <div v-if="sfwHasDistribution" class="db-sfw-results db-sfw-library" data-sfw-distribution>
        <span class="db-sfw-results-label">{{ t('admin.database.sfwLibrary') }}:</span>
        <span
          v-for="key in sfwDistributionKeys"
          :key="key"
          class="db-sfw-chip"
          :class="{ 'db-sfw-chip-empty': key === 'unrated' }"
          :data-rating="key"
        >
          <span class="db-sfw-chip-n">{{ sfwDistribution[key] ?? 0 }}</span>
          {{ t('admin.database.sfwRating_' + key) }}
        </span>
      </div>

      <!-- Счётчики ЭТОГО прогона. Нули до первого кадра и после рестарта не
           печатаем: вместо них — честная фраза о том, что прогона не было. -->
      <div class="db-sfw-results db-sfw-last-run" data-sfw-last-run>
        <span class="db-sfw-results-label">{{ t('admin.database.sfwLastRun') }}:</span>
        <template v-if="sfwRunReadout === 'counts'">
          <span
            v-for="key in sfwRatingKeys"
            :key="key"
            class="db-sfw-chip"
            :data-rating="key"
          >
            <span class="db-sfw-chip-n">{{ sfwCounts[key] ?? 0 }}</span>
            {{ t('admin.database.sfwRating_' + key) }}
          </span>
          <span class="db-sfw-results-total">
            {{ t('admin.database.sfwDone') }}: {{ sfwStatus.classified }}
            <template v-if="sfwStatus.skipped"> · {{ sfwStatus.skipped }} {{ t('admin.database.sfwSkipped') }}</template>
            <template v-if="sfwStatus.errors"> · {{ sfwStatus.errors }} err</template>
          </span>
        </template>
        <span v-else-if="sfwRunReadout === 'warming'" class="db-sfw-run-note db-sfw-run-warming">
          {{ t('admin.database.sfwRunWarming') }}
        </span>
        <span v-else-if="sfwRunReadout === 'skipped'" class="db-sfw-run-note db-sfw-run-skipped">
          {{ t('admin.database.sfwRunSkipped', { n: sfwStatus.skipped, total: sfwStatus.total }) }}
        </span>
        <span v-else class="db-sfw-run-note db-sfw-run-none">
          {{ t('admin.database.sfwRunNone') }}
        </span>
      </div>

      <p class="db-sfw-weakness">{{ t('admin.database.sfwWeakness') }}</p>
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
        <button
          class="db-btn db-full-rescan"
          :disabled="scanBusy"
          :title="scanBusy ? t('admin.database.scanInProgress') : t('admin.database.fullRescan')"
          @click="openFullRescan"
        >
          <PhArrowsClockwise class="db-btn-icon" />
          {{ t('admin.database.fullRescan') }}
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

    <VaultCard />

    <!-- Find duplicates modal -->
    <DuplicatesModal ref="dupModalRef" />

    <!-- Sample previews → originals modal -->
    <SamplesModal ref="samplesModalRef" />

    <!-- Full rescan confirm modal -->
    <div v-if="fullRescanModal" class="db-modal db-modal-full-rescan">
      <div class="db-modal-box">
        <div class="db-modal-header">
          <h3 class="db-modal-title">{{ t('admin.database.fullRescanTitle') }}</h3>
          <button class="db-modal-close" @click="fullRescanModal = false"><PhX /></button>
        </div>
        <div class="db-modal-body">
          <p class="db-modal-text">{{ t('admin.database.fullRescanConfirm') }}</p>
        </div>
        <div class="db-modal-actions">
          <button class="db-btn db-full-cancel" @click="fullRescanModal = false">{{ t('common.cancel') }}</button>
          <button class="db-btn db-btn-primary db-full-confirm" @click="confirmFullRescan">
            <PhArrowsClockwise class="db-btn-icon" />
            {{ t('admin.database.fullRescan') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Manual media dir modal (GUI picker unavailable) -->
    <div v-if="manualDirModal" class="db-modal">
      <div class="db-modal-box">
        <div class="db-modal-header">
          <h3 class="db-modal-title">{{ t('admin.database.manualDirTitle') }}</h3>
          <button class="db-modal-close" @click="cancelManualDir"><PhX /></button>
        </div>
        <div class="db-modal-body">
          <p class="db-modal-text">{{ t('admin.database.manualDirHint') }}</p>
          <input
            v-model="manualDirValue"
            class="db-input db-manual-input"
            type="text"
            :placeholder="t('admin.database.manualDirPlaceholder')"
            @keyup.enter="submitManualDir"
          />
        </div>
        <div class="db-modal-actions">
          <button class="db-btn db-manual-cancel" @click="cancelManualDir">{{ t('common.cancel') }}</button>
          <button class="db-btn db-btn-primary db-manual-apply" @click="submitManualDir">
            <PhFolderOpen class="db-btn-icon" />
            {{ t('admin.database.manualDirApply') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.db-page {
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

/* ─── Folders (parent-only; shared db-folder-grid/db-field/db-input/db-mount — в style.css) ─── */
.db-field-row {
  display: flex;
  gap: 8px;
}

.db-folder-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.db-scan-progress {
  margin-top: 16px;
}

/* ─── SFW/NSFW classification ─── */
.db-sfw-hint {
  margin: 0 0 12px;
  max-width: 78ch;
  color: var(--text2);
  font-size: 13px;
  line-height: 1.5;
}

.db-sfw-source {
  margin-left: 10px;
  color: var(--brand);
  font-size: 12px;
  font-weight: 500;
  text-transform: none;
  letter-spacing: 0;
}

.db-sfw-warn {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--warning);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  font-size: 13px;
  line-height: 1.5;
}

.db-sfw-cmd {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  color: var(--accent);
  font-family: monospace;
  font-size: 12px;
}

.db-sfw-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.db-sfw-auto {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text2);
  font-size: 13px;
  cursor: pointer;
}

.db-sfw-auto-box {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  cursor: pointer;
}

.db-sfw-progress {
  margin-top: 14px;
}

.db-sfw-count {
  font-variant-numeric: tabular-nums;
}

.db-sfw-eta {
  font-variant-numeric: tabular-nums;
  color: var(--accent);
}

.db-sfw-error {
  margin-top: 12px;
}

.db-sfw-results {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 14px;
}

.db-sfw-results-label,
.db-sfw-results-total {
  color: var(--text2);
  font-size: 12px;
}

.db-sfw-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 12px;
}

.db-sfw-chip-n {
  color: var(--text);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.db-sfw-chip[data-rating='explicit'] .db-sfw-chip-n {
  color: var(--danger);
}

.db-sfw-chip[data-rating='questionable'] .db-sfw-chip-n {
  color: var(--warning);
}

.db-sfw-chip[data-rating='sensitive'] .db-sfw-chip-n {
  color: var(--accent);
}

.db-sfw-chip[data-rating='general'] .db-sfw-chip-n {
  color: var(--success);
}

/* «без рейтинга» — не класс модели, а строка без решения: не подсвечиваем
   цветом статуса, но и не прячем (иначе сумма чипов не сойдётся с базой). */
.db-sfw-chip-empty {
  border-style: dashed;
  color: var(--text2);
}

.db-sfw-library {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}

/* Строка «последний прогон» без чисел: нули прогона под видом фактов — это и
   был дефект панели. */
.db-sfw-run-note {
  color: var(--text2);
  font-size: 12px;
  line-height: 1.5;
}

.db-sfw-weakness {
  margin: 12px 0 0;
  max-width: 78ch;
  color: var(--text2);
  font-size: 12px;
  line-height: 1.5;
  opacity: 0.85;
}

/* ─── Responsive ─── */
@media (max-width: 768px) {
  .db-page {
    padding: 16px;
  }

  .db-title {
    font-size: 18px;
  }
}
</style>