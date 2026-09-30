<template>
  <article
    class="gv4-tile"
    data-testid="gv4-tile"
    :data-path="item.path"
    tabindex="-1"
    :aria-label="item.name"
    @click="emit('open', item)"
  >
    <div class="gv4-thumb">
      <img
        v-if="!broken"
        :src="thumbUrl"
        :alt="item.name"
        loading="lazy"
        decoding="async"
        @error="broken = true"
      />
      <div v-else class="gv4-broken" data-testid="gv4-broken">
        <PhImageBroken :size="28" aria-hidden="true" />
        <span class="gv4-broken-name">{{ item.name }}</span>
      </div>
      <span v-if="isVideo" class="gv4-badge gv4-badge-video" data-testid="gv4-badge">
        <PhPlay :size="14" weight="fill" aria-hidden="true" />{{ ext.toUpperCase() }}
      </span>
      <span v-else-if="isGif" class="gv4-badge gv4-badge-gif" data-testid="gv4-badge">GIF</span>
    </div>
    <div class="gv4-meta">
      <span class="gv4-name" data-testid="gv4-name">{{ item.name }}</span>
    </div>
    <div v-if="chips.length > 0" class="gv4-chips">
      <span
        v-for="c in chips"
        :key="c.tag"
        class="gv4-chip"
        :data-cat="c.cat"
        :style="chipStyle(catColor(c.cat))"
      >{{ c.tag }}</span>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { PhImageBroken, PhPlay } from '@phosphor-icons/vue'
import { CATEGORY_COLORS, chipStyle } from '@/shared/color'
import type { GalleryItem } from '../../stores/useGallery'
import type { Gv4Tag } from './types'

/* One masonry card. ext-first type badge (legacy gallery.js:383-385, with
 * item.type as fallback), a broken-thumb placeholder that keeps the box
 * height, and up to GV4_CHIP_LIMIT tag chips coloured from the Danbooru
 * `category:tag` prefix (content_search_search.py:325 parses the same
 * split). Chips are non-interactive here — the sidebar owns tag filtering.
 */

const GV4_CHIP_LIMIT = 4
const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'avi', 'mkv']
const UNCATEGORIZED_COLOR = CATEGORY_COLORS.uncategorized ?? '#888888'

const props = defineProps<{ item: GalleryItem }>()

const emit = defineEmits<{ open: [item: GalleryItem] }>()

const broken = ref(false)

const thumbUrl = computed<string>(
  () => '/api/thumbnail?path=' + encodeURIComponent(props.item.path),
)

const ext = computed<string>(() =>
  (props.item.name || '').split('.').pop()?.toLowerCase() ?? '',
)

const isVideo = computed<boolean>(
  () =>
    VIDEO_EXTS.includes(ext.value) ||
    (props.item.type || '').toLowerCase().includes('video'),
)

const isGif = computed<boolean>(() =>
  ext.value === 'gif' || (props.item.type || '').toLowerCase() === 'gif')

const chips = computed<Gv4Tag[]>(() =>
  (props.item.tags || '')
    .split(',')
    .map((raw) => raw.trim())
    .filter(Boolean)
    .slice(0, GV4_CHIP_LIMIT)
    .map((tag) => {
      const at = tag.indexOf(':')
      return at > 0
        ? { tag: tag.slice(at + 1), cat: tag.slice(0, at) }
        : { tag, cat: 'uncategorized' }
    }),
)

function catColor(cat: string): string {
  return CATEGORY_COLORS[cat] ?? UNCATEGORIZED_COLOR
}
</script>

<style scoped>
.gv4-tile {
  display: block;
  background: var(--gv4-surface);
  border-radius: var(--gv4-card-radius);
  box-shadow: var(--gv4-shadow-sm);
  overflow: hidden;
  cursor: pointer;
  transition: box-shadow var(--gv4-transition), transform var(--gv4-transition);
  transition-timing-function: var(--gv4-ease-out);
}
.gv4-tile:hover {
  box-shadow: var(--gv4-shadow-md);
  transform: translateY(-1px);
}
.gv4-tile:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--gv4-accent) 45%, transparent);
}
.gv4-thumb {
  position: relative;
  background: var(--gv4-surface-2);
  aspect-ratio: 3 / 4;
  overflow: hidden;
}
.gv4-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.gv4-broken {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 100%;
  color: var(--gv4-text-2);
}
.gv4-broken-name {
  max-width: 90%;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv4-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: var(--gv4-radius-chip);
  background: color-mix(in srgb, var(--gv4-bg) 78%, transparent);
  color: var(--gv4-text);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.gv4-meta { padding: 12px 16px 0; }
.gv4-name {
  display: block;
  font-size: 12.5px;
  color: var(--gv4-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv4-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 16px 16px;
}
.gv4-chip {
  padding: 2px 10px;
  border: 1px solid transparent;
  border-radius: var(--gv4-radius-chip);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  transition: background var(--gv4-transition);
}
@media (prefers-reduced-motion: reduce) {
  .gv4-tile,
  .gv4-chip {
    animation: none;
    transition: none;
  }
  .gv4-tile:hover {
    transform: none;
  }
}
</style>
