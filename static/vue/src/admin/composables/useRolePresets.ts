import { reactive, ref } from 'vue'
import { KNOWN_PERMS, type Perm } from '../utils/hasPerm'
import type { NotifyOptions, NotifyType } from '../../shared/notify'

const PRESET_ROLES = ['user', 'moderator', 'admin'] as const
export type PresetRole = (typeof PRESET_ROLES)[number]

/**
 * Role-preset editor state for AccessView.
 * Extracted from admin/views/AccessView.vue verbatim.
 */
export function useRolePresets(deps: {
  store: {
    fetchRolePresets: () => Promise<Record<string, string[]>>
    saveRolePresets: (presets: Record<string, string[]>) => Promise<void>
  }
  notify: (msg: string, type?: NotifyType, opts?: NotifyOptions) => number
  t: (key: string) => string
  errorText: (err: unknown) => string
}) {
  const { store, notify, t, errorText } = deps

  const presetsExpanded = ref(false)
  const presetsLoading = ref(false)
  const presetsSaving = ref(false)
  const presetsDraft = reactive<Record<PresetRole, Record<Perm, boolean>>>({
    user: {} as Record<Perm, boolean>,
    moderator: {} as Record<Perm, boolean>,
    admin: {} as Record<Perm, boolean>,
  })

  function initPresetDraft(data: Record<string, string[]>): void {
    for (const role of PRESET_ROLES) {
      const perms = data[role] ?? []
      const map = {} as Record<Perm, boolean>
      for (const p of KNOWN_PERMS) map[p] = perms.includes(p)
      presetsDraft[role] = map
    }
    presetsDraft.admin.admin = true
  }

  async function loadPresets(): Promise<void> {
    presetsLoading.value = true
    try {
      const data = await store.fetchRolePresets()
      initPresetDraft(data)
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      presetsLoading.value = false
    }
  }

  function togglePresets(): void {
    presetsExpanded.value = !presetsExpanded.value
  }

  function isAdminPermForcedChecked(role: PresetRole, perm: Perm): boolean {
    return role === 'admin' && perm === 'admin'
  }

  async function savePresets(): Promise<void> {
    presetsSaving.value = true
    try {
      const out: Record<string, string[]> = {}
      for (const role of PRESET_ROLES) {
        out[role] = KNOWN_PERMS.filter((p) => presetsDraft[role][p])
      }
      await store.saveRolePresets(out)
      notify(t('admin.access.presetsSaved'), 'success')
    } catch (err) {
      notify(`${t('admin.access.presetsSaveFailed')}: ${errorText(err)}`, 'error')
    } finally {
      presetsSaving.value = false
    }
  }

  return {
    PRESET_ROLES,
    presetsExpanded, presetsLoading, presetsSaving, presetsDraft,
    initPresetDraft, loadPresets, togglePresets, isAdminPermForcedChecked, savePresets,
  }
}
