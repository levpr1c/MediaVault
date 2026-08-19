<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import { PhMagnifyingGlass, PhFloppyDisk, PhTag, PhXCircle } from '@phosphor-icons/vue'
import { useTilt } from '../../composables/fx/tilt'
import { CATEGORY_COLORS, chipBg } from './categoryColors'

const { t } = useI18n()

export interface TagPanelFile {
  path: string
  rel_path: string
  name: string
}

export interface TagPanelFetchedData {
  r34: string[]
  dan: string[]
  dan_artist: string[]
  dan_character: string[]
  dan_copyright: string[]
  dan_meta: string[]
  dan_general: string[]
  r34_image: string | null
  dan_image: string | null
  db_tags: string
  tag_categories: Record<string, string>
}

const props = defineProps<{
  file: TagPanelFile | null
  fetchedData: TagPanelFetchedData | null
  canTag: boolean
}>()

const emit = defineEmits<{
  fetch: []
  save: [source: 'r34' | 'dan' | 'both']
  clearCache: []
}>()

const DAN_GROUPS: Array<{ key: keyof TagPanelFetchedData; label: string; colorKey: string }> = [
  { key: 'dan_artist', label: 'Artist', colorKey: 'artist' },
  { key: 'dan_character', label: 'Character', colorKey: 'character' },
  { key: 'dan_copyright', label: 'Series', colorKey: 'copyright' },
  { key: 'dan_meta', label: 'Meta', colorKey: 'meta' },
  { key: 'dan_general', label: 'General', colorKey: '' },
]

const activeDanGroups = computed(() =>
  DAN_GROUPS.filter((g) => {
    const val = props.fetchedData?.[g.key]
    return Array.isArray(val) && val.length > 0
  }),
)

const dbTagList = computed(() => {
  const raw = props.fetchedData?.db_tags
  if (!raw) return []
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((tag) => ({ tag, color: props.fetchedData?.tag_categories?.[tag] ?? '' }))
})

function groupColor(colorKey: string): string {
  return CATEGORY_COLORS[colorKey] ?? 'var(--text)'
}

const hasR34 = computed(() => (props.fetchedData?.r34?.length ?? 0) > 0)
const hasDan = computed(() => (props.fetchedData?.dan?.length ?? 0) > 0)
const hasBoth = computed(() => hasR34.value && hasDan.value)

const rootEl = ref<HTMLElement | null>(null)
useTilt(rootEl, { maxDeg: 2, restX: 25, restY: 45 })
</script>

