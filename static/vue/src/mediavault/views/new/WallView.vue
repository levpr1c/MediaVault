<script setup lang="ts">
/**
 * «Что нового» — ONE mixed-tag wall.
 *
 * ── THE PAGE IN ONE SENTENCE ────────────────────────────────────────────────
 * Choose local tags; the server mixes them (OR), gives every tag its OWN cut-off
 * («your newest art carrying this tag»), and the page draws the result as a single
 * wall ordered by post date — never grouped by site.
 *
 * ── WHY THE OLD PAGE IS GONE ───────────────────────────────────────────────
 * The previous revision was a LIST of artist feeds, one card per artist, each card
 * asking five sites on its own. The owner's real question is «what is new across
 * the things I follow», so the list, the per-card fetch, the per-card sheet, the
 * «Показать все ленты (437)» expander, the boolean «add artist» dialog and the
 * tag typeahead were all deleted rather than left warm: four of them existed only
 * to serve the list, and the expander is what fired hundreds of requests. What
 * survives is the one thing it was good for — saved favourites, as a shortcut row.
 *
 * ── WHAT THIS FILE OWNS ────────────────────────────────────────────────────
 * Assembly, and exactly one handler per gesture. It owns no rule: the selection
 * lives in the URL (`use-wall-selection.ts`), the request and its cursor in
 * `use-wall.ts`, the geometry in `use-wall-layout.ts`, the download's phases in
 * `use-wall-download.ts`, the vocabulary in `use-categories.ts`, the paths in
 * `api.ts`. Each of those is separately testable because it is not in here.
 *
 * ── THE WALL IS THE GALLERY'S PACKER ──────────────────────────────────────
 * `views/gallery/core/layout/masonry.ts` — `index % columns` into absolute boxes,
 * emitted in index order, so DOM order equals visual row-major order. Tiles are
 * sized by their OWN aspect: a wall post carries no `width`/`height`, so the box
 * starts at the gallery's square fallback and adopts the image's real
 * `naturalWidth/naturalHeight` (through `getThumbRatio`, i.e. with the 9:21 floor)
 * the moment it decodes. The tag band under each picture is reserved by the same
 * packer (`extraHeights`) at its MEASURED height, because absolute boxes know
 * nothing about content that hangs beneath them.
 */

import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowsClockwise, PhImages, PhPlus, PhTreeStructure, PhX } from '@phosphor-icons/vue'

import { createNewWallApi } from './api'
import { canServerDownload, readShellAuth, useDownloadGates } from '@/mediavault/utils/shellAuth'
import { FEED_SOURCE_IDS } from './feed-sources'
import { openWallLightbox } from './lightbox'
import { useCategories } from './use-categories'
import { useWall } from './use-wall'
import { useWallDownload } from './use-wall-download'
import { useWallLayout } from './use-wall-layout'
import { useWallSelection } from './use-wall-selection'
import {
  FAVOURITE_STRIP_LIMIT,
  orderTileChips,
  postKey,
  readStoredSources,
  safeExternalUrl,
  selectionToQuery,
  silentTags,
  toSourceErrors,
  toggleSource,
  writeStoredSources,
} from './wall-logic'
import type { FeedsResponse, SavedFeed, WallPost } from './types'
import type { FeedAction } from './api'
import FavouritesStrip from './components/FavouritesStrip.vue'
import FeedSources from './components/FeedSources.vue'
import SourceNotices from './components/SourceNotices.vue'
import WallPicker from './components/WallPicker.vue'
import WallTile from './components/WallTile.vue'

const { t } = useI18n()

/** One API instance for the whole page: three composables, one seam. */
const api = createNewWallApi()

const { selection, full, add, remove, clear } = useWallSelection()
const categories = useCategories(api)
const {
  pickerGroups,
  status: categoriesStatus,
  familyOf,
  colourOf,
  load: loadCategories,
} = categories
const {
  posts,
  tags: wallTags,
  perSource,
  status: wallStatus,
  error: wallError,
  loadingMore,
  hasMore,
  load: loadWall,
  loadMore,
  dispose: disposeWall,
} = useWall(api)
const {
  isOwned,
  phaseOf,
  detailOf,
  start: startDownload,
  dispose: disposeDownload,
} = useWallDownload(api)

