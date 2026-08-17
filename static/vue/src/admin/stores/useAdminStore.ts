import { defineStore } from 'pinia'
import { ref } from 'vue'

// ─── Типы данных API ─────────────────────────────────────────────────────────

export interface AdminUser {
  id: number
  username: string
  role: string
  permissions: string | null
  created_at: string | null
}

interface UsersResponse {
  users: AdminUser[]
}

export interface MetricsHistoryPoint {
  ts: number
  name: string
  value: number
  labels: Record<string, string>
}

export interface RecentActivityItem {
  id: number
  filename: string
  path: string
  filetype: string
  file_mtime: string
  width: number
  height: number
  added_at: string
}

interface HistoryResponse {
  points: MetricsHistoryPoint[]
}

interface DashboardResponse {
  recent_activity: RecentActivityItem[]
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
  const history = ref<MetricsHistoryPoint[]>([])
  const recentActivity = ref<RecentActivityItem[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  // ── Actions ──

  async function loadUsers(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const data = await fetchJson<UsersResponse>('/api/admin/access')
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

  // ── Dashboard (T8) ──
  // /api/admin/dashboard зовём ТОЛЬКО ради recent_activity (см. план T8),
  // снапшот + история — из метрик-эндпоинтов. Параллельно, один loading/error.

  async function loadDashboard(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const [snap, hist, dash] = await Promise.all([
        fetchJson<Record<string, unknown>>('/api/admin/metrics'),
        fetchJson<HistoryResponse>('/api/admin/metrics/history?hours=24'),
        fetchJson<DashboardResponse>('/api/admin/dashboard'),
      ])
      metrics.value = snap
      history.value = hist.points ?? []
      recentActivity.value = dash.recent_activity ?? []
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
    await mutateJson('/api/admin/access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, role }),
    })
    await loadUsers()
  }

  async function deleteUser(id: number): Promise<void> {
    await mutateJson(`/api/admin/access/${id}`, { method: 'DELETE' })
    await loadUsers()
  }

  // Роль + необязательные permissions (JSON-строка {perm: bool}, D4).
  // permissions не передан → backend подставит пресет по роли.
  async function updateUserRole(id: number, role: string, permissions?: string): Promise<void> {
    const body: Record<string, unknown> = { role }
    if (permissions !== undefined) body.permissions = permissions
    await mutateJson(`/api/admin/access/${id}/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    await loadUsers()
  }

  async function setPassword(id: number, password: string): Promise<void> {
    await mutateJson(`/api/admin/access/${id}/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    })
    await loadUsers()
  }

  // ── Role presets (C4) ──

  async function fetchRolePresets(): Promise<Record<string, string[]>> {
    const data = await fetchJson<{ presets: Record<string, string[]> }>('/api/admin/role-presets')
    return data.presets ?? {}
  }

  async function saveRolePresets(presets: Record<string, string[]>): Promise<void> {
    await mutateJson('/api/admin/role-presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presets }),
    })
  }

  // ── Settings (P4) ──
  // Частичный patch через POST /api/settings (misc.py); settings обновляем
  // локально без повторного GET — это единственное место мутации настроек.

  async function saveSettings(patch: Record<string, unknown>): Promise<void> {
    await mutateJson('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    settings.value = { ...settings.value, ...patch }
  }

  return {
    users,
    settings,
    metrics,
    history,
    recentActivity,
    loading,
    error,
    loadUsers,
    loadSettings,
    loadMetrics,
    loadDashboard,
    addUser,
    deleteUser,
    updateUserRole,
    setPassword,
    fetchRolePresets,
    saveRolePresets,
    saveSettings,
  }
})
