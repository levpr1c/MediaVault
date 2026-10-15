import { reactive, ref } from 'vue'
import type { NotifyOptions, NotifyType } from '../../shared/notify'

const MATRIX_ROLES = ['user', 'moderator', 'admin', 'god'] as const
export type MatrixRole = (typeof MATRIX_ROLES)[number]

export interface DownloadMatrix {
  devicePreset: Record<MatrixRole, boolean>
  serverRoles: Record<MatrixRole, boolean>
}

const ALL_ON: DownloadMatrix = {
  devicePreset: { user: true, moderator: true, admin: true, god: true },
  serverRoles: { user: false, moderator: true, admin: true, god: true },
}

/**
 * W5-7 download-matrix editor state for AccessView (mirror useRolePresets).
 * Reads the two settings keys from the already-loaded store.settings;
 * saves via partial POST /api/settings (admin-only on the backend).
 */
export function useDownloadMatrix(deps: {
  store: {
    settings: Record<string, unknown>
    saveSettings: (patch: Record<string, unknown>) => Promise<void>
  }
  notify: (msg: string, type?: NotifyType, opts?: NotifyOptions) => number
  t: (key: string) => string
  errorText: (err: unknown) => string
}) {
  const { store, notify, t, errorText } = deps

  const matrixExpanded = ref(false)
  const matrixSaving = ref(false)
  const matrixDraft = reactive<DownloadMatrix>({
    devicePreset: { ...ALL_ON.devicePreset },
    serverRoles: { ...ALL_ON.serverRoles },
  })

  function loadMatrix(): void {
    const preset = store.settings['download_device_preset']
    const roles = store.settings['download_server_roles']
    for (const role of MATRIX_ROLES) {
      matrixDraft.devicePreset[role] =
        preset !== null && typeof preset === 'object' && !Array.isArray(preset)
          ? Boolean((preset as Record<string, unknown>)[role] ?? true)
          : true
      matrixDraft.serverRoles[role] = Array.isArray(roles)
        ? roles.includes(role)
        : ALL_ON.serverRoles[role]
    }
    // god server is a hard bypass (backend has_permission) — forced ON.
    matrixDraft.serverRoles.god = true
  }

  function toggleMatrix(): void {
    matrixExpanded.value = !matrixExpanded.value
  }

  function isGodServerForced(role: MatrixRole): boolean {
    return role === 'god'
  }

  async function saveMatrix(): Promise<void> {
    matrixSaving.value = true
    try {
      const devicePreset: Record<string, boolean> = {}
      for (const role of MATRIX_ROLES) devicePreset[role] = matrixDraft.devicePreset[role]
      const serverRoles = MATRIX_ROLES.filter((role) => matrixDraft.serverRoles[role])
      await store.saveSettings({ download_device_preset: devicePreset, download_server_roles: serverRoles })
      notify(t('admin.access.downloadsSaved'), 'success')
    } catch (err) {
      notify(`${t('admin.access.downloadsSaveFailed')}: ${errorText(err)}`, 'error')
    } finally {
      matrixSaving.value = false
    }
  }

  return {
    MATRIX_ROLES,
    matrixExpanded, matrixSaving, matrixDraft,
    loadMatrix, toggleMatrix, isGodServerForced, saveMatrix,
  }
}
