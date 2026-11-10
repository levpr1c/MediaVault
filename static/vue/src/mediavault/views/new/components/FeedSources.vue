<script setup lang="ts">
/**
 * The one row of source pills, and the reason it is one row.
 *
 * ── WHY A SINGLE GLOBAL ROW AND NOT A SELECTOR PER FEED ─────────────────────
 * The owner's words: «один ряд» of source pills at the top, applying to every feed.
 * Ten artists means ten cards; a per-card selector would be ten copies of the same
 * choice, ten chances to disagree, and ten times the vertical space before the first
 * thumbnail. The row is the page's only piece of filtering state, so it lives once.
 *
 * ── WHY THE LIST IS NOT TYPED OUT HERE ─────────────────────────────────────
 * `feed-sources.ts` translates the search page's canonical `STATIC_SOURCES` row, so
 * this component never names a site — the order, the labels and the icons are all
 * somebody else's single authority. Adding a site to the registry adds a pill.
 *
 * ── WHY THE LAST PILL CANNOT BE SWITCHED OFF ───────────────────────────────
 * An empty set is not "all sources", it is a request the endpoint answers as a
 * failure — so the press is refused (`toggleSource` returns the same row) instead of
 * producing ten cards that each have to explain why they are empty.
 */

import { useI18n } from 'vue-i18n'

import { FEED_SOURCES } from '../feed-sources'

const props = defineProps<{ selected: readonly string[] }>()

const emit = defineEmits<{ toggle: [id: string] }>()

const { t } = useI18n()

function isOn(id: string): boolean {
  return props.selected.includes(id)
}
</script>

<template>
  <div class="nwf-sources" data-testid="nwf-sources">
    <span class="nwf-sources-label">{{ t('mv.new.sourcesLabel') }}</span>
    <div class="nwf-sources-row" role="group" :aria-label="t('mv.new.sourcesLabel')">
      <button
        v-for="source in FEED_SOURCES"
        :key="source.id"
        class="nwf-pill"
        type="button"
        data-testid="nwf-source-pill"
        :data-source="source.id"
        :aria-pressed="isOn(source.id)"
        :title="t('mv.new.feeds.sourceScope', { source: source.label })"
        @click="emit('toggle', source.id)"
      >
        <component :is="source.icon" class="nwf-pill-icon" :size="13" weight="bold" aria-hidden="true" />
        <span class="nwf-pill-label">{{ source.label }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
/* The row sits under the title and above the list: full width, one line, never
   wrapping (the owner asked for ONE row — a wrapped row reads as two rows of
   filtering state). At narrow widths it scrolls horizontally instead. */
.nwf-sources {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.nwf-sources-label {
  flex-shrink: 0;
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text2);
}

.nwf-sources-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding-bottom: 2px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
  /* A scroller that steals the wheel on a vertical page is worse than a clipped
     row: touch pans sideways, a mouse reaches the far pills with the wheel held
     over them, and nothing hijacks the page's own scroll. */
  overscroll-behavior-x: contain;
}

.nwf-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface);
  color: var(--text2);
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background var(--transition),
    border-color var(--transition),
    color var(--transition);
}

.nwf-pill:hover {
  border-color: var(--border-light);
  color: var(--text);
}

.nwf-pill:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Pressed = this site is asked for every feed. The accent is the mediavault one
   (`#64b5f6`), tinted through `--accent-glow` rather than a second colour: a pill
   row with five different fills would read as five different kinds of control. */
.nwf-pill[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-glow);
  color: var(--text);
}

.nwf-pill[aria-pressed='true'] .nwf-pill-icon {
  color: var(--accent);
}

.nwf-pill-icon {
  flex-shrink: 0;
  color: var(--text2);
  transition: color var(--transition);
}

@media (max-width: 599.98px) {
  /* The label would eat a third of the row on a phone. The group keeps its
     accessible name (`aria-label`), so nothing is lost to a screen reader. */
  .nwf-sources-label {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nwf-pill,
  .nwf-pill-icon {
    transition: none;
  }
}
</style>
