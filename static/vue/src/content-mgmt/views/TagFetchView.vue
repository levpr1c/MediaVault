<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { Component } from 'vue'
import { PhMagnifyingGlass, PhArrowsClockwise, PhCaretRight } from '@phosphor-icons/vue'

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
        <component :is="mode.icon" class="tf-card-icon fx-spring" :aria-hidden="true" />
        <div class="tf-card-body">
          <span class="tf-card-title">{{ t(mode.titleKey) }}</span>
          <span class="tf-card-desc">{{ t(mode.descKey) }}</span>
        </div>
        <PhCaretRight class="tf-card-chevron" :aria-hidden="true" />
      </RouterLink>
    </div>
  </div>
</template>

<style scoped>
.tf-landing {
  padding: 20px;
}

.tf-hint {
  margin-bottom: 20px;
  font-size: 14px;
  color: var(--text2);
}

.tf-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 16px;
}

@media (max-width: 640px) {
  .tf-grid {
    grid-template-columns: 1fr;
  }
}

/* Карточка = целиком ссылка (паттерн admin: surface, hover-accent).
   vision 2f: стекло от .glass-panel (style.css), углы — от .fx-corner;
   radius = карточный ярус 10px, НЕ gallery-ный. */
.tf-card {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 24px;
  position: relative;
  overflow: hidden;
  border-radius: 10px;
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
  box-shadow: var(--glass-shadow-lift), 0 0 0 2px var(--bg), 0 0 16px var(--accent-glow);
}

.tf-card-icon {
  width: 48px;
  height: 48px;
  flex-shrink: 0;
  color: var(--accent);
}

.tf-card-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.tf-card-title {
  font-size: 17px;
  font-weight: 700;
}

.tf-card-desc {
  font-size: 13px;
  color: var(--text2);
}

.tf-card-chevron {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  margin-left: auto;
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
