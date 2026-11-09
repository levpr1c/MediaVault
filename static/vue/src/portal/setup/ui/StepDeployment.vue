<script setup lang="ts">
/**
 * Step 2 — deployment mode, appearance, effects.
 *
 * Three columns that collapse to one on a narrow screen. All three groups apply
 * IMMEDIATELY, which is the whole point of the step: the theme control repaints
 * the wizard including this step, the effects control changes the background
 * under the user's finger, and the language control is the first honest look at
 * what a Russian wizard costs in vertical space.
 *
 * Nothing here validates. Deployment mode, theme, language and effects level are
 * all post-hoc settings in the application, so an empty step 2 is a complete
 * step 2 — which is why `stepAllowsForward` returns true for it.
 *
 * Every list is a `computed`, not a setup-scope constant: each contains `t()`
 * strings that must follow the language switch. Captured once at setup they
 * would stay in the language the component was first set up in.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import SegmentedControl from './SegmentedControl.vue'
import { EFFECTS_LEVELS, type Deployment, type EffectsLevel, type Language, type Theme } from '../types'
import { useWizard } from '../wizard'

const { t } = useI18n()
const { form, theme, effectsLevel, setDeployment, setTheme, setLanguage, setEffectsLevel } = useWizard()

const emit = defineEmits<{ help: [text: string] }>()

const DEPLOYMENTS = computed<ReadonlyArray<{ value: Deployment; title: string; desc: string; help: string }>>(
  () => [
    {
      value: 'personal',
      title: t('portal.setup.deploymentPersonal'),
      desc: t('portal.setup.deploymentPersonalDesc'),
      help: t('portal.setup.helpPersonal'),
    },
    {
      value: 'public',
      title: t('portal.setup.deploymentPublic'),
      desc: t('portal.setup.deploymentPublicDesc'),
      help: t('portal.setup.helpPublic'),
    },
  ],
)

const THEME_OPTIONS = computed(() => [
  { value: 'dark', label: t('portal.setup.themeDark') },
  { value: 'light', label: t('portal.setup.themeLight') },
])

const LANG_OPTIONS = computed(() => [
  { value: 'en', label: t('portal.setup.langEn') },
  { value: 'ru', label: t('portal.setup.langRu') },
])

const LEVEL_HELP = computed<Record<EffectsLevel, string>>(() => ({
  3: t('portal.setup.helpLevel3'),
  2: t('portal.setup.helpLevel2'),
  1: t('portal.setup.helpLevel1'),
  0: t('portal.setup.helpLevel0'),
}))

const LEVEL_LABELS = computed<Record<EffectsLevel, string>>(() => ({
  3: t('portal.setup.level3Label'),
  2: t('portal.setup.level2Label'),
  1: t('portal.setup.level1Label'),
  0: t('portal.setup.level0Label'),
}))

const levelOptions = computed(() =>
  EFFECTS_LEVELS.map((level) => ({
    value: String(level),
    label: LEVEL_LABELS.value[level],
    marker: String(level),
  })),
)

const activeDeploymentHelp = computed(
  () => DEPLOYMENTS.value.find((option) => option.value === form.deployment)?.help ?? '',
)
const activeLevelHelp = computed(() => LEVEL_HELP.value[effectsLevel.value])

function asDeployment(value: string): Deployment {
  return value === 'public' ? 'public' : 'personal'
}
function asTheme(value: string): Theme {
  return value === 'light' ? 'light' : 'dark'
}
function asLanguage(value: string): Language {
  return value === 'ru' ? 'ru' : 'en'
}
function asLevel(value: string): EffectsLevel {
  const parsed = Number(value)
  return parsed === 0 || parsed === 1 || parsed === 2 || parsed === 3 ? parsed : 3
}
</script>

<template>
  <div class="setup-step-body">
    <h2 class="setup-step-heading" data-step-heading tabindex="-1">
      {{ t('portal.setup.titleDeployment') }}
    </h2>

    <div class="setup-step2-grid">
      <section
        class="setup-section"
        @mouseenter="emit('help', activeDeploymentHelp)"
        @mouseleave="emit('help', '')"
        @focusin="emit('help', activeDeploymentHelp)"
        @focusout="emit('help', '')"
      >
        <h3 class="setup-section-title">{{ t('portal.setup.deploymentSection') }}</h3>
        <div class="portal-radio">
          <label
            v-for="option in DEPLOYMENTS"
            :key="option.value"
            :class="{ selected: form.deployment === option.value }"
          >
            <input
              type="radio"
              name="deployment"
              :value="option.value"
              :checked="form.deployment === option.value"
              @change="setDeployment(asDeployment(option.value))"
            />
            <span class="radio-title">{{ option.title }}</span>
            <span class="radio-desc">{{ option.desc }}</span>
          </label>
        </div>
      </section>

      <section class="setup-section">
        <h3 class="setup-section-title">{{ t('portal.setup.appearanceSection') }}</h3>
        <div class="segmented-group">
          <span class="segmented-label">{{ t('portal.setup.themeLabel') }}</span>
          <SegmentedControl
            :options="THEME_OPTIONS"
            :model-value="theme"
            :label="t('portal.setup.themeLabel')"
            @update:model-value="setTheme(asTheme($event))"
          />
        </div>
        <div class="segmented-group">
          <span class="segmented-label">{{ t('portal.setup.langLabel') }}</span>
          <SegmentedControl
            :options="LANG_OPTIONS"
            :model-value="form.language"
            :label="t('portal.setup.langLabel')"
            @update:model-value="setLanguage(asLanguage($event))"
          />
        </div>
      </section>

      <section
        class="setup-section"
        @mouseenter="emit('help', activeLevelHelp)"
        @mouseleave="emit('help', '')"
        @focusin="emit('help', activeLevelHelp)"
        @focusout="emit('help', '')"
      >
        <h3 class="setup-section-title">{{ t('portal.setup.performanceSection') }}</h3>
        <SegmentedControl
          :options="levelOptions"
          :model-value="String(effectsLevel)"
          :label="t('portal.setup.performanceSection')"
          with-marker
          @update:model-value="setEffectsLevel(asLevel($event))"
        />
      </section>
    </div>
  </div>
</template>
