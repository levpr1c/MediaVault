<script setup lang="ts">
/**
 * The success state shown after a successful `POST /setup`.
 *
 * Ported from `setup-mockup/src/ui/SetupSuccess.vue`. It reports the payload
 * rather than a cheerful tick alone: the wizard's last useful act is telling the
 * user exactly what they just configured, because every one of those values can
 * be changed later in Settings and the moment to notice a typo is now.
 *
 * The mockup stopped at Done because it had no backend. Here the account really
 * exists, the wizard auto-redirects to /login after `SUCCESS_REDIRECT_MS`, and the
 * button is a way to go immediately rather than to restart.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCheck } from '@phosphor-icons/vue'

import type { Deployment } from '../types'
import { useWizard } from '../wizard'

const { t } = useI18n()
const { payload } = useWizard()

const data = computed(() => payload())

/** A `computed`, so the deployment label follows the language switch. */
const DEPLOYMENT_LABELS = computed<Record<Deployment, string>>(() => ({
  personal: t('portal.setup.deploymentPersonal'),
  public: t('portal.setup.deploymentPublic'),
}))

const credentialSources = computed(() => Object.keys(data.value.credentials))

function goToSignIn(): void {
  window.location.href = '/login'
}
</script>

<template>
  <div class="portal-success" role="status">
    <div class="portal-success-icon" aria-hidden="true">
      <PhCheck :size="22" weight="duotone" />
    </div>

    <h2 class="setup-success-title">{{ t('portal.setup.successTitle') }}</h2>
    <p>{{ t('portal.setup.success') }}</p>

    <dl class="setup-summary">
      <div class="setup-summary-row">
        <dt>{{ t('portal.setup.username') }}</dt>
        <dd>{{ data.username }}</dd>
      </div>
      <div class="setup-summary-row">
        <dt>{{ t('portal.setup.deploymentSection') }}</dt>
        <dd>{{ DEPLOYMENT_LABELS[data.deployment] }}</dd>
      </div>
      <div class="setup-summary-row">
        <dt>{{ t('portal.setup.mediaDir') }}</dt>
        <dd :class="{ 'is-muted': data.media_dir.length === 0 }">
          {{ data.media_dir.length > 0 ? data.media_dir : '—' }}
        </dd>
      </div>
      <div class="setup-summary-row">
        <dt>{{ t('portal.setup.apiKeysSection') }}</dt>
        <dd :class="{ 'is-muted': credentialSources.length === 0 }">
          {{ credentialSources.length > 0 ? credentialSources.join(', ') : '—' }}
        </dd>
      </div>
    </dl>

    <button type="button" class="btn btn-primary setup-success-btn" @click="goToSignIn">
      {{ t('portal.setup.goToSignIn') }}
    </button>
  </div>
</template>
