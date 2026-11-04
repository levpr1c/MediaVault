<script setup lang="ts">
/**
 * TagFetchAutoView — auto-scan page for TagFetch.
 * Toolbar (scan type toggle + folder count + auto-scroll), folder picker,
 * SSE progress with action buttons, masonry results grid.
 * All scan logic lives in useAutoScan; UI in tagfetch/Auto* components.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhBookOpen, PhImages, PhWarningCircle } from '@phosphor-icons/vue'
import AutoFolderPicker from '../components/tagfetch/AutoFolderPicker.vue'
import AutoScanProgress from '../components/tagfetch/AutoScanProgress.vue'
import AutoResultsGrid from '../components/tagfetch/AutoResultsGrid.vue'
import type { AutoResultItem } from '../components/tagfetch/auto-types'
import { useAutoScan } from '../composables/useAutoScan'
import { errorText, notify } from '../utils'

const { t } = useI18n()

// ── media_dir from settings ──────────────────────────────────────────────────

const mediaDir = ref('')
const settingsError = ref('')

/** GET /api/settings → media_dir for the folder tree roots. */
async function loadSettings(): Promise<void> {
  try {
    const resp = await fetch('/api/settings')
    if (!resp.ok) throw new Error(String(resp.status))
    const data = (await resp.json()) as { media_dir?: string }
    mediaDir.value = data.media_dir ?? ''
  } catch (err) {
    settingsError.value = errorText(err)
  }
}

// ── Auto-scan composable ─────────────────────────────────────────────────────
// Must be created synchronously in setup (registers onUnmounted cleanup);
// mediaDir arrives async afterwards and is read by the picker directly.
// selectedFolders must exist before the call — startScan reads it per scan.

const selectedFolders = ref<string[]>([])

// ── Toolbar state ────────────────────────────────────────────────────────────
// scanType is declared BEFORE useAutoScan: the composable reads it while
// building the POST body, and a `const` referenced from its argument list
// would still be in TDZ at that point.

type ScanType = 'gallery' | 'comics'

const scanType = ref<ScanType>('gallery')

const {
  stats,
  status,
  results,
  canStart,
  isScanning,
  isSaving,
  startScan,
  cancel,
  teardown,
  handleSave,
  saveAllFromCache,
  rescan,
} = useAutoScan(mediaDir.value, selectedFolders, scanType)

/** Composable keeps results as unknown[]; grid expects typed items. */
const resultItems = computed<AutoResultItem[]>(() => results.value as AutoResultItem[])

const autoScroll = ref(true)

function setScanType(type: ScanType): void {
  if (isScanning.value || isSaving.value) return
  scanType.value = type
}

// ── Action handlers (wired through AutoScanProgress events) ─────────────────

function onStart(): void {
  void startScan()
}

/** Cancelling a live scan persists what was already found — report the outcome. */
async function onCancel(): Promise<void> {
  const saved = await cancel()
  if (saved > 0) {
    notify(t('cm.tagfetch.cancelSaved'), 'success')
  }
}

function onSave(): void {
  void handleSave()
}

/** Auto-scoped save-all-from-cache; the status line renders the counts. */
function onSaveFromCache(): void {
  void saveAllFromCache()
}

function onRescan(): void {
  rescan()
}

onMounted(() => {
  void loadSettings()
})

onUnmounted(() => {
  teardown()
})
</script>

