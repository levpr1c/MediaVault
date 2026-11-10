<script setup lang="ts">
/**
 * «Все» — one artist's whole feed, in a sheet over the page.
 *
 * ── WHY AN OVERLAY AND NOT A ROUTE ─────────────────────────────────────────
 * The project bans address-bar state (`use-feeds`' header says why), and a second
 * route would need a server shell, a permission, and a place in the navigation for a
 * view whose only entry point is a button on a card. A sheet is the same page one
 * layer up: closing it returns the reader exactly where they were, with the strip's
 * state intact.
 *
 * ── WHY IT IS NOT A SECOND GALLERY ─────────────────────────────────────────
 * There is no packer here, no masonry, no zoom, no density control and no selection
 * model: a plain CSS grid of the SAME card the old page already had (`PostCard`),
 * paged by the feed's own cursor. The sheet's only job is "show me all of him".
 *
 * ── WHY `PostCard` AND NOT THE STRIP'S THUMB ───────────────────────────────
 * At this size there is room for the facts a glance cannot carry: score, tags, the
 * post's own page. The strip is a preview of this, so the two read as one post seen
 * at two distances — same source badge, same «уже у тебя» mark, same plate.
 */

import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowsClockwise, PhX } from '@phosphor-icons/vue'

import ModalShell from '../../../../shared/modal/ModalShell.vue'
import { useModalMotion } from '../../../../shared/modal/useModalMotion'
import { formatCount, formatDate } from '../format'
import { toSourceErrors } from '../feed-logic'
import { feedPostToNewPost } from '../lightbox'
import type { Feed } from '../types'
import type { FeedRuntime } from '../use-feeds'
import PostCard from './PostCard.vue'
import SourceNotices from './SourceNotices.vue'

const props = defineProps<{
  feed: Feed
  runtime: FeedRuntime
}>()

const emit = defineEmits<{
  close: []
  refresh: []
  'load-more': []
  'open-post': [index: number]
}>()

const { t } = useI18n()
const modalMotion = useModalMotion()

/** One adapter call per post, memoised by the reactive graph rather than by hand. */
const cards = computed(() => (props.runtime.page?.posts ?? []).map(feedPostToNewPost))
const sourceErrors = computed(() => toSourceErrors(props.runtime.page?.per_source))
const canMore = computed<boolean>(() => props.runtime.page?.next_cursor !== null && props.runtime.page !== null)
const total = computed<number>(() => cards.value.length)

const boundaryLine = computed<string>(() => {
  const boundary = props.feed.boundary
  if (boundary.source === 'library' && boundary.post_date !== null) {
    return t('mv.new.feeds.boundaryLibrary', { when: formatDate(boundary.post_date) })
  }
  return t('mv.new.feeds.boundarySource')
})
</script>

<template>
  <Teleport to="body">
    <ModalShell
      overlay-class="nwf-sheet-backdrop"
      panel-class="nwf-sheet"
      :close-on-backdrop="true"
      :close-on-esc="true"
      :lock-scroll="true"
      :dialog-label="feed.label"
      :motion-preset="modalMotion"
      @close="emit('close')"
    >
      <header class="nwf-sheet-head">
        <div class="nwf-sheet-titles">
          <h2 class="nwf-sheet-title" data-testid="nwf-sheet-title">{{ feed.label }}</h2>
          <p class="nwf-sheet-meta">
            <span data-testid="nwf-sheet-boundary" :data-source="feed.boundary.source">{{ boundaryLine }}</span>
            <span class="nwf-sheet-dot" aria-hidden="true">·</span>
            <span>{{ t('mv.new.feeds.localCount', { n: formatCount(feed.local_count) }) }}</span>
            <span v-if="total > 0" class="nwf-sheet-dot" aria-hidden="true">·</span>
            <span v-if="total > 0" data-testid="nwf-sheet-total">
              {{ t('mv.new.feeds.loaded', { n: formatCount(total) }) }}
            </span>
          </p>
        </div>

        <div class="nwf-sheet-actions">
          <button
            class="nwf-sheet-btn"
            type="button"
            data-testid="nwf-sheet-refresh"
            :disabled="runtime.status === 'loading' || runtime.loadingMore"
            :aria-label="t('mv.new.feeds.refresh', { artist: feed.label })"
            :title="t('mv.new.feeds.refresh', { artist: feed.label })"
            @click="emit('refresh')"
          >
            <PhArrowsClockwise :size="14" weight="bold" aria-hidden="true" />
          </button>
          <button
            class="nwf-sheet-btn"
            type="button"
            data-testid="nwf-sheet-close"
            :aria-label="t('mv.new.feeds.closeSheet')"
            :title="t('mv.new.feeds.closeSheet')"
            @click="emit('close')"
          >
            <PhX :size="16" weight="bold" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div class="nwf-sheet-body">
        <SourceNotices :errors="sourceErrors" />

        <p v-if="runtime.status === 'loading'" class="nwf-sheet-line" data-testid="nwf-sheet-loading">
          {{ t('mv.new.feeds.loading') }}
        </p>

        <p v-else-if="runtime.status === 'unavailable'" class="nwf-sheet-line" data-testid="nwf-sheet-unavailable">
          {{ t('mv.new.feeds.unavailable') }}
        </p>

        <div v-else-if="runtime.status === 'error'" class="nwf-sheet-line">
          <span>{{ t('mv.new.feeds.feedError') }}</span>
          <span v-if="runtime.error" class="nwf-sheet-detail">{{ runtime.error }}</span>
          <button class="nwf-sheet-more" type="button" @click="emit('refresh')">{{ t('mv.new.retry') }}</button>
        </div>

        <p v-else-if="total === 0" class="nwf-sheet-line" data-testid="nwf-sheet-empty">
          {{ t('mv.new.feeds.nothingNew') }}
        </p>

        <!--
          `.nw-results` is load-bearing: the SFW sheet in `mediavault/style.css` scopes
          its blur to `html[data-sfw='true'] .nw-results .nw-card[…]`, so this wrapper
          is what makes the shared card obey the mode without a second rule.
        -->
        <div v-else class="nw-results nwf-sheet-grid" data-testid="nwf-sheet-grid">
          <div v-for="(card, index) in cards" :key="`${card.source}:${card.id}`" class="nwf-cell">
            <PostCard
              :post="card"
              :already-local="runtime.page?.posts[index]?.already_local === true"
              :show-score="false"
              @open="emit('open-post', index)"
            />
          </div>
        </div>

        <div v-if="runtime.status === 'ready' && total > 0" class="nwf-sheet-foot">
          <button
            v-if="canMore"
            class="nwf-sheet-more"
            type="button"
            data-testid="nwf-sheet-more"
            :disabled="runtime.loadingMore"
            @click="emit('load-more')"
          >
            {{ runtime.loadingMore ? t('mv.new.feeds.loadingMore') : t('mv.new.feeds.more') }}
          </button>
          <span v-else class="nwf-sheet-end" data-testid="nwf-sheet-end">{{ t('mv.new.feeds.end') }}</span>
        </div>
      </div>
    </ModalShell>
  </Teleport>
