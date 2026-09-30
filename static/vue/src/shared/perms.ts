/**
 * Фронтовое зеркало backend has_permission (src/app/routes/admin.py:27-84).
 *
 * Контракт (совпадает с backend):
 * - роль god → все права;
 * - явные permissions (JSON-строка `{perm: bool}`) приоритетнее пресета роли;
 * - иначе — пресет роли (ROLE_PRESETS), неизвестная роль → пресет user.
 *
 * D4: используется в AccessView (редактор прав) и D1 (фронт-гейт кнопок).
 *
 * Живёт в shared/ (импортируется ВСЕМИ сборками): admin-переэкспорт
 * (admin/utils/hasPerm.ts) + mediavault shellAuth/FlowTile.
 */

export const KNOWN_PERMS = ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin'] as const

export type Perm = (typeof KNOWN_PERMS)[number]

export type UserRole = 'god' | 'admin' | 'moderator' | 'user'

export const ROLE_PRESETS: Record<UserRole, readonly Perm[]> = {
  god: ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin'],
  admin: ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin'],
  moderator: ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download'],
  user: ['view', 'comics', 'search', 'settings'],
}

export const ASSIGNABLE_ROLES: readonly UserRole[] = ['admin', 'moderator', 'user']

export type PermissionsLike = string | Record<string, boolean> | null | undefined

/**
 * Нормализует permissions (JSON-строка | объект) → Record<Perm, boolean>.
 * Зеркало backend normalize_permissions: сохраняет только KNOWN_PERMS,
 * порядок ключей не меняется. null / '' / не-JSON / не-object → null.
 */
export function parsePermissions(raw: PermissionsLike): Record<string, boolean> | null {
  if (raw == null) return null
  if (typeof raw === 'string') {
    if (raw === '') return null
    let data: unknown
    try {
      data = JSON.parse(raw)
    } catch {
      return null
    }
    return normalizePermData(data)
  }
  return normalizePermData(raw)
}

function normalizePermData(data: unknown): Record<string, boolean> | null {
  if (Array.isArray(data)) {
    const out: Record<string, boolean> = {}
    for (const p of data) {
      if (typeof p === 'string' && (KNOWN_PERMS as readonly string[]).includes(p)) {
        out[p] = true
      }
    }
    return out
  }
  if (typeof data === 'object' && data !== null) {
    const out: Record<string, boolean> = {}
    for (const [key, val] of Object.entries(data)) {
      if ((KNOWN_PERMS as readonly string[]).includes(key)) {
        out[key] = Boolean(val)
      }
    }
    return out
  }
  return null
}

/** JSON-строка пресета прав для роли (неизвестные роли → пресет user). */
export function presetPermissions(role: string): string {
  const preset = ROLE_PRESETS[role as UserRole] ?? ROLE_PRESETS.user
  return JSON.stringify(Object.fromEntries(preset.map((p) => [p, true])))
}

/**
 * hasPerm(role, permissions, perm) — зеркало backend has_permission.
 * role='god' → true; если permissions содержит ключ perm — его bool; иначе пресет.
 */
export function hasPerm(
  role: string | null | undefined,
  permissions: PermissionsLike,
  perm: string,
): boolean {
  if (role === 'god') return true
  const data = parsePermissions(permissions)
  if (data !== null && perm in data) return Boolean(data[perm])
  const preset = ROLE_PRESETS[role as UserRole] ?? ROLE_PRESETS.user
  return preset.includes(perm as Perm)
}
