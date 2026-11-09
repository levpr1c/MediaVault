<script setup lang="ts">
/**
 * The results area: a masonry wall, its four states, and the pagination.
 *
 * ── THE WALL IS ABSOLUTE BOXES, NOT CSS COLUMNS ─────────────────────────────
 * `packWall` (see `wall.ts`) hands back one box per post in FEED ORDER, and this
 * template renders `v-for="entry in tiles"` straight off that array. DOM order is
 * therefore the order of the feed, which is the order the reader reads: left to
 * right, then down. CSS columns or a shortest-column packer would deal the cards
 * per column and walk the keyboard down the first column before the second.
 *
 * ── IDLE IS NOT EMPTY ───────────────────────────────────────────────────────
 * `idle` means no tag has been chosen. `ready` with zero posts means the tag was
 * chosen and the sites had nothing. Those are different sentences, and collapsing
 * them into one blank grid is how a page looks broken when it is merely waiting.
 *
 * ── LOADING HAS THE GRID'S OWN GEOMETRY ─────────────────────────────────────
 * Skeleton plates at the same column width and a portrait ratio, so the wall does
 * not jump when the payload lands. No shimmer inside the plates: one pulse on the
 * plate is enough, and it is gated for reduced motion.
 *
 * ── ERROR KEEPS THE SERVER'S WORDS ──────────────────────────────────────────
 * The `error` string is the request's own failure message, shown small under the
 * human sentence: "Could not load posts" alone tells a reader nothing they can act
 * on, and a stack trace tells them nothing they can read.
 */

import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowClockwise, PhCursorClick, PhMagnifyingGlass, PhWarningOctagon } from '@phosphor-icons/vue'

import PostCard from './PostCard.vue'
import { useElementWidth } from '../use-element-width'
import { packWall } from '../wall'
import type { LoadStatus } from '../use-new-search'
import type { NewPost } from '../types'

const props = withDefaults(
  defineProps<{
    status: LoadStatus
    posts: NewPost[]
    error: string | null
    /** How many skeleton plates to draw while loading. */
    skeletons?: number
  }>(),
  { skeletons: 8 },
)

const emit = defineEmits<{ retry: []; open: [index: number]; 'pick-tag': [tag: string] }>()

const { t } = useI18n()

const wallEl = ref<HTMLElement | null>(null)
const wallWidth = useElementWidth(wallEl)

/** One absolute box per post; recomputed when the page or the wall width changes. */
const tiles = computed(() => packWall(props.posts, wallWidth.value))

const wallHeight = computed(() => `${tiles.value.containerHeight}px`)

function boxStyle(index: number): Record<string, string> {
  const box = tiles.value.placements[index]
  if (!box) return { display: 'none' }
  return {
    position: 'absolute',
    width: `${box.width}px`,
    height: `${box.height}px`,
    transform: `translate(${box.x}px, ${box.y}px)`,
  }
}
</script>

<template>
  <div class="nw-results">
    <div v-if="status === 'loading'" class="nw-skeletons" aria-busy="true" data-testid="nw-loading">
      <div v-for="n in skeletons" :key="n" class="nw-skeleton" aria-hidden="true" />
      <p class="nw-state" role="status">
        <span class="nw-state-title">{{ t('mv.new.loading') }}</span>
      </p>
    </div>

    <div v-else-if="status === 'error'" class="nw-state" role="alert" data-testid="nw-error">
      <PhWarningOctagon :size="26" class="nw-state-icon" aria-hidden="true" />
      <span class="nw-state-title">{{ t('mv.new.errorTitle') }}</span>
      <span class="nw-state-sub">{{ t('mv.new.errorSub') }}</span>
      <code v-if="error" class="nw-state-detail">{{ error }}</code>
      <button class="nw-btn" type="button" data-testid="nw-retry" @click="emit('retry')">
        <PhArrowClockwise :size="13" weight="bold" aria-hidden="true" />
        {{ t('mv.new.retry') }}
      </button>
    </div>

    <div v-else-if="status === 'ready' && posts.length === 0" class="nw-state" role="status" data-testid="nw-empty">
      <PhMagnifyingGlass :size="26" class="nw-state-icon" aria-hidden="true" />
      <span class="nw-state-title">{{ t('mv.new.emptyTitle') }}</span>
      <span class="nw-state-sub">{{ t('mv.new.emptySub') }}</span>
    </div>

    <div v-else-if="status === 'idle'" class="nw-state" role="status" data-testid="nw-idle">
      <PhCursorClick :size="26" class="nw-state-icon" aria-hidden="true" />
      <span class="nw-state-title">{{ t('mv.new.idleTitle') }}</span>
      <span class="nw-state-sub">{{ t('mv.new.idleSub') }}</span>
    </div>

    <!-- The wall. `height` comes from the packer, so the absolutely positioned
         tiles still occupy real space in the page flow. -->
    <div
      v-else
      ref="wallEl"
      class="nw-wall"
      data-testid="nw-grid"
      :style="{ height: wallHeight }"
    >
      <div
        v-for="(post, index) in posts"
        :key="`${post.source}:${post.id}`"
        class="nw-slot"
        :style="boxStyle(index)"
        :data-path="`${post.source}:${post.id}`"
      >
        <PostCard :post="post" @open="emit('open', index)" @pick-tag="emit('pick-tag', $event)" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.nw-results {
  min-width: 0;
}

/* The wall itself is position: relative with a height the packer wrote, and every
   slot is absolutely placed inside it. No grid, no columns, no flow: the DOM order
   IS the reading order (see wall.ts). */
.nw-wall {
  position: relative;
  width: 100%;
  min-width: 0;
}

.nw-slot {
  /* Box sizing is the packer's arithmetic talking, so the border must not add to
     it — otherwise every tile is 2px wider than the column it was placed in. */
  box-sizing: border-box;
  top: 0;
  left: 0;
}

/* Loading: the same measure as the wall's narrowest column, so the layout does
   not jump when real cards arrive. */
.nw-skeletons {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 16px;
}

.nw-skeleton {
  aspect-ratio: 4 / 5;
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
  animation: nw-plate 1.5s ease-in-out infinite;
}

/* The four states share one shape: icon, sentence, one line of detail, one
   action. Centred in a band rather than floated, so the page keeps its rhythm
   with the wall absent. */
.nw-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 56px 20px;
  text-align: center;
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
}

/* In the loading branch the status line sits UNDER a grid of plates, so the
   band must not claim the full viewport again. */
.nw-skeletons > .nw-state {
  grid-column: 1 / -1;
  padding: 18px 20px;
  border: 0;
  background: transparent;
}

.nw-state-icon {
  color: var(--text2);
  opacity: 0.75;
}

.nw-state-title {
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.nw-state-sub {
  max-width: 42ch;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text2);
}

.nw-state-detail {
  max-width: 100%;
  padding: 2px 6px;
  border-radius: var(--radius-chip);
  background: var(--surface2);
  font-family: ui-monospace, monospace;
  font-size: 11px;
  color: var(--text2);
  white-space: normal;
  overflow-wrap: anywhere;
}

.nw-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  padding: 6px 12px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-sm);
  background: var(--surface2);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.nw-btn:hover {
  background: var(--surface3);
  border-color: var(--v2c-primary);
}

.nw-btn:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 2px;
}

@keyframes nw-plate {
  0%,
  100% {
    opacity: 0.5;
  }
  50% {
    opacity: 0.9;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nw-skeleton {
    animation: none;
    opacity: 0.65;
  }

  .nw-btn {
    transition: none;
  }
}
</style>
