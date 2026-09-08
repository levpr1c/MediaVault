<script setup lang="ts">
/**
 * DeploymentSelector — карточка режима развёртывания (админка).
 * Extracted from admin/views/AccessView.vue verbatim (state + template).
 */
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhFloppyDisk, PhInfo } from '@phosphor-icons/vue'
import { useNotify } from '../../shared/notify'
import { useAdminStore } from '../stores/useAdminStore'

const { t } = useI18n()
const store = useAdminStore()
const { notify } = useNotify()

// ── Режим развёртывания (Права доступа) ──
const deployment = ref<string>(typeof store.settings.deployment === 'string' ? store.settings.deployment : 'personal')
const deploymentSaving = ref(false)

// Синк после загрузки /api/settings (раньше жил в onMounted AccessView,
// порядок fetch в тестах детерминирован загрузкой settings в родителе).
watch(
  () => store.settings.deployment,
  (loaded) => { if (typeof loaded === 'string') deployment.value = loaded },
)

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function saveDeployment(): Promise<void> {
  deploymentSaving.value = true
  try {
    await store.saveSettings({ deployment: deployment.value })
    notify(t('admin.access.deploymentSaved'), 'success')
  } catch (err) {
    notify(`${t('admin.access.deploymentSaveFailed')}: ${errorText(err)}`, 'error')
  } finally {
    deploymentSaving.value = false
  }
}
</script>

<template>
  <!-- Права доступа: режим развёртывания -->
  <div class="uv-card uv-deploy-card">
    <h2 class="uv-deploy-title">{{ t('admin.access.deploymentTitle') }}</h2>

    <label class="uv-radio" :class="{ 'uv-radio--selected': deployment === 'personal' }">
      <input v-model="deployment" type="radio" name="deployment" value="personal" class="uv-radio-input" />
      <span class="uv-radio-title">{{ t('admin.access.deploymentPersonal') }}</span>
      <span class="uv-radio-desc">{{ t('admin.access.deploymentPersonalDesc') }}</span>
    </label>

    <label class="uv-radio" :class="{ 'uv-radio--selected': deployment === 'public' }">
      <input v-model="deployment" type="radio" name="deployment" value="public" class="uv-radio-input" />
      <span class="uv-radio-title">{{ t('admin.access.deploymentPublic') }}</span>
      <span class="uv-radio-desc">{{ t('admin.access.deploymentPublicDesc') }}</span>
    </label>

    <p class="uv-hint">
      <PhInfo class="uv-hint-icon" />
      {{ t('admin.access.deploymentRestartHint') }}
    </p>

    <button class="uv-btn uv-btn-primary uv-deploy-save" :disabled="deploymentSaving" @click="saveDeployment">
      <PhFloppyDisk class="uv-btn-icon" />
      {{ t('common.save') }}
    </button>
  </div>
</template>
