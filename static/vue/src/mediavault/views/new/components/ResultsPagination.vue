<script setup lang="ts">
/**
 * The wall's pagination: previous / next and "page n of m".
 *
 * ── WHY BUTTONS AND NOT A PAGE-NUMBER LADDER ────────────────────────────────
 * A feed of 387 posts is 8 pages; a ladder of eight numbers is more chrome than the
 * posts it points at, and it is 8 tab stops before the reader reaches the wall.
 * Two buttons plus a readout answer the only two questions ("what am I looking at"
 * and "what is next") in one row, and the readout carries the count so nothing has
 * to be inferred.
 *
 * ── WHY THE BUTTONS ARE DISABLED, NOT HIDDEN ────────────────────────────────
 * A control that vanishes at page 1 makes the reader wonder whether pagination
 * exists at all. Disabled says "this is the first page".
 *
 * ── WHY `aria-live` IS ON THE READOUT AND NOT ON THE WALL ───────────────────
 * Announcing 50 cards is noise; announcing "page 2 of 8, 387 posts" is the whole
 * change. The wall is not re-announced, and focus stays on the button that was
 * pressed because the wall does not steal it.
 */

import { useI18n } from 'vue-i18n'
import { PhCaretLeft, PhCaretRight } from '@phosphor-icons/vue'

defineProps<{
  page: number
  pages: number
  total: number
  canPrev: boolean
  canNext: boolean
}>()

const emit = defineEmits<{ prev: []; next: [] }>()

const { t } = useI18n()
</script>

<template>
  <nav v-if="pages > 1" class="nw-pager" :aria-label="t('mv.new.pageNav')" data-testid="nw-pager">
    <button
      class="nw-pager-btn"
      type="button"
      data-testid="nw-page-prev"
      :disabled="!canPrev"
      :aria-label="t('mv.new.pagePrev')"
      @click="emit('prev')"
    >
      <PhCaretLeft :size="12" weight="bold" aria-hidden="true" />
      {{ t('mv.new.pagePrev') }}
    </button>

    <p class="nw-pager-readout" role="status" aria-live="polite" data-testid="nw-page-readout">
      {{ t('mv.new.pageOf', { page, pages }) }}
      <span class="nw-pager-total">{{ t('mv.new.resultsCountAria', { n: total }) }}</span>
    </p>

    <button
      class="nw-pager-btn"
      type="button"
      data-testid="nw-page-next"
      :disabled="!canNext"
      :aria-label="t('mv.new.pageNext')"
      @click="emit('next')"
    >
      {{ t('mv.new.pageNext') }}
      <PhCaretRight :size="12" weight="bold" aria-hidden="true" />
    </button>
  </nav>
</template>

<style scoped>
.nw-pager {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-top: 6px;
  min-width: 0;
}

.nw-pager-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.nw-pager-btn:hover:not(:disabled) {
  background: var(--surface2);
  border-color: var(--border-light);
}

.nw-pager-btn:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 2px;
}

/* Disabled, not hidden: pagination must be discoverable from page 1. */
.nw-pager-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.nw-pager-readout {
  flex: 1 1 auto;
  min-width: 0;
  text-align: center;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.nw-pager-total {
  margin-left: 6px;
  opacity: 0.8;
}

@media (prefers-reduced-motion: reduce) {
  .nw-pager-btn {
    transition: none;
  }
}
</style>
