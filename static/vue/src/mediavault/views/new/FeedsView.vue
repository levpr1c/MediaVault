<script setup lang="ts">
/**
 * «Что нового» — a LIST OF ARTIST FEEDS, and not a search.
 *
 * ── THE PAGE IN ONE SENTENCE ────────────────────────────────────────────────
 * One card per artist, and each card shows what that artist posted AFTER the newest
 * work of his already on this disk. The cut-off is not a period selector and not a
 * "mark as seen" button: it is `MAX(files.post_date)` over the downloaded files
 * carrying that artist's tag, computed by the server, and each card prints the date it
 * actually used (owner: «у меня есть подборка шейхуё, открываю "Что нового" — у меня
 * должны фетчиться новые его арты, где последний арт — это тот, который у меня
 * скачан»).
 *
 * ── WHAT REPLACED WHAT ─────────────────────────────────────────────────────
 * The old page was a live search: popular-tag strip, tag field, period segmented
 * control, one paginated wall of posts. All of it is gone. The period went first
 * («период я бы убрал — по дням из наших скачанных»), and once the window is the
 * library, a page that shows ONE tag's wall answers a question the reader did not
 * ask — he asked for HIS ARTISTS. The top-tag strip and the period control had no
 * meaning without that wall, so they went with it.
 *
 * ── WHY THE MERGE ORDER IS THE POST DATE, NOT THE SOURCE ───────────────────
 * «на данбору вышло 10, на р34 9 и 8, на яндере 6 — значит будет данбору, р34, р34,
 * яндере»: the strips are merged and sorted by post date. The server does that (the
 * contract returns one `posts` array with a `source` per post), and this page never
 * regroups it — a per-source section would be a different page, and the reader's
 * example exists precisely to rule it out.
 *
 * ── LAZY, WITH A CACHE AND A REFRESH ───────────────────────────────────────
 * The first five cards load their posts immediately; the rest ask when they come
 * within 320px of the viewport (`FeedCard` observes itself). Answers are cached for
 * four minutes in module scope, so coming back to the page repaints instead of
 * refetching. Every card still has its own refresh, which is the escape hatch from
 * that cache.
 *
 * ── WHAT THIS FILE OWNS ────────────────────────────────────────────────────
 * Assembly and the wiring of one handler per gesture. It does NOT own state
 * (`use-feeds.ts`), endpoints (`api.ts`), the rules (`feed-logic.ts`), the lightbox
 * bridge (`lightbox.ts`) or any visual block (`components/*`) — each is separately
 * testable because it is not in here.
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowsClockwise, PhPlus, PhUsersThree } from '@phosphor-icons/vue'

import { EAGER_FEED_CARDS, HEAD_FEEDS } from './feed-logic'
import { openFeedLightbox } from './lightbox'
import { useFeeds } from './use-feeds'
import ArtistPicker from './components/ArtistPicker.vue'
import FeedCard from './components/FeedCard.vue'
import FeedFullView from './components/FeedFullView.vue'
import FeedSources from './components/FeedSources.vue'

const { t } = useI18n()

const {
  sources,
  sourcesKey,
  feeds,
  feedsStatus,
  feedsError,
  defaultCount,
  runtimeFor,
  feedFor,
  loadFeeds,
  ensureFeed,
  refreshFeed,
  loadMore,
  addArtist,
  removeArtist,
  searchArtistTags,
  toggleSource,
  mutating,
  dispose,
} = useFeeds()

/** Which extra panel is open. Only one at a time: both are modal layers. */
const pickerOpen = ref(false)
const openTag = ref<string | null>(null)
/** A failed write, phrased here so the card strip does not have to own a sentence. */
const pickerFailure = ref<string | null>(null)
const removeFailure = ref<string | null>(null)

/**
 * How many cards are on screen.
 *
 * «Список лент с превью» is a READING list, and this install answers with 437 artists:
 * mounting all of them (each with its own observer and request slot) would be a wall of
 * skeletons, not a page. The server names its own starting size (`default_count`, the
 * «5 самых частых»), so the head is that number and everything else is one press away.
 */
const expanded = ref(false)
/** The server names its own head size; `HEAD_FEEDS` is the fallback when it does not. */
const headSize = computed(() => (defaultCount.value > 0 ? defaultCount.value : HEAD_FEEDS))
const visibleFeeds = computed(() => (expanded.value ? feeds.value : feeds.value.slice(0, headSize.value)))
const hiddenFeeds = computed(() => Math.max(0, feeds.value.length - visibleFeeds.value.length))

// A write can shorten the list under the reader; never leave them looking at a page
// that claims to be expanded with nothing left to expand.
watch(feeds, () => {
  if (hiddenFeeds.value === 0) expanded.value = false
})

const openFeed = computed(() => (openTag.value === null ? null : feedFor(openTag.value)))
const openRuntime = computed(() => (openTag.value === null ? null : runtimeFor(openTag.value)))

