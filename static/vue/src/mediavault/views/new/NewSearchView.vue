<script setup lang="ts">
/**
 * Search v2 — "what's new by tag", cut at the newest post the owner already owns.
 *
 * ── WHERE THIS PAGE SITS ────────────────────────────────────────────────────
 * Beside `/search`, never instead of it. `views/search/SearchView.vue` mounts
 * `ContentSearch.vue` and is untouched by this directory: that view searches the
 * LOCAL library by file and opens local files; this one asks the SOURCES what
 * they have published for a tag and opens it in the shared lightbox. Two
 * questions, two pages, one nav row.
 *
 * ── THE ONE SENTENCE THAT MAKES THIS PAGE HONEST ────────────────────────────
 * The reader is told WHERE the cut-off came from, in `watermark.source`'s own
 * terms: either "новое после <date> · из вашей библиотеки" (the newest post you
 * already own) or "за неделю" (no dated local file, so a window). Printing a date
 * the server did not use — or a download time labelled as a post date — is the
 * failure this page exists to avoid, so the readout is derived from the response,
 * never assumed. When a watermark rests on 1 of 10 sampled files, the line says so.
 *
 * ── THE COMPOSITION ─────────────────────────────────────────────────────────
 * A full-width strip of popular tags on top (the fastest way in, and the only
 * thing that needs the whole width), then an asymmetric deck: a fixed 296px rail
 * of controls and a fluid results area. The rail is sticky, because the controls
 * are the page's state — scrolling fifteen rows down and losing sight of which
 * query produced these cards is how a reader misreads their own results.
 *
 * ── WHAT THIS FILE OWNS ─────────────────────────────────────────────────────
 * Layout, the mount-time strip fetch, and wiring controls to the state
 * composable. It does NOT own state (`use-new-search.ts`), endpoints (`api.ts`),
 * wall arithmetic (`wall.ts`), the lightbox bridge (`lightbox.ts`) or any of the
 * visual blocks (`components/*`) — each is separately testable because it is not
 * in here.
 */

import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'

import ResultsGrid from './components/ResultsGrid.vue'
import ResultsPagination from './components/ResultsPagination.vue'
import SearchControls from './components/SearchControls.vue'
import SourceNotices from './components/SourceNotices.vue'
import TagCombobox from './components/TagCombobox.vue'
import TopTagsStrip from './components/TopTagsStrip.vue'
import { createNewSearchApi } from './api'
import { formatDate, formatDateTime } from './format'
import { markTag, openPostLightbox } from './lightbox'
import { useNewSearch } from './use-new-search'
import { SOURCES, TOP_TAGS_LIMIT } from './types'

const { t } = useI18n()

/**
 * ONE api instance for the whole page: the composable and the typeahead must speak
 * to the same client, and a second `createNewSearchApi()` would be a second seam
 * with no benefit.
 */
const api = createNewSearchApi()

const {
  tag,
  period,
  ai,
  page,
  topTags,
  topTagsStatus,
  posts,
  total,
  pages,
  watermark,
  truncated,
  sourceErrors,
  status,
  error,
  periodIsUnused,
  canPrev,
  canNext,
  loadTopTags,
  pickTag,
  setPeriod,
  setAi,
  nextPage,
  prevPage,
  runSearch,
} = useNewSearch(api)

onMounted(() => {
  void loadTopTags()
})

/** The strip's and the field's chips clear the search — one way out, one handler. */
function clearTag(): void {
  tag.value = null
  void runSearch()
}

/**
 * The watermark readout, in the three shapes it can honestly take.
 *
 *   library + a date  → "новое после 25 Oct 2026 · из вашей библиотеки"
 *   library, no date  → "новее вашего поста #<id> · из вашей библиотеки" (r34 serves
 *                       no per-post date at all, so the id is what the cut used)
 *   period            → "за неделю" — the library had nothing dated for this tag
 *
 * `downloaded_at` is appended only when it adds a fact the reader cannot otherwise
 * see, and it is labelled a DOWNLOAD date: it is the newest local copy's mtime, it
 * is never the watermark, and it must never be read as one.
 */
