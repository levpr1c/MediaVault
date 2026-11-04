<script setup lang="ts">
/**
 * The results area, and its four states.
 *
 * ── IDLE IS NOT EMPTY ───────────────────────────────────────────────────────
 * `idle` means no tag has been chosen. `ready` with zero posts means the tag was
 * chosen and the sites had nothing. Those are different sentences, and collapsing
 * them into one blank grid is how a page looks broken when it is merely waiting.
 *
 * ── LOADING HAS THE GRID'S OWN GEOMETRY ─────────────────────────────────────
 * Eight skeleton plates at the same column width and aspect as a real card, so
 * the grid does not jump when the payload lands. No shimmer inside the plates:
 * one pulse on the plate is enough, and it is gated for reduced motion.
 *
 * ── ERROR KEEPS THE SERVER'S WORDS ──────────────────────────────────────────
 * The `error` string is the request's own failure message. It is shown small,
 * under the human sentence, because "Could not load posts" alone tells a reader
 * nothing they can act on and a stack trace tells them nothing they can read.
 */

import { useI18n } from 'vue-i18n'
import { PhArrowClockwise, PhCursorClick, PhMagnifyingGlass, PhWarningOctagon } from '@phosphor-icons/vue'

import PostCard from './PostCard.vue'
import type { LoadStatus } from '../use-new-search'
import type { NewPost } from '../types'

withDefaults(
  defineProps<{
    status: LoadStatus
    posts: NewPost[]
    error: string | null
    /** How many skeleton plates to draw while loading. */
    skeletons?: number
  }>(),
  { skeletons: 8 },
)

const emit = defineEmits<{ retry: [] }>()

const { t } = useI18n()
</script>

<template>
  <div class="nw-results">
    <div v-if="status === 'loading'" class="nw-grid" aria-busy="true" data-testid="nw-loading">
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

    <div v-else class="nw-grid" data-testid="nw-grid">
      <PostCard v-for="post in posts" :key="`${post.source}:${post.id}`" :post="post" />
    </div>
  </div>
</template>

<style scoped>
.nw-results {
  min-width: 0;
}

/* Auto-fill, never a fixed column count: the rail is fixed but the window is
   not, and the project's responsive rule is media queries / auto-fill, never a
   JS width read. 190px is the gallery's S-density floor, so a card is never
   narrower than a card in the wall. */
.nw-grid {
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
   with the grid absent. */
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
.nw-grid > .nw-state {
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
