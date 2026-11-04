<script setup lang="ts">
/**
 * AutoScanProgress — progress bar + action buttons for auto-scan.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhPlay,
  PhXCircle,
  PhFloppyDisk,
  PhArrowClockwise,
  PhCircleNotch,
  PhDatabase,
} from '@phosphor-icons/vue'
import type { ScanStats } from './auto-types'

const props = defineProps<{
  stats: ScanStats | null
  status: string
  canStart: boolean
  saving: boolean
}>()

const emit = defineEmits<{
  start: []
  cancel: []
  save: []
  saveFromCache: []
  rescan: []
}>()

const { t } = useI18n()

const percent = computed(() => {
  if (!props.stats || props.stats.totalAll === 0) return 0
  return Math.round((props.stats.index / props.stats.totalAll) * 100)
})

const isScanning = computed(() => props.status === 'scanning')
const isDone = computed(() => props.status === 'done')
const isSaving = computed(() => props.status === 'saving')
const isCancelSaving = computed(() => props.status === 'cancel_saving')
const isReconnecting = computed(() => props.status === 'reconnecting')
const hasFound = computed(() => {
  if (!props.stats) return false
  return props.stats.saved > 0 || props.stats.skipped > 0
})

const SAVED_PREFIX = 'saved:'
const CANCEL_SAVED_PREFIX = 'cancel_saved:'
const CACHE_SAVED_PREFIX = 'cache_saved:'
const CANCEL_SAVE_FAILED = 'cancel_save_failed'

/** Strip a status prefix, returning the 'N/M' tail or '' when absent. */
function counts(prefix: string): string {
  return props.status.startsWith(prefix) ? props.status.slice(prefix.length) : ''
}

const statusText = computed(() => {
  if (isReconnecting.value) return t('cm.tagfetch.reconnecting', 'Reconnecting...')
  if (isScanning.value && props.stats) {
    return `${t('cm.tagfetch.scanning')} ${props.stats.index}/${props.stats.totalAll}`
  }
  const cancelCounts = counts(CANCEL_SAVED_PREFIX)
  if (cancelCounts) return `${t('cm.tagfetch.cancelSaved')}: ${cancelCounts}`
  const cacheCounts = counts(CACHE_SAVED_PREFIX)
  if (cacheCounts) return `${t('cm.tagfetch.savedFromCache')}: ${cacheCounts}`
  if (props.status.startsWith(SAVED_PREFIX)) {
    return `${t('cm.tagfetch.done')}: ${props.status.slice(SAVED_PREFIX.length)}`
  }
  if (props.status === 'no_scanned_paths') return t('cm.tagfetch.noScannedPaths')
  if (props.status === CANCEL_SAVE_FAILED) return t('cm.tagfetch.cancelSaveFailed')
  if (isDone.value) return t('cm.tagfetch.done')
  if (isSaving.value) return t('cm.tagfetch.saving')
  if (isCancelSaving.value) return t('cm.tagfetch.cancelSaving')
  if (props.status === 'error') return props.status
  return ''
})
</script>

