<script setup lang="ts">
/**
 * The two controls — period and AI — as two segmented groups.
 *
 * ── WHERE THE MODE GROUP WENT ───────────────────────────────────────────────
 * There used to be a third group: "window" vs "new since last visit". Both halves
 * are gone, and not for space reasons. The cut-off is no longer a choice the
 * reader makes — the server derives it from the owner's own library — so a control
 * offering "don't do that" would be a control that changes nothing, which is the
 * one thing this file's own header already refuses.
 *
 * ── WHY THE PERIOD GROUP GOES QUIET WHEN THE LIBRARY ANSWERED ───────────────
 * `period` survives only as the FALLBACK for a tag whose local files carry no post
 * date. When `watermark.source === 'library'` the server ignores it entirely, so
 * the group is disabled AND says why. It is `aria-disabled` + no-ops rather than
 * native `disabled`, so it stays legible and can still explain itself (the same
 * idiom the mode group used).
 *
 * ── WHY SEGMENTED BUTTONS AND NOT A `<select>` ──────────────────────────────
 * There are 4 / 3 options, all short, and every one changes a request the reader
 * is watching land. A native select hides the alternatives behind a click and
 * reports the choice only after the list closes; a segmented row shows the whole
 * domain, so "what else can I ask for" is answerable without opening anything.
 *
 * ── WHY `aria-pressed` AND NOT `role="radio"` ───────────────────────────────
 * These are toggles that fire immediately — there is no form, no confirm step,
 * and every state is already the applied state. `aria-pressed` describes that
 * exactly; a radiogroup would announce a selection model with no submit.
 */

import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { AiFilter, Period } from '../types'
import { AI_FILTERS, PERIODS } from '../types'

const props = defineProps<{
  period: Period
  ai: AiFilter
  /** True when the server's cut-off came from the library, so the window is unused. */
  periodLocked: boolean
}>()

const { t } = useI18n()

const periodLabels = computed<Record<Period, string>>(() => ({
  day: t('mv.new.periodDay'),
  week: t('mv.new.periodWeek'),
  month: t('mv.new.periodMonth'),
  all: t('mv.new.periodAll'),
}))

const aiLabels = computed<Record<AiFilter, string>>(() => ({
  exclude: t('mv.new.aiExclude'),
  include: t('mv.new.aiInclude'),
  only: t('mv.new.aiOnly'),
}))

const emit = defineEmits<{
  'update:period': [period: Period]
  'update:ai': [ai: AiFilter]
}>()

function choosePeriod(next: Period): void {
  if (props.periodLocked) return
  emit('update:period', next)
}
</script>

<template>
  <div class="nw-controls">
    <div class="nw-group" role="group" :aria-label="t('mv.new.periodLabel')" :aria-disabled="periodLocked">
      <span class="nw-caps">{{ t('mv.new.periodLabel') }}</span>
      <div class="nw-seg" :data-locked="periodLocked ? 'true' : undefined" data-testid="nw-period">
        <button
          v-for="value in PERIODS"
          :key="value"
          class="nw-seg-btn"
          type="button"
          :data-value="value"
          :aria-pressed="value === period"
          :aria-disabled="periodLocked"
          @click="choosePeriod(value)"
        >{{ periodLabels[value] }}</button>
      </div>
      <p v-if="periodLocked" class="nw-note" data-testid="nw-period-locked">{{ t('mv.new.periodFromLibraryHint') }}</p>
    </div>

    <div class="nw-group" role="group" :aria-label="t('mv.new.aiLabel')">
      <span class="nw-caps">{{ t('mv.new.aiLabel') }}</span>
      <div class="nw-seg" data-testid="nw-ai">
        <button
          v-for="value in AI_FILTERS"
          :key="value"
          class="nw-seg-btn"
          type="button"
          :data-value="value"
          :aria-pressed="value === ai"
          @click="emit('update:ai', value)"
        >{{ aiLabels[value] }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.nw-controls {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.nw-group {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

/* One track per group, so the segments read as one control rather than as N
   separate buttons: the inner dividers are the track, not each button's border. */
.nw-seg {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 2px;
  padding: 2px;
  background: var(--surface2);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.nw-seg-btn {
  min-width: 0;
  padding: 5px 4px;
  border: 0;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  white-space: normal;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition:
    background var(--transition),
    color var(--transition);
}

.nw-seg-btn:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 6%, transparent);
}

/* Pressed = the applied value. Accent container + a legible ink, never the
   accent itself as small text (`#6366f1` on `#121212` is 4.19:1). */
.nw-seg-btn[aria-pressed='true'] {
  background: var(--v2c-primary-container);
  color: var(--v2c-on-primary-container);
  font-weight: 600;
}

.nw-seg-btn:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 1px;
}

/* Locked: dimmed, and hover is switched off so nothing invites a click that
   will be ignored. */
.nw-seg[data-locked='true'] {
  opacity: 0.5;
}

.nw-seg[data-locked='true'] .nw-seg-btn {
  cursor: not-allowed;
}

.nw-seg[data-locked='true'] .nw-seg-btn:hover {
  background: transparent;
  color: var(--text2);
}

.nw-note {
  font-size: 11px;
  line-height: 1.45;
  color: var(--text2);
}

.nw-caps {
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text2);
}

@media (prefers-reduced-motion: reduce) {
  .nw-seg-btn {
    transition: none;
  }
}
</style>
