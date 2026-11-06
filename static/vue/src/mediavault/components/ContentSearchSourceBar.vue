<script setup lang="ts">
import { PhChecks, PhImages } from '@phosphor-icons/vue'
import { PAGE_SIZES, type CardSize, type CsSourceDef } from '../views/search/ContentSearchShared'

/* ───────── Props / Emits ─────────
 * All state stays owned by the orchestrator; this component only re-emits
 * user intent. Pills are checkboxes (toggle), not exclusive tabs:
 *  - "All" toggles every source (active while all are checked)
 *  - each source pill toggles that source on/off
 *  - AI filter / card size / page size are one-shot selectors
 *  - "Sample" is an ACTION, not a selector: it opens the sample browser
 *    (`SearchSamplesOverlay.vue`) over the results.
 *
 * ───────── WHY THE ACTION LIVES OUTSIDE THE WRAPPED FLOW ─────────
 * Everything on the left answers "what do I search / how do I see it"; the action
 * answers "what does my library already hold", and it is the only control here
 * that OPENS something. It used to be the last child of one wrapping row, which
 * put it on the wrapped line immediately after 30/60/90 — it read as one more
 * page-size button, the one thing it is not.
 *
 * So the row is now two children: `.cs-sources-flow` (everything that filters or
 * sizes, free to wrap into as many lines as it needs) and `.cs-sources-actions`
 * (the divider + the action, never wrapping, pinned to the far end of the LAST
 * line the flow produced). The two are not in each other's flow, so the action
 * cannot be wedged into a control cluster no matter where the wrap lands.
 */
defineProps<{
  staticSources: CsSourceDef[]
  sourceState: Record<string, boolean>
  allChecked: boolean
  aiFilter: boolean
  cardSize: CardSize
  pageSize: number
  samplesOpen: boolean
  samplesLabel: string
  samplesHint: string
}>()

const emit = defineEmits<{
  'toggle-all': []
  'toggle-source': [id: string]
  'ai-filter': [value: boolean]
  'card-size': [s: CardSize]
  'page-size': [n: number]
  'toggle-samples': []
}>()

const cardSizes: CardSize[] = ['s', 'm', 'l']

function onAiChange(e: Event): void {
  emit('ai-filter', (e.target as HTMLInputElement).checked)
}
</script>

<template>
  <!-- SourceBar: filters flow and may wrap; the action is a sibling column and never joins that flow -->
  <div class="cs-sources">
    <div class="cs-sources-flow">
      <!-- Check all toggle -->
      <button
        class="cs-source-pill"
        :class="{ active: allChecked }"
        @click="emit('toggle-all')"
      >
        <PhChecks :size="14" weight="bold" />
        <span>All</span>
      </button>

      <!-- Static sources -->
      <button
        v-for="s in staticSources"
        :key="s.id"
        class="cs-source-pill"
        :class="{ active: sourceState[s.id] }"
        @click="emit('toggle-source', s.id)"
      >
        <component :is="s.icon" :size="14" weight="bold" />
        <span>{{ s.label }}</span>
      </button>

      <!-- AI filter toggle (R34 only) -->
      <label class="cs-ai-toggle" title="Exclude AI-generated content from all sites">
        <input
          type="checkbox"
          class="cs-ai-toggle-input"
          :checked="aiFilter"
          @change="onAiChange"
        />
        <span class="cs-ai-toggle-track">
          <span class="cs-ai-toggle-thumb"></span>
        </span>
        <span class="cs-ai-toggle-lbl">AI Filter</span>
      </label>

      <!-- Card size buttons.
           The two size clusters are each ONE flex item, so a divider can never
           be left behind at the end of a wrapped line: the divider between them
           is a child of the page-size cluster and travels with it. -->
      <div class="cs-top-card-size">
        <button
          v-for="size in cardSizes"
          :key="size"
          class="cs-page-size-btn"
          :class="{ active: cardSize === size }"
          @click="emit('card-size', size)"
        >
          {{ size.toUpperCase() }}
        </button>
      </div>

      <!-- Page size buttons -->
      <div class="cs-sources-group">
        <span class="cs-sources-sep"></span>
        <div class="cs-top-page-size">
          <button
            v-for="size in PAGE_SIZES"
            :key="size"
            class="cs-page-size-btn"
            :class="{ active: pageSize === size }"
            @click="emit('page-size', size)"
          >
            {{ size }}
          </button>
        </div>
      </div>
    </div>

    <!-- The action, pinned to the far end of the flow's last line. Divider and
         button travel as one item, so a wrap can never leave the divider behind
         inside the size cluster. -->
    <div class="cs-sources-actions">
      <span class="cs-sources-sep"></span>
      <button
        type="button"
        class="cs-samples-btn"
        :class="{ 'cs-samples-btn--open': samplesOpen }"
        aria-haspopup="dialog"
        :aria-expanded="samplesOpen"
        :title="samplesHint"
        data-testid="samples-open"
        @click="emit('toggle-samples')"
      >
        <PhImages :size="14" weight="bold" />
        <span>{{ samplesLabel }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
/* ── SourceBar ──
   Two children, and the split IS the fix: the flow wraps freely, the action
   never joins it. `align-items: flex-end` parks the action on the LAST line the
   flow produced, so it lines up with the size controls it belongs beside — at the
   far right, not wedged between them. */
.cs-sources {
  display: flex;
  align-items: flex-end;
  gap: 4px 12px;
  margin-bottom: 12px;
  font-size: 13px;
}

.cs-sources-flow {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  min-width: 0;
}

/* A divider that belongs to a cluster rather than to the row: it is a CHILD of
   the cluster, so when the cluster wraps the divider goes with it instead of
   being orphaned at the end of the previous line. */
.cs-sources-group {
  display: flex;
  align-items: center;
  gap: 12px;
}

.cs-sources-group .cs-sources-sep {
  margin: 0;
}

/* `flex: 0 0 auto` + `margin-left: auto`: the action column keeps its intrinsic
   width and takes whatever space the flow left at the end of its last line. */
.cs-sources-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.cs-source-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 14px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;
  font-family: inherit;
}

