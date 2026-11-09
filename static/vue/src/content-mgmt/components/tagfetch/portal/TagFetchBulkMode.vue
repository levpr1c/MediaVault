<script setup lang="ts">
/**
 * TagFetchBulkMode — 04 «Прогнать по папкам».
 *
 * The existing folder-scope auto-scan, unchanged in behaviour: the same
 * `AutoFolderPicker` tree, the same `POST /api/auto_scan` body (`folders` +
 * `scan_type`), the same `useAutoScan` state machine, the same save paths
 * (`/api/save_all_fetched`, `/api/save_all_fetched` from `auto_scanned_paths`),
 * the same abort-then-persist cancel. What moved is the PROGRESS: the bar lives
 * in the dock now, because a scan started here is still running when the owner
 * walks over to mode 03.
 *
 * The runner itself is created once by `initTagfetchJobs()` from the portal root,
 * so a mode switch cannot kill the stream. This component only binds the scope
 * refs and calls the runner's own methods.
 *
 * `scan_type` IS the comics scope here, and it is a DIFFERENT switch from mode
 * 03's «Учитывать комиксы»: `/api/auto_scan` has no `include_comics` field — it
 * has `gallery` (comics excluded by membership) and `comics` (comics only).
 * Two screens, two backend switches, and the rail says which is which instead of
 * pretending they are one control.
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
import type { UntaggedFolderTotal } from '../../../composables/useUntagged'

const props = defineProps<{
  mediaDir: string
  settingsError: string
  /** Top-level untagged buckets — the only per-folder numbers the API gives. */
  folders: UntaggedFolderTotal[]
}>()

const { t } = useI18n()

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

/** Folders whose untagged count is non-zero — what «отметить все» can honestly mean. */
const untaggedFolders = computed(() => props.folders.filter((f) => f.folder !== '' && f.count > 0))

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

/** Same status vocabulary `AutoScanProgress` renders, without its bar. */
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

/* No `teardown()` here on purpose: the stream belongs to the portal root, so
   walking to another mode must not abort a scan. See `useTagfetchJobs`. */
</script>

<template>
  <div class="tbk">
    <section class="tbk-panel">
      <div class="tbk-head">
        <h2 class="tbk-head-title">{{ t('cm.tagfetch.selectedFolders') }}</h2>
        <span class="tbk-badge">{{ selectedCount }}</span>
        <span class="tbk-spacer" />
        <button
          type="button"
          class="tbk-link"
          :disabled="busy || untaggedFolders.length === 0"
          @click="markUntagged"
        >
          {{ t('cm.tagfetch.portal.bulk.markUntagged', { n: untaggedFolders.length }) }}
        </button>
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
        :media-dir="mediaDir"
      />

      <p class="tbk-note">
        <PhWarningCircle :size="14" />
        <span>{{ t('cm.tagfetch.portal.bulk.comicsNote') }}</span>
      </p>
    </section>

    <aside class="tbk-panel tbk-sum">
      <h2 class="tbk-head-title">{{ t('cm.tagfetch.portal.bulk.whatWillHappen') }}</h2>

      <p class="tbk-big">
        <b>{{ selectedCount }}</b>
        <span>{{ t('cm.tagfetch.portal.bulk.foldersSelected', { n: selectedCount }) }}</span>
      </p>

      <div class="tbk-scope" role="group" :aria-label="t('cm.tagfetch.scanHint')">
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

      <ul class="tbk-points">
        <li>{{ t('cm.tagfetch.portal.bulk.pointMd5') }}</li>
        <li>{{ t('cm.tagfetch.portal.bulk.pointTagsOnly') }}</li>
        <li>{{ t('cm.tagfetch.portal.bulk.pointVerdict') }}</li>
      </ul>

      <p v-if="stats" class="tbk-stats">
        <span><b>{{ stats.saved }}</b> {{ t('cm.tagfetch.saved') }}</span>
        <span><b>{{ stats.skipped }}</b> {{ t('cm.tagfetch.skipped') }}</span>
        <span><b>{{ stats.errors }}</b> {{ t('cm.tagfetch.errors') }}</span>
      </p>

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

      <p v-if="statusText()" class="tbk-status" :class="{ 'tbk-status--warn': state === 'error' }">
        {{ statusText() }}
      </p>

      <p class="tbk-hint">{{ t('cm.tagfetch.portal.bulk.dockHint') }}</p>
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

      <!-- Only once there is something to look at: an empty wall under the picker
           reads as a broken panel, and the dock already carries the counters. -->
      <AutoResultsGrid v-if="results.length > 0" :results="results" :auto-scroll="autoScroll" />
      <p v-else class="tbk-empty">{{ t('cm.tagfetch.portal.bulk.resultsHint') }}</p>
    </section>
  </div>
</template>

<style scoped>
.tbk {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 380px);
  gap: 16px;
  align-items: start;
  margin-top: 22px;
}

.tbk-panel {
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  background: var(--surface);
}

.tbk-head {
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

/* ── summary aside ── */
.tbk-sum {
  position: sticky;
  top: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tbk-big {
  display: flex;
  align-items: baseline;
  gap: 9px;
}

.tbk-big b {
  font-size: 38px;
  line-height: 1;
  font-weight: 750;
  letter-spacing: -0.04em;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.tbk-big span {
  font-size: 12.5px;
  color: var(--text2);
}

.tbk-scope {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  align-self: flex-start;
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

.tbk-points {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tbk-points li {
  position: relative;
  padding-left: 16px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text2);
}

.tbk-points li::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 6px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--border-light);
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

.tbk-hint {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text2);
}

.tbk-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 14px;
  padding: 9px 11px;
  border: 1px dashed color-mix(in srgb, var(--accent) 32%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  font-size: 11.5px;
  line-height: 1.45;
  color: #f7b955;
}

[data-theme='light'] .tbk-note {
  color: #9a5b00;
}

.tbk-note svg {
  flex: none;
  margin-top: 1px;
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

  .tbk-sum {
    position: static;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tbk-seg,
  .tbk-primary,
  .tbk-ghost {
    transition: none !important;
  }

  .tbk-spin {
    animation-duration: 3s;
  }
}
</style>