<template>
  <div ref="rootEl" class="flex flex-col gap-4">
    <div class="tf-eyebrow">{{ t('cm.tagfetch.tags') }}</div>
    <div v-if="!file"
      class="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--text2)]">
      {{ t('cm.tagfetch.noFile') }}
    </div>

    <div v-else-if="!fetchedData"
      class="tp-card p-6">
      <div class="mb-3 flex items-center gap-2 text-xs font-semibold text-[var(--text2)]">
        <PhTag :size="14" class="text-[var(--text2)]" />
        {{ t('cm.tagfetch.tags') }}
      </div>
      <p class="text-xs text-[var(--text2)] opacity-60">
        {{ t('cm.tagfetch.notFetched') }} — {{ t('cm.tagfetch.fetchTags') }}
      </p>
    </div>

    <template v-else>
      <!-- Rule34 -->
      <div v-if="hasR34" class="tp-card p-4">
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold text-[var(--text2)]">
          <span class="dot-r34" />
          {{ t('cm.tagfetch.sourceR34') }}
          <span class="text-[10px] opacity-50">({{ fetchedData.r34.length }})</span>
        </div>
        <div class="flex flex-wrap gap-1">
          <span v-for="tag in fetchedData.r34" :key="'r34-' + tag"
            class="inline-block rounded-xl px-2 py-0.5 text-[10px] font-medium leading-tight"
            :style="{ color: 'var(--text)', background: chipBg('') }">
            {{ tag }}
          </span>
        </div>
      </div>

      <!-- Danbooru (grouped) -->
      <div v-if="hasDan" class="tp-card p-4">
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold text-[var(--text2)]">
          <span class="dot-dan" />
          {{ t('cm.tagfetch.sourceDan') }}
          <span class="text-[10px] opacity-50">({{ fetchedData.dan.length }})</span>
        </div>
        <div class="flex flex-col gap-2">
          <div v-for="group in activeDanGroups" :key="group.key">
            <div class="mb-0.5 text-[11px] opacity-70">{{ group.label }}</div>
            <div class="flex flex-wrap gap-1">
              <span v-for="tag in fetchedData[group.key]" :key="group.key + '-' + tag"
                class="inline-block rounded-xl px-2 py-0.5 text-[10px] font-medium leading-tight"
                :style="{ color: groupColor(group.colorKey), background: chipBg(groupColor(group.colorKey)) }">
                {{ tag }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- DB Tags -->
      <div v-if="dbTagList.length > 0" class="tp-card p-4">
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold text-[var(--text2)]">
          <PhTag :size="14" class="text-[var(--text2)]" />
          {{ t('cm.tagfetch.dbTags') }}
          <span class="text-[10px] opacity-50">({{ dbTagList.length }})</span>
        </div>
        <div class="flex flex-wrap gap-1">
          <span v-for="item in dbTagList" :key="'db-' + item.tag"
            class="inline-block rounded-xl px-2 py-0.5 text-[10px] font-medium leading-tight"
            :style="{ color: item.color || 'var(--text)', background: chipBg(item.color) }">
            {{ item.tag }}
          </span>
        </div>
      </div>

      <div v-if="!hasR34 && !hasDan && dbTagList.length === 0"
        class="tp-card p-6 text-xs text-[var(--text2)] opacity-60">
        {{ t('cm.tagfetch.noTagsFound') }}
      </div>

      <!-- Actions -->
      <div v-if="canTag" class="flex flex-wrap items-center gap-2">
        <motion.button class="action-btn" :while-tap="{ scale: 0.97 }" @click="emit('fetch')">
          <PhMagnifyingGlass :size="14" /> {{ t('cm.tagfetch.fetchTags') }}
        </motion.button>
        <motion.button v-if="hasR34" class="action-btn" :while-tap="{ scale: 0.97 }" @click="emit('save', 'r34')">
          <PhFloppyDisk :size="14" /> {{ t('cm.tagfetch.saveR34') }}
        </motion.button>
        <motion.button v-if="hasDan" class="action-btn" :while-tap="{ scale: 0.97 }" @click="emit('save', 'dan')">
          <PhFloppyDisk :size="14" /> {{ t('cm.tagfetch.saveDan') }}
        </motion.button>
        <motion.button v-if="hasBoth" class="action-btn action-btn-primary" :while-tap="{ scale: 0.97 }" @click="emit('save', 'both')">
          <PhFloppyDisk :size="14" /> {{ t('cm.tagfetch.saveBoth') }}
        </motion.button>
        <motion.button class="action-btn danger" :while-tap="{ scale: 0.97 }" @click="emit('clearCache')">
          <PhXCircle :size="14" /> {{ t('cm.tagfetch.clearCache') }}
        </motion.button>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* Glass-morphism card */
.tp-card {
  position: relative;
  overflow: hidden;
  border-radius: var(--radius-card);
  border: 1px solid color-mix(in srgb, var(--text-dim) 25%, transparent);
  background: radial-gradient(600px circle at var(--mx, 25%) var(--my, 50%), var(--accent-glow), transparent 65%), var(--surface);
}

/* Source indicator dots */
.dot-r34 {
  display: inline-block;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 9999px;
  background: var(--success);
}
.dot-dan {
  display: inline-block;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 9999px;
  background: var(--accent);
}
</style>
