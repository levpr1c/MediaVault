<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { PhCaretDown, PhChecks, PhImages } from '@phosphor-icons/vue'
import i18n from '@/i18n'
import { useMediaQuery } from '../../composables/useMediaQuery'
import { PAGE_SIZES, type CardSize, type CsSourceDef } from '../views/search/ContentSearchShared'

/* ───────── Props / Emits ─────────
 * All state stays owned by the orchestrator; this component only re-emits
 * user intent. Pills are checkboxes (toggle), not exclusive tabs:
 *  - "All" toggles every source (active while all are checked)
 *  - each source pill toggles that source on/off
 *  - AI filter / card size / page size are one-shot selectors
 *  - "Sample" is a DISCLOSURE, not a selector or a modal open button: it
 *    expands the inline sample browser (`SearchSamplesOverlay.vue`) in flow,
 *    right under this bar.
 *
 * ───────── WHY THE ACTION LIVES OUTSIDE THE WRAPPED FLOW ─────────
 * Everything on the left answers "what do I search / how do I see it"; the action
 * answers "what does my library already hold", and it is the only control here
 * that OPENS something. It used to be the last child of one wrapping row, which
 * put it on the wrapped line immediately after 30/60/90 — it read as one more
 * page-size button, the one thing it is not.
 *
 * So the row is two children: `.cs-sources-flow` (everything that filters or
 * sizes, free to wrap into as many lines as it needs) and `.cs-sources-actions`
 * (the action, on its own line).
 *
 * ───────── THE PHONE HAS NO SIDEBAR, AND THAT IS THE `<details>` ─────────
 * The owner, 2026-11-29: «При поиске на мобиле мне не надо показывать сайдбар,
 * поиск через поисковое табло сверху.» On a phone this whole panel is four
 * rows of chips above the results — a sidebar in every way that matters, on the
 * one screen where the field and the wall are all there is room for. So the
 * panel is a native `<details>`: OPEN on desktop (where it is just the page's
 * chrome and its `<summary>` is not rendered), CLOSED on a phone, where its
 * summary is a single 44px row naming the current filters.
 *
 * `<details>` rather than a JS accordion on purpose: the content stays in the
 * accessibility tree and findable by the browser's own "find in page", the
 * toggle is native, and it works before any script runs.
 */
