<script setup lang="ts">
/**
 * TagFetchLibraryStrip — «Библиотека»: the state of the corpus, on the landing.
 *
 * EVERY NUMBER HERE COMES FROM THE SERVER. `GET /api/tagfetch/untagged` answers
 * `counts{all, never_fetched, no_match}` and `folders[]` in the same pass that
 * builds the rows, so the strip and mode 03 cannot disagree. Nothing is
 * recomputed client-side — a client subtraction is exactly what makes a headline
 * contradict its list when a filter or the comics scope moves.
 *
 * The comics switch is the SHARED scope bit (`includeComics.ts`): flipping it
 * re-reads the set through `useUntagged`'s watcher, so the three numbers below
 * move on their own. That is why this component owns no state at all.
 *
 * THE LEGEND IS THE HONEST PART. Five states, but the queue can only produce
 * two: `untagged_state()` maps `scan_results.tags_found` to `0 → no_match` and
 * everything else → `never_fetched`, so «asked and no source answered» has no
 * per-row column, and «proposed» has no writer. The strip says which two are
 * live and what the other three would need, instead of painting five pills the
 * data cannot back.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import IncludeComicsToggle from '../IncludeComicsToggle.vue'
import TagfetchStatePill from './TagfetchStatePill.vue'
import { PRODUCIBLE_STATES, STATE_TONES, type FileState } from './states'
import type { UntaggedCounts, UntaggedFolderTotal } from '../../../composables/useUntagged'

const props = defineProps<{
  counts: UntaggedCounts
  folders: UntaggedFolderTotal[]
  /** `null` until `/api/gallery?per_page=1` answers — never guessed. */
  filesTotal: number | null
  loading: boolean
  error: string
}>()

const { t } = useI18n()

const LEGEND: FileState[] = ['ready', 'unresolved', 'never', 'void', 'proposed']

/** Six buckets is what reads as a breakdown; the rest are a tail, not a table. */
const topFolders = computed(() => props.folders.filter((f) => f.folder !== '').slice(0, 6))

const maxFolder = computed(() => Math.max(1, ...topFolders.value.map((f) => f.count)))

function widthFor(bucket: UntaggedFolderTotal): string {
  return `${Math.max(4, Math.round((bucket.count / maxFolder.value) * 100))}%`
}

function isProducible(state: FileState): boolean {
  return PRODUCIBLE_STATES.includes(state)
}
</script>

<template>
  <section class="tfl-lib" :aria-label="t('cm.tagfetch.portal.library')">
    <div class="tfl-lib-head">
      <h2 class="tfl-lib-title">{{ t('cm.tagfetch.portal.library') }}</h2>
      <p class="tfl-lib-hint">{{ t('cm.tagfetch.portal.libraryHint') }}</p>
      <span class="tfl-spacer" />
      <IncludeComicsToggle />
    </div>

    <p v-if="error" class="tfl-lib-error">{{ t('cm.tagfetch.untagged.loadFailed') }} {{ error }}</p>

    <div class="tfl-lib-grid">
      <div class="tfl-cell">
        <span class="tfl-num">{{ counts.all }}</span>
        <span class="tfl-cell-label">{{ t('cm.tagfetch.portal.noTags') }}</span>
        <span class="tfl-cell-note">{{ t('cm.tagfetch.portal.noTagsNote') }}</span>
        <span v-if="filesTotal !== null" class="tfl-cell-foot">
          {{ t('cm.tagfetch.portal.filesTotal', { n: filesTotal }) }}
        </span>
      </div>

      <div class="tfl-cell">
        <span class="tfl-num tfl-num--dim">{{ counts.never_fetched }}</span>
        <span class="tfl-cell-label">
          <TagfetchStatePill state="never" />
        </span>
        <span class="tfl-cell-note">{{ t('cm.tagfetch.portal.neverNote') }}</span>
      </div>

      <div class="tfl-cell">
        <span class="tfl-num tfl-num--warn">{{ counts.no_match }}</span>
        <span class="tfl-cell-label">
          <TagfetchStatePill state="unresolved" />
        </span>
        <span class="tfl-cell-note">{{ t('cm.tagfetch.portal.noMatchNote') }}</span>
      </div>

      <div class="tfl-cell tfl-cell--folders">
        <span class="tfl-kicker">{{ t('cm.tagfetch.portal.byFolder') }}</span>
        <ul v-if="topFolders.length > 0" class="tfl-folders">
          <li v-for="bucket in topFolders" :key="bucket.folder" class="tfl-folder">
            <span class="tfl-folder-row">
              <span class="tfl-folder-name" :title="bucket.folder">{{ bucket.folder }}</span>
              <b>{{ bucket.count }}</b>
            </span>
            <span class="tfl-folder-bar"><i :style="{ width: widthFor(bucket) }" /></span>
          </li>
        </ul>
        <p v-else-if="loading" class="tfl-cell-foot">{{ t('cm.tagfetch.untagged.loading') }}</p>
        <p v-else class="tfl-cell-foot">{{ t('cm.tagfetch.untagged.empty') }}</p>
      </div>
    </div>

    <div class="tfl-legend">
      <span class="tfl-kicker">{{ t('cm.tagfetch.portal.legend') }}</span>
      <ul class="tfl-legend-list">
        <li
          v-for="state in LEGEND"
          :key="state"
          class="tfl-legend-item"
          :class="{ 'tfl-legend-item--planned': !isProducible(state) }"
          :style="{ '--st': STATE_TONES[state].color }"
        >
          <TagfetchStatePill :state="state" size="sm" />
          <span v-if="!isProducible(state)" class="tfl-legend-planned">
            {{ t('cm.tagfetch.portal.legendPlanned') }}
          </span>
        </li>
      </ul>
      <p class="tfl-legend-note">{{ t('cm.tagfetch.portal.legendNote') }}</p>
    </div>
  </section>
