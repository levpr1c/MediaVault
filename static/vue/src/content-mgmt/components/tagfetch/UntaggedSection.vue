<script setup lang="ts">
/**
 * UntaggedSection — «Без тегов»: the files the tagfetch pipeline has not covered.
 *
 * PLACEMENT. This is a block on the tagfetch LANDING (TagFetchView.vue) rather
 * than a fourth route, for two reasons:
 *   · a new SPA path must also be added to `_LIVE_CM_SPA_PATHS` in
 *     `routes/pages.py`, else a deep link 404s at the shell. That file is not
 *     part of this change, so a route would ship half-wired;
 *   · the landing is already the *what can I do here* screen — two cards for the
 *     two ACTIONS (manual / auto). This block is the STATE those actions leave
 *     behind, which is exactly what someone landing on the screen needs to see
 *     before choosing a mode.
 *
 * The two big numbers ARE the filter. Rendering them as dead counters next to a
 * separate filter would let the headline and the list disagree; here clicking
 * «Never fetched» is the only way to filter by it, so they cannot.
 *
 * SFW: the thumbnails use the shared `isSfwMasked` + `SfwVeil` recipe of every
 * other content-mgmt surface (`data-sfw-mask` on the cell, the veil inside a
 * positioned parent, reveal on the control underneath). No second mask.
 *
 * COMIC PAGES: the «Учитывать комиксы» switch (`IncludeComicsToggle`) is the
 * section's scope control. It is deliberately ABOVE the two count tiles: the
 * tiles read `counts` from the same response the rows came in, so flipping the
 * switch re-reads the set and the numbers move with it — there is no local
 * recount anywhere in this file, and there must never be one. The flag also
 * rides on every retry body, including per-row retries.
 */
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowsClockwise, PhWarningCircle } from '@phosphor-icons/vue'
import SfwVeil from '../../../shared/sfw/SfwVeil.vue'
import { isSfwMasked, revealFile, sfwCopy } from '../../../shared/sfw'
import { useUntagged } from '../../composables/useUntagged'
import type { UntaggedFilter, UntaggedItem } from '../../composables/useUntagged'
import IncludeComicsToggle from './IncludeComicsToggle.vue'

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    /**
     * Show this section's own progress bar. Default `true` keeps the standalone
     * section exactly as it was; the portal's mode 03 passes `false` because the
     * job dock is the ONE place a running job is drawn — two bars for one run is
     * the defect the dock exists to remove.
     */
    showJob?: boolean
  }>(),
  { showJob: true },
)

const {
  items,
  counts,
  folders,
  total,
  pages,
  page,
  filter,
  folder,
  loading,
  error,
  job,
  jobActive,
  jobProgress,
  retryError,
  retryPending,
  load,
  setFilter,
  setFolder,
  setPage,
  retry,
} = useUntagged()

onMounted(() => {
  void load()
})

/** «Перезапустить все N» — N is the FILTERED set, the same rows on screen. */
const retryAllLabel = computed(() =>
  t('cm.tagfetch.untagged.retryAll', { n: total.value }),
)

const stateButtons = computed<Array<{ key: UntaggedFilter; labelKey: string; count: number }>>(() => [
  { key: 'never_fetched', labelKey: 'cm.tagfetch.untagged.neverFetched', count: counts.value.never_fetched },
  { key: 'no_match', labelKey: 'cm.tagfetch.untagged.noMatch', count: counts.value.no_match },
])

/**
 * Folder options. The media ROOT is the bucket `folder === ''`, which the same
 * value as «all folders» in the query string — so it is reachable through «All
 * folders» only and is not offered as its own option. Its rows are still counted
 * in both headline numbers.
 */
const folderOptions = computed(() =>
  folders.value.filter((bucket) => bucket.folder !== ''),
)

function thumbUrl(item: UntaggedItem): string {
  return `/api/thumbnail?path=${encodeURIComponent(item.path)}`
}

function masked(item: UntaggedItem): boolean {
  return isSfwMasked(item.path)
}

function stateLabel(item: UntaggedItem): string {
  return item.state === 'no_match'
    ? t('cm.tagfetch.untagged.noMatch')
    : t('cm.tagfetch.untagged.neverFetched')
}

function foundLabel(item: UntaggedItem): string {
  if (!item.found_at) return t('cm.tagfetch.untagged.neverAsked')
  return new Date(item.found_at * 1000).toLocaleDateString()
}

function onRetryOne(item: UntaggedItem): void {
  void retry({ paths: [item.path] })
}

function onRetryAll(): void {
  void retry({ state: filter.value, folder: folder.value })
}
</script>

