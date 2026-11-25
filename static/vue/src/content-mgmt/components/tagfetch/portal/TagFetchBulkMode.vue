<script setup lang="ts">
/**
 * TagFetchBulkMode — «Прогнать по папкам».
 *
 * THE FLOW, IN ORDER: pick a category (gallery or comics), tick folders, press
 * «Прогнать». Results fill the wall below, progress goes to the dock because a
 * scan started here is still running when the reader switches tabs.
 *
 * The previous revision wrapped those three controls in an aside titled «Что
 * будет сделано» with three bullets about MD5, and a note explaining how comics
 * are governed by their archive. The controls were the whole content; the prose
 * around them answered a question nobody asked.
 *
 * `scan_type` IS the category: `/api/auto_scan` has no `include_comics` field —
 * `gallery` means comics excluded by archive membership, `comics` means comics
 * only. The runner is created once by `initTagfetchJobs()` in the page root, so
 * a tab switch cannot kill the stream.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowRight,
  PhBookOpen,
  PhCircleNotch,
  PhFloppyDisk,
  PhImages,
  PhWarningCircle,
} from '@phosphor-icons/vue'
import AutoFolderPicker from '../AutoFolderPicker.vue'
import AutoResultsGrid from '../AutoResultsGrid.vue'
import type { AutoResultItem, ScanStats } from '../auto-types'
import {
  getScanRunner,
  scanFolders,
  scanReady,
  scanType,
  startScanJob,
} from '../../../composables/useTagfetchJobs'
import type { ScanType } from '../../../composables/useAutoScan'
import { useUntagged } from '../../../composables/useUntagged'

const props = defineProps<{
  mediaDir: string
  settingsError: string
}>()

const { t } = useI18n()

const { folders } = useUntagged()

const saving = computed(() => (scanReady.value ? getScanRunner()?.isSaving.value ?? false : false))
const scanning = computed(() => (scanReady.value ? getScanRunner()?.isScanning.value ?? false : false))
const stats = computed<ScanStats | null>(() =>
  scanReady.value ? getScanRunner()?.stats.value ?? null : null,
)
const status = computed<string>(() => (scanReady.value ? getScanRunner()?.status.value ?? '' : ''))
const state = computed(() => (scanReady.value ? getScanRunner()?.state.value ?? 'idle' : 'idle'))
const results = computed<AutoResultItem[]>(() =>
  scanReady.value ? ((getScanRunner()?.results.value ?? []) as AutoResultItem[]) : [],
)

const autoScroll = ref(true)
const busy = computed(() => scanning.value || saving.value)
const canStart = computed(() => scanReady.value && !busy.value)

const selectedCount = computed(() => scanFolders.value.filter((f) => f !== '').length)

/** Folders whose untagged count is non-zero — what «mark» can honestly mean. */
const untaggedFolders = computed(() => folders.value.filter((f) => f.folder !== '' && f.count > 0))

function setScanType(next: ScanType): void {
  if (busy.value) return
  scanType.value = next
}

function markUntagged(): void {
  if (busy.value) return
  scanFolders.value = untaggedFolders.value.map((f) => f.folder)
}

function onStart(): void {
  if (!startScanJob()) return
}

async function onSave(): Promise<void> {
  await getScanRunner()?.handleSave()
}

function onSaveFromCache(): void {
  void getScanRunner()?.saveAllFromCache()
}

function onRescan(): void {
  getScanRunner()?.rescan()
}

/** The status vocabulary `AutoScanProgress` renders, without its bar. */
function statusText(): string {
  const raw = status.value
  if (raw === 'reconnecting') return t('cm.tagfetch.reconnecting')
  if (raw === 'scanning' && stats.value) {
    return `${t('cm.tagfetch.scanning')} ${stats.value.index}/${stats.value.totalAll}`
  }
  if (raw.startsWith('cancel_saved:')) {
    return `${t('cm.tagfetch.cancelSaved')}: ${raw.slice('cancel_saved:'.length)}`
  }
  if (raw.startsWith('cache_saved:')) {
    return `${t('cm.tagfetch.savedFromCache')}: ${raw.slice('cache_saved:'.length)}`
  }
  if (raw.startsWith('saved:')) return `${t('cm.tagfetch.done')}: ${raw.slice('saved:'.length)}`
  if (raw === 'no_scanned_paths') return t('cm.tagfetch.noScannedPaths')
  if (raw === 'cancel_save_failed') return t('cm.tagfetch.cancelSaveFailed')
  if (raw === 'done') return t('cm.tagfetch.done')
  if (raw === 'saving') return t('cm.tagfetch.saving')
  if (raw === 'cancel_saving') return t('cm.tagfetch.cancelSaving')
  return ''
}