<template>
  <div class="tfa-page fx-stagger">
    <!-- Toolbar row -->
    <div class="tfa-toolbar">
      <!-- Scan type toggle -->
      <div class="tfa-type-toggle" role="group" :aria-label="t('cm.tagfetch.auto')">
        <button
          type="button"
          class="action-btn"
          :class="{ active: scanType === 'gallery' }"
          :disabled="isScanning || isSaving"
          @click="setScanType('gallery')"
        >
          <PhImages :size="14" />
          {{ t('cm.tagfetch.gallery') }}
        </button>
        <button
          type="button"
          class="action-btn"
          :class="{ active: scanType === 'comics' }"
          :disabled="isScanning || isSaving"
          @click="setScanType('comics')"
        >
          <PhBookOpen :size="14" />
          {{ t('cm.tagfetch.comics') }}
        </button>
      </div>

      <span class="tfa-spacer" />

      <!-- Auto-scroll checkbox -->
      <label class="tfa-autoscroll">
        <input v-model="autoScroll" type="checkbox">
        <span>{{ t('cm.tagfetch.autoScroll') }}</span>
      </label>
    </div>

    <!-- Settings warnings -->
    <p v-if="settingsError" class="tfa-warning glass-panel">
      <PhWarningCircle :size="16" :aria-hidden="true" />
      <span>{{ t('cm.tagfetch.loadFailed') }} {{ settingsError }}</span>
    </p>
    <p v-else-if="!mediaDir" class="tfa-warning glass-panel">
      <PhWarningCircle :size="16" :aria-hidden="true" />
      <span>{{ t('cm.tagfetch.noMediaDir') }}</span>
    </p>

    <!-- Progress bar + stats + Start/Cancel/Save/Rescan buttons -->
    <AutoScanProgress
      :stats="stats"
      :status="status"
      :can-start="canStart"
      :saving="isSaving"
      @start="onStart"
      @cancel="onCancel"
      @save="onSave"
      @save-from-cache="onSaveFromCache"
      @rescan="onRescan"
    />

    <!-- Folder picker (disabled while scanning/saving) -->
    <section class="tfa-picker-section">
      <!-- Caps section head + count badge, closed by a hairline. The toolbar's
           copy of this count is gone: it said the same thing 12px higher. -->
      <div class="tfa-section-head">
        <h2 class="tfa-section-title">{{ t('cm.tagfetch.selectedFolders') }}</h2>
        <span class="tfa-folder-badge" :title="t('cm.tagfetch.selectedFolders')">{{ selectedFolders.length }}</span>
      </div>
      <p class="tfa-scan-hint">{{ t('cm.tagfetch.scanHint') }}</p>
      <AutoFolderPicker
        v-model="selectedFolders"
        :disabled="isScanning || isSaving"
        :media-dir="mediaDir"
      />
    </section>

    <!-- Masonry results -->
    <AutoResultsGrid :results="resultItems" :auto-scroll="autoScroll" />
  </div>
</template>

<style scoped>
.tfa-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  min-height: 0;
  padding: 20px;
}

/* ── Toolbar ── */
.tfa-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tfa-type-toggle {
  display: inline-flex;
  gap: 6px;
}

.tfa-spacer {
  flex: 1;
}

.tfa-autoscroll {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text2);
  cursor: pointer;
  user-select: none;
}

.tfa-autoscroll input {
  accent-color: var(--accent);
  cursor: pointer;
}

/* ── Warnings ── */
.tfa-warning {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--radius-panel);
  color: var(--warning);
  font-size: 13px;
}

/* Translucent amber wash, not an opaque panel: the blur still reads. */
.glass-panel.tfa-warning {
  border-color: color-mix(in srgb, var(--warning) 45%, transparent);
  background: var(--glass-bg-warn);
}

/* ── Folder picker section ── */
.tfa-picker-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  /* Sized to its content on purpose: a tree stretched across 1400px reads as a
     broken table, and the results wall below it wants the full width. */
  max-width: 620px;
}

/* Caps head + count badge, closed by a hairline — the same recipe as the
   comics catalog head (ComicsEditorView .cm-comics-head). */
.tfa-section-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}

.tfa-section-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text);
}

/* A count badge is the one place a pill radius is allowed, and it is a pill on
   --surface2 — NEVER an accent fill. #f59e0b under white ink is 2.2:1, which is
   exactly the contrast the comics pass had to undo. */
.tfa-folder-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  padding: 1px 9px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.tfa-scan-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text2);
  text-wrap: pretty;
}
</style>
