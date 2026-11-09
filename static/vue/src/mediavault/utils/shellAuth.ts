/**
 * D1 фронт-гейт: чтение прав текущей сессии для MediaVault SPA-шелла.
 *
 * Сервер (src/app/routes/pages.py `_mv_shell_auth`) кладёт role + permissions
 * в data-атрибуты корневого `#app` (templates/mediavault.html) при каждом
 * рендере шелла — зеркало require_auth: role из сессии, permissions из
 * users.permissions (JSON-строка {perm: bool}).
 *
 * ТРИ-СОСТОЯНИЕ, fail-closed. Раньше отсутствие атрибутов читалось как
 * «разрешено», и это было дырой: «пейлоад ещё не пришёл» и «тебе можно» были
 * неразличимы. Теперь `state === 'unknown'` (нет `data-role`) — это «скрыть всё»,
 * а не «показать всё». В проде unknown практически не наблюдаем: атрибуты
 * рендерятся в разметке ДО бандла, поэтому первый же синхронный `readShellAuth()`
 * читает `loaded`.
 *
 * Настоящий гейт — по-прежнему бэкенд (`require_permission('download')`,
 * `_admin_required`), здесь только UX-скрытие кнопок.
 */

import { ref } from 'vue'
import { can, hasPerm, readShellPerms } from '@/shared/perms'
import type { PermState, PermissionsLike } from '@/shared/perms'

export interface ShellAuth {
  /** `unknown` = шелл ещё не сказал, кто пользователь; `loaded` = сказал. */
  state: PermState
  role: string | null
  permissions: string | null
}

export function readShellAuth(): ShellAuth {
  const snapshot = readShellPerms()
  return {
    state: snapshot.state,
    role: snapshot.role,
    permissions: snapshot.permissions === null ? null : JSON.stringify(snapshot.permissions),
  }
}

/** Право download для текущей сессии (кнопки «Скачать» в контент-поиске). */
export function canDownloadContentSearch(): boolean {
  return can(readShellPerms(), 'download')
}

/* ── W5-7 (D-DL) download matrix ────────────────────────────────────
 * devicePreset: видимость кнопок «на устройство» по ролям (UX-скрытие;
 * /api/media остаётся require_auth — настоящий гейт viewing/download
 * на бэкенде отсутствует сознательно, см. D1).
 * serverRoles: роли с доступом к server-fetch (жёсткий гейт
 * require_server_download на бэкенде). Зеркало admin.py can_server_download:
 * god всегда True; роль в списке И право download; явный download:true
 * для неlisted-роли НЕ даёт server (список ролей важнее overlay).
 */

export interface DownloadGates {
  devicePreset: Record<string, boolean>
  serverRoles: string[]
}

export const DEFAULT_DEVICE_DOWNLOAD_PRESET: Record<string, boolean> = {
  user: true, moderator: true, admin: true, god: true,
}

export const DEFAULT_SERVER_DOWNLOAD_ROLES: string[] = ['moderator', 'admin', 'god']

/** Кнопка «на устройство» видна iff пресет ON; НЕТ роли в шелле → скрыта (fail-closed). */
export function deviceDownloadEnabled(
  role: string | null | undefined,
  preset: Record<string, boolean> | null | undefined,
): boolean {
  if (role === null || role === undefined || role === '') return false
  if (preset === null || preset === undefined) return true
  return preset[role] ?? true
}

/** Кнопка «на сервер» видна iff роль в serverRoles И право download (god всегда). */
export function canServerDownload(
  role: string | null | undefined,
  permissions: PermissionsLike,
  serverRoles: readonly string[] | null | undefined,
): boolean {
  if (role === 'god') return true
  if (role === null || role === undefined || role === '') return false
  if (!serverRoles || !serverRoles.includes(role)) return false
  return hasPerm(role, permissions, 'download')
}

let gatesCache: DownloadGates | null = null
let gatesGen = 0
let gatesEpoch = 0
const gatesFlight: { current: { gen: number; promise: Promise<DownloadGates> } | null } = {
  current: null,
}

/** Один GET /api/settings на SPA (модульный кэш, popular_tags-прецедент); ошибка -> defaults. */
export function loadDownloadGates(): Promise<DownloadGates> {
  if (gatesCache !== null) return Promise.resolve(gatesCache)
  if (gatesFlight.current !== null) return gatesFlight.current.promise
  const gen = ++gatesGen
  const promise = (async (): Promise<DownloadGates> => {
    const fallback: DownloadGates = {
      devicePreset: { ...DEFAULT_DEVICE_DOWNLOAD_PRESET },
      serverRoles: [...DEFAULT_SERVER_DOWNLOAD_ROLES],
    }
    let result = fallback
    try {
      const res = await fetch('/api/settings')
      if (res.ok) {
        const data = (await res.json()) as Record<string, unknown>
        const preset = data['download_device_preset']
        const roles = data['download_server_roles']
        result = {
          devicePreset:
            preset !== null && typeof preset === 'object' && !Array.isArray(preset)
              ? (preset as Record<string, boolean>)
              : { ...DEFAULT_DEVICE_DOWNLOAD_PRESET },
          serverRoles: Array.isArray(roles)
            ? roles.filter((r): r is string => typeof r === 'string')
            : [...DEFAULT_SERVER_DOWNLOAD_ROLES],
        }
      }
    } catch {
      result = fallback
    }
    if (gen === gatesGen) gatesCache = result
    const flight = gatesFlight.current
    if (flight !== null && flight.gen === gen) gatesFlight.current = null
    return result
  })()
  gatesFlight.current = { gen, promise }
  return promise
}

/** Сброс кэса (только тесты; инвалидирует in-flight запросы). */
export function resetDownloadGatesCache(): void {
  gatesCache = null
  gatesFlight.current = null
  gatesGen += 1
  gatesEpoch += 1
}

/* Shared reactive gates (single fetch per SPA mount; default-ON first paint). */
const gatesState = ref<DownloadGates>({
  devicePreset: { ...DEFAULT_DEVICE_DOWNLOAD_PRESET },
  serverRoles: [...DEFAULT_SERVER_DOWNLOAD_ROLES],
})
let gatesLoading = false

export function useDownloadGates() {
  if (!gatesLoading) {
    gatesLoading = true
    const epoch = gatesEpoch
    void loadDownloadGates().then((g) => {
      if (epoch === gatesEpoch) gatesState.value = g
    })
  }
  return gatesState
}

/** Reset reactive state + cache (only tests). */
export function resetDownloadGatesState(): void {
  resetDownloadGatesCache()
  gatesLoading = false
  gatesState.value = {
    devicePreset: { ...DEFAULT_DEVICE_DOWNLOAD_PRESET },
    serverRoles: [...DEFAULT_SERVER_DOWNLOAD_ROLES],
  }
}
