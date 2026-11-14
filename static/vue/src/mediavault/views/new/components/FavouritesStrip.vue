<script setup lang="ts">
/**
 * The saved favourites, as one small strip above the wall.
 *
 * ── WHAT THIS REPLACED ─────────────────────────────────────────────────────
 * The previous page was a LIST of one card per favourite, and each card fetched
 * its own posts: several hundred artist rows meant the list expander «Показать все
 * ленты (437)» existed only to mount more cards, and pressing it fired hundreds of
 * requests. The owner called it useless. So the list is gone, the per-card fetch is
 * gone with it, and what is left is the one thing a favourite is actually good for
 * on this page: a shortcut into the selection.
 *
 * ── ONE CLICK ADDS, AND NOTHING IS FETCHED ─────────────────────────────────
 * A press emits the tag; the page adds it to the URL selection, and the wall makes
 * ONE request for everything selected. A favourite is therefore exactly as cheap as
 * a chip in the picker — which is the whole reason the strip can exist.
 *
 * ── IT IS BOUNDED AND IT HAS NO EXPANDER ──────────────────────────────────
 * `FAVOURITE_STRIP_LIMIT` rows, one line, no «show all». A strip that can grow to
 * 437 chips is a second list wearing a strip's clothes; the picker is where a
 * reader who wants the long tail goes, and there a search narrows it first.
 */

import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhStar } from '@phosphor-icons/vue'

import { FAVOURITE_STRIP_LIMIT } from '../wall-logic'
import type { SavedFeed } from '../types'

const props = defineProps<{
  feeds: readonly SavedFeed[]
  selected: readonly string[]
}>()

const emit = defineEmits<{ pick: [tag: string] }>()

const { t } = useI18n()

/** The head of the list the server sent — pinned first, then by local count. */
const shown = computed<SavedFeed[]>(() => props.feeds.slice(0, FAVOURITE_STRIP_LIMIT))

function label(tag: string): string {
  return tag.replace(/_/g, ' ').replace(/&#0?39;/g, "'")
}
</script>

<template>
  <div v-if="shown.length > 0" class="nww-fav" data-testid="nww-fav-strip">
    <span class="nww-fav-label">
      <PhStar :size="11" weight="fill" aria-hidden="true" />
      {{ t('mv.wall.favourites') }}
    </span>
    <div class="nww-fav-row" role="group" :aria-label="t('mv.wall.favourites')">
      <button
        v-for="feed in shown"
        :key="feed.tag"
        class="nww-fav-chip"
        type="button"
        data-testid="nww-fav"
        :data-tag="feed.tag"
        :data-kind="feed.kind"
        :aria-pressed="selected.includes(feed.tag)"
        :title="t('mv.wall.favouriteAdd', { tag: feed.tag })"
        @click="emit('pick', feed.tag)"
      >
        {{ label(feed.tag) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* One line, and it scrolls sideways when the viewport is narrower than the strip:
   wrapping a shortcut row into three rows pushes the wall itself below the fold. */
.nww-fav {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.nww-fav-label {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text2);
}

.nww-fav-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding-bottom: 2px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
  overscroll-behavior-x: contain;
}

.nww-fav-chip {
  flex: 0 0 auto;
  height: 24px;
  max-width: 190px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface);
  color: var(--text2);
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition:
    border-color var(--transition),
    color var(--transition),
    background var(--transition);
}

.nww-fav-chip:hover {
  border-color: var(--border-light);
  color: var(--text);
}

.nww-fav-chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Already selected: the press would be a no-op, and the chip says why it is dim. */
.nww-fav-chip[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-glow);
  color: var(--text);
}

@media (max-width: 599.98px) {
  .nww-fav-label {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nww-fav-chip {
    transition: none;
  }
}
</style>
