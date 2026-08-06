import { defineStore } from 'pinia'
import { ref } from 'vue'

// ─── Типы данных API ─────────────────────────────────────────────────────────

export interface AdminUser {
  id: number
  username: string
  role: string
  created_at: string | null
}

interface UsersResponse {
  users: AdminUser[]
}

// ─── Тонкая fetch-обёртка ────────────────────────────────────────────────────
// Единственное место, где ходим в сеть: общие обработка !ok и парсинг JSON.
// Ошибки пробрасываются в action, который складывает их в state.error.

async function fetchJson<T>(url: string): Promise<T> {
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  return (await resp.json()) as T
}

// ─── Store ───────────────────────────────────────────────────────────────────

export const useAdminStore = defineStore('admin', () => {
  // State
  const users = ref<AdminUser[]>([])
  const settings = ref<Record<string, unknown>>({})
  const metrics = ref<Record<string, unknown>>({})
  const loading = ref(false)
  const error = ref<string | null>(null)

  // ── Actions ──

  async function loadUsers(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const data = await fetchJson<UsersResponse>('/api/admin/users')
      users.value = data.users ?? []
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  async function loadSettings(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      settings.value = await fetchJson<Record<string, unknown>>('/api/settings')
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  async function loadMetrics(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      metrics.value = await fetchJson<Record<string, unknown>>('/api/admin/metrics')
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  return {
    users,
    settings,
    metrics,
    loading,
    error,
    loadUsers,
    loadSettings,
    loadMetrics,
  }
})
