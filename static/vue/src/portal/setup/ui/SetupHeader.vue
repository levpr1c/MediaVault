<script setup lang="ts">
/**
 * The wizard header: brand, the theme toggle, the progress bar, and one info line.
 *
 * Ported from `setup-mockup/src/ui/WizardHeader.vue`, minus its `AccentSwitch`:
 * that control existed to compare amber against indigo because the accent of the
 * setup screen was an open question. It is answered — login and setup are amber
 * (vision 2f), home stays indigo — so shipping the comparison would be shipping a
 * question mark. The theme toggle stays: it changes the page, not the brand.
 *
 * The info line is the part worth reading. It is EMPTY by default and fills in
 * when a control with a `help` event is hovered or focused. The empty state must
 * leave NO GAP, and the way to get that right is a 0fr grid track: `.is-empty`
 * collapses it, so the header is exactly as tall with text as without it.
 * `margin-top: 0` would work too, but it leaves a 1px line box behind and the
 * header shifts by one pixel when the first help text appears.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhMoon, PhSun } from '@phosphor-icons/vue'

import BrandWordmark from '../../../shared/BrandWordmark.vue'
import ProgressBar from './ProgressBar.vue'
import { useWizard } from '../wizard'

const { t } = useI18n()
const { stepIndex, theme, setTheme, finished } = useWizard()

/** Filled by the step body through this event rather than by a store field: the
 *  help text belongs to whichever control the pointer or focus is on, and there
 *  is no reason for it to survive a step change. */
const helpText = defineModel<string>('help', { default: '' })

const themeLabel = computed(() =>
  theme.value === 'dark' ? t('portal.setup.themeToLight') : t('portal.setup.themeToDark'),
)

/**
 * One sentence per step, and the header never shows a generic title twice.
 *
 * Built INSIDE the computed rather than in a setup-scope constant: a constant
 * would evaluate `t()` once, when the component is set up, and keep the English
 * sentence after a switch to Russian.
 */
const subtitle = computed(() => {
  switch (stepIndex.value) {
    case 0:
      return t('portal.setup.subStep1')
    case 1:
      return t('portal.setup.subStep2')
    default:
      return t('portal.setup.subStep3')
  }
})

function toggleTheme(): void {
  setTheme(theme.value === 'dark' ? 'light' : 'dark')
}
</script>

<template>
  <header class="setup-header">
    <div class="setup-header-top">
      <div class="setup-brand">
        <h1><BrandWordmark /></h1>
        <!-- Nothing here may describe a step once there is no step left: the
             success panel used to sit under "Set media folder and API keys". -->
        <p v-if="!finished" class="setup-subtitle">{{ subtitle }}</p>
      </div>

      <button
        type="button"
        class="setup-theme-btn"
        :aria-label="themeLabel"
        :title="themeLabel"
        @click="toggleTheme"
      >
        <PhSun v-if="theme === 'dark'" :size="18" weight="duotone" aria-hidden="true" />
        <PhMoon v-else :size="18" weight="duotone" aria-hidden="true" />
      </button>
    </div>

    <ProgressBar v-if="!finished" :current="stepIndex + 1" />

    <!-- `.is-empty` collapses the track to 0fr: no reserved gap, no reflow. -->
    <p class="setup-info-zone" :class="{ 'is-empty': helpText.length === 0 }" role="status">
      <span v-if="helpText.length > 0">{{ helpText }}</span>
    </p>
  </header>
</template>
