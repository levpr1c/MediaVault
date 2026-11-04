<script setup lang="ts">
/**
 * The popular-tag strip — fifteen chips, at most four per category.
 *
 * The diversification is NOT done here: it is `diversifyByCategory()` in
 * `../tags.ts`, a pure function with its own tests. This component renders what
 * that returns, so "why is this chip here" has exactly one answer.
 *
 * Every chip is a `<button aria-pressed>` — it STARTS a search, and when it is
 * the tag currently being searched it says so. A chip that did nothing to its own
 * state would be a control that lies about being a control.
 */

import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { categoryColor, diversifyByCategory } from '../tags'
import { formatCount } from '../format'
import type { LoadStatus } from '../use-new-search'
import type { TagStat } from '../types'

const props = withDefaults(
  defineProps<{
    tags: TagStat[]
    active: string | null
    status: LoadStatus
    limit?: number
  }>(),
  { limit: 15 },
)

const emit = defineEmits<{ pick: [tag: string] }>()

const { t } = useI18n()

/** Diverse SET, ordered by count — see `diversifyByCategory` in `../tags.ts`. */
const chips = computed<TagStat[]>(() => diversifyByCategory(props.tags, props.limit))

/** Loading placeholders, the strip's own shape. Eight is the row at 1440px. */
const PLACEHOLDERS = 8
</script>

<template>
  <section class="nw-strip" aria-labelledby="nw-strip-title">
    <div class="nw-strip-head">
      <h2 id="nw-strip-title" class="nw-caps">{{ t('mv.new.topTags') }}</h2>
      <span class="nw-hairline" aria-hidden="true" />
      <span class="nw-hint">{{ t('mv.new.topTagsHint') }}</span>
    </div>

    <div v-if="status === 'loading' && chips.length === 0" class="nw-chips" aria-busy="true">
      <span v-for="n in PLACEHOLDERS" :key="n" class="nw-chip nw-chip--ghost" aria-hidden="true" />
    </div>

    <p v-else-if="chips.length === 0" class="nw-strip-empty" data-testid="nw-strip-empty">
      {{ t('mv.new.topTagsEmpty') }}
    </p>

    <div v-else class="nw-chips" data-testid="nw-strip">
      <button
        v-for="stat in chips"
        :key="stat.tag"
        class="nw-chip"
        type="button"
        data-testid="nw-strip-chip"
        :data-tag="stat.tag"
        :data-category="stat.category"
        :aria-pressed="stat.tag === active"
        :aria-label="`${stat.tag} — ${t('mv.new.tagCountAria', { count: formatCount(stat.count) })}`"
        @click="emit('pick', stat.tag)"
      >
        <span class="nw-dot" :style="{ background: categoryColor(stat.category) }" aria-hidden="true" />
        <span class="nw-chip-name">{{ stat.tag }}</span>
        <span class="nw-chip-count" aria-hidden="true">{{ formatCount(stat.count) }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
/* The strip is a full-width band above the two-column deck: it is the page's
   most useful entry point, so it gets the width, and the deck below is where the
   asymmetry starts. */
.nw-strip {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.nw-strip-head {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

/* Caps header + hairline + hint: the header idiom already shipped in the
   gallery chrome. The hairline is the boundary, not a border on the band — a
   band with a full box around it would compete with the panels below. */
.nw-hairline {
  flex: 1 1 auto;
  min-width: 16px;
  height: 1px;
  background: linear-gradient(to right, var(--border), transparent);
}

.nw-hint {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text2);
}

.nw-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.nw-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  padding: 5px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition:
    background var(--transition),
    border-color var(--transition),
    transform var(--transition);
}

.nw-chip:hover {
  background: var(--surface2);
  border-color: var(--border-light);
  transform: translateY(-1px);
}

.nw-chip:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 2px;
}

/* The pressed chip is the tag being searched. A wash plus the accent hairline,
   never an ink change: the dot's colour is DATA (the category) and must not be
   overridden by a state. */
.nw-chip[aria-pressed='true'] {
  background: var(--v2c-primary-container);
  border-color: color-mix(in srgb, var(--v2c-primary) 55%, transparent);
  color: var(--v2c-on-primary-container);
}

.nw-chip-name {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}

.nw-chip-count {
  flex-shrink: 0;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.nw-chip[aria-pressed='true'] .nw-chip-count {
  color: inherit;
  opacity: 0.65;
}

.nw-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

/* Loading: same geometry, no content. The shimmer is gated below. */
.nw-chip--ghost {
  width: 92px;
  height: 27px;
  border-style: dashed;
  background: var(--surface);
  animation: nw-pulse 1.4s ease-in-out infinite;
}

.nw-strip-empty {
  font-size: 12px;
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

@keyframes nw-pulse {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 0.9;
  }
}

/* Every animation in this directory is gated exactly once, per file. */
@media (prefers-reduced-motion: reduce) {
  .nw-chip {
    transition: none;
  }

  .nw-chip:hover {
    transform: none;
  }

  .nw-chip--ghost {
    animation: none;
    opacity: 0.6;
  }
}
</style>