<template>
  <section class="tu glass-panel">
    <div class="tu-head">
      <h2 class="tu-title">{{ t('cm.tagfetch.untagged.title') }}</h2>
      <span class="tu-badge" :title="t('cm.tagfetch.untagged.hint')">{{ counts.all }}</span>
      <span class="tu-spacer" />
      <button
        type="button"
        class="action-btn"
        :disabled="jobActive || retryPending || total === 0"
        data-testid="tu-retry-all"
        @click="onRetryAll"
      >
        <PhArrowsClockwise :size="14" />
        {{ retryAllLabel }}
      </button>
    </div>

    <p class="tu-hint">{{ t('cm.tagfetch.untagged.hint') }}</p>

    <!-- Scope control. It sits above the counts because it is what they
         describe: flipping it re-reads the set, so the two numbers below move
         on their own. Nothing is filtered here — the flag is a query param on
         the list and on the retry body. -->
    <IncludeComicsToggle />

    <!-- The two states. Clicking one is the filter for it. -->
    <div class="tu-states" role="group" :aria-label="t('cm.tagfetch.untagged.title')">
      <button
        type="button"
        class="tu-state"
        :class="{ 'tu-state--active': filter === 'all' }"
        @click="setFilter('all')"
      >
        <span class="tu-state-n">{{ counts.all }}</span>
        <span class="tu-state-l">{{ t('cm.tagfetch.untagged.stateAll') }}</span>
      </button>
      <button
        v-for="option in stateButtons"
        :key="option.key"
        type="button"
        class="tu-state"
        :class="{ 'tu-state--active': filter === option.key }"
        :data-testid="`tu-state-${option.key}`"
        @click="setFilter(option.key)"
      >
        <span class="tu-state-n">{{ option.count }}</span>
        <span class="tu-state-l">{{ t(option.labelKey) }}</span>
      </button>
    </div>

    <p class="tu-state-hint">
      {{ filter === 'no_match'
        ? t('cm.tagfetch.untagged.noMatchHint')
        : t('cm.tagfetch.untagged.neverFetchedHint') }}
    </p>

    <!-- Folder scope -->
    <label v-if="folderOptions.length > 0" class="tu-folder">
      <span class="tu-folder-label">{{ t('cm.tagfetch.untagged.folder') }}</span>
      <select
        :value="folder"
        class="tu-folder-select"
        @change="setFolder(($event.target as HTMLSelectElement).value)"
      >
        <option value="">{{ t('cm.tagfetch.untagged.folderAll') }}</option>
        <option v-for="bucket in folderOptions" :key="bucket.folder" :value="bucket.folder">
          {{ bucket.folder }} ({{ bucket.count }})
        </option>
      </select>
    </label>

    <!-- Job progress: the run is server-side, this only reads it -->
    <div v-if="props.showJob && jobActive && job" class="tu-job" data-testid="tu-job">
      <div class="tu-job-line">
        <span>{{ t('cm.tagfetch.untagged.retrying', { done: job.done, total: job.total }) }}</span>
        <span class="tu-job-pct">{{ jobProgress }}%</span>
      </div>
      <div class="tu-job-bar"><span :style="{ width: `${jobProgress}%` }" /></div>
    </div>
    <p v-else-if="props.showJob && job && job.status === 'done'" class="tu-job-done">
      {{ t('cm.tagfetch.untagged.retryDone', {
        matched: job.matched,
        untagged: job.still_untagged,
        withheld: job.withheld,
      }) }}
    </p>

    <p v-if="retryError" class="tu-warning">
      <PhWarningCircle :size="16" :aria-hidden="true" />
      <span>{{ t('cm.tagfetch.untagged.retryFailed') }} {{ retryError }}</span>
    </p>

    <p v-if="error" class="tu-warning">
      <PhWarningCircle :size="16" :aria-hidden="true" />
      <span>{{ t('cm.tagfetch.untagged.loadFailed') }} {{ error }}</span>
    </p>

    <p v-else-if="loading && items.length === 0" class="tu-empty">{{ t('cm.tagfetch.untagged.loading') }}</p>

    <p v-else-if="items.length === 0" class="tu-empty" data-testid="tu-empty">
      {{ t('cm.tagfetch.untagged.empty') }}
    </p>

    <ul v-else class="tu-list">
      <li
        v-for="item in items"
        :key="item.path"
        class="tu-row"
        :data-sfw-mask="masked(item) ? 'true' : 'false'"
        :data-path="item.path"
      >
        <button
          v-if="masked(item)"
          type="button"
          class="tu-thumb"
          :aria-label="sfwCopy().label"
          @click="revealFile(item.path)"
        >
          <img :src="thumbUrl(item)" :alt="item.name" loading="lazy" class="tu-thumb-img">
          <SfwVeil />
        </button>
        <div v-else class="tu-thumb">
          <img :src="thumbUrl(item)" :alt="item.name" loading="lazy" class="tu-thumb-img">
        </div>

        <div class="tu-meta">
          <span class="tu-name" :title="item.path">{{ item.name }}</span>
          <span class="tu-sub">
            <span class="tu-pill">{{ stateLabel(item) }}</span>
            <span v-if="item.folder" class="tu-folder-name">{{ item.folder }}</span>
            <span class="tu-when">{{ foundLabel(item) }}</span>
          </span>
        </div>

        <button
          type="button"
          class="action-btn tu-retry-one"
          :disabled="jobActive || retryPending"
          @click="onRetryOne(item)"
        >
          {{ t('cm.tagfetch.untagged.retry') }}
        </button>
      </li>
    </ul>

    <div v-if="pages > 1" class="tu-pager">
      <button type="button" class="action-btn" :disabled="page <= 1" @click="setPage(page - 1)">
        {{ t('cm.tagfetch.untagged.prev') }}
      </button>
      <span class="tu-pager-label">{{ t('cm.tagfetch.untagged.pageOf', { page, pages }) }}</span>
      <button type="button" class="action-btn" :disabled="page >= pages" @click="setPage(page + 1)">
        {{ t('cm.tagfetch.untagged.next') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.tu {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 20px;
  border-radius: var(--radius-panel);
  min-width: 0;
}

/* ── Head: caps title + count badge, same recipe as .tfa-section-head ── */
.tu-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
}

.tu-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: 15px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text);
}

