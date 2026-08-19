<script setup lang="ts">
import { computed, nextTick, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion, AnimatePresence } from 'motion-v'
import { PhImage, PhWarningCircle, PhXCircle, PhMagnifyingGlass, PhVideo } from '@phosphor-icons/vue'
import type { SseProgressEvent } from './auto-types'

const { t } = useI18n()

const props = defineProps<{
  results: SseProgressEvent[]
  tagColors: Record<string, string>
  autoScroll: boolean
}>()

/* ── Tag helpers ── */
const CATEGORY_META: Array<{ key: keyof SseProgressEvent; label: string; colorVar: string }> = [
  { key: 'dan_artist', label: 'Artist', colorVar: '#ff4444' },
  { key: 'dan_character', label: 'Character', colorVar: '#44cc44' },
  { key: 'dan_copyright', label: 'Series', colorVar: '#4488ff' },
  { key: 'dan_meta', label: 'Meta', colorVar: '#999' },
  { key: 'dan_general', label: 'General', colorVar: '' },
]

function getAllTags(r: SseProgressEvent): string[] {
  const tags: string[] = []
  for (const cat of CATEGORY_META) {
    const arr = r[cat.key]
    if (Array.isArray(arr)) tags.push(...arr)
  }
  if (r.r34_tags) {
    const danSet = new Set(tags)
    for (const t of r.r34_tags) {
      if (!danSet.has(t)) tags.push(t)
    }
  }
  return tags
}

function getPreviewTags(r: SseProgressEvent, limit = 10): Array<{ tag: string; color: string }> {
  const out: Array<{ tag: string; color: string }> = []
  for (const cat of CATEGORY_META) {
    const arr = r[cat.key]
    if (!Array.isArray(arr)) continue
    for (const t of arr) {
      if (out.length >= limit) return out
      out.push({ tag: t, color: props.tagColors[t] || cat.colorVar })
    }
  }
  if (r.r34_tags && out.length < limit) {
    const seen = new Set(out.map((x) => x.tag))
    for (const t of r.r34_tags) {
      if (out.length >= limit) break
      if (!seen.has(t)) out.push({ tag: t, color: props.tagColors[t] || '' })
    }
  }
  return out
}

/* ── Media helpers ── */
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'avi', 'mkv'])

function isVideo(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return VIDEO_EXTS.has(ext)
}

function thumbUrl(path: string): string {
  return `/api/thumbnail?path=${encodeURIComponent(path)}`
}

/* ── Status helpers ── */
function statusBadge(r: SseProgressEvent): { text: string; cls: string } {
  if (r.status === 'ok') return { text: `${r.found ?? 0} tags`, cls: 'bg-emerald-500/15 text-emerald-400' }
  if (r.status === 'no_tags') return { text: 'No tags', cls: 'bg-zinc-500/15 text-zinc-400' }
  // skip
  const reasons: Record<string, string> = {
    not_found: 'Not found',
    has_tags: 'Has tags',
    no_tags_found: 'No tags found',
    already_scanned: 'Already scanned',
  }
  return { text: reasons[r.reason ?? ''] || 'Skipped', cls: 'bg-zinc-500/15 text-zinc-400' }
}

/* ── Lightbox ── */
function openLightbox(r: SseProgressEvent) {
  if (!r.path || !window.Lb) return
  const allTags = getAllTags(r)

  const lbFile = {
    path: r.path,
    name: r.name || '',
    tags: allTags.join(', '),
    width: r.width || undefined,
    height: r.height || undefined,
  }

  const idx = props.results.findIndex((x) => x.path === r.path)
  window.Lb.open(idx >= 0 ? idx : 0, props.results.map((x) => ({
    path: x.path ?? '',
    name: x.name ?? '',
    tags: getAllTags(x).join(', '),
    width: x.width || undefined,
    height: x.height || undefined,
  })), {
    prefix: 'auto',
    tagPanel: true,
    readonly: true,
  })
}

/* ── Auto-scroll ── */
const gridRef = computed(() => document.getElementById('auto-results-grid'))

watch(
  () => props.results.length,
  () => {
    if (props.autoScroll) {
      nextTick(() => {
        const el = gridRef.value
        if (el) el.scrollTop = el.scrollHeight
      })
    }
  },
)
</script>

