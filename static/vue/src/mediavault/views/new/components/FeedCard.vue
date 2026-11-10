<script setup lang="ts">
/**
 * One artist's feed.
 *
 * ── THE COMPOSITION ─────────────────────────────────────────────────────────
 * A rail on the left (who, how many, where the cut-off came from, and what you can
 * do) and a preview strip on the right. The strip is the answer and the rail is the
 * claim that produced it, side by side — the old page printed its watermark above a
 * wall of someone else's cards, and a reader had to hold one in their head while
 * looking at the other. Here the two are always visible together, and every card's
 * strip starts at the same x, so scanning the list is scanning one column of art.
 *
 * ── EVERY STATE IS A SENTENCE, NOT A SPINNER ───────────────────────────────
 * Five bodies, five different sentences:
 *   idle / loading  → neutral placeholder boxes (static: no pulse, nothing to gate)
 *   ready + posts   → the strip
 *   ready + nothing → «новых артов нет» (the artist published nothing since the cut)
 *   unavailable     → one plain line: new posts cannot be loaded yet
 *   error           → the message, plus one retry button
 * A spinner that spins forever is the failure mode this page was rebuilt to avoid: a
 * card must never look busy about a request that is never going to be answered.
 *
 * ── WHY THE CARD OBSERVES ITSELF ───────────────────────────────────────────
 * «первые 5 карточек сразу, остальные по скроллу». The first five are eager (the
 * view says so), the rest ask the moment they come within 320px of the viewport. The
 * observer lives here because the card IS the unit of loading; a page-level observer
 * would need a registry of card refs to answer the same question. `IntersectionObserver`
 * is guarded for the test environment (happy-dom has none), where the fallback is to
 * ask immediately — never to stay silent.
 *
 * ── WHY THE CARD RE-ASKS ON A SOURCE CHANGE ────────────────────────────────
 * The pill row applies to every feed, so a change invalidates every card's answer.
 * The composable resets its slots; this watcher is what makes a card that is ALREADY
 * on screen ask again — an observer alone would not fire, because the card never
 * left the viewport.
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowsClockwise,
  PhArrowRight,
  PhClockCounterClockwise,
  PhMinus,
  PhPushPin,
} from '@phosphor-icons/vue'

import { formatCount, formatDate } from '../format'
import { STRIP_LIMIT, stripPosts, toSourceErrors } from '../feed-logic'
import type { Feed } from '../types'
import type { FeedRuntime } from '../use-feeds'
import FeedThumb from './FeedThumb.vue'
import SourceNotices from './SourceNotices.vue'

const props = defineProps<{
  feed: Feed
  runtime: FeedRuntime
  /** One of the first cards: load without waiting to be scrolled to. */
  eager: boolean
  /** Joined source set. A change means "ask again", even while still in view. */
  sourcesKey: string
}>()

const emit = defineEmits<{
  'need-load': []
  refresh: []
  'open-all': []
  remove: []
  'open-post': [index: number]
}>()

const { t } = useI18n()

const root = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

function request(): void {
  emit('need-load')
}