onMounted(() => {
  void loadFeeds()
})

// Leaving the page stops the queue. Each feed costs ~12 s (five sources), and the
// cards below the fold start loading as the reader scrolls — without this the
// server keeps answering for minutes after the reader is somewhere else.
onBeforeUnmount(() => {
  dispose()
})

function onNeedLoad(tag: string): void {
  void ensureFeed(tag)
}

function onRefresh(tag: string): void {
  void refreshFeed(tag)
}

function onOpenAll(tag: string): void {
  openTag.value = tag
  // The sheet shows the SAME posts the strip does, so it never asks twice for the
  // first page: `ensureFeed` answers from the slot (or the cache) it already has.
  void ensureFeed(tag)
}

function onCloseSheet(): void {
  openTag.value = null
}

function onLoadMore(tag: string): void {
  void loadMore(tag)
}

/** A card's thumb was clicked: the shared lightbox walks the loaded posts in order. */
function onOpenPost(tag: string, index: number): void {
  const posts = runtimeFor(tag).page?.posts ?? []
  if (openFeedLightbox(posts, index)) return
  // No `window.Lb` on this page (a build without the lightbox mount): fall back to
  // the post's own page rather than swallowing the click.
  const post = posts[index]
  if (post !== undefined && post.page_url !== '') window.open(post.page_url, '_blank', 'noopener')
}

function onOpenSheetPost(index: number): void {
  if (openTag.value !== null) onOpenPost(openTag.value, index)
}

async function onAdd(tag: string): Promise<void> {
  pickerFailure.value = null
  const ok = await addArtist(tag)
  if (ok) {
    pickerOpen.value = false
    return
  }
  pickerFailure.value = t('mv.new.feeds.addFailed', { artist: tag })
}

async function onRemove(tag: string): Promise<void> {
  removeFailure.value = null
  const ok = await removeArtist(tag)
  // A computed feed (an artist with files on disk) has no row to delete, so the
  // server answers `false` — the page says so instead of pretending it left.
  if (!ok) removeFailure.value = t('mv.new.feeds.removeFailed', { artist: tag })
}

function openPicker(): void {
  pickerFailure.value = null
  pickerOpen.value = true
}
</script>

<template>
  <div class="nwf-page">
    <header class="nwf-head">
      <div class="nwf-head-text">
        <p class="nwf-eyebrow">{{ t('mv.new.feeds.eyebrow') }}</p>
        <h1 class="nwf-title">{{ t('mv.new.title') }}</h1>
        <p class="nwf-sub">{{ t('mv.new.feeds.subtitle') }}</p>
      </div>
      <button class="nwf-add" type="button" data-testid="nwf-add-artist" @click="openPicker">
        <PhPlus :size="13" weight="bold" aria-hidden="true" />
        {{ t('mv.new.feeds.addArtist') }}
      </button>
    </header>

    <FeedSources :selected="sources" @toggle="toggleSource" />

    <p v-if="removeFailure" class="nwf-banner" role="status" data-testid="nwf-remove-failed">
      {{ removeFailure }}
    </p>

    <!-- ── the list, and every way it can fail to be one ───────────────────── -->
    <p v-if="feedsStatus === 'loading'" class="nwf-state-line" data-testid="nwf-feeds-loading">
      {{ t('mv.new.feeds.loadingList') }}
    </p>

    <!--
      THE HONEST DEGRADATION, page level. The feed endpoints are being built on
      another lane; until they answer, the page says so once, in one sentence, and
      offers nothing that pretends otherwise — no spinner, no placeholder cards, no
      invented artists.
    -->
    <section v-else-if="feedsStatus === 'unavailable'" class="nwf-state" data-testid="nwf-feeds-unavailable">
      <PhUsersThree :size="22" class="nwf-state-icon" aria-hidden="true" />
      <h2 class="nwf-state-title">{{ t('mv.new.feeds.unavailableTitle') }}</h2>
      <p class="nwf-state-body">{{ t('mv.new.feeds.unavailableList') }}</p>
      <button class="nwf-state-btn" type="button" @click="loadFeeds">
        <PhArrowsClockwise :size="13" weight="bold" aria-hidden="true" />
        {{ t('mv.new.retry') }}
      </button>
    </section>

    <section v-else-if="feedsStatus === 'error'" class="nwf-state" data-testid="nwf-feeds-error">
      <h2 class="nwf-state-title">{{ t('mv.new.errorTitle') }}</h2>
      <p class="nwf-state-body">{{ t('mv.new.errorSub') }}</p>
      <p v-if="feedsError" class="nwf-state-detail">{{ feedsError }}</p>
      <button class="nwf-state-btn" type="button" @click="loadFeeds">
        <PhArrowsClockwise :size="13" weight="bold" aria-hidden="true" />
        {{ t('mv.new.retry') }}
      </button>
    </section>

    <!-- No feeds at all: the page must SAY HOW ONE APPEARS, because a feed is not
         created here — it appears when a downloaded work carries an artist tag. -->
    <section v-else-if="feeds.length === 0" class="nwf-state" data-testid="nwf-feeds-empty">
      <PhUsersThree :size="22" class="nwf-state-icon" aria-hidden="true" />
      <h2 class="nwf-state-title">{{ t('mv.new.feeds.emptyTitle') }}</h2>
      <p class="nwf-state-body">{{ t('mv.new.feeds.emptyBody') }}</p>
      <button class="nwf-state-btn" type="button" @click="openPicker">
        <PhPlus :size="13" weight="bold" aria-hidden="true" />
        {{ t('mv.new.feeds.addArtist') }}
      </button>
    </section>

    <template v-else>
      <ul class="nwf-list" data-testid="nwf-list">
        <li v-for="(feed, index) in visibleFeeds" :key="feed.tag">
          <FeedCard
            :feed="feed"
            :runtime="runtimeFor(feed.tag)"
            :eager="index < EAGER_FEED_CARDS"
            :sources-key="sourcesKey"
            @need-load="onNeedLoad(feed.tag)"
            @refresh="onRefresh(feed.tag)"
            @open-all="onOpenAll(feed.tag)"
            @remove="onRemove(feed.tag)"
            @open-post="onOpenPost(feed.tag, $event)"
          />
        </li>
      </ul>

      <div class="nwf-more-row">
        <button
          v-if="hiddenFeeds > 0"
          class="nwf-state-btn"
          type="button"
          data-testid="nwf-show-all"
          @click="expanded = true"
        >
          {{ t('mv.new.feeds.showAll', { n: feeds.length }) }}
        </button>
        <button
          v-else-if="expanded"
          class="nwf-state-btn"
          type="button"
          data-testid="nwf-collapse"
          @click="expanded = false"
        >
          {{ t('mv.new.feeds.collapse') }}
        </button>
      </div>
    </template>

    <ArtistPicker
      v-if="pickerOpen"
      :search-tags="searchArtistTags"
      :busy="mutating"
      :failure="pickerFailure"
      @add="onAdd"
      @close="pickerOpen = false"
    />

    <FeedFullView
      v-if="openFeed !== null && openRuntime !== null && openTag !== null"
      :feed="openFeed"
      :runtime="openRuntime"
      @close="onCloseSheet"
      @refresh="onRefresh(openTag)"
      @load-more="onLoadMore(openTag)"
      @open-post="onOpenSheetPost"
    />
  </div>
