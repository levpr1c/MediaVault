<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { Component } from 'vue'
import { PhMagnifyingGlass, PhArrowsClockwise, PhCaretRight } from '@phosphor-icons/vue'
import UntaggedSection from '../components/tagfetch/UntaggedSection.vue'

const { t } = useI18n()

interface ModeCard {
  to: string
  titleKey: string
  descKey: string
  icon: Component
}

const modes: ModeCard[] = [
  { to: '/tagfetch/manual', titleKey: 'cm.tagfetch.manual', descKey: 'cm.tagfetch.manualDesc', icon: PhMagnifyingGlass },
  { to: '/tagfetch/auto', titleKey: 'cm.tagfetch.auto', descKey: 'cm.tagfetch.autoDesc', icon: PhArrowsClockwise },
]
</script>

<template>
  <div class="tf-landing">
    <p class="tf-hint">{{ t('cm.tagfetch.hint') }}</p>

    <div class="tf-grid fx-stagger">
      <RouterLink
        v-for="mode in modes"
        :key="mode.to"
        :to="mode.to"
        class="tf-card glass-panel fx-corner"
        data-ripple
      >
        <span class="tf-card-icon" aria-hidden="true">
          <component :is="mode.icon" class="fx-spring" />
        </span>
        <span class="tf-card-head">
          <span class="tf-card-title">{{ t(mode.titleKey) }}</span>
          <PhCaretRight class="tf-card-chevron" :aria-hidden="true" />
        </span>
        <span class="tf-card-desc">{{ t(mode.descKey) }}</span>
      </RouterLink>
    </div>

    <!-- State, not action: what the two modes above have left behind. A block
         rather than a third card/route — see the component header for why a new
         SPA path would need `_LIVE_CM_SPA_PATHS` and ship half-wired. -->
    <UntaggedSection class="tf-untagged" />
  </div>
</template>

<style scoped>
.tf-landing {
  padding: 20px;
}

/* A readable measure, left-aligned to the same edge as the cards below it. */
.tf-hint {
  max-width: 68ch;
  margin-bottom: 20px;
  font-size: 14px;
  color: var(--text2);
  text-wrap: pretty;
  overflow-wrap: break-word;
}

.tf-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  align-items: stretch;
}

.tf-untagged {
  margin-top: 24px;
}

@media (max-width: 640px) {
  .tf-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* Карточка = целиком ссылка (паттерн admin: surface, hover-accent).
   vision 2f: стекло от .glass-panel (style.css), углы — от .fx-corner;
   radius = карточный ярус, НЕ gallery-ный.

   Two explicit rows — title row and description row — with the icon plate
   spanning both, so the two cards' rows line up however the copy wraps. The
   RU description runs an extra line and a vertically-centred flex row threw
   the two titles onto different baselines: the ragged card row this screen is
   judged on. Top-anchored grid, never centring. */
.tf-card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  grid-template-rows: auto auto;
  column-gap: 16px;
  row-gap: 4px;
  align-content: start;
  padding: 24px;
  position: relative;
  overflow: hidden;
  border-radius: var(--radius-card);
  color: var(--text);
  text-decoration: none;
  transition: border-color var(--transition), box-shadow var(--transition), transform var(--transition);
}

.tf-card:hover {
  border-color: var(--glass-border-strong);
  box-shadow: var(--glass-shadow-lift);
  text-decoration: none;
  transform: translateY(-2px);
}

.tf-card:focus-visible {
  outline: none;
  box-shadow: var(--glass-shadow-lift), 0 0 0 2px var(--bg), 0 0 0 4px var(--accent);
}

/* The icon sits in a plate rather than floating: a 48px amber glyph on the
   glass fill reads as a decoration, while a framed tile reads as the card's
   leading edge. Grid-placed, so it is the left rail of BOTH rows. */
.tf-card-icon {
  grid-column: 1;
  grid-row: 1 / span 2;
  align-self: start;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  flex-shrink: 0;
  border: 1px solid var(--glass-border-strong);
  border-radius: var(--radius);
  background: var(--accent-glow);
  color: var(--accent);
}

.tf-card-icon :deep(svg) {
  width: 24px;
  height: 24px;
}

.tf-card-head {
  grid-column: 2;
  grid-row: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}

.tf-card-title {
  min-width: 0;
  font-size: 17px;
  font-weight: 700;
}

.tf-card-desc {
  grid-column: 2;
  grid-row: 2;
  min-width: 0;
  font-size: 13px;
  color: var(--text2);
  text-wrap: pretty;
}

.tf-card-chevron {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  color: var(--text2);
  transition: color var(--transition), transform var(--transition);
}

.tf-card:hover .tf-card-chevron {
  color: var(--accent);
  transform: translateX(3px);
}

/* ── prefers-reduced-motion (idiom B): hover lift/chevron slide appear
   instantly; entrance stagger is gated globally via .fx-stagger ── */
@media (prefers-reduced-motion: reduce) {
  .tf-card,
  .tf-card-chevron {
    transition: none !important;
  }
}
</style>
