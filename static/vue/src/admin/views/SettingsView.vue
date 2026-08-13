<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhFloppyDisk, PhInfo, PhWarning } from '@phosphor-icons/vue'
import { useAdminStore } from '../stores/useAdminStore'

const { t } = useI18n()
const store = useAdminStore()

const deployment = ref<string>(typeof store.settings.deployment === 'string' ? store.settings.deployment : 'personal')
const saving = ref(false)

interface ToastState {
  type: 'success' | 'error'
  message: string
}
const toast = ref<ToastState | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | null = null

function showToast(type: ToastState['type'], message: string): void {
  if (toastTimer !== null) clearTimeout(toastTimer)
  toast.value = { type, message }
  toastTimer = setTimeout(() => {
    toast.value = null
    toastTimer = null
  }, 3500)
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

onMounted(async () => {
  await store.loadSettings()
  const loaded = store.settings.deployment
  if (typeof loaded === 'string') deployment.value = loaded
})

async function save(): Promise<void> {
  saving.value = true
  try {
    await store.saveSettings({ deployment: deployment.value })
    showToast('success', t('admin.settings.saved'))
  } catch (err) {
    showToast('error', `${t('admin.settings.saveFailed')}: ${errorText(err)}`)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="sv-page fx-stagger">
    <div class="sv-header">
      <h1 class="sv-title">{{ t('admin.title.settings') }}</h1>
    </div>

    <div class="sv-card">
      <h2 class="sv-section-title">{{ t('admin.settings.deploymentTitle') }}</h2>

      <label class="sv-radio" :class="{ 'sv-radio--selected': deployment === 'personal' }">
        <input v-model="deployment" type="radio" name="deployment" value="personal" class="sv-radio-input" />
        <span class="sv-radio-title">{{ t('admin.settings.personal') }}</span>
        <span class="sv-radio-desc">{{ t('admin.settings.personalDesc') }}</span>
      </label>

      <label class="sv-radio" :class="{ 'sv-radio--selected': deployment === 'public' }">
        <input v-model="deployment" type="radio" name="deployment" value="public" class="sv-radio-input" />
        <span class="sv-radio-title">{{ t('admin.settings.public') }}</span>
        <span class="sv-radio-desc">{{ t('admin.settings.publicDesc') }}</span>
      </label>

      <p class="sv-hint">
        <PhInfo class="sv-hint-icon" />
        {{ t('admin.settings.restartHint') }}
      </p>

      <button class="sv-btn sv-btn-primary sv-save-btn" :disabled="saving" @click="save">
        <PhFloppyDisk class="sv-btn-icon" />
        {{ t('common.save') }}
      </button>
    </div>

    <transition name="sv-toast">
      <div v-if="toast" class="sv-toast" :class="toast.type === 'error' ? 'sv-toast-error' : 'sv-toast-success'">
        <PhWarning v-if="toast.type === 'error'" class="sv-toast-icon" />
        {{ toast.message }}
      </div>
    </transition>
  </div>
</template>

<style scoped>
.sv-page {
  padding: 28px 32px;
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  height: 100%;
  overflow-y: auto;
}

.sv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 20px;
}

.sv-title {
  font-size: 22px;
  font-weight: 700;
  color: var(--text);
  margin: 0;
}

.sv-card {
  max-width: 560px;
  padding: 24px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
}

.sv-section-title {
  margin: 0 0 16px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
}

.sv-radio {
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

.sv-radio:last-of-type {
  margin-bottom: 0;
}

.sv-radio--selected {
  border-color: color-mix(in srgb, var(--accent) 60%, transparent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

.sv-radio-input {
  accent-color: var(--accent);
  width: 15px;
  height: 15px;
  cursor: pointer;
}

.sv-radio-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.sv-radio-desc {
  font-size: 12px;
  color: var(--text2);
  line-height: 1.45;
}

.sv-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 16px 0 0;
  font-size: 12px;
  color: var(--text2);
}

.sv-hint-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.sv-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 20px;
  padding: 9px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: var(--font);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all var(--transition);
  white-space: nowrap;
}

.sv-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.sv-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.sv-btn-primary {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  color: var(--accent);
}

.sv-btn-primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 26%, transparent);
  color: var(--accent-hover);
}

.sv-btn-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.sv-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 200;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 360px;
  padding: 12px 18px;
  border-radius: var(--radius);
  font-size: 13px;
  font-weight: 600;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}

.sv-toast-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.sv-toast-success {
  background: color-mix(in srgb, var(--success) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--success) 40%, transparent);
  color: var(--success);
}

.sv-toast-error {
  background: color-mix(in srgb, var(--danger) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
  color: var(--danger);
}

.sv-toast-enter-active,
.sv-toast-leave-active {
  transition: all 0.25s ease;
}

.sv-toast-enter-from,
.sv-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

@media (max-width: 768px) {
  .sv-page {
    padding: 16px;
  }

  .sv-title {
    font-size: 18px;
  }

  .sv-card {
    padding: 16px;
  }
}
</style>