/**
 * The server-download policy, mirrored from the backend (`require_server_download`):
 * the role must be in `download_server_roles` AND carry the `download` permission
 * (`god` always does). Reading the shell payload is synchronous, so the first paint
 * is already correct — the same idiom `ContentSearch.vue` uses for its own buttons.
 *
 * This is UX, not the gate: the endpoint answers 403 for the same account. Here it
 * decides whether the action is OFFERED at all, so a search-only reader is never
 * shown a button whose press could only fail (and would write to the server's disk).
 */
const shell = readShellAuth()
const downloadGates = useDownloadGates()
const serverDownloadAllowed = computed<boolean>(() =>
  canServerDownload(shell.role, shell.permissions, downloadGates.value.serverRoles),
)

const sources = ref<string[]>(readStoredSources(FEED_SOURCE_IDS))
const sourcesKey = computed<string>(() => [...sources.value].sort().join(','))
const sourceErrors = computed(() => toSourceErrors(perSource.value))
const silent = computed(() => silentTags(wallTags.value))

/* ─────────────────────────── favourites ─────────────────────────── */

const feeds = ref<SavedFeed[]>([])
/**
 * The PINNED rows only — what the picker's star reads.
 *
 * `/api/new/feeds` answers with a computed row per artist that has local files
 * (hundreds of them) plus the hand-added ones. Only the hand-added ones have a row
 * to remove: `remove` on a computed artist is a 404 `not_pinned`, so a star that
 * showed «saved» for every computed artist could never be turned off.
 */
const pinnedTags = computed<string[]>(() => feeds.value.filter((feed) => feed.pinned).map((feed) => feed.tag))
const favouriteBusy = ref(false)
const favouriteFailure = ref<string | null>(null)

async function loadFeeds(): Promise<void> {
  try {
    const body: FeedsResponse = await api.feeds()
    feeds.value = body.feeds
  } catch {
    // The strip is a shortcut: without it the wall is unchanged, so nothing is
    // said about a failed list — the picker still offers every local tag.
    feeds.value = []
  }
}

/** The star in the picker: add or remove one saved row, then re-read the list. */
async function toggleFavourite(tag: string, kind: string): Promise<void> {
  if (favouriteBusy.value) return
  const action: FeedAction = pinnedTags.value.includes(tag) ? 'remove' : 'add'
  favouriteBusy.value = true
  favouriteFailure.value = null
  try {
    await api.mutateFeed(tag, kind, action)
    // The list is the server's: re-ask instead of splicing, so `pinned`/`position`
    // come back as the backend actually stored them.
    await loadFeeds()
  } catch {
    favouriteFailure.value = t('mv.wall.favouriteFailed', { tag })
  } finally {
    favouriteBusy.value = false
  }
}

/* ─────────────────────────── the wall ─────────────────────────── */

const keys = computed<string[]>(() => posts.value.map(postKey))
const {
  setContainer,
  columns,
  containerHeight,
  placements,
  width,
  captionFor,
  reportRatio,
  measureCaptions,
  observeCaptions,
} = useWallLayout({ keys })

/** The first screenful decodes eagerly; everything below stays `loading="lazy"`. */
const EAGER_TILES = 12

function chipsFor(post: { tags: string[] }) {
  return orderTileChips(post.tags, familyOf, colourOf)
}

function openAt(index: number): void {
  const list = posts.value
  const opened = openWallLightbox(list, index, {
    familyOf,
    colourOf,
    // The download button exists on THIS surface only, and only for an account
    // the backend would actually let download (see `lightbox.ts`).
    ...(serverDownloadAllowed.value
      ? {
          onDownload: (post: WallPost) => {
            void startDownload(post)
          },
        }
      : {}),
    isOwned,
  })
  if (opened) return
  // No `window.Lb` on this page (a build without the lightbox mount): fall back to
  // the post's own page rather than swallowing the click.
  const post = list[index]
  const url = post === undefined ? '' : safeExternalUrl(post.page_url)
  if (url !== '') window.open(url, '_blank', 'noopener')
}

