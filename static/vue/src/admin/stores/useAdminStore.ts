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

async function errorMessage(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string }
    return data.error || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

async function mutateJson(url: string, init?: RequestInit): Promise<void> {
  const resp = await fetch(url, init)
  if (!resp.ok) throw new Error(await errorMessage(resp))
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

  // ── Users CRUD (T7) ──
  // Мутации бросают Error (сообщение из backend) — view показывает toast и не трогает список.
  // После успеха всегда перечитываем список, чтобы таблица была свежей.

  async function addUser(username: string, password: string, role: string): Promise<void> {
    await mutateJson('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, role }),
    })
    await loadUsers()
  }

  async function deleteUser(id: number): Promise<void> {
    await mutateJson(`/api/admin/users/${id}`, { method: 'DELETE' })
    await loadUsers()
  }

  async function setRole(id: number, role: string): Promise<void> {
    await mutateJson(`/api/admin/users/${id}/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    })
    await loadUsers()
  }

  async function setPassword(id: number, password: string): Promise<void> {
    await mutateJson(`/api/admin/users/${id}/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    })
    await loadUsers()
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
    addUser,
    deleteUser,
    setRole,
    setPassword,
  }
})
