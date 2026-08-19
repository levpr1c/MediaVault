<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import type { Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion, AnimatePresence } from 'motion-v'
import { useTilt } from '../../composables/fx/tilt'

const { t } = useI18n()

interface FileItem {
  path: string
  rel_path: string
  name: string
  status?: string
  saved?: boolean
}

interface FetchedData {
  r34: string[]
  dan: string[]
  r34_image?: string
  r34_preview?: string
  dan_image?: string
  dan_preview?: string
  dan_artist?: string[]
  dan_character?: string[]
  dan_copyright?: string[]
  dan_meta?: string[]
  dan_general?: string[]
  db_tags?: string[]
  tag_categories?: Record<string, string[]>
}

interface FileInfo {
  size?: string
  dimensions?: string
  db_tags?: string[]
  tag_categories?: Record<string, string[]>
  error?: string
}

const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'avi', 'mkv']

const props = defineProps<{
  file: FileItem | null
  fetchedData: FetchedData | null
  hoverFile: FileItem | null
}>()

const fileInfo: Ref<FileInfo | null> = ref(null)
const tooltipX = ref(0)
const tooltipY = ref(0)

function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

const isVideo = computed(() => props.file ? VIDEO_EXTS.includes(extOf(props.file.name)) : false)
const mediaUrl = computed(() => props.file ? `/api/media?path=${encodeURIComponent(props.file.path)}` : '')

const r34Thumb = computed(() => props.fetchedData?.r34_image || props.fetchedData?.r34_preview || '')
const danThumb = computed(() => props.fetchedData?.dan_image || props.fetchedData?.dan_preview || '')

const danTagCount = computed(() => {
  const d = props.fetchedData
  if (!d) return 0
  return (d.dan_general?.length ?? 0) + (d.dan_artist?.length ?? 0)
    + (d.dan_character?.length ?? 0) + (d.dan_copyright?.length ?? 0)
    + (d.dan_meta?.length ?? 0)
})

const totalTagCount = computed(() =>
  (props.fetchedData?.r34?.length ?? 0) + danTagCount.value
)

const tooltipFile = computed(() => props.hoverFile)
const tooltipIsVideo = computed(() => props.hoverFile ? VIDEO_EXTS.includes(extOf(props.hoverFile.name)) : false)
const tooltipMediaUrl = computed(() => props.hoverFile ? `/api/media?path=${encodeURIComponent(props.hoverFile.path)}` : '')

const rootEl = ref<HTMLElement | null>(null)
useTilt(rootEl, { maxDeg: 2, restX: 25, restY: 45 })

function onTooltipMove(e: MouseEvent): void {
  tooltipX.value = e.clientX + 16
  tooltipY.value = e.clientY - 8
}

// Fetch fileinfo when file changes
watch(() => props.file?.path, async (absPath) => {
  if (!absPath) { fileInfo.value = null; return }
  try {
    const res = await fetch(`/api/fileinfo?path=${encodeURIComponent(absPath)}`)
    const data = await res.json() as FileInfo
    fileInfo.value = data.error ? null : data
  } catch {
    fileInfo.value = null
  }
}, { immediate: true })
</script>