function onTagClick(tag: string): void {
  add(tag)
}

/** The image decoded: hand its aspect to the packer, which repacks once. */
function onRatio(key: string, size: { width: number; height: number }): void {
  reportRatio(key, size.width, size.height)
}

/* ─────────────────────────── wiring ─────────────────────────── */

/**
 * One request per selection or source change — and nothing at all for an empty
 * selection, because there is no such thing as «every tag».
 */
watch(
  [() => selectionToQuery(selection.value), sourcesKey],
  () => {
    void loadWall(selection.value, sources.value)
  },
  { immediate: true },
)

function onToggleSource(id: string): void {
  const next = toggleSource(sources.value, id)
  if (next.length === sources.value.length && next.every((entry, index) => entry === sources.value[index])) return
  sources.value = next
  writeStoredSources(next)
}

/* ─────────────────────────── measuring and paging ─────────────────────────── */

/**
 * The caption band is measured after the tiles are painted, and only then does the
 * packer reserve it. `flush: 'post'` is the whole contract: the numbers must come
 * from the DOM this render produced, not the previous one.
 *
 * The loop terminates by construction — a band's height depends on the tile's
 * WIDTH, which the packer owns, so the second pass measures what the first one
 * produced and writes nothing.
 */
watch(
  [() => keys.value.length, () => width.value, () => columns.value, () => categoriesStatus.value],
  () => {
    void nextTick(() => {
      measureCaptions()
      // Only after the sweep: the observer exists to catch a strip that reflows
      // AFTER it was measured (a late webfont, a host scrollbar).
      observeCaptions()
    })
  },
  { flush: 'post' },
)

const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

function disconnectSentinel(): void {
  observer?.disconnect()
  observer = null
}

/**
 * The continuation, on approach rather than on press — with the explicit «ещё»
 * button beside it for a keyboard reader, a short page and a browser that never
 * fires the observer. Both call the same guarded `loadMore`.
 */
function observeSentinel(): void {
  disconnectSentinel()
  const target = sentinel.value
  if (target === null || typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore()
    },
    { rootMargin: '600px' },
  )
  observer.observe(target)
}

function setSentinel(element: unknown): void {
  sentinel.value = element instanceof HTMLElement ? element : null
  observeSentinel()
}

onMounted(() => {
  void loadCategories()
  void loadFeeds()
})

onBeforeUnmount(() => {
  disconnectSentinel()
  disposeWall()
  disposeDownload()
})

const pickerOpen = ref(false)
</script>