.cs-source-pill:hover {
  border-color: var(--primary, #6366f1);
  color: var(--text, #e0e0e0);
  box-shadow: 0 0 8px var(--primary-alpha, rgba(99, 102, 241, 0.1));
}

.cs-source-pill.active {
  background: var(--primary, #6366f1);
  border-color: var(--primary, #6366f1);
  color: #fff;
}

/* ── AI Toggle ── */
.cs-ai-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.cs-ai-toggle-input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.cs-ai-toggle-track {
  position: relative;
  width: 40px;
  height: 20px;
  border-radius: 10px;
  background: var(--border, #333);
  transition: background 0.2s;
  flex-shrink: 0;
}

.cs-ai-toggle-input:checked + .cs-ai-toggle-track {
  background: var(--primary, #6366f1);
}

.cs-ai-toggle-thumb {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.2s;
}

.cs-ai-toggle-input:checked + .cs-ai-toggle-track .cs-ai-toggle-thumb {
  transform: translateX(20px);
}

.cs-ai-toggle-lbl {
  color: var(--text2, #aaa);
  font-size: 13px;
}

/* ── Separator ── */
.cs-sources-sep {
  width: 1px;
  height: 16px;
  background: var(--border, #333);
  margin: 0 4px;
}

/* ── Card Size ──
   `margin-left: 8px` is the only separation it needs from the AI toggle when both
   share a line (12 row-gap + 8 = 20): a DIVIDER here would be a free-standing flex
   item, and at 1440 the wrap lands exactly between it and this cluster, leaving a
   1px stub dangling at the end of line 1. That is the defect the cluster wrapper
   below exists to prevent, so the boundary simply carries no divider. */
.cs-top-card-size {
  display: flex;
  gap: 4px;
  align-items: center;
  margin-left: 8px;
}

/* ── Page Size ── */
.cs-top-page-size {
  display: flex;
  gap: 4px;
}

.cs-page-size-btn {
  padding: 6px 14px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.2s;
}

.cs-page-size-btn:hover {
  border-color: var(--primary, #6366f1);
  color: var(--text, #e0e0e0);
  box-shadow: 0 0 8px var(--primary-alpha, rgba(99, 102, 241, 0.1));
}

.cs-page-size-btn.active {
  background: var(--primary, #6366f1);
  border-color: var(--primary, #6366f1);
  color: #fff;
}

/* ── Sample browser trigger: the row's one ACTION ──
   Three signals say "this opens something", and none of them is a size:
   (1) it is in its own column past a divider, never inside the wrapping flow;
   (2) it keeps the accent OUTLINE at rest — every other control here is a
       neutral outline that only touches the accent on hover or when selected;
   (3) the icon is a stack of pictures and it carries `aria-haspopup`.
   Never accent-FILLED, though: "Search" is the primary action of this page and
   two filled buttons would compete for that role. `--primary` is undefined in
   this build's token layer (`mediavault/style.css`), so the accent is the
   protected `--v2c-primary` — the one indigo this build really declares. */
.cs-samples-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 45%, transparent);
  border-radius: 8px;
  background: transparent;
  color: var(--text, #e0e0e0);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.2s;
}

.cs-samples-btn:hover {
  border-color: var(--v2c-primary, #6366f1);
  box-shadow: 0 0 8px color-mix(in srgb, var(--v2c-primary, #6366f1) 18%, transparent);
}

.cs-samples-btn--open {
  border-color: var(--v2c-primary, #6366f1);
  color: var(--v2c-primary, #6366f1);
  /* The accent at the container alpha, mixed from `--v2c-primary` rather than
     read from `--v2c-primary-container`. That token is classified BARE by
     `MediaVaultTokens.test.ts` (measured snapshot), and a `var(--x, <fallback>)`
     read of it here would re-classify it to `fallback` and fail the guard — one
     cosmetic background is not worth moving a recorded invariant. Same 12% the
     container token holds, same idiom `--tile-shadow` already uses. */
  background: color-mix(in srgb, var(--v2c-primary, #6366f1) 12%, transparent);
}

.cs-samples-btn:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

/* ── Responsive ── */
@media (max-width: 480px) {
  .cs-sources {
    font-size: 12px;
  }

  .cs-sources-flow {
    gap: 2px 8px;
  }
}

@media (min-width: 481px) and (max-width: 768px) {
  .cs-sources {
    font-size: 12px;
  }

  .cs-sources-flow {
    gap: 2px 8px;
  }
}

/* Below 768px the pin would cost the flow 100px it does not have: the action
   column drops under the flow and right-aligns itself, which keeps it out of the
   control cluster and off the size row at every width. */
@media (max-width: 768px) {
  .cs-sources {
    flex-direction: column;
    align-items: stretch;
  }

  .cs-sources-actions {
    justify-content: flex-end;
  }
}

/* The one transition this file adds (`.cs-samples-btn`) is gated here. The
   pre-existing pill/size transitions are untouched — this block only covers the
   new control, so nothing that already shipped changes its feel. */
@media (prefers-reduced-motion: reduce) {
  .cs-samples-btn {
    transition: none;
  }
}
</style>
