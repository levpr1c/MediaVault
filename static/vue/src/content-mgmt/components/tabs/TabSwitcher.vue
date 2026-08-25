<script setup lang="ts">
/**
 * TabSwitcher — M3 segmented Files/Comics switch of the tag manager.
 *
 * Owned by TagManagerView (the shell) and projected into the active tab
 * via its `tabs` slot: both tabs place the switcher as the first child
 * of their toolbar/panel row, so slot projection keeps the exact DOM
 * position while the markup stays single-sourced in the shell.
 */
import { useI18n } from 'vue-i18n'

defineProps<{
  /** Currently active tab; drives the sliding thumb + aria state. */
  active: 'files' | 'comics'
}>()

const emit = defineEmits<{
  /** User picked a tab; the shell syncs ?mode= and swaps the tab component. */
  'set': [tab: 'files' | 'comics']
}>()

const { t } = useI18n()
</script>

<template>
  <div class="tm-tabs" role="tablist">
    <span
      class="tm-tab-thumb"
      :class="{ 'tm-tab-thumb--comics': active === 'comics' }"
      aria-hidden="true"
    ></span>
    <button
      type="button"
      role="tab"
      class="tm-tab"
      :class="{ 'tm-tab--active': active === 'files' }"
      :aria-selected="active === 'files'"
      @click="emit('set', 'files')"
    >
      {{ t('cm.tags.files') }}
    </button>
    <button
      type="button"
      role="tab"
      class="tm-tab"
      :class="{ 'tm-tab--active': active === 'comics' }"
      :aria-selected="active === 'comics'"
      @click="emit('set', 'comics')"
    >
      {{ t('cm.tags.comics') }}
    </button>
  </div>
</template>

<style scoped>
/* ═══ Tab switcher (M3 segmented, lives inside .tm-toolbar) ═══ */
.tm-tabs {
  position: relative;
  display: inline-flex;
  width: 250px; /* matches .tm-tags-panel width */
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
  flex-shrink: 0;
}

/* Sliding active-segment thumb: translateX(100%) moves it onto segment 2 */
.tm-tab-thumb {
  position: absolute;
  top: 4px;
  bottom: 4px;
  left: 4px;
  width: calc(50% - 4px);
  border-radius: calc(var(--radius) - 2px);
  background: var(--accent);
  transform: translateX(0);
  transition: transform var(--transition);
}

.tm-tab-thumb--comics {
  transform: translateX(100%);
}

@media (prefers-reduced-motion: reduce) {
  .tm-tab-thumb {
    transition: none;
  }
}

.tm-tab {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  padding: 6px 12px;
  border: none;
  border-radius: calc(var(--radius) - 2px);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--transition);
}

.tm-tab:hover:not(.tm-tab--active) {
  color: var(--text);
}

.tm-tab--active,
.tm-tab--active:hover {
  color: #fff;
}

.tm-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
</style>