</template>

<!-- Unscoped on purpose: `overlay-class` / `panel-class` are applied to elements
     INSIDE `ModalShell`, which a scoped block cannot reach. Every name here is
     `nwf-`-prefixed, so nothing leaks into another surface. -->
<style>
.nwf-sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.72);
}

.nwf-sheet {
  display: flex;
  flex-direction: column;
  width: min(96vw, 1320px);
  height: min(90vh, 900px);
  overflow: hidden;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  color: var(--text);
}

@media (max-width: 599.98px) {
  .nwf-sheet-backdrop {
    padding: 0;
  }

  .nwf-sheet {
    /* 100%, not 100vw: a viewport unit includes the scrollbar and would push a
       horizontal scrollbar onto a phone. The parent is the fixed backdrop. */
    width: 100%;
    height: 100%;
    border-radius: 0;
    border: 0;
  }
}
</style>

<style scoped>
.nwf-sheet-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-shrink: 0;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border);
}

.nwf-sheet-titles {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.nwf-sheet-title {
  font-family: var(--font-display);
  font-size: 17px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.01em;
  color: var(--text);
  overflow-wrap: anywhere;
}

.nwf-sheet-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.nwf-sheet-dot {
  opacity: 0.6;
}

.nwf-sheet-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.nwf-sheet-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition);
}

.nwf-sheet-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.nwf-sheet-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.nwf-sheet-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nwf-sheet-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 18px 22px;
  overscroll-behavior: contain;
}

.nwf-sheet-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding: 12px 14px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text2);
}

.nwf-sheet-detail {
  min-width: 0;
  font-size: 11px;
  overflow-wrap: anywhere;
}

/* The grid. `aspect-ratio` + the card's own 42px foot band as cell padding is the
   whole of the layout: `PostCard` hangs its tag row BELOW its plate (`top: 100%`),
   so a cell that did not reserve that band would have one card's tags printed over
   the next card's plate. No packer, no absolute boxes, no column wrappers. */
.nwf-sheet-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(164px, 1fr));
  gap: 16px;
}

.nwf-cell {
  /* `content-box` on purpose: `aspect-ratio` then describes the PLATE, and the 42px
     band `PostCard` hangs its tag row into is added after it. With the global
     `border-box` the band would be subtracted from the plate's height instead, and a
     "3:4" cell would draw a nearly square card. */
  box-sizing: content-box;
  aspect-ratio: 3 / 4;
  padding-bottom: 42px;
  min-width: 0;
}

.nwf-sheet-foot {
  display: flex;
  justify-content: center;
  padding-top: 4px;
}

.nwf-sheet-more {
  padding: 6px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color var(--transition), color var(--transition);
}

.nwf-sheet-more:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.nwf-sheet-more:disabled {
  opacity: 0.55;
  cursor: default;
}

.nwf-sheet-more:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nwf-sheet-end {
  font-size: 11px;
  color: var(--text2);
}

@media (prefers-reduced-motion: reduce) {
  .nwf-sheet-btn,
  .nwf-sheet-more {
    transition: none;
  }
}
</style>
