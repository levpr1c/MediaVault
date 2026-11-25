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
  <div class="uv-card adm-card uv-deploy-card">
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

<style scoped>
/* Single-use: весь deploy-сет только здесь (из AccessView удалён).
   Shared uv-card/uv-btn — глобально в admin/style.css. */
.uv-deploy-card {
  margin-top: 0;
}

.uv-deploy-title {
  margin: 0 0 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.uv-radio {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  margin-bottom: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  cursor: pointer;
  transition: border-color var(--transition), background var(--transition);
}

.uv-radio:last-of-type {
  margin-bottom: 0;
}

.uv-radio--selected {
  border-color: color-mix(in srgb, var(--accent) 60%, transparent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

.uv-radio-input {
  accent-color: var(--accent);
  width: 15px;
  height: 15px;
  cursor: pointer;
}

.uv-radio-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.uv-radio-desc {
  font-size: 12px;
  color: var(--text2);
  line-height: 1.45;
}

.uv-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 16px 0 0;
  font-size: 12px;
  color: var(--text2);
}

.uv-hint-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.uv-deploy-save {
  margin-top: 20px;
}
</style>