/* No `teardown()` here on purpose: the stream belongs to the page root, so
   switching tabs must not abort a scan. See `useTagfetchJobs`. */
</script>

<template>
  <div class="tbk">
    <section class="tbk-panel">
      <div class="tbk-bar">
        <div class="tbk-scope" role="group" :aria-label="t('cm.tagfetch.category')">
          <button
            type="button"
            class="tbk-seg"
            :class="{ 'tbk-seg--on': scanType === 'gallery' }"
            :disabled="busy"
            @click="setScanType('gallery')"
          >
            <PhImages :size="13" />
            {{ t('cm.tagfetch.gallery') }}
          </button>
          <button
            type="button"
            class="tbk-seg"
            :class="{ 'tbk-seg--on': scanType === 'comics' }"
            :disabled="busy"
            @click="setScanType('comics')"
          >
            <PhBookOpen :size="13" />
            {{ t('cm.tagfetch.comics') }}
          </button>
        </div>

        <span class="tbk-spacer" />

        <button
          type="button"
          class="tbk-link"
          :disabled="busy || untaggedFolders.length === 0"
          @click="markUntagged"
        >
          {{ t('cm.tagfetch.portal.bulk.markUntagged', { n: untaggedFolders.length }) }}
        </button>
        <span class="tbk-badge">{{ selectedCount }}</span>
      </div>

      <p v-if="settingsError" class="tbk-warn">
        <PhWarningCircle :size="15" />
        <span>{{ t('cm.tagfetch.loadFailed') }} {{ settingsError }}</span>
      </p>
      <p v-else-if="!mediaDir" class="tbk-warn">
        <PhWarningCircle :size="15" />
        <span>{{ t('cm.tagfetch.noMediaDir') }}</span>
      </p>

      <p v-if="!scanReady" class="tbk-state">
        <PhCircleNotch :size="15" class="tbk-spin" />
        <span>{{ t('cm.tagfetch.portal.bulk.preparing') }}</span>
      </p>

      <AutoFolderPicker
        v-else
        v-model="scanFolders"
        :disabled="busy"
        :media-dir="props.mediaDir"
      />

      <p class="tbk-note">{{ t('cm.tagfetch.scanHint') }}</p>
    </section>

    <aside class="tbk-run">
      <button
        type="button"
        class="tbk-primary"
        :disabled="!canStart"
        @click="onStart"
      >
        <PhCircleNotch v-if="scanning" :size="15" class="tbk-spin" />
        <PhArrowRight v-else :size="15" />
        {{ scanning ? t('cm.tagfetch.scanning') : t('cm.tagfetch.startScan') }}
      </button>

      <div class="tbk-saves">
        <button
          type="button"
          class="tbk-ghost"
          :disabled="saving || stats === null || stats.saved + stats.skipped === 0"
          :title="t('cm.tagfetch.saveAll')"
          @click="onSave"
        >
          <PhFloppyDisk :size="13" />
          {{ t('cm.tagfetch.saveAll') }}
        </button>
        <button
          type="button"
          class="tbk-ghost"
          :disabled="saving"
          :title="t('cm.tagfetch.cacheHint')"
          @click="onSaveFromCache"
        >
          {{ t('cm.tagfetch.saveFromCache') }}
        </button>
        <button
          type="button"
          class="tbk-ghost"
          :disabled="busy"
          @click="onRescan"
        >
          {{ t('cm.tagfetch.rescan') }}
        </button>
      </div>

      <p v-if="stats" class="tbk-stats">
        <span><b>{{ stats.saved }}</b> {{ t('cm.tagfetch.saved') }}</span>
        <span><b>{{ stats.skipped }}</b> {{ t('cm.tagfetch.skipped') }}</span>
        <span><b>{{ stats.errors }}</b> {{ t('cm.tagfetch.errors') }}</span>
      </p>

      <p v-if="statusText()" class="tbk-status" :class="{ 'tbk-status--warn': state === 'error' }">
        {{ statusText() }}
      </p>
    </aside>

    <section class="tbk-finds">
      <div class="tbk-finds-head">
        <h2 class="tbk-head-title">{{ t('cm.tagfetch.portal.bulk.finds') }}</h2>
        <span class="tbk-badge">{{ results.length }}</span>
        <span class="tbk-spacer" />
        <label class="tbk-autoscroll">
          <input v-model="autoScroll" type="checkbox">
          <span>{{ t('cm.tagfetch.autoScroll') }}</span>
        </label>
      </div>

      <AutoResultsGrid v-if="results.length > 0" :results="results" :auto-scroll="autoScroll" />
      <p v-else class="tbk-empty">{{ t('cm.tagfetch.portal.bulk.resultsHint') }}</p>
    </section>
  </div>
