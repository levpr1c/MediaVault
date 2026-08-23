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
const isReconnecting = computed(() => props.status === 'reconnecting')
const hasFound = computed(() => {
  if (!props.stats) return false
  return props.stats.saved > 0 || props.stats.skipped > 0
})

const statusText = computed(() => {
  if (isReconnecting.value) return t('cm.tagfetch.reconnecting', 'Reconnecting...')
  if (isScanning.value && props.stats) {
    return `${t('cm.tagfetch.scanning')} ${props.stats.index}/${props.stats.totalAll}`
  }
  if (isDone.value) return t('cm.tagfetch.done')
  if (isSaving.value) return t('cm.tagfetch.saving')
  if (props.status === 'error') return props.status
  return ''
})
</script>

<template>
  <div class="asp">
    <!-- Progress bar -->
    <div v-if="stats" class="asp-progress-wrap">
      <div class="asp-progress-bar">
        <div
          class="asp-progress-fill"
          :class="{ 'asp-progress-fill--reconnect': isReconnecting }"
          :style="{ width: percent + '%' }"
        />
      </div>
      <span class="asp-progress-text">{{ statusText }}</span>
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
    </div>
  </div>
</template>

<style scoped>
.asp {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px; /* panel scale */
}

.asp-progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.asp-progress-bar {
  width: 100%;
  height: 6px;
  background: var(--surface3);
  border-radius: 999px; /* pill */
  overflow: hidden;
}

.asp-progress-fill {
  height: 100%;
  background: var(--accent);
  border-radius: 999px; /* pill */
  transition: width 0.3s ease;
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
  .asp-spin {
    animation: none !important;
    transition: none !important;
  }
}
</style>