</template>

<style scoped>
.tfl-lib {
  margin-top: 24px;
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  background: var(--surface);
  overflow: hidden;
}

.tfl-lib-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border);
}

.tfl-lib-title {
  font-family: var(--font-heading);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text2);
}

.tfl-lib-hint {
  font-size: 12px;
  color: var(--text2);
}

.tfl-spacer {
  flex: 1;
}

.tfl-lib-error {
  padding: 10px 20px;
  font-size: 12px;
  color: var(--warning);
}

.tfl-lib-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(240px, 320px);
}

.tfl-cell {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 0;
  padding: 18px 20px;
  border-right: 1px solid var(--border);
}

.tfl-cell:last-child {
  border-right: 0;
}

.tfl-num {
  font-size: 34px;
  line-height: 1;
  font-weight: 750;
  letter-spacing: -0.035em;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

/* The state's own hue, not the accent: amber means "do this". */
.tfl-num--dim {
  color: #a3a3a3;
}

.tfl-num--warn {
  color: #f7b955;
}

[data-theme='light'] .tfl-num--dim {
  color: #555;
}

[data-theme='light'] .tfl-num--warn {
  color: #9a5b00;
}

.tfl-cell-label {
  display: block;
  margin-top: 10px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text);
}

.tfl-cell-note {
  display: block;
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text2);
  text-wrap: pretty;
}

.tfl-cell-foot {
  display: block;
  margin-top: 8px;
  font-size: 11px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tfl-kicker {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text2);
}

/* Two columns of folder bars: the list is a breakdown, not a table. */
.tfl-folders {
  columns: 2;
  column-gap: 18px;
  margin-top: 10px;
  list-style: none;
  padding: 0;
}

.tfl-folder {
  break-inside: avoid;
  padding-bottom: 9px;
}

.tfl-folder-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text2);
}

.tfl-folder-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tfl-folder-row b {
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.tfl-folder-bar {
  display: block;
  height: 2px;
  margin-top: 5px;
  border-radius: 2px;
  background: var(--surface3);
  overflow: hidden;
}

.tfl-folder-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  opacity: 0.55;
}

/* ── Legend ── */
.tfl-legend {
  padding: 14px 20px 16px;
  border-top: 1px solid var(--border);
}

.tfl-legend-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-top: 10px;
  list-style: none;
  padding: 0;
}

.tfl-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

/* A state the data cannot produce is dimmed, never hidden: the vocabulary is the
   honest half of this feature. */
.tfl-legend-item--planned {
  opacity: 0.72;
}

.tfl-legend-planned {
  font-size: 10.5px;
  color: var(--text2);
  white-space: nowrap;
}

.tfl-legend-note {
  margin-top: 10px;
  max-width: 92ch;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text2);
  text-wrap: pretty;
}

@media (max-width: 1100px) {
  .tfl-lib-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .tfl-cell--folders {
    grid-column: 1 / -1;
    border-top: 1px solid var(--border);
    border-right: 0;
  }
}

@media (max-width: 720px) {
  .tfl-lib-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .tfl-cell {
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }

  .tfl-cell:last-child {
    border-bottom: 0;
  }

  .tfl-folders {
    columns: 1;
  }
}
</style>
