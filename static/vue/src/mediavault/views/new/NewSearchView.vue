<script setup lang="ts">
/**
 * Search v2 — "what's new by tag".
 *
 * ── WHERE THIS PAGE SITS ────────────────────────────────────────────────────
 * Beside `/search`, never instead of it. `views/search/SearchView.vue` mounts
 * `ContentSearch.vue` and is untouched by this directory: that view searches the
 * LOCAL library by file and opens local files; this one asks the SOURCES what
 * they have published for a tag and opens their pages. Two questions, two pages,
 * one nav row.
 *
 * ── THE COMPOSITION, AND WHY IT IS ASYMMETRIC ───────────────────────────────
 * A full-width strip of popular tags on top (the fastest way in, and the only
 * thing that needs the whole width), then an asymmetric deck: a fixed 296px rail
 * of controls and a fluid results area. The rail is sticky, because the controls
 * are the page's state — scrolling fifteen rows down and losing sight of which
 * window you asked for is how a reader misreads their own results.
 *
 * ── WHAT THIS FILE OWNS, AND WHAT IT DOES NOT ───────────────────────────────
 * It owns: layout, the mount-time strip fetch, and wiring controls to the state
 * composable. It does NOT own state (`use-new-search.ts`), endpoints (`api.ts`),
 * watermark arithmetic (`advance.ts`), diversification (`tags.ts`) or any of the
 * four visual blocks (`components/*`). Every one of those is separately testable
 * precisely because it is not in here.
 */

import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCheckCircle, PhWarningCircle } from '@phosphor-icons/vue'

import SourceNotices from './components/SourceNotices.vue'
import ResultsGrid from './components/ResultsGrid.vue'
import SearchControls from './components/SearchControls.vue'
import TagCombobox from './components/TagCombobox.vue'
import TopTagsStrip from './components/TopTagsStrip.vue'
import { createNewSearchApi } from './api'
import { formatDateTime } from './format'
import { useNewSearch } from './use-new-search'
import { SOURCES, TOP_TAGS_LIMIT } from './types'

const { t } = useI18n()

/**
 * ONE api instance for the whole page: the composable and the typeahead must
 * speak to the same client, and a second `createNewSearchApi()` would be a second
 * seam with no benefit.
 */
const api = createNewSearchApi()

const {
  tag,
  period,
  ai,
  mode,
  topTags,
  topTagsStatus,
  posts,
  since,
  truncated,
  sourceErrors,
  status,
  error,
  advancing,
  seenNotice,
  seenSources,
  canMarkSeen,
  loadTopTags,
  pickTag,
  setPeriod,
  setAi,
  setMode,
  runSearch,
  markSeen,
} = useNewSearch(api)

onMounted(() => {
  void loadTopTags()
})

/** The strip's and the field's chips clear the search — one way out, one handler. */
function clearTag(): void {
  tag.value = null
  void runSearch()
}
</script>

<template>
  <div class="nw-page">
    <header class="nw-head">
      <div class="nw-head-text">
        <p class="nw-eyebrow">{{ t('mv.new.eyebrow') }}</p>
        <h1 class="nw-title">{{ t('mv.new.title') }}</h1>
        <p class="nw-sub">{{ t('mv.new.subtitle') }}</p>
      </div>
      <div class="nw-sources" data-testid="nw-sources">
        <span class="nw-caps">{{ t('mv.new.sourcesLabel') }}</span>
        <span v-for="source in SOURCES" :key="source" class="nw-source">{{ source }}</span>
      </div>
    </header>

    <TopTagsStrip
      :tags="topTags"
      :active="tag"
      :status="topTagsStatus"
      :limit="TOP_TAGS_LIMIT"
      @pick="pickTag"
    />

    <div class="nw-deck">
      <aside class="nw-rail">
        <TagCombobox :value="tag" :search-tags="api.searchTags" @pick="pickTag" @clear="clearTag" />

        <SearchControls
          :period="period"
          :ai="ai"
          :mode="mode"
          @update:period="setPeriod"
          @update:ai="setAi"
          @update:mode="setMode"
        />

        <!--
          The watermark action, with its consequences spelled out. The owner's
          requirement was explicit UI about what "mark as seen" does — so the
          panel states the rule (newest shown post per source), the effect (the
          next `since` search starts after those), and the result of the last
          click. Nothing here is inferred by the reader.
        -->
        <section class="nw-seen" aria-labelledby="nw-seen-title">
          <div class="nw-seen-head">
            <h2 id="nw-seen-title" class="nw-caps">{{ t('mv.new.markSeen') }}</h2>
            <span class="nw-hairline" aria-hidden="true" />
          </div>
          <p class="nw-note">{{ t('mv.new.markSeenHint', { sources: SOURCES.join(' · ') }) }}</p>
          <button
            class="nw-seen-btn"
            type="button"
            data-testid="nw-mark-seen"
            :disabled="!canMarkSeen"
            @click="markSeen"
          >
            <PhCheckCircle :size="14" weight="bold" aria-hidden="true" />
            {{ advancing ? t('mv.new.markSeenBusy') : t('mv.new.markSeen') }}
          </button>

          <p v-if="seenNotice === 'done'" class="nw-seen-status" role="status" data-testid="nw-seen-done">
            {{ t('mv.new.markSeenDone') }}
            <span
              class="nw-seen-count"
              :aria-label="t('mv.new.markSeenSourcesAria', { n: seenSources })"
              :title="t('mv.new.markSeenSourcesAria', { n: seenSources })"
            >{{ seenSources }}</span>
          </p>
          <p v-else-if="seenNotice === 'failed'" class="nw-seen-status" role="status" data-testid="nw-seen-failed">
            <PhWarningCircle :size="12" weight="fill" aria-hidden="true" />
            {{ t('mv.new.markSeenFail') }}
          </p>
          <p v-else-if="seenNotice === 'empty'" class="nw-seen-status" data-testid="nw-seen-empty">
            {{ t('mv.new.markSeenEmpty') }}
          </p>
        </section>
      </aside>

      <section class="nw-main" aria-labelledby="nw-results-title">
        <div class="nw-main-head">
          <h2 id="nw-results-title" class="nw-caps">{{ t('mv.new.results') }}</h2>
          <span class="nw-hairline" aria-hidden="true" />
          <span v-if="tag !== null" class="nw-query" data-testid="nw-active-tag">{{ tag }}</span>
          <span class="nw-count" :aria-label="t('mv.new.resultsCountAria', { n: posts.length })">
            {{ posts.length }}
          </span>
        </div>

        <!-- The watermark's own readout: which instant `mode=since` is cutting at. -->
        <p v-if="mode === 'since' && since" class="nw-watermark" data-testid="nw-watermark">
          {{ t('mv.new.watermark', { when: formatDateTime(since) }) }}
        </p>

        <p v-if="truncated && status === 'ready'" class="nw-truncated" data-testid="nw-truncated">
          {{ t('mv.new.truncated') }}
        </p>

        <SourceNotices :errors="sourceErrors" />

        <ResultsGrid
          :status="status"
          :posts="posts"
          :error="error"
          @retry="runSearch"
        />
      </section>
    </div>
  </div>