</template>

<style scoped>
/* Page gutter, no `max-width` cap: the cards are a reading column and a cap would
   only narrow the strips, which is the failure the gallery already recorded. Copy
   blocks get a MEASURE (`ch`), which is a typographic limit, not a layout cap. */
.nwf-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 26px 28px 56px;
  min-width: 0;
}

/* ---------- head ----------
   Eyebrow, display title, one sentence, one action. The title is the only place
   `--font-display` runs at size; everything below is body type. */
.nwf-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}

.nwf-head-text {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.nwf-eyebrow {
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--accent);
}

.nwf-title {
  font-family: var(--font-display);
  font-size: clamp(26px, 3vw, 38px);
  font-weight: 700;
  line-height: 1.05;
  letter-spacing: -0.02em;
  color: var(--text);
}

.nwf-sub {
  max-width: 68ch;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text2);
}

.nwf-add {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-chip);
  background: var(--accent-glow);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.nwf-add:hover {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
}

.nwf-add:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* ---------- list ---------- */
.nwf-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The expander sits under the list, centred: the list is a column and this is the one
   control that belongs to the column as a whole. */
.nwf-more-row {
  display: flex;
  justify-content: center;
}

/* ---------- page-level states ----------
   One panel, one sentence, one way forward. Never a spinner: every state here is a
   fact (nothing yet / not built yet / broken), and a spinner claims none of them. */
.nwf-state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 20px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.nwf-state-icon {
  color: var(--text2);
}

.nwf-state-title {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.nwf-state-body {
  max-width: 62ch;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text2);
}

.nwf-state-detail {
  max-width: 62ch;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text2);
  overflow-wrap: anywhere;
}

.nwf-state-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  height: 28px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color var(--transition), color var(--transition);
}

.nwf-state-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.nwf-state-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nwf-state-line {
  font-size: 12px;
  color: var(--text2);
}

.nwf-banner {
  padding: 8px 12px;
  border-left: 2px solid var(--danger);
  border-radius: var(--radius-sm);
  background: var(--surface);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text2);
}

/* ---------- narrow ----------
   One column, tighter gutter. The head's action moves under the copy instead of
   fighting it for the same line at 360px. */
@media (max-width: 980px) {
  .nwf-page {
    padding: 20px 16px 48px;
  }

  .nwf-head {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nwf-add,
  .nwf-state-btn {
    transition: none;
  }
}
</style>
