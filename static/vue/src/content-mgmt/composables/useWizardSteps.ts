import { ref } from 'vue'

export type StepIndex = 1 | 2 | 3

/**
 * Stepper state machine for ComicsWizardView.
 * Extracted from content-mgmt/views/ComicsWizardView.vue verbatim.
 */
export function useWizardSteps(deps: {
  t: (key: string) => string
  canNext: () => boolean
  onLastNext: () => void
}) {
  const { t, canNext, onLastNext } = deps
  const step = ref<StepIndex>(1)
  /** +1 forward / −1 back — drives the slide direction of step transitions. */
  const direction = ref<1 | -1>(1)
  const stepError = ref('')

  const STEPS: Array<{ index: StepIndex; labelKey: string }> = [
    { index: 1, labelKey: 'cm.wizard.stepSource' },
    { index: 2, labelKey: 'cm.wizard.stepPreview' },
    { index: 3, labelKey: 'cm.wizard.stepMeta' },
  ]

  function goTo(next: StepIndex): void {
    direction.value = next > step.value ? 1 : -1
    stepError.value = ''
    step.value = next
  }

  function goBack(): void {
    if (step.value > 1) goTo((step.value - 1) as StepIndex)
  }

  function goForward(): void {
    if (!canNext()) {
      stepError.value = step.value === 3 ? t('cm.wizard.needTitle') : t('cm.wizard.needPages')
      return
    }
    if (step.value < 3) goTo((step.value + 1) as StepIndex)
    else onLastNext()
  }

  return { step, direction, stepError, STEPS, goTo, goBack, goForward }
}
