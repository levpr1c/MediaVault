<script setup lang="ts">
/**
 * SetupApp — the first-run wizard (portal bundle, 3 steps).
 *
 * This file is the SHELL only. It owns four things and delegates everything else:
 *
 *  1. The single glass card on the portal's drifting background.
 *  2. The step swap: `<Transition mode="out-in">` rather than `<KeepAlive>`.
 *     `<KeepAlive>` is the obvious choice for a wizard (it would avoid remounting
 *     the inputs), but it also keeps step 1's form DOM alive and focusable while
 *     hidden — a keyboard user's Tab would walk into a step they cannot see. The
 *     state that must survive a step change lives in the wizard store, not in the
 *     DOM, which is why losing the component is free.
 *  3. The one <form>. The whole card is the form, so Enter in any field submits
 *     the step — no hidden submit button, and the footer's primary action is a
 *     real `type="submit"`.
 *  4. Focus on step change: the incoming step's <h2> receives focus, which moves
 *     a screen reader to the new content instead of leaving it on a button that
 *     has just changed label.
 *
 * Everything that decides whether the wizard may move lives in `setup/steps.ts`,
 * and everything it collects lives in `setup/wizard.ts`. The contract for the
 * wire call is `POST /setup` (src/app/routes/misc.py): {username, password,
 * deployment, media_dir, theme, effects_level, lang, credentials} →
 * {ok:true, redirect:'/login'} | 400 {error: invalid_input | username_taken} |
 * 404 {error: already_setup}.
 *
 * Three departures from the screen this replaced, all kept: one validator for
 * Next and Finish, ONE password-length constant behind every string, and no
 * measured spacer between the step-3 columns.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import PortalBackground from './PortalBackground.vue'
import SetupFooter from './setup/ui/SetupFooter.vue'
import SetupHeader from './setup/ui/SetupHeader.vue'
import SetupSuccess from './setup/ui/SetupSuccess.vue'
import StepAccount from './setup/ui/StepAccount.vue'
import StepDeployment from './setup/ui/StepDeployment.vue'
import StepMedia from './setup/ui/StepMedia.vue'
import { provideWizard } from './setup/wizard'

const { locale, t } = useI18n()

const wizard = provideWizard(locale.value === 'ru' ? 'ru' : 'en')
// The success screen schedules `/login` 600 ms out. Leaving the page inside that
// window must not navigate the user out of wherever they went.
onBeforeUnmount(() => wizard.dispose())
const { form, step, stepIndex, direction, finished, pending, submitError, forwardDisabled } = wizard

/** The info line's text: filled by the step body on hover/focus, never persisted. */
const help = ref('')

/** The step panel wrapper; focus lands on the heading INSIDE it after a swap. */
const stage = ref<HTMLElement | null>(null)

/**
 * The store is the single writer of the language (form.language, <html lang>,
 * the cookie and the `languageChanged` event). vue-i18n's `locale` is the one
 * thing it cannot write itself — the store has no i18n import on purpose — so the
 * shell mirrors it here.
 */
watch(
  () => form.language,
  (next) => {
    locale.value = next
  },
)

/**
 * The portal renders `PortalBackground` only while `<html data-three-bg="1">`.
 * The store flips that attribute when the effects level changes, so the mesh
 * really does appear and disappear as step 2 is clicked — one level below 3 it is
 * a static gradient, at 0 it is gone.
 */
const showBackground = ref(document.documentElement.dataset.threeBg === '1')
watch(
  () => form.effectsLevel,
  () => {
    showBackground.value = document.documentElement.dataset.threeBg === '1'
  },
)

/** Server-side refusals, as sentences. `null` keeps the surface unmounted. */
const serverErrorText = computed(() => {
  switch (submitError.value) {
    case 'username_taken':
      return t('portal.setup.usernameTaken')
    case 'invalid_input':
      return t('portal.setup.invalidInput')
    case 'already_setup':
      return t('portal.setup.alreadySetup')
    case 'server':
      return t('portal.setup.serverError')
    case '':
      return ''
  }
  return ''
})

function isLast(): boolean {
  return step.value === 'media'
}

/** `@submit` on the card: Next on steps 1-2, POST /setup on step 3. */
function onForward(): void {
  if (forwardDisabled.value) {
    wizard.markTouched()
    return
  }
  wizard.clearError()
  if (isLast()) void wizard.finish()
  else wizard.next()
}

/**
 * Enter on a step whose forward button is disabled fires no `submit` event at
 * all (a disabled submit button blocks implicit submission), so the key press is
 * caught here purely to turn the reason on. When the button IS enabled this
 * returns immediately and the implicit submission runs exactly once.
 */
function onEnter(): void {
  if (forwardDisabled.value) wizard.markTouched()
}

function focusHeading(): void {
  stage.value?.querySelector<HTMLElement>('[data-step-heading]')?.focus()
}
</script>

<template>
  <PortalBackground v-if="showBackground" />

  <div class="portal-shell">
    <form
      class="portal-card portal-card--setup m3p-setup-card"
      @submit.prevent="onForward"
      @keydown.enter="onEnter"
    >
      <SetupHeader v-model:help="help" />

      <SetupSuccess v-if="finished" />

      <template v-else>
        <div ref="stage" class="setup-stage">
          <Transition
            :name="direction === 'forward' ? 'step-body' : 'step-body-back'"
            mode="out-in"
            @after-enter="focusHeading"
          >
            <div :key="step" class="setup-step-panel">
              <StepAccount v-if="step === 'account'" @help="help = $event" />
              <StepDeployment v-else-if="step === 'deployment'" @help="help = $event" />
              <StepMedia v-else @help="help = $event" />
            </div>
          </Transition>
        </div>

        <p v-if="serverErrorText" class="portal-error" role="alert">{{ serverErrorText }}</p>

        <SetupFooter :aria-busy="pending" />
      </template>
    </form>
  </div>
</template>