const props = defineProps<{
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

function t(key: string, named?: Record<string, unknown>): string {
  return named === undefined ? i18n.global.t(key) : i18n.global.t(key, named)
}

/** One breakpoint literal, the same 599.98px the gallery's drawer switches on. */
const phone = useMediaQuery('(max-width: 599.98px)', false)

/**
 * Open on desktop, closed on a phone.
 *
 * `immediate` matters: `useMediaQuery` starts from `false` and only learns the
 * real match on mount, so without it a phone would paint the panel open for one
 * frame and then collapse it.
 */
const filtersOpen = ref(true)
watch(phone, (isPhone) => { filtersOpen.value = !isPhone }, { immediate: true })

/** Never let the panel be closed on desktop: there is no summary to reopen it. */
function onToggle(event: Event): void {
  const el = event.target as HTMLDetailsElement
  if (!phone.value) {
    el.open = true
    return
  }
  filtersOpen.value = el.open
}

/** "Sources: 3 · S · 30" — what the collapsed row has to say for itself. */
const summary = computed<string>(() => {
  const active = props.staticSources.filter(s => props.sourceState[s.id]).length
  return t('mv.search.filtersSummary', {
    count: active,
    size: props.cardSize.toUpperCase(),
    page: props.pageSize,
  })
})
</script>

<template>
  <!--
    The filters panel. A `<details>` whose `open` state is owned here: open on
    desktop (no summary rendered), closed on a phone behind one summary row.
  -->
  <details class="cs-filters" :open="filtersOpen" @toggle="onToggle">
    <summary class="cs-filters-summary" data-testid="cs-filters-summary">
      <PhChecks :size="15" weight="bold" aria-hidden="true" />
      <span class="cs-filters-summary-label">{{ t('mv.search.filters') }}</span>
      <span class="cs-filters-summary-value">{{ summary }}</span>
      <PhCaretDown :size="14" weight="bold" class="cs-filters-caret" aria-hidden="true" />
    </summary>

    <!-- SourceBar: filters flow and may wrap; the action is a sibling and never joins that flow.
         The extra wrapper is load-bearing: a child of a CLOSED `<details>` is
         hidden by the UA sheet, and any author `display` ON THAT CHILD silently
         re-shows it (`.cs-sources` is `display: flex`). This div carries no
         display of its own, so the native hiding wins — measured in Firefox at
         390px, where the panel kept painting over the results without it. -->
    <div class="cs-filters-body">
      <div class="cs-sources">
        <div class="cs-sources-flow">
          <div class="cs-pills">
            <!-- Check all toggle -->
            <button
              class="cs-source-pill"
              :class="{ active: allChecked }"
              type="button"
              @click="emit('toggle-all')"
            >
              <PhChecks :size="14" weight="bold" aria-hidden="true" />
              <span>{{ t('mv.search.all') }}</span>
            </button>

            <!-- Static sources -->
            <button
              v-for="s in staticSources"
              :key="s.id"
              class="cs-source-pill"
              :class="{ active: sourceState[s.id] }"
              type="button"
              :data-source="s.id"
              @click="emit('toggle-source', s.id)"
            >
              <component :is="s.icon" :size="14" weight="bold" aria-hidden="true" />
              <span>{{ s.labelKey ? t(s.labelKey) : s.label }}</span>
            </button>
          </div>

          <!-- AI filter toggle: a real checkbox styled as an app switch.
               The input stays in the accessibility tree (visually hidden, not
               display:none), wrapped in the label so the text is its name. -->
          <label class="cs-ai-toggle" title="Exclude AI-generated content from all sites">
            <input
              type="checkbox"
              role="switch"
              class="cs-ai-toggle-input"
              :checked="aiFilter"
              data-testid="cs-ai-toggle"
              @change="onAiChange"
            />
            <span class="cs-ai-toggle-track" aria-hidden="true">
              <span class="cs-ai-toggle-thumb"></span>
            </span>
            <span class="cs-ai-toggle-lbl">AI Filter</span>
          </label>

          <!-- Card size + page size.
               The two clusters are each ONE flex item, so a divider can never be
               left behind at the end of a wrapped line: the divider between them
               lives inside this wrapper and travels with it. On a phone the wrapper
               is one row of six 44px buttons. -->
          <div class="cs-sizes">
            <div class="cs-top-card-size">
              <button
                v-for="size in cardSizes"
                :key="size"
                class="cs-page-size-btn"
                :class="{ active: cardSize === size }"
                type="button"
                :aria-pressed="cardSize === size"
                @click="emit('card-size', size)"
              >
                {{ size.toUpperCase() }}
              </button>
            </div>

            <span class="cs-sources-sep" aria-hidden="true"></span>

            <div class="cs-top-page-size">
              <button
                v-for="size in PAGE_SIZES"
                :key="size"
                class="cs-page-size-btn"
                :class="{ active: pageSize === size }"
                type="button"
                :aria-pressed="pageSize === size"
                @click="emit('page-size', size)"
              >
                {{ size }}
              </button>
            </div>
          </div>
        </div>

        <!-- The action, on its own line. Divider and button travel as one item. -->
        <div class="cs-sources-actions">
          <span class="cs-sources-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="cs-samples-btn"
            :class="{ 'cs-samples-btn--open': samplesOpen }"
            aria-controls="cs-samples-panel"
            :aria-expanded="samplesOpen"
            :title="samplesHint"
            data-testid="samples-open"
            @click="emit('toggle-samples')"
          >
            <PhImages :size="14" weight="bold" aria-hidden="true" />
            <span>{{ samplesLabel }}</span>
          </button>
        </div>
      </div>
    </div>
  </details>
</template>

<style scoped>
/* ── The disclosure wrapper ──
   Desktop: the summary is not rendered at all and the panel is the page's
   chrome, exactly as it always was. */
.cs-filters {
  display: block;
  margin-bottom: 12px;
}

.cs-filters-summary {
  display: none;
}

/* NOTE: `.cs-filters-body` deliberately has NO rule here. It is the direct child
   of the `<details>`, and the UA sheet hides a CLOSED details' content by
   neutralising that child — any author `display` on it (or on `.cs-sources`
   itself, which is `display: flex`) re-shows the panel. Measured in Firefox at
   390px: the panel kept painting over the results until the flex child was moved
   behind this plain, unstyled wrapper. */

/* ── SourceBar ──
   Two children, and the split IS the fix: the flow wraps freely, the action
   never joins it. `align-items: flex-end` parks the action on the LAST line the
   flow produced, so it lines up with the size controls it belongs beside — at the
   far right, not wedged between them. */
.cs-sources {
  display: flex;
  align-items: flex-end;
  gap: 4px 12px;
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

/* The pills cluster: the only part of the flow that becomes a scroll row on a
   phone. It is one item on desktop, which keeps the wrap identical there. */
.cs-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  min-width: 0;
}

/* A divider that belongs to a cluster rather than to the row: it is a CHILD of
   the cluster, so when the cluster wraps the divider goes with it instead of
   being orphaned at the end of the previous line. */
.cs-sizes {
  display: flex;
  align-items: center;
  gap: 12px;
}

.cs-sizes .cs-sources-sep {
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
  min-height: 32px;
  padding: 6px 14px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 13px;
  cursor: pointer;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease;
  white-space: nowrap;
  font-family: inherit;
}

.cs-source-pill:hover {
  border-color: var(--v2c-primary, #6366f1);
  color: var(--text, #e0e0e0);
}

.cs-source-pill.active {
  background: var(--v2c-primary, #6366f1);
  border-color: var(--v2c-primary, #6366f1);
  color: #fff;
}

.cs-source-pill:focus-visible,
.cs-page-size-btn:focus-visible,
.cs-samples-btn:focus-visible,
.cs-filters-summary:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

/* ── AI Toggle: an app-style switch ──
   Track + thumb, 40×22 pill. Tokens first (`--ob-*` under Obsidian) with the
   build's generic tokens as fallback, so the switch reads as the same control
   in the gallery/settings vocabulary. The hidden input keeps native checkbox
   semantics; focus lands on the track through the sibling selector. */
.cs-ai-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

/* Visually hidden, NOT display:none — the checkbox stays focusable and
   announced (role="switch" + label text = its accessible name). */
.cs-ai-toggle-input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
}

.cs-ai-toggle-track {
  position: relative;
  flex-shrink: 0;
  width: 40px;
  height: 22px;
  border-radius: 999px;
  background: var(--ob-rule, var(--border, #3b3f46));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ob-ink, #d8dbe0) 8%, transparent);
  transition:
    background-color 0.18s ease,
    box-shadow 0.18s ease;
}

.cs-ai-toggle:hover .cs-ai-toggle-track {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ob-ink, #d8dbe0) 22%, transparent);
}

.cs-ai-toggle-input:checked + .cs-ai-toggle-track {
  background: var(--ob-accent, var(--v2c-primary, #6366f1));
}

.cs-ai-toggle-input:focus-visible + .cs-ai-toggle-track {
  outline: 2px solid var(--ob-focus, var(--v2c-primary, #6366f1));
  outline-offset: 2px;
}

.cs-ai-toggle-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--ob-ink, #ffffff);
  box-shadow: 0 1px 2px var(--ob-shadow, rgba(0, 0, 0, 0.35));
  transition:
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1),
    background-color 0.18s ease;
}

.cs-ai-toggle-input:checked + .cs-ai-toggle-track .cs-ai-toggle-thumb {
  transform: translateX(18px);
  background: var(--ob-accent-ink, #ffffff);
}

.cs-ai-toggle-lbl {
  color: var(--ob-muted, var(--text2, #aaa));
  font-size: 13px;
  transition: color 0.18s ease;
}

.cs-ai-toggle-input:checked ~ .cs-ai-toggle-lbl {
  color: var(--ob-ink, var(--text, #e0e0e0));
}

/* ── Separator ── */
.cs-sources-sep {
  width: 1px;
  height: 16px;
  background: var(--border, #333);
  margin: 0 4px;
  flex: 0 0 auto;
}

/* ── Card Size ──
   `margin-left: 8px` is the only separation it needs from the AI toggle when both
   share a line (12 row-gap + 8 = 20): a DIVIDER here would be a free-standing flex
   item, and at 1440 the wrap lands exactly between it and this cluster, leaving a
   1px stub dangling at the end of line 1. That is the defect the cluster wrapper
   exists to prevent, so the boundary simply carries no divider. */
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
  min-width: 36px;
  min-height: 32px;
  padding: 6px 14px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease;
}

.cs-page-size-btn:hover {
  border-color: var(--v2c-primary, #6366f1);
  color: var(--text, #e0e0e0);
}

.cs-page-size-btn.active {
  background: var(--v2c-primary, #6366f1);
  border-color: var(--v2c-primary, #6366f1);
  color: #fff;
}

/* ── Sample browser trigger: the row's one ACTION ──
   Three signals say "this opens something", and none of them is a size:
   (1) it is in its own column past a divider, never inside the wrapping flow;
   (2) it keeps the accent OUTLINE at rest — every other control here is a
       neutral outline that only touches the accent on hover or when selected;
   (3) the icon is a stack of pictures and it carries `aria-expanded` /
       `aria-controls` for the in-flow region below.
   Never accent-FILLED, though: "Search" is the primary action of this page and
   two filled buttons would compete for that role. `--primary` is undefined in
   this build's token layer (`mediavault/style.css`), so the accent is the
   protected `--v2c-primary` — monochrome silver under the Obsidian theme. */
.cs-samples-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 6px 12px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 45%, transparent);
  border-radius: 8px;
  background: transparent;
  color: var(--text, #e0e0e0);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease,
    color 0.18s ease;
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

/* ── Below 768px the action's pin would cost the flow 100px it does not have.
      The action column drops under the flow and right-aligns itself, which keeps
      it out of the control cluster and off the size row at every width. ── */
@media (max-width: 768px) {
  .cs-sources {
    flex-direction: column;
    align-items: stretch;
  }

  .cs-sources-actions {
    justify-content: flex-end;
  }
}

/* ── PHONE: no sidebar ──
   The panel is closed by default (see the script), and when the reader DOES open
   it the controls are laid out as three tight rows instead of a wrapping wall
   of chips: sources scroll sideways on one line, S/M/L + 30/60/90 share the
   next, and the sample action gets a line of its own. Every target is 44px. */
@media (max-width: 599.98px) {
  .cs-filters {
    margin-bottom: 10px;
  }

  .cs-filters-summary {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--border, #333);
    border-radius: 8px;
    background: var(--surface, #1a1a1a);
    color: var(--text, #e0e0e0);
    font-size: 13px;
    cursor: pointer;
    list-style: none;
  }

  /* The native disclosure triangle would sit on the far left, away from the
     caret this row draws on the right. */
  .cs-filters-summary::-webkit-details-marker {
    display: none;
  }

  .cs-filters-summary-label {
    font-weight: 600;
    flex: 0 0 auto;
  }

  .cs-filters-summary-value {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: end;
    color: var(--text2, #aaa);
    font-variant-numeric: tabular-nums;
  }

  .cs-filters-caret {
    flex: 0 0 auto;
    transition: transform 0.2s;
  }

  .cs-filters[open] .cs-filters-caret {
    transform: rotate(180deg);
  }

  .cs-sources {
    gap: 8px;
    padding-top: 8px;
    font-size: 12px;
  }

  .cs-sources-flow {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  /* Explicit widths, not `stretch`: measured in Firefox at 390px, the flex
     children kept their max-content width inside the column flow, so the size
     row ran off the panel and the sample button was cut. `100%` is the same
     intent stated where the browser cannot argue with it. */
  .cs-pills,
  .cs-sizes {
    width: 100%;
    max-width: 100%;
  }

  /* One sideways-scrolling line of pills. `overscroll-behavior-x: contain`
     keeps the swipe from turning into a browser back-gesture. */
  .cs-pills {
    flex-wrap: nowrap;
    gap: 8px;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    padding-bottom: 2px;
  }

  .cs-source-pill {
    flex: 0 0 auto;
    min-height: 44px;
    padding: 0 14px;
  }

  .cs-ai-toggle {
    min-height: 44px;
  }

  .cs-sizes {
    gap: 8px;
  }

  .cs-top-card-size,
  .cs-top-page-size {
    flex: 1 1 0;
    gap: 4px;
    margin-left: 0;
  }

  .cs-sizes .cs-sources-sep {
    display: none;
  }

  .cs-page-size-btn {
    flex: 1 1 0;
    min-width: 44px;
    min-height: 44px;
    padding: 0 6px;
  }

  /* The action owns a line, and only its own. */
  .cs-sources-actions {
    flex-direction: column;
    align-items: stretch;
    gap: 0;
    margin-left: 0;
  }

  .cs-sources-actions .cs-sources-sep {
    display: none;
  }

  .cs-samples-btn {
    justify-content: center;
    width: 100%;
    min-height: 44px;
  }
}

/* ── The one transition this file adds beyond the pre-existing pill fades ── */
@media (prefers-reduced-motion: reduce) {
  .cs-ai-toggle-track,
  .cs-ai-toggle-thumb,
  .cs-ai-toggle-lbl,
  .cs-source-pill,
  .cs-page-size-btn,
  .cs-samples-btn,
  .cs-filters-caret {
    transition: none;
  }
}
</style>
