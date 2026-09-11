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
import { requestJson } from '../../shared/api'

const { t } = useI18n()
const router = useRouter()

export interface VaultStatus {
  state: string
  mounted: boolean
  cli_available: boolean
  vault_configured: boolean
  idle_seconds_left: number | null
}

type BadgeMode = 'open' | 'locked' | 'off'

const POLL_MS = 30000

const status = ref<VaultStatus | null>(null)
let timer: ReturnType<typeof setInterval> | null = null

async function refresh(): Promise<void> {
  try {
    status.value = await requestJson<VaultStatus>('/api/vault/status')
  } catch {
    // бейдж показывает последнее состояние, ошибками не мигаем
  }
}

const mode = computed<BadgeMode>(() => {
  if (!status.value || !status.value.cli_available || !status.value.vault_configured) return 'off'
  return status.value.state === 'ready' ? 'open' : 'locked'
})

function goToDatabase(): void {
  void router.push({ name: 'database' })
}

onMounted(() => {
  void refresh()
  timer = setInterval(() => {
    if (!document.hidden) void refresh()
  }, POLL_MS)
})

onUnmounted(() => {
  if (timer !== null) { clearInterval(timer); timer = null }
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

@media (prefers-reduced-motion: reduce) { .vb-locked .vb-dot { animation: none; } }
</style>
