<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import { PhPlay, PhX, PhFloppyDisk, PhWarning, PhArrowCircleRight } from '@phosphor-icons/vue'
import { useTilt } from '../../composables/fx/tilt'
import type { ScanStats } from './auto-types'

const { t } = useI18n()

const props = defineProps<{
  scanning: boolean
  done: boolean
  index: number
  total: number
  stats: ScanStats
  totalAll: number
  canStart: boolean
  isSaving: boolean
}>()

const emit = defineEmits<{
  (e: 'start'): void
  (e: 'cancel'): void
  (e: 'save'): void
}>()

const progressPct = computed(() => {
  if (props.total === 0) return 0
  return Math.round((props.index / props.total) * 100)
})

const statusText = computed(() => {
  if (props.scanning) return `${t('cm.tagfetch.scanning')} ${props.index}/${props.total}…`
  if (props.done) return `${t('cm.tagfetch.done')} — ${props.stats.saved} ${t('cm.tagfetch.saved').toLowerCase()}, ${props.stats.skipped} ${t('cm.tagfetch.skipped').toLowerCase()}, ${props.stats.errors} ${t('cm.tagfetch.errors').toLowerCase()}`
  if (props.totalAll > 0) return `${props.totalAll} ${t('cm.tagfetch.gallery').toLowerCase()}`
  return t('cm.tagfetch.selectAndStart')
})

const foundCount = computed(() => {
  return props.stats.saved
})

const rootEl = ref<HTMLElement | null>(null)
useTilt(rootEl, { maxDeg: 2, restX: 25, restY: 45 })
</script>

<template>
  <div ref="rootEl" class="tf-glass tf-grain p-4 flex flex-col gap-3">
    <!-- Progress bar -->
    <div v-if="scanning || done" class="w-full">
      <div class="relative h-2 rounded-full bg-[var(--surface3)] overflow-hidden">
        <div
          class="absolute inset-y-0 left-0 rounded-full transition-all duration-300"
          :class="done && stats.errors > 0 ? 'bg-[var(--danger)]' : 'bg-[var(--accent)]'"
          :style="{ width: progressPct + '%', boxShadow: '0 0 12px var(--accent-glow)' }"
        />
      </div>
    </div>

    <!-- Stats row -->
    <div class="flex items-center gap-3 flex-wrap text-[12px] font-medium text-[var(--text2)]">
      <span>{{ statusText }}</span>

      <template v-if="scanning || done">
        <span class="inline-flex items-center gap-1 text-[var(--success)]">
          <PhFloppyDisk class="w-3.5 h-3.5" :weight="'fill'" />
          {{ stats.saved }}
        </span>
        <span v-if="stats.skipped > 0" class="inline-flex items-center gap-1 text-[var(--text2)]">
          <PhArrowCircleRight class="w-3.5 h-3.5" />
          {{ stats.skipped }}
        </span>
        <span v-if="stats.errors > 0" class="inline-flex items-center gap-1 text-[var(--danger)]">
          <PhWarning class="w-3.5 h-3.5" :weight="'fill'" />
          {{ stats.errors }}
        </span>
      </template>
    </div>

    <!-- Buttons row -->
    <div class="flex items-center gap-2 flex-wrap">
      <!-- Start -->
      <motion.button
        v-if="!scanning && !done"
        type="button"
        class="action-btn action-btn-primary"
        :disabled="!canStart"
        :while-tap="{ scale: 0.97 }"
        @click="emit('start')"
      >
        <PhPlay class="w-4 h-4" :weight="'fill'" />
        {{ t('cm.tagfetch.autoStart') }}
      </motion.button>

      <!-- Cancel (during scan) -->
      <motion.button
        v-if="scanning"
        type="button"
        class="action-btn danger"
        :while-tap="{ scale: 0.97 }"
        @click="emit('cancel')"
      >
        <PhX class="w-4 h-4" :weight="'bold'" />
        {{ t('cm.tagfetch.cancel') }}
      </motion.button>

      <!-- Cancel & Save (during scan, with results) -->
      <motion.button
        v-if="scanning && foundCount > 0"
        type="button"
        class="action-btn action-btn-primary"
        :while-tap="{ scale: 0.97 }"
        @click="emit('save')"
      >
        <PhFloppyDisk class="w-4 h-4" :weight="'fill'" />
        {{ t('cm.tagfetch.cancelSave') }}
      </motion.button>

      <!-- Save (after scan, with results) -->
      <motion.button
        v-if="done && foundCount > 0"
        type="button"
        class="action-btn action-btn-primary"
        :disabled="isSaving"
        :while-tap="{ scale: 0.97 }"
        @click="emit('save')"
      >
        <PhFloppyDisk class="w-4 h-4" :weight="'fill'" />
        {{ isSaving ? t('cm.tagfetch.saving') : t('cm.tagfetch.saveAll') }}
      </motion.button>

      <!-- Restart (after scan) -->
      <motion.button
        v-if="done"
        type="button"
        class="action-btn"
        :while-tap="{ scale: 0.97 }"
        @click="emit('start')"
      >
        <PhPlay class="w-4 h-4" :weight="'fill'" />
        {{ t('cm.tagfetch.rescan') }}
      </motion.button>
    </div>
  </div>
</template>
