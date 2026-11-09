/**
 * Portal reactive store — role/permissions from /api/auth_status,
 * media_dir_empty from the `data-home-config` attribute on `#mv-home`
 * (rendered by pages.py; it used to be `window.MV_HOME_CONFIG` in an inline script).
 *
 * The move to a data attribute is a CSP requirement, not a taste call: the value is
 * per-render server data, an inline `<script>` carrying it can never be hashed, and
 * `script-src` in `src/app/csp.py` has no 'unsafe-inline'. The attribute is read with
 * `JSON.parse`, synchronously and defensively — a missing or malformed value means
 * "no warning banner", which is the same default the old global had.
 *
 * Theme/lang stay in PortalToolbar (localStorage pattern, identical to login/setup).
 * This store is ONLY used by HomeApp.vue — login/setup don't need it.
 */
import { reactive } from 'vue'

export type Perm = 'view' | 'comics' | 'search' | 'settings' | 'tag' | 'comics-edit' | 'download' | 'admin'
export type Role = 'god' | 'admin' | 'moderator' | 'user'

export interface AuthStatusResponse {
  authenticated: boolean
  password_set: boolean
  username: string | null
  role: Role | null
  permissions: Record<string, boolean> | null
}

export const store = reactive({
  role: 'user' as Role,
  permissions: {} as Record<string, boolean>,
  mediaDirEmpty: false,
})

export function hasPerm(perm?: Perm): boolean {
  if (!perm) return true
  if (store.role === 'god') return true
  return store.permissions[perm] === true
}

export interface HomeConfig {
  media_dir?: string
  media_dir_empty?: boolean
}

/** The shell's boot config, or `null` when the page is not the home shell. */
export function readHomeConfig(el: Element | null = document.getElementById('mv-home')): HomeConfig | null {
  const raw = el?.getAttribute('data-home-config')
  if (!raw) return null
  try {
    const data: unknown = JSON.parse(raw)
    return data !== null && typeof data === 'object' ? (data as HomeConfig) : null
  } catch {
    return null
  }
}

/** Fetch auth status + read the shell config. Call once from HomeApp onMounted. */
export async function initPortalStore(): Promise<void> {
  store.mediaDirEmpty = readHomeConfig()?.media_dir_empty ?? false

  try {
    const res = await fetch('/api/auth_status')
    if (!res.ok) return
    const data: AuthStatusResponse = await res.json()
    if (data.role) store.role = data.role
    if (data.permissions) store.permissions = data.permissions
  } catch {
    /* offline or error — defaults (user role) stay */
  }
}
