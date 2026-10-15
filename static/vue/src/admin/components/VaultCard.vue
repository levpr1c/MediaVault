<script setup lang="ts">
/**
 * VaultCard — Cryptomator vault controls (Approach A).
 * Paths/timeouts persist via POST /api/settings; unlock/lock via vault API;
 * password is never stored in settings (keyring only, server-side).
 */
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowsClockwise, PhLockKey, PhLockKeyOpen } from '@phosphor-icons/vue'
import { useNotify } from '../../shared/notify'
import type { VaultStatus } from './VaultBadge.vue'

const { t } = useI18n()
const { notify } = useNotify()

const vpath = ref('')
const mountpoint = ref('')
const cliPath = ref('')
const idleMinutes = ref(15)
const graceSeconds = ref(30)
const password = ref('')
const busy = ref(false)
const status = ref<VaultStatus | null>(null)

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function refreshStatus(): Promise<void> {
  try {
    const resp = await fetch('/api/vault/status')
    if (!resp.ok) return
    status.value = (await resp.json()) as VaultStatus
  } catch {
    // badge stays stale rather than flashing errors on every poll
  }
}

async function loadVaultSettings(): Promise<void> {
  try {
    const resp = await fetch('/api/settings')
    if (!resp.ok) return
    const data = (await resp.json()) as Record<string, unknown>
    if (typeof data.vault_path === 'string') vpath.value = data.vault_path
    if (typeof data.vault_mountpoint === 'string') mountpoint.value = data.vault_mountpoint
    if (typeof data.cryptomator_cli_path === 'string') cliPath.value = data.cryptomator_cli_path
    if (typeof data.vault_idle_minutes === 'number') idleMinutes.value = data.vault_idle_minutes
    if (typeof data.vault_grace_seconds === 'number') graceSeconds.value = data.vault_grace_seconds
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

async function saveVaultSettings(): Promise<void> {
  busy.value = true
  try {
    const resp = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vault_path: vpath.value.trim(),
        vault_mountpoint: mountpoint.value.trim(),
        cryptomator_cli_path: cliPath.value.trim(),
        vault_idle_minutes: idleMinutes.value,
        vault_grace_seconds: graceSeconds.value,
      }),
    })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    notify(t('admin.database.saved'), 'success')
    await refreshStatus()
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    busy.value = false
  }
}

async function unlock(): Promise<void> {
  busy.value = true
  try {
    const resp = await fetch('/api/vault/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(password.value ? { password: password.value } : {}),
    })
    const data = (await resp.json()) as { error?: string }
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`)
    password.value = ''
    notify(t('admin.database.vaultUnlocked'), 'success')
    await refreshStatus()
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    busy.value = false
  }
}

async function lock(): Promise<void> {
  busy.value = true
  try {
    const resp = await fetch('/api/vault/lock', { method: 'POST' })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    notify(t('admin.database.vaultLocked'), 'success')
    await refreshStatus()
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void loadVaultSettings()
  void refreshStatus()
})
</script>

<template>
  <div class="db-card">
    <div class="db-card-title">
      {{ t('admin.database.vaultTitle') }}
      <span
        v-if="status" class="db-mount"
        :class="{
          'db-mount-ok': status.state === 'ready',
          'db-mount-fail': status.state === 'locked',
        }"
      >
        <span class="db-mount-dot"></span>
        {{ t('admin.database.vaultState_' + status.state) }}
        <span v-if="status.state === 'ready' && status.idle_seconds_left !== null">
          ({{ status.idle_seconds_left }}s)
        </span>
      </span>
    </div>
    <div class="db-folder-grid">
      <label class="db-field">
        <span class="db-field-label">{{ t('admin.database.vaultPath') }}</span>
        <input v-model="vpath" class="db-input" type="text" placeholder="/srv/vaults/media" />
      </label>
      <label class="db-field">
        <span class="db-field-label">{{ t('admin.database.vaultMountpoint') }}</span>
        <input v-model="mountpoint" class="db-input" type="text" />
      </label>
      <label class="db-field">
        <span class="db-field-label">{{ t('admin.database.vaultCliPath') }}</span>
        <input v-model="cliPath" class="db-input" type="text" placeholder="cryptomator-cli" />
      </label>
      <label class="db-field">
        <span class="db-field-label">{{ t('admin.database.vaultIdleMinutes') }}</span>
        <input v-model.number="idleMinutes" class="db-input" type="number" min="1" />
      </label>
      <label class="db-field">
        <span class="db-field-label">{{ t('admin.database.vaultGraceSeconds') }}</span>
        <input v-model.number="graceSeconds" class="db-input" type="number" min="0" />
      </label>
      <label class="db-field">
        <span class="db-field-label">{{ t('admin.database.vaultPassword') }}</span>
        <input v-model="password" class="db-input" type="password" autocomplete="new-password" />
      </label>
    </div>
    <p v-if="status && !status.cli_available" class="db-hint">{{ t('admin.database.vaultNoCli') }}</p>
    <div class="db-row">
      <button class="db-btn db-btn-primary" :disabled="busy" @click="saveVaultSettings">
        {{ t('common.save') }}
      </button>
      <button class="db-btn" :disabled="busy" @click="unlock">
        <PhLockKeyOpen class="db-btn-icon" />
        {{ t('admin.database.vaultUnlock') }}
      </button>
      <button class="db-btn" :disabled="busy" @click="lock">
        <PhLockKey class="db-btn-icon" />
        {{ t('admin.database.vaultLock') }}
      </button>
      <button class="db-btn" @click="refreshStatus">
        <PhArrowsClockwise class="db-btn-icon" />
        {{ t('admin.database.vaultRefresh') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* Single-use: .db-hint/.db-row используются только здесь (в DatabaseView нет
   таких правил) — живут в компоненте, а не в общем style.css. Shared db-*
   (card/input/btn/mount) — глобально в admin/style.css. */
.db-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text2);
}

.db-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
</style>
