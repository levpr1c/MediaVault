import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { errorMessage, mutateJson, requestJson } from '../../shared/api'
import {
  isGalleryStyleMode,
  type GalleryStyleMode,
} from '../../shared/galleryCardStyle'

// ─── Тонкая fetch-обёртка ────────────────────────────────────────────────────
// Тот же паттерн, что в useAdminStore: !ok → Error с сообщением из backend.


// ─── Store ───────────────────────────────────────────────────────────────────
// D6: settings-страница доступна всем ролям. Database-настройки (paths, backend,
// metrics, mount) уехали в админку — здесь остаются только косметические ключи,
// которые backend разрешает менять не-админу (см. _USER_EDITABLE_SETTINGS_KEYS
// в src/app/routes/misc.py).

// Имя ключа обязано совпадать с бэкенд-именем в settings.json
// (settings_ops.py: _SETTINGS_DIRECT_KEYS + normalize_gallery_tag_style).
// Префикс gallery_ уже занят gallery_dir — см. там же.
//
// show_gallery_tags ВХОДИТ в этот стор (Todo 25) — и это ИНВЕРСИЯ прежнего
// решения. Раньше выбор «карточка / простая» жил в seg-группе TAGS тулбара
// галереи, а в настройках переключателя не было вовсе; ключ при этом всё
// равно лежал в settings.json и его писал тулбар. Теперь владелец — страница
// настроек: она пишет ключ, а галерея его читает
// (`mediavault/views/gallery/useGalleryCardStyle.ts`). Один ключ, один
// владелец; второй ключ означал бы ровно то «двойное владение», которое
// пользователь просил убрать.
//
// Значение ключа — ТРИАДА 'card' | 'simple' | 'below' (union и предикат
// импортированы у галереи, а не объявлены здесь ещё раз), при этом старый
// bool остаётся валидным ВХОДОМ: `true` → 'card', `false`/отсутствие → 'simple'.
// Дефолт бэкенда (`config.py:186`) остаётся False — то есть 'simple'.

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
  /**
   * Текущий режим тегов на плитке: 'card' | 'simple' | 'below'.
   *
   * Строго, по ТИПУ значения, а не по истинности: settings.json — это JSON, но
   * ручная правка (или клиент постарше триаты) может дать `1`, `"true"`, `{}` или
   * `null`. Всё это схлопывается в `simple` — единственный режим, который в
   * покое ничего не рисует. Обратная совместимость жи��ёт здесь: `true` → 'card',
   * `false` → 'simple', как и до триаты. Резолвер — единственный на обе стороны
   * (`useGalleryCardStyle.styleModeFor` в галерее, здесь — тот же набор правил);
   * отсутствие ключа = `simple`, дефолт `config.py:186`.
   */
  const galleryCardStyle = computed<GalleryStyleMode>(() => {
    const raw = settings.value.show_gallery_tags
    if (isGalleryStyleMode(raw)) return raw
    return raw === true ? 'card' : 'simple'
  })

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

  /**
   * Режим раскладки тегов на плитке. Пишет СУЩЕСТВУЮЩИЙ ключ `show_gallery_tags`
   * (`settings_ops.py` `_SETTINGS_DIRECT_KEYS` + `normalize_gallery_tag_style`),
   * отдельного ключа под это заводить нельзя — это был бы второй владелец.
   * Значение — сам режим ('card' | 'simple' | 'below'), а не bool: третий режим
   * невыразим в bool, а `bool('below') is True` превратил бы его в 'card'.
   * Старый bool остаётся ПРИНИМАЕМЫМ на бэкенде и на чтении, поэтому чужой
   * старый клиент продолжает работать. Бросает при отказе сети/бэкенда, и тогда
   * state не меняется: `save()` сливает patch только после успешного
   * `mutateJson`, так что откатывать вручную нечем.
   */
  async function setGalleryCardStyle(style: GalleryStyleMode): Promise<void> {
    await save({ show_gallery_tags: style })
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
    // POST: the handler mints and persists a pending TOTP secret, so a GET would
    // be a state change a cross-site navigation could trigger.
    return requestJson<{ secret: string; qr_svg: string }>('/api/auth/2fa/setup', { method: 'POST' })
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
    galleryCardStyle,
    loadSettings,
    save,
    setGalleryCardStyle,
    setTheme,
    changePassword,
    changeUsername,
    twofaStatus,
    twofaSetup,
    twofaEnable,
    twofaDisable,
  }
})
