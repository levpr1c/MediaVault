<script setup lang="ts">
/**
 * TagFetchModeBar — the collapsed board: «← Все способы» plus the four-intent
 * tab strip, then the mode's own title and one-line scope.
 *
 * The strip is how the board folds away without losing the way back, and it is
 * the reason the five intents can be one page instead of five routes: a mode is
 * a lens, and switching lenses must not be a navigation.
 *
 * Esc returns to the board (handled in TagFetchView, so it works from the dock
 * and from inside a mode's own inputs too).
 */
import { useI18n } from 'vue-i18n'
import { PhCaretLeft } from '@phosphor-icons/vue'
import type { PortalMode } from './TagFetchLanding.vue'

const props = defineProps<{
  mode: PortalMode
  /** The scope line under the title — says WHAT is in scope, not how to use it. */
  scope: string
}>()

const emit = defineEmits<{
  back: []
  go: [mode: PortalMode]
}>()

const { t } = useI18n()

const TABS: Array<{ mode: PortalMode; num: string; key: string }> = [
  { mode: 'search', num: '01', key: 'cm.tagfetch.portal.tabs.search' },
  { mode: 'iqdb', num: '02', key: 'cm.tagfetch.portal.tabs.iqdb' },
  { mode: 'auto', num: '03', key: 'cm.tagfetch.portal.tabs.auto' },
  { mode: 'bulk', num: '04', key: 'cm.tagfetch.portal.tabs.bulk' },
]

const TITLES: Record<PortalMode, string> = {
  search: 'cm.tagfetch.portal.intents.search.title',
  iqdb: 'cm.tagfetch.portal.intents.iqdb.title',
  auto: 'cm.tagfetch.portal.intents.auto.title',
  bulk: 'cm.tagfetch.portal.intents.bulk.title',
}
</script>

<template>
  <div class="tmb">
    <div class="tmb-head">
      <button type="button" class="tmb-back" @click="emit('back')">
        <PhCaretLeft :size="15" />
        <span>{{ t('cm.tagfetch.portal.allWays') }}</span>
      </button>

      <nav class="tmb-tabs" :aria-label="t('cm.tagfetch.portal.ways')">
        <button
          v-for="tab in TABS"
          :key="tab.mode"
          type="button"
          class="tmb-tab"
          :class="{ 'tmb-tab--on': props.mode === tab.mode }"
          :aria-current="props.mode === tab.mode ? 'page' : undefined"
          @click="emit('go', tab.mode)"
        >
          <b>{{ tab.num }}</b>
          <span>{{ t(tab.key) }}</span>
        </button>
      </nav>
    </div>

    <h1 class="tmb-title">{{ t(TITLES[props.mode]) }}</h1>
    <p class="tmb-scope">{{ props.scope }}</p>
  </div>
</template>

<style scoped>
.tmb-head {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  padding-top: 18px;
}

.tmb-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px 5px 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: color var(--transition), background var(--transition), border-color var(--transition);
}

.tmb-back:hover {
  color: var(--text);
  background: var(--surface);
  border-color: var(--border);
}

.tmb-back:focus-visible,
.tmb-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.tmb-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface);
  max-width: 100%;
  overflow-x: auto;
}

.tmb-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 12px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--transition), background var(--transition);
}

.tmb-tab b {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}

.tmb-tab:hover {
  color: var(--text);
}

.tmb-tab--on {
  background: var(--surface3);
  color: var(--text);
}

.tmb-tab--on b {
  color: var(--accent);
  opacity: 1;
}

.tmb-title {
  margin-top: 24px;
  font-family: var(--font-heading);
  font-size: 26px;
  line-height: 1.12;
  letter-spacing: -0.028em;
  font-weight: 750;
  color: var(--text);
}

.tmb-scope {
  margin-top: 9px;
  max-width: 74ch;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--text2);
  text-wrap: pretty;
}

@media (max-width: 720px) {
  .tmb-tabs {
    margin-left: 0;
    width: 100%;
  }

  .tmb-title {
    font-size: 22px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tmb-back,
  .tmb-tab {
    transition: none !important;
  }
}
</style>
