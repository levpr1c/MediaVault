<script setup lang="ts">
import { ref, computed, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import { useTilt } from '../composables/fx/tilt'
import AutoFolderPicker from '../components/tagfetch/AutoFolderPicker.vue'
import AutoScanProgress from '../components/tagfetch/AutoScanProgress.vue'
import AutoResultsGrid from '../components/tagfetch/AutoResultsGrid.vue'
import { useAutoScan } from '../components/tagfetch/useAutoScan'

const { t } = useI18n()

/* ── Settings ── */
const mediaDir = ref('')

/* ── Folder picker ── */
const selectedDirs = ref<string[]>([])

/* ── Scan type ── */
const scanType = ref<'gallery' | 'comics'>('gallery')
const autoScroll = ref(true)

/* ── Scan composable ── */
const {
  scanning,
  done,
  currentIndex,
  totalFiles,
  totalAll,
  results,
  stats,
  tagColors,
  isSaving,
  startScan,
  cancelScan,
  handleSave,
} = useAutoScan({ selectedDirs, mediaDir, scanType })

/* ── Computed ── */
const canStart = computed(() => selectedDirs.value.length > 0 && !scanning.value)

const sidebarEl = ref<HTMLElement | null>(null)
useTilt(sidebarEl, { maxDeg: 2, restX: 25, restY: 45 })

/* ── Init: load media_dir ── */
async function loadSettings() {
  try {
    const res = await fetch('/api/settings')
    if (res.ok) {
      const data = await res.json()
      mediaDir.value = data.media_dir ?? ''
    }
  } catch {
    /* settings load failed */
  }
}

loadSettings()

/* ── Cleanup on unmount ── */
onUnmounted(() => {
  cancelScan()
})
</script>

<template>
  <motion.div
    class="flex flex-col h-full relative tf-grain"
    :initial="{ opacity: 0, y: 8 }"
    :animate="{ opacity: 1, y: 0 }"
    :transition="{ duration: 0.25 }"
    :reduced-motion="'user'"
  >
    <!-- Header -->
    <div class="cm-page-header">
      <h1 class="cm-page-title">{{ t('cm.tagfetch.auto', 'TagFetch Auto') }}</h1>
    </div>

    <!-- Layout: sidebar + main -->
    <div class="flex gap-3 flex-col lg:flex-row">
      <!-- Sidebar: folder picker + controls -->
      <div ref="sidebarEl" class="tf-glass w-full lg:w-72 shrink-0 flex flex-col gap-3 p-3">
        <!-- Scan type toggle -->
        <div class="tf-glass flex gap-1 p-1">
          <button
            type="button"
            class="flex-1 text-[12px] font-semibold py-2 rounded-xl transition-colors"
            :class="scanType === 'gallery'
              ? 'bg-[var(--accent)] text-white'
              : 'text-[var(--text2)] hover:text-[var(--text)]'"
            @click="scanType = 'gallery'"
          >
            {{ t('cm.tagfetch.gallery') }}
          </button>
          <button
            type="button"
            class="flex-1 text-[12px] font-semibold py-2 rounded-xl transition-colors"
            :class="scanType === 'comics'
              ? 'bg-[var(--accent)] text-white'
              : 'text-[var(--text2)] hover:text-[var(--text)]'"
            @click="scanType = 'comics'"
          >
            {{ t('cm.tagfetch.comics') }}
          </button>
        </div>

        <!-- Folder picker -->
        <AutoFolderPicker
          v-if="mediaDir"
          :media-dir="mediaDir"
          :disabled="scanning"
          @update:model-value="selectedDirs = $event"
        />

        <!-- Progress -->
        <AutoScanProgress
          :scanning="scanning"
          :done="done"
          :index="currentIndex"
          :total="totalFiles"
          :stats="stats"
          :total-all="totalAll"
          :can-start="canStart"
          :is-saving="isSaving"
          @start="startScan"
          @cancel="cancelScan"
          @save="handleSave"
        />

        <!-- Auto-scroll toggle -->
        <label
          v-if="results.length > 0"
          class="flex items-center gap-2 px-3 py-2 rounded-xl text-[12px] font-medium text-[var(--text2)] cursor-pointer select-none hover:bg-[var(--surface2)] transition-colors"
        >
          <input
            type="checkbox"
            v-model="autoScroll"
            class="w-3.5 h-3.5 accent-[var(--accent)]"
          />
          {{ t('cm.tagfetch.autoScroll') }}
        </label>
      </div>

      <!-- Main: results grid -->
      <div class="flex-1 min-w-0 tf-glass tf-glass-lg p-3">
        <AutoResultsGrid
          :results="results"
          :tag-colors="tagColors"
          :auto-scroll="autoScroll"
        />
      </div>
    </div>
  </motion.div>
</template>