onMounted(() => {
  // No observer in this environment: asking is always better than never asking.
  if (props.eager || typeof IntersectionObserver === 'undefined') {
    request()
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) request()
    },
    // A third of a screen of runway: the strip is decoded by the time it is looked at,
    // and the request starts before the card is on screen rather than after.
    { rootMargin: '320px 0px' },
  )
  if (root.value !== null) observer.observe(root.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

watch(
  () => props.sourcesKey,
  () => request(),
)

const loading = computed<boolean>(() => props.runtime.status === 'loading' || props.runtime.status === 'idle')
const posts = computed(() => stripPosts(props.runtime.page?.posts ?? [], STRIP_LIMIT))
const hasPosts = computed<boolean>(() => posts.value.length > 0)
const sourceErrors = computed(() => toSourceErrors(props.runtime.page?.per_source))

/**
 * The boundary, in the two shapes it can honestly take.
 *
 * `library` → the newest POST of this artist that is already on disk. A date the
 * server did not use is never printed, and `dated_count < local_count` is stated
 * rather than hidden: a cut-off standing on 1 of 12 files is a thinner claim than
 * one standing on 12 of 12, and the reader is the person who can act on that.
 *
 * `none` → no downloaded file of this artist carries a post date, so there is no
 * cut-off at all. The network layer then uses the newest post it finds as the
 * reference, and the card SAYS «граница по источнику» instead of inventing a date.
 */
const boundaryLine = computed<string>(() => {
  const boundary = props.feed.boundary
  if (boundary.source === 'library' && boundary.post_date !== null) {
    return t('mv.new.feeds.boundaryLibrary', { when: formatDate(boundary.post_date) })
  }
  return t('mv.new.feeds.boundarySource')
})

const evidence = computed<string>(() => {
  const feed = props.feed
  if (feed.boundary.source !== 'library') return ''
  if (feed.dated_count >= feed.local_count || feed.dated_count === 0) return ''
  return t('mv.new.feeds.boundaryEvidence', { dated: feed.dated_count, total: feed.local_count })
})

/** Placeholder boxes while the answer is on its way. Static, so there is nothing to gate. */
const SKELETON = 6
</script>

<template>
  <article
    ref="root"
    class="nwf-card"
    data-testid="nwf-card"
    :data-tag="feed.tag"
    :data-pinned="feed.pinned ? 'true' : undefined"
    :data-status="runtime.status"
    :aria-busy="runtime.status === 'loading' || runtime.loadingMore ? 'true' : undefined"
  >
    <div class="nwf-rail">
      <h2 class="nwf-artist" data-testid="nwf-artist" :title="feed.tag">{{ feed.label }}</h2>

      <p class="nwf-counts">
        <span class="nwf-count" data-testid="nwf-local">
          {{ t('mv.new.feeds.localCount', { n: formatCount(feed.local_count) }) }}
        </span>
        <span v-if="feed.pinned" class="nwf-pinned" data-testid="nwf-pinned">
          <PhPushPin :size="9" weight="fill" aria-hidden="true" />
          {{ t('mv.new.feeds.pinned') }}
        </span>
      </p>

      <p class="nwf-boundary" data-testid="nwf-boundary" :data-source="feed.boundary.source">
        <PhClockCounterClockwise :size="11" class="nwf-boundary-icon" aria-hidden="true" />
        <span class="nwf-boundary-text">{{ boundaryLine }}</span>
      </p>
      <p v-if="evidence !== ''" class="nwf-evidence" data-testid="nwf-boundary-evidence">{{ evidence }}</p>

      <div class="nwf-actions">
        <button
          class="nwf-btn"
          type="button"
          data-testid="nwf-refresh"
          :disabled="runtime.status === 'loading'"
          :aria-label="t('mv.new.feeds.refresh', { artist: feed.label })"
          :title="t('mv.new.feeds.refresh', { artist: feed.label })"
          @click="emit('refresh')"
        >
          <PhArrowsClockwise :size="13" weight="bold" aria-hidden="true" />
        </button>

        <button
          class="nwf-btn nwf-btn--text"
          type="button"
          data-testid="nwf-open-all"
          :disabled="!hasPosts"
          @click="emit('open-all')"
        >
          {{ t('mv.new.feeds.openAll') }}
          <PhArrowRight :size="12" weight="bold" aria-hidden="true" />
        </button>

        <!-- Only a hand-added row can be removed: a computed feed is "this artist has
             files on disk", and there is nothing to delete without lying to the disk. -->
        <button
          v-if="feed.pinned"
          class="nwf-btn nwf-btn--remove"
          type="button"
          data-testid="nwf-remove"
          :aria-label="t('mv.new.feeds.remove', { artist: feed.label })"
          :title="t('mv.new.feeds.remove', { artist: feed.label })"
          @click="emit('remove')"
        >
          <PhMinus :size="13" weight="bold" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div class="nwf-body">
      <div v-if="loading" class="nwf-strip nwf-strip--skeleton" aria-hidden="true" data-testid="nwf-feed-skeleton">
        <span v-for="slot in SKELETON" :key="slot" class="nwf-slot" />
      </div>

      <ul v-else-if="runtime.status === 'ready' && hasPosts" class="nwf-strip" data-testid="nwf-strip">
        <li v-for="(post, index) in posts" :key="`${post.source}:${post.id}`" class="nwf-slot">
          <FeedThumb :post="post" :eager="eager && index < 4" @open="emit('open-post', index)" />
        </li>
      </ul>

      <p v-else-if="runtime.status === 'ready'" class="nwf-line" data-testid="nwf-feed-empty">
        {{ t('mv.new.feeds.nothingNew') }}
      </p>

      <!--
        THE HONEST DEGRADATION. The feed endpoint is on another lane and may not be
        there yet; a 404 is not a broken page, it is a feature that has not shipped.
        One plain sentence, no spinner, no fake posts, and the boundary above is still
        true — it came from the library, not from the network.
      -->
      <p v-else-if="runtime.status === 'unavailable'" class="nwf-line" data-testid="nwf-feed-unavailable">
        {{ t('mv.new.feeds.unavailable') }}
      </p>

      <div v-else-if="runtime.status === 'error'" class="nwf-line nwf-line--error" data-testid="nwf-feed-error">
        <span>{{ t('mv.new.feeds.feedError') }}</span>
        <span v-if="runtime.error" class="nwf-line-detail">{{ runtime.error }}</span>
        <button class="nwf-retry" type="button" @click="emit('refresh')">{{ t('mv.new.retry') }}</button>
      </div>

      <SourceNotices :errors="sourceErrors" />
    </div>
  </article>
</template>

<style scoped>
/* Rail + strip. The rail is 208px because the longest artist name in this corpus
   (`fern_(sousou_no_frieren)`) wraps to two lines there and the boundary sentence to
   two more — measured in the browser, not guessed at. Below 980px the two stack and
   the rail keeps its own row, so the strip stays full width on a phone. */
.nwf-card {
  display: grid;
  grid-template-columns: 208px minmax(0, 1fr);
  gap: 16px;
  padding: 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

/* A hand-added feed is MARKED, not restyled: one accent rule on the left edge is the
   whole difference, because the row is the same kind of thing either way. */
.nwf-card[data-pinned='true'] {
  border-left: 2px solid var(--accent);
}

.nwf-rail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.nwf-artist {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: -0.01em;
  color: var(--text);
  overflow-wrap: anywhere;
}

.nwf-counts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--text2);
}

