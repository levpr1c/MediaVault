import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

// ─── Типы данных API ─────────────────────────────────────────────────────────

export interface FetchBackend {
  rule34: string
  danbooru: string
  nhentai: string
  ehentai: string
}

export interface MountState {
  mounted: boolean | null
  empty: boolean | null
  message?: string
}

// ─── Тонкая fetch-обёртка ────────────────────────────────────────────────────
// Тот же паттерн, что в useAdminStore: !ok → Error с сообщением из backend.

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

export const useSettingsStore = defineStore('settings', () => {
  // State. settings — Record, чтобы принимать любые ключи из backend.
  const settings = ref<Record<string, unknown>>({})
  const loading = ref(false)
  const error = ref<string | null>(null)
  const isAdmin = ref(true)
  const username = ref('')
  const mountState = ref<MountState>({ mounted: null, empty: null })
  const mountLoading = ref(false)
  const creatingFolders = ref(false)

  // ── Seed из серверного shell (#mv-settings, templates/settings.html) ──
  // Не-админ: backend всё равно вернёт 403 на POST, поэтому UI сразу
  // переходит в read-only — GET /api/settings тоже 403, держим seed.
  const mountEl = typeof document !== 'undefined' ? document.getElementById('mv-settings') : null
  if (mountEl?.dataset.settings) {
    try {
      settings.value = JSON.parse(mountEl.dataset.settings) as Record<string, unknown>
    } catch {
      // Пустой catch запрещён — парсим только валидный JSON из шаблона.
      settings.value = {}
    }
  }
  isAdmin.value = mountEl?.dataset.isAdmin !== 'false'
  username.value = mountEl?.dataset.username ?? ''

  // ── Типизированные геттеры ──
  const mediaDir = computed(() => (settings.value.media_dir as string) ?? '')
  const galleryDir = computed(() => (settings.value.gallery_dir as string) ?? '')
  const comicsDir = computed(() => (settings.value.comics_dir as string) ?? '')
  const downloadsDir = computed(() => (settings.value.downloads_dir as string) ?? '')
  const browserCache = computed(() => (settings.value.browser_cache as string) ?? 'default')
  const effects = computed(() => (settings.value.effects as boolean) ?? true)
  const threeBg = computed(() => (settings.value.three_bg as boolean) ?? true)
  const fetchBackend = computed<FetchBackend>(
    () => (settings.value.fetch_backend as FetchBackend) ?? { rule34: 'api_raw', danbooru: 'api_raw', nhentai: 'api_raw', ehentai: 'api_raw' },
  )
  const metricsInterval = computed(() => Number(settings.value.metrics_snapshot_interval_sec ?? 300))
  const metricsRetention = computed(() => Number(settings.value.metrics_retention_days ?? 7))
  const metricsToken = computed(() => (settings.value.metrics_token as string) ?? '')

  // ── Actions ──

  async function loadSettings(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const resp = await fetch('/api/settings')
      if (!resp.ok) {
        // 403 для не-админа — не фатально, seed уже в state
        error.value = await errorMessage(resp)
        return
      }
      const data = (await resp.json()) as Record<string, unknown>
      settings.value = { ...settings.value, ...data }
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  /** Добавить настройку (или несколько) — merged patch на backend + state. */
  async function save(patch: Record<string, unknown>): Promise<void> {
    await mutateJson('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    settings.value = { ...settings.value, ...patch }
  }

  async function toggleEffects(): Promise<void> {
    await mutateJson('/api/effects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ effects: !effects.value }),
    })
    settings.value = { ...settings.value, effects: !effects.value }
  }

  async function setTheme(theme: string): Promise<void> {
    await mutateJson('/api/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
    })
  }

  async function mountCheck(): Promise<void> {
    mountLoading.value = true
    try {
      const resp = await fetch('/api/mount-check')
      if (!resp.ok) throw new Error(await errorMessage(resp))
      const data = (await resp.json()) as { mounted?: boolean; empty?: boolean; message?: string }
      mountState.value = { mounted: data.mounted ?? null, empty: data.empty ?? null, message: data.message }
    } catch (err) {
      mountState.value = { mounted: null, empty: null, message: err instanceof Error ? err.message : String(err) }
    } finally {
      mountLoading.value = false
    }
  }

  async function createFolders(): Promise<void> {
    creatingFolders.value = true
    try {
      await mutateJson('/api/content-mgmt/search/create-folders', { method: 'POST' })
      await mountCheck()
    } finally {
      creatingFolders.value = false
    }
  }

  async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await mutateJson('/api/set_password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_password: currentPassword, password: newPassword }),
    })
  }

  async function changeUsername(newUsername: string, password: string): Promise<void> {
    await mutateJson('/api/account/change_username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: newUsername, password }),
    })
  }

  return {
    settings,
    loading,
    error,
    isAdmin,
    username,
    mountState,
    mountLoading,
    creatingFolders,
    mediaDir,
    galleryDir,
    comicsDir,
    downloadsDir,
    browserCache,
    effects,
    threeBg,
    fetchBackend,
    metricsInterval,
    metricsRetention,
    metricsToken,
    loadSettings,
    save,
    toggleEffects,
    setTheme,
    mountCheck,
    createFolders,
    changePassword,
    changeUsername,
  }
})
