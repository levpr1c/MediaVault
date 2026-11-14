<script setup lang="ts">
/**
 * Per-source failures, spoken out loud.
 *
 * ── WHY THIS EXISTS AT ALL ──────────────────────────────────────────────────
 * `/api/new/posts` fans out to several sites. One of them can be rate-limited
 * while the others answer. The temptation is to render `posts` and ignore
 * `errors` — and then a rate-limited source is indistinguishable from a source
 * that had nothing new, which is exactly the claim the reader is here to check.
 *
 * So the notice is quiet (it is not a page error: the results below are real and
 * usable) but it NAMES each source and repeats the server's own wording. The
 * message is never invented, never summarised into "some sources failed", and
 * never truncated — `error` is server text and is rendered as text, not HTML.
 */

import { useI18n } from 'vue-i18n'
import { PhWarningCircle } from '@phosphor-icons/vue'

import type { SourceError } from '../types'

defineProps<{ errors: SourceError[] }>()

const { t } = useI18n()
</script>

<template>
  <aside v-if="errors.length > 0" class="nw-notice" role="status" data-testid="nw-source-errors">
    <div class="nw-notice-head">
      <PhWarningCircle :size="13" weight="fill" class="nw-notice-icon" aria-hidden="true" />
      <span class="nw-caps">{{ t('mv.wall.errorsTitle') }}</span>
    </div>
    <ul class="nw-notice-list">
      <li v-for="entry in errors" :key="entry.source" class="nw-notice-row" data-testid="nw-source-error">
        <span class="nw-notice-source">{{ entry.source }}</span>
        <span class="nw-notice-msg">{{ entry.error }}</span>
      </li>
    </ul>
  </aside>
</template>

<style scoped>
/* A quiet panel: surface, hairline, and a single warning rule on the left. It
   sits between the controls and the grid, so it is read BEFORE the results it
   qualifies — a footnote after fifteen cards is a footnote nobody reads. */
.nw-notice {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-left: 2px solid var(--warning);
  border-radius: var(--radius-sm);
}

.nw-notice-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.nw-notice-icon {
  flex-shrink: 0;
  color: var(--warning);
}

.nw-notice-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.nw-notice-row {
  display: flex;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.45;
}

.nw-notice-source {
  flex-shrink: 0;
  font-weight: 600;
  color: var(--text);
}

.nw-notice-msg {
  min-width: 0;
  color: var(--text2);
  white-space: normal;
  overflow-wrap: anywhere;
}

.nw-caps {
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text2);
}
</style>