const watermarkLine = computed<string>(() => {
  const mark = watermark.value
  if (mark.source !== 'library') return t('mv.new.watermarkPeriod')
  if (mark.post_date) {
    return t('mv.new.watermarkLibrary', { when: formatDate(mark.post_date) })
  }
  return t('mv.new.watermarkLibraryId', { id: mark.post_id ?? '?' })
})

/** "1 из 10" — how thin the evidence is, stated where the claim is made. */
const watermarkEvidence = computed<string>(() => {
  const mark = watermark.value
  if (mark.source !== 'library' || mark.sampled === 0) return ''
  return t('mv.new.watermarkEvidence', { dated: mark.dated, sampled: mark.sampled })
})

const downloadedLine = computed<string>(() => {
  const mark = watermark.value
  if (mark.source !== 'library' || !mark.downloaded_at) return ''
  return t('mv.new.watermarkDownloaded', { when: formatDateTime(mark.downloaded_at) })
})

/**
 * A card was clicked: open the shared lightbox on that index.
 *
 * The lightbox renders the WHOLE current page, so the arrows walk the cards the
 * reader is looking at and stop at the page edge — the page's own pagination stays
 * the only way to reach the rest of the feed.
 */
function onOpen(index: number): void {
  if (!openPostLightbox(posts.value, index, markTag)) {
    // No `window.Lb` on this page (a build without the lightbox mount): fall back
    // to the post itself rather than swallowing the click.
    const post = posts.value[index]
    if (post) window.open(post.url, '_blank', 'noopener')
  }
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
          :period-locked="periodIsUnused"
          @update:period="setPeriod"
          @update:ai="setAi"
        />
      </aside>

      <section class="nw-main" aria-labelledby="nw-results-title">
        <div class="nw-main-head">
          <h2 id="nw-results-title" class="nw-caps">{{ t('mv.new.results') }}</h2>
          <span class="nw-hairline" aria-hidden="true" />
          <span v-if="tag !== null" class="nw-query" data-testid="nw-active-tag">{{ tag }}</span>
          <span class="nw-count" :aria-label="t('mv.new.resultsCountAria', { n: total })">
            {{ total }}
          </span>
        </div>

        <!-- The cut-off, in the server's own terms. This line is the whole
             feature: it says which watermark was applied, and never claims a date
             the server did not use. -->
        <p
          v-if="status === 'ready' && tag !== null"
          class="nw-watermark"
          data-testid="nw-watermark"
          :data-source="watermark.source"
        >
          <span class="nw-watermark-claim">{{ watermarkLine }}</span>
          <span v-if="watermarkEvidence" class="nw-watermark-aside" data-testid="nw-watermark-evidence">
            {{ watermarkEvidence }}
          </span>
          <span v-if="downloadedLine" class="nw-watermark-aside" data-testid="nw-watermark-downloaded">
            {{ downloadedLine }}
          </span>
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
          @open="onOpen"
          @pick-tag="pickTag"
        />

        <ResultsPagination
          :page="page"
          :pages="pages"
          :total="total"
          :can-prev="canPrev"
          :can-next="canNext"
          @prev="prevPage"
          @next="nextPage"
        />
      </section>
    </div>
  </div>
</template>

<style scoped>
/* Page gutter. No `max-width` cap on the deck: the results are a wall and a cap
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
   state; the results are not boxed, so the wall stays the brightest thing on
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

/* The claim and its caveats: one line, wrapping, with the evidence dimmer than
   the claim so the sentence reads first. */
.nw-watermark,
.nw-truncated {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text2);
}

.nw-watermark-claim {
  color: var(--text);
  font-weight: 500;
}

.nw-watermark-aside {
  padding-left: 8px;
  border-left: 1px solid var(--border);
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
   follow the reader over the cards) and comes first, because the controls are how
   anything gets on screen at all. */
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
</style>