/* Count badge = pill on --surface2, never an accent fill (vision 2f). */
.tu-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  padding: 1px 8px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.tu-spacer {
  flex: 1;
}

.tu-hint {
  margin: 0;
  max-width: 78ch;
  font-size: 13px;
  color: var(--text2);
  text-wrap: pretty;
}

/* ── The two states. Tiles, not chips: the number is the label. ── */
.tu-states {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.tu-state {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 132px;
  padding: 10px 14px;
  border: 1px solid var(--glass-border);
  border-radius: var(--radius-card);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  text-align: left;
  transition: border-color var(--transition), color var(--transition);
}

.tu-state:hover {
  border-color: var(--glass-border-strong);
  color: var(--text);
}

.tu-state--active {
  border-color: var(--accent);
  color: var(--text);
}

.tu-state-n {
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--text);
  line-height: 1.1;
}

.tu-state-l {
  font-size: 12px;
  color: var(--text2);
}

.tu-state-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text2);
}

/* ── Folder scope ── */
.tu-folder {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text2);
}

.tu-folder-select {
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
}

/* ── Job progress: one amber sweep, gated by reduced-motion below ── */
.tu-job {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tu-job-line {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tu-job-bar {
  height: 3px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  overflow: hidden;
}

.tu-job-bar span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width var(--transition-slow);
}

.tu-job-done {
  margin: 0;
  font-size: 12px;
  color: var(--text2);
}

/* ── Warnings / empty ── */
.tu-warning {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--radius-panel);
  color: var(--warning);
  font-size: 13px;
}

.tu-empty {
  margin: 0;
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text2);
}

/* ── The list. Flat rows: glass belongs to the frame only. ── */
.tu-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tu-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 8px;
  border-radius: var(--radius);
  min-width: 0;
}

.tu-row:hover {
  background: var(--surface2);
}

/* Fixed frame + cover: /api/thumbnail serves a 21/9 crop for out-of-range
   aspects and the untouched original otherwise, so the served aspect differs
   from the payload's. `object-fit: cover` is mandatory here, not decorative. */
.tu-thumb {
  position: relative;
  display: block;
  flex-shrink: 0;
  width: 96px;
  height: 56px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface2);
  overflow: hidden;
  cursor: default;
}

button.tu-thumb {
  cursor: pointer;
}

.tu-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.tu-meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.tu-name {
  font-size: 13px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tu-sub {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11px;
  color: var(--text2);
}

.tu-pill {
  padding: 0 6px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
}

.tu-folder-name,
.tu-when {
  font-variant-numeric: tabular-nums;
}

.tu-retry-one {
  flex-shrink: 0;
}

.tu-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding-top: 8px;
}

.tu-pager-label {
  font-size: 12px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tu-state:focus-visible,
.tu-thumb:focus-visible,
.tu-folder-select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .tu-state,
  .tu-job-bar span {
    transition: none !important;
  }
}
</style>