<template>
  <div
    class="asp glass-panel"
    :class="{ 'asp--warn': isReconnecting || status === 'error' }"
  >
    <!-- Progress bar + status line. The bar needs stats; the status text does
         NOT — a save-from-cache can run from idle with no scan stats at all,
         and the user must still see what it did. -->
    <div class="asp-progress-wrap">
      <div
        v-if="stats"
        class="asp-progress-bar"
        role="progressbar"
        :aria-valuenow="percent"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div
          class="asp-progress-fill"
          :class="{
            'asp-progress-fill--reconnect': isReconnecting,
            'asp-progress-fill--working': isScanning,
          }"
          :style="{ width: percent + '%' }"
        />
      </div>
      <span v-if="statusText" class="asp-progress-text">{{ statusText }}</span>
    </div>

    <!-- Stats row -->
    <div v-if="stats" class="asp-stats">
      <span class="asp-stat">{{ t('cm.tagfetch.scanning') }}: {{ stats.saved + stats.skipped }}/{{ stats.totalAll }}</span>
      <span v-if="stats.errors > 0" class="asp-stat asp-stat--err">{{ t('cm.tagfetch.errors') }}: {{ stats.errors }}</span>
    </div>

    <!-- Action buttons -->
    <div class="asp-actions">
      <!-- Start -->
      <button
        v-if="!isScanning && !isSaving"
        class="action-btn action-btn-primary"
        type="button"
        :disabled="!canStart"
        @click="emit('start')"
      >
        <PhPlay :size="14" />
        {{ t('cm.tagfetch.startScan') }}
      </button>

      <!-- Cancel (during scan) -->
      <button
        v-if="isScanning"
        class="action-btn"
        type="button"
        @click="emit('cancel')"
      >
        <PhXCircle :size="14" />
        {{ t('cm.tagfetch.cancel') }}
      </button>

      <!-- Cancel & Save (scanning + found) -->
      <button
        v-if="isScanning && hasFound"
        class="action-btn action-btn-primary"
        type="button"
        :disabled="saving"
        @click="emit('save')"
      >
        <PhFloppyDisk :size="14" />
        {{ t('cm.tagfetch.cancelSave') }}
      </button>

      <!-- Save All (done + found) -->
      <button
        v-if="isDone && hasFound"
        class="action-btn action-btn-primary"
        type="button"
        :disabled="saving"
        @click="emit('save')"
      >
        <PhFloppyDisk :size="14" />
        {{ t('cm.tagfetch.saveAll') }}
      </button>

      <!-- Saving spinner -->
      <button v-if="isSaving" class="action-btn" type="button" disabled>
        <PhCircleNotch :size="14" class="asp-spin" />
        {{ t('cm.tagfetch.saving') }}
      </button>

      <!-- Rescan (done) -->
      <button
        v-if="isDone"
        class="action-btn"
        type="button"
        @click="emit('rescan')"
      >
        <PhArrowClockwise :size="14" />
        {{ t('cm.tagfetch.rescan') }}
      </button>

      <!-- Save all from cache (idle/done): every auto-scanned file, including
           ones scanned in earlier sessions. The title carries the in-process
           api_cache caveat so a post-restart 0/N is not read as a bug. -->
      <button
        v-if="!isScanning && !isSaving && !isCancelSaving"
        class="action-btn asp-cache-btn"
        type="button"
        :title="t('cm.tagfetch.cacheHint')"
        @click="emit('saveFromCache')"
      >
        <PhDatabase :size="14" />
        {{ t('cm.tagfetch.saveFromCache') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.asp {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  border-radius: var(--radius-panel);
}

/* Error / reconnect state = an ALERT surface, not the neutral glass fill.
   --glass-bg-warn exists for exactly this and the sibling banners use it
   (TagFetchAutoView:266, TagFetchManualView:793); painting an error in plain
   --glass-bg would read as a normal panel while the scan is actually failing. */
.asp--warn {
  background: var(--glass-bg-warn);
  border-color: color-mix(in srgb, var(--warning) 45%, transparent);
}

.asp-progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.asp-progress-bar {
  width: 100%;
  height: 6px;
  /* Inner control, not a second card: an opaque --surface3 would punch a
     hard hole in the glass and kill the blur. Same 40% wash as
     .fb-toolbar / .fb-breadcrumbs. */
  background: color-mix(in srgb, var(--surface3) 40%, transparent);
  border-radius: var(--radius-chip);
  overflow: hidden;
}

.asp-progress-fill {
  height: 100%;
  background: var(--accent);
  border-radius: var(--radius-chip);
  transition: width 0.3s ease;
}

/* The ONE moving thing on this screen: while a scan is live the fill sweeps
   instead of sitting still, so "running" is legible without reading a number.
   Idle/done keep the flat amber bar. Gated at the bottom of this block. */
.asp-progress-fill--working {
  background: linear-gradient(
    90deg,
    var(--accent) 0%,
    var(--accent-hover) 50%,
    var(--accent) 100%
  );
  background-size: 200% 100%;
  animation: asp-sweep 1.6s linear infinite;
}

@keyframes asp-sweep {
  to { background-position: -200% 0; }
}

.asp-progress-fill--reconnect {
  background: var(--warning);
  animation: asp-pulse 1s ease-in-out infinite;
}

@keyframes asp-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

.asp-progress-text {
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
}

.asp-stats {
  display: flex;
  gap: 12px;
  font-size: 12px;
  color: var(--text2);
}

.asp-stat--err {
  color: var(--danger);
}

.asp-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.asp-spin {
  animation: asp-spin 0.8s linear infinite;
}

@keyframes asp-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .asp-progress-fill,
  .asp-progress-fill--reconnect,
  .asp-progress-fill--working,
  .asp-spin {
    animation: none !important;
    transition: none !important;
  }
}
</style>
