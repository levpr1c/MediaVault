<script setup lang="ts">
/**
 * VaultBadge — компактный индикатор Cryptomator в шапке Dashboard.
 * Только чтение: опрос GET /api/vault/status раз в 30с, клик → страница Database.
 * Управление (unlock/lock/настройки) живёт в VaultCard, сюда не дублируется.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { PhLockKey, PhLockKeyOpen } from '@phosphor-icons/vue'

const { t } = useI18n()
const router = useRouter()

interface VaultStatus {
  state: string
  mounted: boolean
  cli_available: boolean
  vault_configured: boolean
}

const status = ref<VaultStatus | null>(null)
let timer: ReturnType<typeof setInterval> | null = null

async function refresh(): Promise<void> {
  try {
    const resp = await fetch('/api/vault/status')
    if (!resp.ok) return
    status.value = (await resp.json()) as VaultStatus
  } catch {
    // бейдж показывает последнее состояние, ошибками не мигаем
  }
}

const mode = computed<'open' | 'locked' | 'off'>(() => {
  if (!status.value || !status.value.cli_available || !status.value.vault_configured) return 'off'
  return status.value.state === 'ready' ? 'open' : 'locked'
})

function goToDatabase(): void {
  void router.push({ name: 'database' })
}

onMounted(() => {
  void refresh()
  timer = setInterval(() => {
    void refresh()
  }, 30000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <button class="vb-badge" :class="'vb-' + mode" :title="t('admin.dashboard.vaultGo')" @click="goToDatabase">
    <span class="vb-dot"></span>
    <PhLockKeyOpen v-if="mode === 'open'" :size="13" />
    <PhLockKey v-else :size="13" />
    {{ t('admin.dashboard.vault_' + mode) }}
  </button>
</template>

<style>
.vb-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 5px 12px 5px 10px;
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.vb-badge:hover {
  border-color: var(--accent);
}

.vb-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
}

.vb-open .vb-dot {
  background: var(--success);
  box-shadow: 0 0 6px var(--success);
}

.vb-locked .vb-dot {
  background: var(--danger);
  animation: vb-blink 1.6s ease-in-out infinite;
}

.vb-off .vb-dot {
  background: var(--text2);
}

@keyframes vb-blink {
  50% { opacity: 0.35; }
}
</style>
