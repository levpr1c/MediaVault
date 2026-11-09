<script setup lang="ts">
/**
 * Step 1 — the owner account.
 *
 * Three fields, and the whole of the wizard's validation. The one rule this step
 * owns is DEPARTURE 2: the minimum length is ONE constant
 * (`MIN_PASSWORD_LENGTH` in ../steps.ts), and the hint, the error and the help
 * line all format it through the same `{n}` placeholder. The screen this
 * replaces had two numbers in two places — `portal.setup.helpPassword` said "At
 * least 4 characters" while `portal.setup.passwordHint` said "Minimum 8" and the
 * backend rejects anything shorter than 8.
 *
 * The error is shown only once the user has actually touched the step. Reporting
 * "Username is required" on a form nobody has filled in yet is how a form starts
 * a conversation by telling the user off. Touch is fired by the first keystroke
 * as well as by blur, because the forward button is disabled while the step is
 * invalid: without an input signal the message would be unreachable exactly when
 * it is needed.
 *
 * The eye toggle does not submit the form and does not move focus: it is
 * `type="button"`, and its `mousedown` is prevented so the browser does not blur
 * the password input on the way to the button.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhEye, PhEyeSlash } from '@phosphor-icons/vue'

import { MIN_PASSWORD_LENGTH, passwordValid } from '../steps'
import { useWizard } from '../wizard'

const { t } = useI18n()
const { form, showPassword, showErrors, blocker, togglePassword } = useWizard()

const emit = defineEmits<{ help: [text: string] }>()

const touched = ref(false)

/** The step's own error, once it is worth showing: after a keystroke, a blur, or
 *  an attempt to leave the step through the shell. */
const showError = computed(() => touched.value || showErrors.value)

/** Amber only once the field has content: an empty field is not yet wrong. */
const passwordBad = computed(() => form.password.length > 0 && !passwordValid(form))

const hint = computed(() => t('portal.setup.passwordHint', { n: MIN_PASSWORD_LENGTH }))
const passwordHelp = computed(() => t('portal.setup.helpPassword', { n: MIN_PASSWORD_LENGTH }))

const error = computed(() => {
  if (!showError.value) return ''
  switch (blocker.value) {
    case 'username':
      return t('portal.setup.usernameRequired')
    case 'passwordShort':
      return t('portal.setup.passwordTooShort', { n: MIN_PASSWORD_LENGTH })
    case 'mismatch':
      return t('portal.setup.passwordMismatch')
    case null:
      return ''
  }
})

/** A keystroke is the signal that the user is engaged. */
function touch(): void {
  touched.value = true
}

/**
 * Blur alone is NOT engagement. Clicking the theme button (or anywhere else on
 * the page) blurs the autofocused, still-empty username field — and marking that
 * as "touched" told a user who had typed nothing that their username was
 * required. Measured in the browser: the error was on screen on a freshly loaded
 * step 1 after one click on the theme toggle.
 */
function touchIfDirty(): void {
  if (form.username.length > 0 || form.password.length > 0 || form.confirmPassword.length > 0) {
    touched.value = true
  }
}
</script>

<template>
  <div class="setup-step-body">
    <h2 class="setup-step-heading" data-step-heading tabindex="-1">
      {{ t('portal.setup.titleAccount') }}
    </h2>

    <div class="setup-account-fields">
      <div
        class="portal-field"
        @mouseenter="emit('help', t('portal.setup.helpUsername'))"
        @mouseleave="emit('help', '')"
      >
        <label for="mv-setup-username">{{ t('portal.setup.username') }}</label>
        <input
          id="mv-setup-username"
          v-model="form.username"
          type="text"
          name="username"
          autocomplete="username"
          :placeholder="t('portal.setup.username')"
          autofocus
          @input="touch"
          @focus="emit('help', t('portal.setup.helpUsername'))"
          @blur="touchIfDirty(); emit('help', '')"
        />
      </div>

      <div
        class="portal-field"
        @mouseenter="emit('help', passwordHelp)"
        @mouseleave="emit('help', '')"
      >
        <label for="mv-setup-password">{{ t('portal.setup.password') }}</label>
        <div class="portal-input-wrap">
          <input
            id="mv-setup-password"
            v-model="form.password"
            :type="showPassword ? 'text' : 'password'"
            name="password"
            autocomplete="new-password"
            :placeholder="'••••••••'"
            aria-describedby="mv-setup-password-hint"
            @input="touch"
            @focus="emit('help', passwordHelp)"
            @blur="touchIfDirty(); emit('help', '')"
          />
          <button
            type="button"
            class="portal-eye"
            :aria-label="showPassword ? t('portal.showPassword') : t('portal.hidePassword')"
            :aria-pressed="showPassword"
            @mousedown.prevent
            @click="togglePassword"
          >
            <PhEye v-if="!showPassword" :size="17" weight="duotone" aria-hidden="true" />
            <PhEyeSlash v-else :size="17" weight="duotone" aria-hidden="true" />
          </button>
        </div>
        <p
          id="mv-setup-password-hint"
          class="portal-hint"
          :class="{ 'portal-hint-bad': passwordBad }"
          aria-live="polite"
        >
          {{ hint }}
        </p>
      </div>

      <div class="portal-field">
        <label for="mv-setup-confirm">{{ t('portal.setup.confirmPassword') }}</label>
        <input
          id="mv-setup-confirm"
          v-model="form.confirmPassword"
          type="password"
          name="confirm_password"
          autocomplete="new-password"
          :placeholder="'••••••••'"
          @input="touch"
          @blur="touchIfDirty"
        />
      </div>
    </div>

    <!-- The error is a live region and it is ALWAYS MOUNTED with an empty body,
         so a screen reader announces the change rather than the insertion. -->
    <p class="portal-error" :class="{ 'is-empty': error.length === 0 }" role="alert">{{ error }}</p>
  </div>
</template>
