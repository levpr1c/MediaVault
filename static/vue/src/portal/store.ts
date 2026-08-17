/**
 * Portal reactive store — role/permissions from /api/auth_status,
 * media_dir_empty from window.MV_HOME_CONFIG (rendered by pages.py).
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

declare global {
  interface Window {
    MV_HOME_CONFIG?: { media_dir?: string; media_dir_empty?: boolean }
  }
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

/** Fetch auth status + read MV_HOME_CONFIG. Call once from HomeApp onMounted. */
export async function initPortalStore(): Promise<void> {
  const cfg = window.MV_HOME_CONFIG
  store.mediaDirEmpty = cfg?.media_dir_empty ?? false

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