.nwf-count {
  font-variant-numeric: tabular-nums;
}

.nwf-pinned {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border-radius: var(--radius-chip);
  background: var(--accent-glow);
  color: var(--accent);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

/* The claim. It is the one sentence on the card that is about the reader's OWN
   library, so it gets body ink and a tabular date rather than the dim tone of a
   caption — and the date is what the server actually cut at. */
.nwf-boundary {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text);
}

.nwf-boundary-icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--text2);
}

.nwf-boundary-text {
  min-width: 0;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

/* The caveat, quieter than the claim it qualifies. */
.nwf-evidence {
  font-size: 10px;
  line-height: 1.4;
  color: var(--text2);
}

.nwf-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: auto;
  padding-top: 8px;
}

.nwf-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  min-width: 26px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition:
    color var(--transition),
    border-color var(--transition),
    background var(--transition);
}

.nwf-btn--text {
  padding: 0 9px;
}

.nwf-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.nwf-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nwf-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.nwf-btn--remove:hover:not(:disabled) {
  border-color: var(--danger);
  color: var(--danger);
}

/* ---------- the strip ----------
   ONE row at every width, and it scrolls rather than wrapping: the strip is a
   preview of an order, and a second row of thumbs re-flows it into a grid nobody
   asked for. `scroll-snap` makes the row land on a whole thumb on touch. */
.nwf-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.nwf-strip {
  display: flex;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior-x: contain;
  scrollbar-width: thin;
  scroll-snap-type: x proximity;
}

/* `min-width` is what makes the row scroll instead of squashing: eight thumbs of
   at least 96px do not fit a phone, and a 30px thumb is not a preview. 96 rather than
   84 because the source badge lives in the thumb's top-left corner and needs 80px for
   «DANBOORU» at 8px: below that it abbreviates the site name to «DANBOO…», which is a
   worse trade than one fewer thumb on screen. */
.nwf-slot {
  flex: 1 1 0;
  min-width: 96px;
  max-width: 168px;
  scroll-snap-align: start;
}

/* The placeholder shares the strip's geometry so the card does not jump when the
   real thumbs arrive. No shimmer: an animation here would need a reduced-motion
   gate for a box that exists for 300ms. */
.nwf-strip--skeleton .nwf-slot {
  aspect-ratio: 3 / 4;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface2);
}

/* ---------- one-line states ---------- */
.nwf-line {
  /* Hug the sentence: a dashed box stretched across 1100px around forty characters
     reads as an empty panel, not as a notice. */
  align-self: flex-start;
  max-width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding: 10px 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text2);
}

.nwf-line--error {
  border-style: solid;
  border-left: 2px solid var(--danger);
}

.nwf-line-detail {
  min-width: 0;
  font-size: 11px;
  color: var(--text2);
  overflow-wrap: anywhere;
}

.nwf-retry {
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: border-color var(--transition), color var(--transition);
}

.nwf-retry:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.nwf-retry:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (max-width: 980px) {
  .nwf-card {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  .nwf-actions {
    margin-top: 0;
    padding-top: 4px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nwf-btn,
  .nwf-retry {
    transition: none;
  }
}
</style>
