<script setup lang="ts">
import { PhChecks, PhPuzzlePiece } from '@phosphor-icons/vue'
import type { CsPluginSource } from '../hooks/useSearch'
import { PAGE_SIZES, type CardSize, type CsSourceDef } from '../views/search/ContentSearchShared'

/* ───────── Props / Emits ─────────
 * All state stays owned by the orchestrator; this component only re-emits
 * user intent. Pills are checkboxes (toggle), not exclusive tabs:
 *  - "All" toggles every source (active while all are checked)
 *  - each static/plugin source pill toggles that source on/off
 *  - AI filter / card size / page size are one-shot selectors
 */
defineProps<{
  staticSources: CsSourceDef[]
  pluginSources: CsPluginSource[]
  sourceState: Record<string, boolean>
  allChecked: boolean
  aiFilter: boolean
  cardSize: CardSize
  pageSize: number
}>()

const emit = defineEmits<{
  'toggle-all': []
  'toggle-source': [id: string]
  'ai-filter': [value: boolean]
  'card-size': [s: CardSize]
  'page-size': [n: number]
}>()

const cardSizes: CardSize[] = ['s', 'm', 'l']

function onAiChange(e: Event): void {
  emit('ai-filter', (e.target as HTMLInputElement).checked)
}
</script>

<template>
  <!-- SourceBar -->
  <div class="cs-sources">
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

    <!-- Plugin sources -->
    <button
      v-for="ps in pluginSources"
      :key="ps.id"
      class="cs-source-pill"
      :class="{ active: sourceState[ps.id] }"
      @click="emit('toggle-source', ps.id)"
    >
      <PhPuzzlePiece :size="14" weight="bold" />
      <span>{{ ps.label || ps.id }}</span>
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

    <span class="cs-sources-sep"></span>

    <!-- Card size buttons -->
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

    <span class="cs-sources-sep"></span>

    <!-- Page size buttons -->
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
</template>

<style scoped>
/* ── SourceBar ── */
.cs-sources {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin-bottom: 12px;
  font-size: 13px;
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

/* ── Card Size ── */
.cs-top-card-size {
  display: flex;
  gap: 4px;
  align-items: center;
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

/* ── Responsive ── */
@media (max-width: 480px) {
  .cs-sources {
    font-size: 12px;
    gap: 2px 8px;
  }
}

@media (min-width: 481px) and (max-width: 768px) {
  .cs-sources {
    font-size: 12px;
    gap: 2px 8px;
  }
}
</style>
