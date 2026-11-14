/**
 * Frontend mirror of backend `has_permission` (src/app/routes/admin.py) — with ONE
 * deliberate difference: it fails CLOSED.
 *
 * The old contract was "unknown role → the `user` preset" and every shell read
 * `role === null ? true : hasPerm(...)`, i.e. "the payload has not arrived yet" was
 * indistinguishable from "permitted". That is the hole this file closes. There are now
 * three inputs, not two:
 *
 *   unknown  — the shell has not told us who the user is (no `data-role` attribute:
 *              a bare test mount, a dev build, a page that is not a shell). EVERY
 *              governed control is hidden/disabled. This state is normally unobservable
 *              in production because the role is server-rendered onto the mount element
 *              BEFORE the bundle runs (`templates/mediavault.html`, `admin.html`,
 *              `content-mgmt.html`, `settings.html`), so the very first read is loaded.
 *   loaded   — a role is present. Explicit `users.permissions` overrides win, then the
 *              role preset. A role that is not in `ROLE_PRESETS` and is not `god` grants
 *              NOTHING: an unknown role must never inherit the `user` preset, because
 *              "I do not recognise this role" is not a reason to hand out access.
 *
 * The backend stays the authority (`require_permission` / `_admin_required`). Everything
 * here is UX: hide a button the server would 403 anyway, and never show one it would
 * refuse. Treating this as a security boundary is the mistake — hiding is a courtesy,
 * the 403 is the gate.
 *
 * `presetPermissions()` keeps the OLD fallback on purpose: it is the *editor's* default
 * when an admin assigns a preset to a role, not a grant.
 *
 * Живёт в shared/ (импортируется ВСЕМИ сборками): admin-переэкспорт
 * (admin/utils/hasPerm.ts) + mediavault shellAuth/FlowTile + portal routes.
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

/** `unknown` = the shell has not rendered a role yet; `loaded` = it has. */
export type PermState = 'unknown' | 'loaded'

/** What one shell's `data-role` / `data-permissions` pair resolves to. */
export interface PermSnapshot {
  state: PermState
  /** The role verbatim, or `null` while unknown. */
  role: string | null
  /** Explicit overrides, or `null` when there are none (preset applies). */
  permissions: Record<string, boolean> | null
}

/** The elements that carry the shell payload, in the order they are tried. */
const SHELL_ELEMENT_IDS: readonly string[] = ['app', 'mv-admin-app', 'mv-settings', 'mv-home', 'mv-login', 'mv-setup']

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

/** Turn a `data-role` / `data-permissions` pair into a snapshot. */
export function resolvePerms(role: string | null | undefined, permissions: PermissionsLike): PermSnapshot {
  const trimmed = typeof role === 'string' ? role.trim() : ''
  if (trimmed === '') return { state: 'unknown', role: null, permissions: null }
  return { state: 'loaded', role: trimmed, permissions: parsePermissions(permissions) }
}

/**
 * The tri-state check. `unknown` grants nothing — that is the whole contract.
 *
 * `god` is a superset (backend `has_permission` returns True before looking at
 * anything else). Any other role must be one of `ROLE_PRESETS`; an unrecognised one
 * grants NOTHING rather than falling back to the `user` preset.
 */
export function can(snapshot: PermSnapshot, perm: string): boolean {
  if (snapshot.state !== 'loaded') return false
  if (snapshot.role === 'god') return true
  // The role is checked BEFORE the override map: a role nobody recognises grants
  // nothing, so a crafted `data-permissions` cannot rescue it either.
  const preset = snapshot.role === null ? undefined : ROLE_PRESETS[snapshot.role as UserRole]
  if (!preset) return false
  if (snapshot.permissions !== null && perm in snapshot.permissions) {
    return Boolean(snapshot.permissions[perm])
  }
  return preset.includes(perm as Perm)
}

/**
 * hasPerm(role, permissions, perm) — the 3-argument form every call site and test uses.
 * Unknown / absent role now answers `false`; see the module comment for why that is the
 * fix and not a regression.
 */
export function hasPerm(
  role: string | null | undefined,
  permissions: PermissionsLike,
  perm: string,
): boolean {
  return can(resolvePerms(role, permissions), perm)
}

/** The mount element that carries the shell payload, or `null` outside a shell. */
export function shellElement(): Element | null {
  if (typeof document === 'undefined') return null
  for (const id of SHELL_ELEMENT_IDS) {
    const el = document.getElementById(id)
    if (el) return el
  }
  return null
}

/**
 * Read one `data-*` value. `dataset` first (the DOM's own view of the attribute),
 * `getAttribute` as the fallback for the handful of test doubles that stub an element
 * with only `dataset` on it.
 */
function dataAttr(el: Element, name: 'role' | 'permissions'): string | null {
  const ds = (el as HTMLElement).dataset
  if (ds) {
    const value = ds[name]
    if (typeof value === 'string') return value
  }
  if (typeof el.getAttribute === 'function') return el.getAttribute('data-' + name)
  return null
}

/**
 * Read the snapshot synchronously, straight off the DOM.
 *
 * Synchronous on purpose: the attributes are in the markup, so by the time any bundle
 * runs the answer is already `loaded` and no control ever flashes a wrong state. Call it
 * at the point of use rather than caching the result in a module constant — a shell
 * re-render rewrites the attributes, and a stale snapshot is exactly the bug the
 * previous fail-open code was papering over.
 */
export function readShellPerms(el: Element | null = shellElement()): PermSnapshot {
  if (!el) return { state: 'unknown', role: null, permissions: null }
  return resolvePerms(dataAttr(el, 'role'), dataAttr(el, 'permissions'))
}

/**
 * The two roles the UI calls "admin". This is the SAME pair `templates/settings.html`
 * renders into `data-is-admin` (`session.role in ('admin', 'god')`) and the pair
 * `ROLE_PRESETS` gives the `admin` permission, so for a shell with no explicit
 * `data-permissions` overrides this answers exactly what `can(..., 'admin')` answers —
 * without needing the override map, which is what a control that is not itself a
 * permission ("delete tag" in the lightbox) actually wants to ask.
 *
 * READS THE ROLE, NOT `window.CONFIG.isAdmin`: that global's only writer was
 * `templates/base.html`'s `#mv-boot-config` block, and it was deleted with the
 * template (2026-11-15). `window.CONFIG` is `undefined` on every SPA page, so an
 * `isAdmin` read that depended on it hid admin-only controls from admins.
 */
export const ADMIN_ROLES: readonly string[] = ['admin', 'god']

export function isAdminRole(role: string | null | undefined): boolean {
  const trimmed = typeof role === 'string' ? role.trim().toLowerCase() : ''
  return ADMIN_ROLES.includes(trimmed)
}

/** `isAdminRole` for whichever shell this document has. `unknown` → false. */
export function shellIsAdmin(el: Element | null = shellElement()): boolean {
  return isAdminRole(readShellPerms(el).role)
}