</template>

<style scoped>
.tbk {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 300px);
  gap: 16px;
  align-items: start;
  margin-top: 18px;
}

.tbk-panel {
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  background: var(--surface);
}

.tbk-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}

.tbk-head-title {
  font-family: var(--font-heading);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text2);
}

.tbk-badge {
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

.tbk-spacer {
  flex: 1;
}

.tbk-link {
  border: 0;
  background: none;
  padding: 0;
  color: var(--accent);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.tbk-link:hover:not(:disabled) {
  text-decoration: underline;
}

.tbk-link:disabled {
  opacity: 0.45;
  cursor: default;
}

/* ── category ── */
.tbk-scope {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
}

.tbk-seg {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 11px;
  border: 0;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.tbk-seg--on {
  background: var(--surface3);
  color: var(--text);
}

.tbk-seg:disabled {
  opacity: 0.5;
  cursor: default;
}

/* ── run column ── */
.tbk-run {
  position: sticky;
  top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tbk-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  font-size: 11.5px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tbk-stats b {
  color: var(--text);
  font-weight: 600;
}

.tbk-primary {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 36px;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: var(--accent);
  color: var(--accent-contrast);
  font-family: inherit;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.tbk-primary:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.tbk-primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.tbk-saves {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.tbk-ghost {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: color var(--transition), background var(--transition), border-color var(--transition);
}

.tbk-ghost:hover:not(:disabled) {
  color: var(--text);
  background: var(--surface2);
  border-color: var(--border-light);
}

.tbk-ghost:disabled {
  opacity: 0.4;
  cursor: default;
}

.tbk-primary:focus-visible,
.tbk-ghost:focus-visible,
.tbk-seg:focus-visible,
.tbk-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.tbk-status {
  font-size: 11.5px;
  color: var(--success);
}

.tbk-status--warn {
  color: var(--warning);
}

/* The one fact the picker cannot show: what leaves the machine. */
.tbk-note {
  margin-top: 10px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text2);
}

.tbk-warn {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  font-size: 12px;
  color: var(--warning);
}

.tbk-state {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 20px 0;
  font-size: 12px;
  color: var(--text2);
}

.tbk-finds {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tbk-finds-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.tbk-autoscroll {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text2);
  cursor: pointer;
}

.tbk-autoscroll input {
  accent-color: var(--accent);
}

.tbk-empty {
  padding: 18px 20px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-panel);
  font-size: 12px;
  color: var(--text2);
}

.tbk-spin {
  animation: tbk-spin 1s linear infinite;
}

@keyframes tbk-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 1100px) {
  .tbk {
    grid-template-columns: minmax(0, 1fr);
  }

  .tbk-run {
    position: static;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tbk-seg,
  .tbk-primary,
  .tbk-ghost,
  .tbk-link {
    transition: none !important;
  }

  .tbk-spin {
    animation-duration: 3s;
  }
}
</style>