</template>

<style scoped>
/* Page gutter. No `max-width` cap on the deck: the results are a grid and a cap
   would only narrow the columns, which is the failure the gallery already
   recorded. Copy blocks get a MEASURE (`ch`), which is a typographic limit, not a
   layout cap. */
.nw-page {
  display: flex;
  flex-direction: column;
  gap: 22px;
  padding: 26px 28px 56px;
  min-width: 0;
}

/* ---------- head ----------
   Eyebrow, display title, one sentence, sources on the right. The title is the
   only place `--font-display` runs at size; everything below is body type. */
.nw-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  flex-wrap: wrap;
}

.nw-head-text {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.nw-eyebrow {
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--v2c-primary);
}

.nw-title {
  font-family: var(--font-display);
  font-size: clamp(28px, 3.2vw, 42px);
  font-weight: 700;
  line-height: 1.05;
  letter-spacing: -0.02em;
  color: var(--text);
}

.nw-sub {
  max-width: 64ch;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text2);
}

.nw-sources {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 4px;
}

.nw-source {
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface);
  font-size: 11px;
  color: var(--text2);
}

/* ---------- deck ----------
   296px rail + fluid results. The rail is a panel because it holds the page's
   state; the results are not boxed, so the grid stays the brightest thing on
   screen. */
.nw-deck {
  display: grid;
  grid-template-columns: 296px minmax(0, 1fr);
  align-items: start;
  gap: 24px;
}

.nw-rail {
  position: sticky;
  top: 16px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.nw-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.nw-main-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.nw-hairline {
  flex: 1 1 auto;
  min-width: 14px;
  height: 1px;
  background: linear-gradient(to right, var(--border), transparent);
}

/* The tag being searched, in the results header: the page never leaves the
   reader guessing which query produced these cards. */
.nw-query {
  max-width: 30ch;
  padding: 2px 8px;
  border-radius: var(--radius-chip);
  background: var(--v2c-primary-container);
  color: var(--v2c-on-primary-container);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nw-count {
  flex-shrink: 0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.nw-watermark,
.nw-truncated {
  font-size: 11px;
  line-height: 1.45;
  color: var(--text2);
}

/* ---------- the watermark panel ---------- */
.nw-seen {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}

.nw-seen-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.nw-seen-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 12px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary) 55%, transparent);
  border-radius: var(--radius-sm);
  background: var(--v2c-primary-container);
  color: var(--v2c-on-primary-container);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition), opacity var(--transition);
}

.nw-seen-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--v2c-primary) 26%, transparent);
}

.nw-seen-btn:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 2px;
}

/* Disabled, not hidden: the action must be discoverable before it is available,
   which is also how the reader learns it applies to the posts below. */
.nw-seen-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.nw-seen-status {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text);
}

.nw-seen-count {
  padding: 1px 6px;
  border-radius: var(--radius-chip);
  background: var(--surface2);
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.nw-note {
  font-size: 11px;
  line-height: 1.5;
  color: var(--text2);
}

.nw-caps {
  flex-shrink: 0;
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text2);
}

/* ---------- narrow ----------
   One column. The rail un-sticks (a sticky panel above a scrolling list would
   follow the reader over the cards) and comes first, because the controls are
   how anything gets on screen at all. */
@media (max-width: 980px) {
  .nw-page {
    padding: 20px 16px 48px;
  }

  .nw-deck {
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
  }

  .nw-rail {
    position: static;
    gap: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nw-seen-btn {
    transition: none;
  }
}
</style>
