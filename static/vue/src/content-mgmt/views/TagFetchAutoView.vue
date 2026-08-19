<script setup lang="ts">
import { ref, computed, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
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
    <div class="cm-page-header mb-4">
      <h1 class="cm-page-title">{{ t('cm.tagfetch.auto', 'TagFetch Auto') }}</h1>
    </div>

    <!-- Layout: sidebar + main -->
    <div class="flex gap-4 flex-col lg:flex-row">
      <!-- Sidebar: folder picker + controls -->
      <div class="w-full lg:w-72 shrink-0 flex flex-col gap-3">
        <!-- Scan type toggle -->
        <div class="flex gap-1 rounded-2xl bg-[var(--surface)] border border-[var(--border)] p-1">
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
      <div class="flex-1 min-w-0">
        <AutoResultsGrid
          :results="results"
          :tag-colors="tagColors"
          :auto-scroll="autoScroll"
        />
      </div>
    </div>
  </motion.div>
</template>

<style scoped>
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
  .tf-grain::after { animation: none !important; }
}
</style>