<template>
  <div class="nww-page">
    <header class="nww-head">
      <h1 class="nww-title">{{ t('mv.new.title') }}</h1>
      <div class="nww-head-actions">
        <button class="nww-pick-open" type="button" data-testid="nww-pick-open" @click="pickerOpen = true">
          <PhPlus :size="13" weight="bold" aria-hidden="true" />
          {{ t('mv.wall.pickOpen') }}
        </button>
        <button
          v-if="selection.length > 0"
          class="nww-clear"
          type="button"
          data-testid="nww-clear"
          @click="clear"
        >
          {{ t('mv.wall.clear') }}
        </button>
      </div>
    </header>

    <!--
      THE SELECTION ROW is the wall's identity, so it is on the page and not only
      inside the panel: a reader who followed a link sees exactly what it asked
      for, and the `×` is the only way a tag leaves the selection.
    -->
    <ul v-if="selection.length > 0" class="nww-selection" data-testid="nww-selection">
      <li v-for="tag in selection" :key="tag">
        <span class="nww-selected" :data-tag="tag">
          <span class="nww-selected-label">{{ tag }}</span>
          <button
            class="nww-selected-x"
            type="button"
            data-testid="nww-selection-remove"
            :data-tag="tag"
            :aria-label="t('mv.wall.removeTag', { tag })"
            @click="remove(tag)"
          >
            <PhX :size="10" weight="bold" aria-hidden="true" />
          </button>
        </span>
      </li>
      <li v-if="full" class="nww-selection-note" data-testid="nww-selection-full">
        {{ t('mv.wall.selectionFull', { max: 8 }) }}
      </li>
    </ul>

    <FavouritesStrip :feeds="feeds" :selected="selection" @pick="add" />

    <FeedSources :selected="sources" @toggle="onToggleSource" />

    <SourceNotices :errors="sourceErrors" />

    <!--
      A tag with no dated local file is not asked anywhere, by the owner's own
      rule, and the server says so per tag. Printing it is the difference between
      "the site had nothing" and "we never asked the site about this tag".
    -->
    <p v-if="silent.length > 0" class="nww-silent" data-testid="nww-silent">
      <PhTreeStructure :size="13" aria-hidden="true" />
      <span>
        {{ t('mv.wall.silentTags', { tags: silent.map((entry) => entry.tag).join(', ') }) }}
      </span>
    </p>

    <!-- ── no selection: one sentence and the button that changes it ── -->
    <section v-if="selection.length === 0" class="nww-state" data-testid="nww-empty">
      <PhImages :size="22" class="nww-state-icon" aria-hidden="true" />
      <h2 class="nww-state-title">{{ t('mv.wall.emptyTitle') }}</h2>
      <p class="nww-state-body">{{ t('mv.wall.emptyBody') }}</p>
      <button class="nww-state-btn" type="button" @click="pickerOpen = true">
        <PhPlus :size="13" weight="bold" aria-hidden="true" />
        {{ t('mv.wall.pickOpen') }}
      </button>
    </section>

    <p v-else-if="wallStatus === 'loading'" class="nww-line" data-testid="nww-loading">
      {{ t('mv.wall.loading') }}
    </p>

    <section v-else-if="wallStatus === 'unavailable'" class="nww-state" data-testid="nww-unavailable">
      <PhTreeStructure :size="22" class="nww-state-icon" aria-hidden="true" />
      <h2 class="nww-state-title">{{ t('mv.wall.unavailableTitle') }}</h2>
      <p class="nww-state-body">{{ t('mv.wall.unavailableBody') }}</p>
      <button class="nww-state-btn" type="button" @click="loadWall(selection, sources)">
        <PhArrowsClockwise :size="13" weight="bold" aria-hidden="true" />
        {{ t('mv.new.retry') }}
      </button>
    </section>

    <section v-else-if="wallStatus === 'error'" class="nww-state" data-testid="nww-error">
      <h2 class="nww-state-title">{{ t('mv.wall.errorTitle') }}</h2>
      <p class="nww-state-body">{{ t('mv.wall.errorBody') }}</p>
      <p v-if="wallError" class="nww-state-detail">{{ wallError }}</p>
      <button class="nww-state-btn" type="button" @click="loadWall(selection, sources)">
        <PhArrowsClockwise :size="13" weight="bold" aria-hidden="true" />
        {{ t('mv.new.retry') }}
      </button>
    </section>

    <section v-else-if="posts.length === 0" class="nww-state" data-testid="nww-nothing">
      <PhImages :size="22" class="nww-state-icon" aria-hidden="true" />
      <h2 class="nww-state-title">{{ t('mv.wall.nothingTitle') }}</h2>
      <p class="nww-state-body">{{ t('mv.wall.nothingBody') }}</p>
    </section>

    <template v-else>
      <div
        :ref="setContainer"
        class="nww-wall"
        data-testid="nww-wall"
        role="list"
        :data-columns="columns"
        :style="{ height: `${containerHeight}px` }"
      >
        <WallTile
          v-for="(post, index) in posts"
          :key="`${post.source}:${post.id}`"
          :post="post"
          :placement="placements[index]"
          :caption-height="captionFor(`${post.source}:${post.id}`)"
          :chips="chipsFor(post)"
          :selected-tags="selection"
          :owned="isOwned(post)"
          :phase="phaseOf(post)"
          :detail="detailOf(post)"
          :download-allowed="serverDownloadAllowed"
          :eager="index < EAGER_TILES"
          @open="openAt(index)"
          @tag="onTagClick"
          @download="startDownload(post)"
          @ratio="onRatio(`${post.source}:${post.id}`, $event)"
        />
      </div>

      <div class="nww-more-row">
        <button
          v-if="hasMore"
          class="nww-state-btn"
          type="button"
          data-testid="nww-more"
          :disabled="loadingMore"
          @click="loadMore"
        >
          {{ loadingMore ? t('mv.wall.loadingMore') : t('mv.wall.more') }}
        </button>
        <p v-else class="nww-line" data-testid="nww-end">{{ t('mv.wall.end') }}</p>
      </div>

      <!-- The observer's target. A 1px box, not a banner: it is a sensor. -->
      <div :ref="setSentinel" class="nww-sentinel" aria-hidden="true"></div>
    </template>

    <WallPicker
      v-if="pickerOpen"
      :groups="pickerGroups"
      :status="categoriesStatus"
      :selected="selection"
      :full="full"
      :pinned="pinnedTags"
      :busy="favouriteBusy"
      :failure="favouriteFailure"
      @add="add"
      @remove="remove"
      @favourite="toggleFavourite"
      @close="pickerOpen = false"
    />
  </div>
