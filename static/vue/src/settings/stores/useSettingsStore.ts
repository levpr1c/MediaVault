import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { errorMessage, mutateJson } from '../../shared/api'

// ─── Тонкая fetch-обёртка ────────────────────────────────────────────────────
// Тот же паттерн, что в useAdminStore: !ok → Error с сообщением из backend.


// ─── Store ───────────────────────────────────────────────────────────────────
// D6: settings-страница доступна всем ролям. Database-настройки (paths, backend,
// metrics, mount) уехали в админку — здесь остаются только косметические ключи,
// которые backend разрешает менять не-админу (см. _USER_EDITABLE_SETTINGS_KEYS
// в src/app/routes/misc.py).

// Имя ключа обязано совпадать с бэкенд-именем в settings.json
// (settings_ops.py: _SETTINGS_DIRECT_KEYS + bool-нормализация, дефолт True в
// config.py DEFAULT_SETTINGS). Префикс gallery_ уже занят gallery_dir — см. там же.

/** Ключ настройки в settings.json и в теле POST /api/settings. */
export const SHOW_GALLERY_TAGS_KEY = 'show_gallery_tags'

/**
 * Карточки галереи показывают теги ВСЕГДА. Отсутствие ключа (старый
 * settings.json, ответ без него, сетевая ошибка) не должно молча прятать
 * теги — фолбэк совпадает с бэкенд-дефолтом True.
 */
export const DEFAULT_SHOW_GALLERY_TAGS = true

/** Backend уже приводит значение к bool; строки/числа — легаси и ответов. */
function asBool(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw
  if (raw === 'true' || raw === 1) return true
  if (raw === 'false' || raw === 0 || raw === '') return false
  return fallback
}

export const useSettingsStore = defineStore('settings', () => {
  // State. settings — Record, чтобы принимать любые ключи из backend.
  const settings = ref<Record<string, unknown>>({})
  const loading = ref(false)
  const error = ref<string | null>(null)
  const isAdmin = ref(true)
  const username = ref('')

  // ── Seed из серверного shell (#mv-settings, templates/settings.html) ──
  // Shell отдаёт начальные значения + username + роль; GET /api/settings затем
  // докидывает актуальные данные (не-админ тоже получает 200 — D6).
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

  // ── Типизированные геттеры (косметические ключи) ──
  const browserCache = computed(() => (settings.value.browser_cache as string) ?? 'default')
  // Уровень эффектов 0–3 (3 = максимум, 2 = статичный фон, 1 = экономия, 0 = плоский).
  const effectsLevel = computed(() => (settings.value.effects_level as number) ?? 3)
  // Теги на карточках галереи: true = видны всегда, false = только по наведению.
  const showGalleryTags = computed<boolean>(() =>
    asBool(settings.value[SHOW_GALLERY_TAGS_KEY], DEFAULT_SHOW_GALLERY_TAGS),
  )

  // ── Actions ──

  async function loadSettings(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const resp = await fetch('/api/settings')
      if (!resp.ok) {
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

  async function setTheme(theme: string): Promise<void> {
    await mutateJson('/api/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
    })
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

  // ── TOTP 2FA (Phase D) ──
  async function twofaStatus(): Promise<{ enabled: boolean }> {
    const resp = await fetch('/api/auth/2fa/status')
    if (!resp.ok) throw new Error(await errorMessage(resp))
    return (await resp.json()) as { enabled: boolean }
  }

  async function twofaSetup(): Promise<{ secret: string; qr_svg: string }> {
    const resp = await fetch('/api/auth/2fa/setup')
    if (!resp.ok) throw new Error(await errorMessage(resp))
    return (await resp.json()) as { secret: string; qr_svg: string }
  }

  async function twofaEnable(code: string): Promise<{ recovery_codes: string[] }> {
    const resp = await fetch('/api/auth/2fa/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    if (!resp.ok) throw new Error(await errorMessage(resp))
    return (await resp.json()) as { recovery_codes: string[] }
  }

  async function twofaDisable(code: string): Promise<void> {
    await mutateJson('/api/auth/2fa/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
  }

  return {
    settings,
    loading,
    error,
    isAdmin,
    username,
    browserCache,
    effectsLevel,
    showGalleryTags,
    loadSettings,
    save,
    setTheme,
    changePassword,
    changeUsername,
    twofaStatus,
    twofaSetup,
    twofaEnable,
    twofaDisable,
  }
})