<template>
  <!-- Main preview area -->
  <div ref="rootEl" class="fvp-root tf-glass tf-glass-lg">
    <div class="tf-eyebrow">{{ t('cm.tagfetch.preview') }}</div>
    <!-- No file state -->
    <div v-if="!file" class="flex h-48 items-center justify-center text-sm text-[var(--text2)]">
      {{ t('cm.tagfetch.noFile') }}
    </div>

    <!-- File preview -->
    <template v-else>
      <!-- Local preview -->
      <div class="mb-3 overflow-hidden rounded-xl bg-[var(--surface2)]">
        <AnimatePresence>
          <motion.img
            v-if="!isVideo && mediaUrl"
            :key="'img-' + mediaUrl"
            :src="mediaUrl"
            :alt="file.name"
            loading="lazy"
            class="block max-h-64 w-full object-contain"
            :initial="{ opacity: 0 }"
            :animate="{ opacity: 1 }"
            :exit="{ opacity: 0 }"
            :transition="{ duration: 0.2 }"
            :reduced-motion="'user'"
          />
          <motion.video
            v-else-if="isVideo && mediaUrl"
            :key="'vid-' + mediaUrl"
            :src="mediaUrl"
            controls
            muted
            class="block max-h-64 w-full"
            :initial="{ opacity: 0 }"
            :animate="{ opacity: 1 }"
            :exit="{ opacity: 0 }"
            :transition="{ duration: 0.2 }"
            :reduced-motion="'user'"
          />
          <div v-else class="flex h-32 items-center justify-center text-sm text-[var(--text2)]">
            {{ t('cm.tagfetch.noImage') }}
          </div>
        </AnimatePresence>
      </div>

      <!-- File metadata -->
      <div v-if="fileInfo" class="mb-3 flex flex-wrap gap-2 text-xs text-[var(--text2)]">
        <span v-if="fileInfo.size" class="rounded-md bg-[var(--surface2)] px-2 py-0.5">{{ fileInfo.size }}</span>
        <span v-if="fileInfo.dimensions" class="rounded-md bg-[var(--surface2)] px-2 py-0.5">{{ fileInfo.dimensions }}</span>
      </div>

      <!-- Fetched thumbnails -->
      <div v-if="r34Thumb || danThumb" class="flex gap-3">
        <div v-if="r34Thumb" class="group relative">
          <img
            :src="r34Thumb"
            alt="Rule34 preview"
            loading="lazy"
            class="h-20 w-20 rounded-xl object-cover transition-transform duration-200 group-hover:scale-110"
          >
          <span class="absolute bottom-1 left-1 rounded bg-[var(--surface3)] px-1.5 py-0.5 text-[10px] text-[var(--text2)]">R34</span>
        </div>
        <div v-if="danThumb" class="group relative">
          <img
            :src="danThumb"
            alt="Danbooru preview"
            loading="lazy"
            class="h-20 w-20 rounded-xl object-cover transition-transform duration-200 group-hover:scale-110"
          >
          <span class="absolute bottom-1 left-1 rounded bg-[var(--surface3)] px-1.5 py-0.5 text-[10px] text-[var(--text2)]">Dan</span>
        </div>
      </div>

      <!-- Tag count -->
      <div v-if="totalTagCount > 0" class="mt-3 text-xs text-[var(--text2)]">
        {{ totalTagCount }} {{ t('cm.tagfetch.tags').toLowerCase() }}
      </div>
    </template>
  </div>

  <!-- Floating tooltip (Teleported to body) -->
  <Teleport to="body">
    <Transition name="tip">
      <div
        v-if="tooltipFile"
        :style="{ left: `${tooltipX}px`, top: `${tooltipY}px` }"
        class="pointer-events-none fixed z-[9999] min-w-[180px] rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[0_8px_32px_rgba(0,0,0,0.4)] backdrop-blur-sm"
        @mousemove="onTooltipMove"
      >
        <img
          v-if="!tooltipIsVideo && tooltipMediaUrl"
          :src="tooltipMediaUrl"
          alt=""
          class="mb-2 block h-[110px] w-[156px] rounded-xl object-cover"
        >
        <div v-else class="mb-2 flex h-[110px] w-[156px] items-center justify-center rounded-xl bg-[var(--surface2)] text-sm text-[var(--text2)]">
          {{ t('cm.tagfetch.preview') }}
        </div>
        <div class="mb-1 truncate text-[13px] font-semibold text-[var(--text)]">{{ tooltipFile.name }}</div>
        <div class="flex justify-between text-[11px]">
          <span
            class="font-medium"
            :class="{
              'text-[var(--success)]': tooltipFile.saved,
              'text-[var(--warning)]': tooltipFile.status === 'found' && !tooltipFile.saved,
              'text-[var(--danger)]': tooltipFile.status === 'not_found',
            }"
          >{{ tooltipFile.status ?? 'unknown' }}</span>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.fvp-root {
  position: relative;
  overflow: hidden;
  padding: 1rem;
}
.tip-enter-active { transition: opacity 0.15s, transform 0.15s; }
.tip-leave-active { transition: opacity 0.1s, transform 0.1s; }
.tip-enter-from, .tip-leave-to { opacity: 0; transform: scale(0.96); }
</style>