<template>
  <div
    id="auto-results-grid"
    class="grid gap-3 auto-rows-max overflow-y-auto max-h-[65vh] pr-1"
    :class="results.length > 0 ? 'grid-cols-[repeat(auto-fill,minmax(340px,1fr))]' : ''"
  >
    <!-- Empty state -->
    <div
      v-if="results.length === 0"
      class="col-span-full flex flex-col items-center justify-center py-12 text-[var(--text2)]"
    >
      <PhMagnifyingGlass class="w-10 h-10 mb-3 opacity-30" />
      <p class="text-sm">{{ t('cm.tagfetch.resultsHint') }}</p>
    </div>

    <!-- Result cards -->
    <AnimatePresence>
      <motion.div
        v-for="(r, idx) in results"
        :key="r.path"
        class="group relative flex gap-3 rounded-2xl bg-[var(--surface)] border border-[var(--border)] p-3 cursor-pointer transition-all duration-200 hover:border-[var(--accent)] hover:shadow-lg hover:shadow-[var(--accent-glow)]"
        :initial="{ opacity: 0, y: 8 }"
        :animate="{ opacity: 1, y: 0 }"
        :transition="{ duration: 0.2, delay: idx * 0.03 }"
        :reduced-motion="'user'"
        @click="openLightbox(r)"
      >
      <!-- Thumbnail -->
      <div class="relative w-24 h-24 shrink-0 rounded-xl overflow-hidden bg-[var(--surface2)]">
        <img
          v-if="r.path && !isVideo(r.name || '')"
          :src="thumbUrl(r.path)"
          :alt="r.name || ''"
          loading="lazy"
          class="w-full h-full object-cover"
          @error="($event.target as HTMLImageElement).style.display = 'none'"
        />
        <div
          v-else
          class="w-full h-full flex items-center justify-center"
        >
          <PhVideo class="w-6 h-6 text-[var(--text2)]" :weight="'fill'" />
        </div>
        <!-- Video badge -->
        <span
          v-if="isVideo(r.name || '')"
          class="absolute bottom-1 right-1 bg-black/60 text-white text-[10px] px-1.5 py-0.5 rounded-md font-medium"
        >
          {{ t('cm.tagfetch.video') }}
        </span>
      </div>

      <!-- Info -->
      <div class="flex-1 min-w-0 flex flex-col gap-1.5">
        <!-- Filename -->
        <p class="text-[13px] font-semibold text-[var(--text)] truncate" :title="r.name || ''">
          {{ r.name }}
        </p>

        <!-- Status badge -->
        <div class="flex items-center gap-2">
          <span
            class="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full"
            :class="statusBadge(r).cls"
          >
            {{ statusBadge(r).text }}
          </span>
          <span v-if="r.width && r.height" class="text-[11px] text-[var(--text2)]">
            {{ r.width }}×{{ r.height }}
          </span>
        </div>

        <!-- Tags preview -->
        <div v-if="r.status === 'ok'" class="flex flex-wrap gap-1 mt-0.5">
          <span
            v-for="({ tag, color }, i) in getPreviewTags(r)"
            :key="i"
            class="text-[10px] font-medium px-1.5 py-0.5 rounded-xl leading-tight"
            :style="color ? { color, background: color + '18' } : { color: 'var(--text2)', background: 'var(--surface3)' }"
          >
            {{ tag }}
          </span>
          <span
            v-if="getAllTags(r).length > 10"
            class="text-[10px] text-[var(--text2)] px-1 py-0.5"
          >
            +{{ getAllTags(r).length - 10 }}
          </span>
        </div>

        <!-- Source info (for ok status) -->
        <div v-if="r.status === 'ok'" class="flex items-center gap-2 text-[11px] text-[var(--text2)]">
          <span v-if="(r.dan_artist?.length ?? 0) > 0" class="text-[#ff4444]">
            {{ r.dan_artist!.slice(0, 2).join(', ') }}
          </span>
          <span v-if="(r.dan_copyright?.length ?? 0) > 0" class="text-[#4488ff]">
            {{ r.dan_copyright!.slice(0, 2).join(', ') }}
          </span>
        </div>
      </div>
      </motion.div>
    </AnimatePresence>
  </div>
</template>