</template>

<style scoped>
/* Page gutter, no `max-width` cap: a wall is full-bleed by the project's own rule,
   and a copy block gets a MEASURE (`ch`), which is typographic, not a cap. */
.nww-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 26px 28px 56px;
  min-width: 0;
}

/* ---------- head ---------- */
.nww-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}

.nww-title {
  font-family: var(--font-display);
  font-size: clamp(22px, 2.4vw, 30px);
  font-weight: 700;
  line-height: 1.05;
  letter-spacing: -0.02em;
  color: var(--text);
}

.nww-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.nww-pick-open {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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

.nww-pick-open:hover {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
}

.nww-pick-open:focus-visible,
.nww-clear:focus-visible,
.nww-selected-x:focus-visible,
.nww-state-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nww-clear {
  height: 30px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition);
}

.nww-clear:hover {
  border-color: var(--border);
  color: var(--text);
}

/* ---------- the selection row ---------- */
.nww-selection {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.nww-selected {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 260px;
  padding: 2px 4px 2px 8px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-chip);
  background: var(--accent-glow);
  font-size: 12px;
  line-height: 18px;
}

.nww-selected-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nww-selected-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
}

.nww-selected-x:hover {
  background: var(--surface2);
  color: var(--text);
}

.nww-selection-note {
  font-size: 11px;
  color: var(--warning);
}

/* ---------- notices ---------- */
.nww-silent {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 10px;
  border-left: 2px solid var(--border-light);
  border-radius: var(--radius-sm);
  background: var(--surface);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text2);
}

/* ---------- the wall ---------- */
.nww-wall {
  position: relative;
  width: 100%;
  /* Containment, and it is load-bearing: a tile is positioned at the width the
     packer last measured, and the packer repacks after a resize — for that window
     this box is narrower than its content, and without the clip the PAGE could be
     panned sideways. `clip` (not `hidden`) leaves the vertical axis alone.
     `overflow-clip-margin` keeps the hover growth on the first and last column. */
  overflow-x: clip;
  overflow-clip-margin: 12px;
}

.nww-more-row {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
}

.nww-sentinel {
  width: 100%;
  height: 1px;
}

/* ---------- states ----------
   One panel, one sentence, one way forward. Never a spinner: every state here is
   a fact (nothing chosen / not connected / broken / nothing new), and a spinner
   claims none of them. */
.nww-state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 20px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.nww-state-icon {
  color: var(--text2);
}

.nww-state-title {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.nww-state-body {
  max-width: 62ch;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text2);
}

.nww-state-detail {
  max-width: 62ch;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text2);
  overflow-wrap: anywhere;
}

.nww-state-btn {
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

.nww-state-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.nww-state-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.nww-line {
  font-size: 12px;
  color: var(--text2);
}

/* ---------- narrow ---------- */
@media (max-width: 980px) {
  .nww-page {
    padding: 20px 16px 48px;
  }

  .nww-head {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nww-pick-open,
  .nww-clear,
  .nww-state-btn,
  .nww-selected-x {
    transition: none;
  }
}
</style>
