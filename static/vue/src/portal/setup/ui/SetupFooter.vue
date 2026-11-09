<script setup lang="ts">
/**
 * The footer: Back on the left, a 3-dot stepper in the middle, Skip and the
 * primary action on the right.
 *
 * Ported from `setup-mockup/src/ui/WizardFooter.vue`. The stepper is a REAL
 * control, not decoration: a dot is a button when its step has been reached and a
 * disabled button when it has not, which is what `canJumpTo` decides. You may go
 * back as far as you like and still jump forward to any step you have already
 * passed, but you cannot jump over a step whose validation has not passed. A
 * stepper that let you skip would make the per-step validation decorative.
 *
 * Three 8px dots are invisible to a keyboard user unless they are real buttons
 * with a focus ring, so they get a real `aria-label`, `aria-current` and
 * `:disabled` rather than `visibility: hidden` — a hidden dot cannot be tabbed to
 * and cannot be announced either.
 *
 * The primary button is `type="submit"`: the whole card is one <form>, so Enter
 * in ANY field moves the wizard forward (and finishes it on the last step)
 * without a hidden submit button.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowLeft, PhArrowRight } from '@phosphor-icons/vue'

import { STEPS } from '../types'
import { useWizard } from '../wizard'

const { t } = useI18n()
const { stepIndex, furthest, forwardDisabled, pending, back, jumpTo, skipMedia } = useWizard()

const isLast = computed(() => stepIndex.value === STEPS.length - 1)
const canGoBack = computed(() => stepIndex.value > 0)

/**
 * A `computed`, NOT a module-scope array: a module constant would run `t()` once
 * and keep the stepper's accessible names in whatever language happened to be
 * active when the module was first evaluated. A stale name is a language bug a
 * sighted review cannot see.
 */
const STEP_LABELS = computed(() => [
  t('portal.setup.step1'),
  t('portal.setup.step2'),
  t('portal.setup.step3'),
])

const primaryLabel = computed(() =>
  isLast.value ? t('portal.setup.finish') : t('portal.setup.next'),
)

function onSkip(): void {
  void skipMedia()
}
</script>

<template>
  <footer class="setup-footer">
    <div class="setup-nav setup-nav--left">
      <button v-if="canGoBack" class="btn btn-ghost setup-nav-btn" type="button" @click="back">
        <PhArrowLeft :size="15" weight="duotone" aria-hidden="true" />
        {{ t('portal.setup.back') }}
      </button>
      <span v-else class="setup-nav-btn setup-nav-spacer" aria-hidden="true"></span>
    </div>

    <nav class="portal-steps" :aria-label="t('portal.setup.stepsAria')">
      <button
        v-for="(id, index) in STEPS"
        :key="id"
        type="button"
        class="step"
        :class="{ active: index === stepIndex, done: index < stepIndex }"
        :disabled="index > furthest"
        :aria-current="index === stepIndex ? 'step' : undefined"
        :aria-label="STEP_LABELS[index]"
        @click="jumpTo(index)"
      />
    </nav>

    <div class="setup-nav setup-nav--right">
      <button
        v-if="isLast"
        class="btn btn-ghost setup-nav-btn"
        type="button"
        :disabled="pending"
        @click="onSkip"
      >
        {{ t('portal.setup.skip') }}
      </button>
      <button
        class="btn btn-primary setup-nav-btn setup-nav-btn--forward"
        type="submit"
        :disabled="forwardDisabled"
      >
        <span v-if="pending" class="portal-spinner" aria-hidden="true"></span>
        <template v-else>
          <span>{{ primaryLabel }}</span>
          <PhArrowRight :size="15" weight="duotone" aria-hidden="true" />
        </template>
      </button>
    </div>
  </footer>
</template>
