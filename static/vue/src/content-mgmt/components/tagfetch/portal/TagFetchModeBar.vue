<script setup lang="ts">
/**
 * TagFetchModeBar — the tab strip. Four modes, one page.
 *
 * There is no «back to the board» and no numbered tour: a mode is a tool, and
 * switching tools must not be a navigation. The strip is the page's only piece
 * of state besides `?mode=`, so it stays one row and scrolls sideways when the
 * viewport is narrower than the four labels.
 */
import { useI18n } from 'vue-i18n'
import { MODE_LABEL, PORTAL_MODES } from './modes'
import type { PortalMode } from './modes'

const props = defineProps<{ mode: PortalMode }>()

const emit = defineEmits<{ go: [mode: PortalMode] }>()

const { t } = useI18n()
</script>

<template>
  <nav class="tmb" :aria-label="t('cm.tagfetch.portal.ways')">
    <button
      v-for="entry in PORTAL_MODES"
      :key="entry"
      type="button"
      class="tmb-tab"
      :class="{ 'tmb-tab--on': props.mode === entry }"
      :aria-current="props.mode === entry ? 'page' : undefined"
      @click="emit('go', entry)"
    >
      {{ t(MODE_LABEL[entry]) }}
    </button>
  </nav>
</template>

<style scoped>
.tmb {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface);
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: thin;
}

.tmb-tab {
  display: inline-flex;
  align-items: center;
  padding: 6px 14px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--transition), background var(--transition);
}

.tmb-tab:hover {
  color: var(--text);
}

.tmb-tab--on {
  background: var(--surface3);
  color: var(--text);
}

.tmb-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .tmb-tab {
    transition: none !important;
  }
}
</style>
