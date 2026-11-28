<script setup lang="ts">
/**
 * TagFetchLibraryStrip — three numbers, their denominator, and the state of the library.
 *
 * Every figure is the server's: `GET /api/tagfetch/untagged` answers `counts` in
 * the same pass that builds the rows, and `/api/gallery` supplies the corpus
 * size. Nothing is recomputed here, so the strip and the «Автотеги» list cannot
 * contradict each other.
 *
 * THE DENOMINATOR IS PART OF THE SENTENCE (2026-11-28). The owner read
 * «938 без тегов · 938 не запрашивали · 0 не найдено» as "there is more to tag
 * here" while a full library scan was on folder four of 1328 — the numbers were
 * a snapshot of four folders, and nothing on screen said so. «X без тегов · из Y
 * в базе» cannot be read that way, because a denominator makes a partial count
 * look partial.
 *
 * AND WHEN A SCAN IS RUNNING, THE STRIP SAYS IT (same reason). `scan` comes from
 * `useLibraryScan()` — one poll of `/api/admin/scan-progress`, the readout the
 * admin database view already shows. The line explains the numbers; it gates
 * nothing. «Прогнать» stays usable during a rebuild, so the note cannot become a
 * wall.
 *
 * THE NUMERATOR HAS A SCOPE, AND THE STRIP NAMES IT (2026-11-28, second report).
 * The remaining ambiguity was arithmetic: «1238 без тегов · из 3054 в базе» while
 * 1688 of those 3054 rows are comic pages the listing excludes by default. The
 * qualifier is a control, not a caption — it states the scope AND changes it —
 * because a scope you can only read is a scope you cannot check. It comes from
 * `useUntagged().includeComics`, i.e. from the flag the request actually sent, so
 * it cannot be hardcoded: flip it and the numerator, the folder totals and the
 * retry body all move with it.
 *
 * What this component used to be — a legend of five states, three of which the
 * data cannot produce, plus a note explaining that gap — was a description of the
 * backend. The numbers are the fact; the rest was commentary.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { UntaggedCounts } from '../../../composables/useUntagged'
import type { LibraryScan } from '../../../composables/useLibraryScan'

const props = defineProps<{
  counts: UntaggedCounts
  /** `null` until `/api/gallery?per_page=1` answers — never guessed. */
  filesTotal: number | null
  error: string
  /** Absent or `null` = nobody asked; the line is drawn only for a live scan. */
  scan?: LibraryScan | null
  /** The scope the numbers were fetched at — never a literal. */
  includeComics?: boolean
}>()

const emit = defineEmits<{ toggleScope: [] }>()

const { t } = useI18n()

/**
 * One line, no paragraph: `{done} / {total} папок` when the scan has listed its
 * folders, a bare note before that (`total_folders` starts at 0).
 */
const scanLine = computed<string>(() => {
  const s = props.scan
  if (!s?.active) return ''
  return s.total > 0
    ? t('cm.tagfetch.portal.scanLine', { done: s.done, total: s.total })
    : t('cm.tagfetch.portal.scanLineOpen')
})
</script>

<template>
  <div class="tfl" :aria-label="t('cm.tagfetch.portal.library')" role="group">
    <span class="tfl-cell">
      <b class="tfl-num">{{ props.counts.all }}</b>
      <span class="tfl-label">{{ t('cm.tagfetch.portal.noTags') }}</span>
      <!-- The scope of the numerator, stated and switchable in the same place. -->
      <button
        type="button"
        class="tfl-scope"
        :class="{ 'tfl-scope--on': props.includeComics }"
        :aria-pressed="props.includeComics === true"
        :title="t('cm.tagfetch.portal.comicsToggle')"
        @click="emit('toggleScope')"
      >
        {{ props.includeComics ? t('cm.tagfetch.portal.comicsIn') : t('cm.tagfetch.portal.comicsOut') }}
      </button>
      <!-- The denominator lives in the same sentence: «938 без тегов · из 2130 в базе». -->
      <span v-if="props.filesTotal !== null" class="tfl-of">
        {{ t('cm.tagfetch.portal.ofTotal', { n: props.filesTotal }) }}
      </span>
    </span>
    <span class="tfl-cell">
      <b class="tfl-num tfl-num--plain">{{ props.counts.never_fetched }}</b>
      <span class="tfl-label">{{ t('cm.tagfetch.portal.states.never') }}</span>
    </span>
    <span class="tfl-cell">
      <b class="tfl-num tfl-num--warn">{{ props.counts.no_match }}</b>
      <span class="tfl-label">{{ t('cm.tagfetch.portal.states.unresolved') }}</span>
    </span>
    <p v-if="scanLine" class="tfl-scan">{{ scanLine }}</p>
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

/* The denominator is part of the «без тегов» clause, not a figure of its own:
   same 12px as the labels, a middot instead of a second column, so it reads as
   one phrase and cannot be mistaken for a separate statistic. */
.tfl-of {
  font-size: 12px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tfl-of::before {
  content: '· ';
}

/* The scope qualifier is a control: a quiet chip that states the current set and
   flips it on click. Accent stays on the BORDER only — it is never small text. */
.tfl-scope {
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 11px;
  line-height: 1.5;
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition);
}

.tfl-scope:hover {
  color: var(--text);
  border-color: var(--border-light);
}

.tfl-scope--on {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--surface2);
  color: var(--text);
}

.tfl-scope:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* One line under the counts. It explains what the numbers cover; it blocks
   nothing, so it is written as a note and not as a warning. */
.tfl-scan {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-basis: 100%;
  margin: 0;
  font-size: 12px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tfl-scan::before {
  content: '';
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--accent);
  animation: tfl-pulse 1.6s ease-in-out infinite alternate;
}

@keyframes tfl-pulse {
  from {
    opacity: 0.35;
  }
  to {
    opacity: 1;
  }
}

.tfl-error {
  font-size: 12px;
  color: var(--warning);
}

@media (prefers-reduced-motion: reduce) {
  .tfl-scan::before {
    animation: none;
  }

  .tfl-scope {
    transition: none;
  }
}
</style>
