<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion, AnimatePresence } from 'motion-v'
import { PhMagnifyingGlass, PhVideo } from '@phosphor-icons/vue'
import { useTilt } from '../../composables/fx/tilt'
import type { SseProgressEvent } from './auto-types'
import { CATEGORY_COLORS, chipBg } from './categoryColors'

const { t } = useI18n()
const props = defineProps<{
  results: SseProgressEvent[]
  tagColors: Record<string, string>
  autoScroll: boolean
}>()

const cardEls = ref<Array<HTMLElement | null>>([])
for (let i = 0; i < 100; i++) useTilt(computed(() => cardEls.value[i] ?? null), { maxDeg: 5, restX: 25, restY: 45 })
/* ── Tag helpers ── */
const DANBOORU_KEYS: Array<{ key: keyof SseProgressEvent; cat: string }> = [
  { key: 'dan_artist', cat: 'artist' },
  { key: 'dan_character', cat: 'character' },
  { key: 'dan_copyright', cat: 'copyright' },
  { key: 'dan_meta', cat: 'meta' },
  { key: 'dan_general', cat: '' },
]

function getAllTags(r: SseProgressEvent): string[] {
  const tags: string[] = []
  for (const { key } of DANBOORU_KEYS) {
    const arr = r[key]
    if (Array.isArray(arr)) tags.push(...arr)
  }
  if (r.r34_tags) {
    const danSet = new Set(tags)
    for (const t of r.r34_tags) if (!danSet.has(t)) tags.push(t)
  }
  return tags
}

function getPreviewTags(r: SseProgressEvent, limit = 10): Array<{ tag: string; color: string }> {
  const out: Array<{ tag: string; color: string }> = []
  for (const { key, cat } of DANBOORU_KEYS) {
    const arr = r[key]
    if (!Array.isArray(arr)) continue
    for (const t of arr) {
      if (out.length >= limit) return out
      out.push({ tag: t, color: props.tagColors[t] || CATEGORY_COLORS[cat] || '' })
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
  if (r.status === 'ok') return { text: `${r.found ?? 0} tags`, cls: 'arg-badge-ok' }
  if (r.status === 'no_tags') return { text: 'No tags', cls: 'arg-badge-skip' }
  const reasons: Record<string, string> = {
    not_found: 'Not found', has_tags: 'Has tags',
    no_tags_found: 'No tags found', already_scanned: 'Already scanned',
  }
  return { text: reasons[r.reason ?? ''] || 'Skipped', cls: 'arg-badge-skip' }
}

/* ── Lightbox ── */
function openLightbox(r: SseProgressEvent) {
  if (!r.path || !window.Lb) return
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
watch(() => props.results.length, () => {
  if (props.autoScroll) {
    nextTick(() => {
      const el = gridRef.value
      if (el) el.scrollTop = el.scrollHeight
    })
  }
})
</script>

<template>
  <div
    id="auto-results-grid"
    class="grid gap-3 auto-rows-max overflow-y-auto max-h-[65vh] pr-1"
    :class="results.length > 0 ? 'grid-cols-[repeat(auto-fill,minmax(340px,1fr))]' : ''"
  >
    <div class="col-span-full"><span class="tf-eyebrow">{{ t('cm.tagfetch.results') }}</span></div>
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
        :ref="(el) => { cardEls[idx] = el as HTMLElement | null }"
        class="arg-card group"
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
          <span class="arg-badge" :class="statusBadge(r).cls">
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
            :style="{ color: color || 'var(--text2)', background: chipBg(color) }"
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
          <span v-if="(r.dan_artist?.length ?? 0) > 0" :style="{ color: CATEGORY_COLORS.artist }">
            {{ r.dan_artist!.slice(0, 2).join(', ') }}
          </span>
          <span v-if="(r.dan_copyright?.length ?? 0) > 0" :style="{ color: CATEGORY_COLORS.copyright }">
            {{ r.dan_copyright!.slice(0, 2).join(', ') }}
          </span>
        </div>
      </div>
      </motion.div>
    </AnimatePresence>
  </div>
</template>

<style scoped>
.arg-card {
  position: relative;
  display: flex;
  gap: 0.75rem;
  padding: 0.75rem;
  border-radius: var(--radius-card);
  background: radial-gradient(600px circle at var(--mx, 25%) var(--my, 50%), var(--accent-glow), transparent 65%), var(--surface);
  border: 1px solid color-mix(in srgb, var(--text-dim) 25%, transparent);
  cursor: pointer;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.arg-card:hover {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent-glow), 0 8px 24px -8px var(--accent-glow);
}

.arg-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.6875rem;
  font-weight: 500;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
}
.arg-badge-ok {
  background: color-mix(in srgb, var(--success) 20%, transparent);
  color: var(--success);
}
.arg-badge-skip {
  background: color-mix(in srgb, var(--text-dim) 15%, transparent);
  color: var(--text-dim);
}
</style>
