<script setup lang="ts">
/**
 * TagFetchLibraryStrip — four numbers, nothing else.
 *
 * Every figure is the server's: `GET /api/tagfetch/untagged` answers `counts` in
 * the same pass that builds the rows, and `/api/gallery` supplies the corpus
 * size. Nothing is recomputed here, so the strip and the «Автотеги» list cannot
 * contradict each other.
 *
 * What this component used to be — a legend of five states, three of which the
 * data cannot produce, plus a note explaining that gap — was a description of the
 * backend. The four numbers are the fact; the rest was commentary.
 */
import { useI18n } from 'vue-i18n'
import type { UntaggedCounts } from '../../../composables/useUntagged'

const props = defineProps<{
  counts: UntaggedCounts
  /** `null` until `/api/gallery?per_page=1` answers — never guessed. */
  filesTotal: number | null
  error: string
}>()

const { t } = useI18n()
</script>

<template>
  <div class="tfl" :aria-label="t('cm.tagfetch.portal.library')" role="group">
    <span class="tfl-cell">
      <b class="tfl-num">{{ props.counts.all }}</b>
      <span class="tfl-label">{{ t('cm.tagfetch.portal.noTags') }}</span>
    </span>
    <span class="tfl-cell">
      <b class="tfl-num tfl-num--plain">{{ props.counts.never_fetched }}</b>
      <span class="tfl-label">{{ t('cm.tagfetch.portal.states.never') }}</span>
    </span>
    <span class="tfl-cell">
      <b class="tfl-num tfl-num--warn">{{ props.counts.no_match }}</b>
      <span class="tfl-label">{{ t('cm.tagfetch.portal.states.unresolved') }}</span>
    </span>
    <span v-if="props.filesTotal !== null" class="tfl-cell tfl-cell--total">
      {{ t('cm.tagfetch.portal.filesTotal', { n: props.filesTotal }) }}
    </span>
    <span v-if="props.error" class="tfl-error">
      {{ t('cm.tagfetch.untagged.loadFailed') }} {{ props.error }}
    </span>
  </div>
</template>

<style scoped>
.tfl {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 26px;
  padding: 10px 0 0;
  min-width: 0;
}

.tfl-cell {
  display: inline-flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}

/* The number carries the state's hue, the word stays secondary: amber means
   "look at this", grey means "nothing has happened to these yet". */
.tfl-num {
  font-size: 18px;
  line-height: 1;
  font-weight: 700;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.tfl-num--plain {
  color: #a3a3a3;
}

.tfl-num--warn {
  color: #f7b955;
}

[data-theme='light'] .tfl-num--plain {
  color: #555;
}

[data-theme='light'] .tfl-num--warn {
  color: #9a5b00;
}

.tfl-label {
  font-size: 12px;
  color: var(--text2);
}

.tfl-cell--total {
  margin-left: auto;
  font-size: 12px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tfl-error {
  font-size: 12px;
  color: var(--warning);
}

@media (max-width: 720px) {
  .tfl-cell--total {
    margin-left: 0;
  }
}
</style>
