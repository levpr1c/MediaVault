import { reactive, ref } from 'vue'
import type { NotifyOptions, NotifyType } from '../../shared/notify'
import {
  KNOWN_PERMS,
  ROLE_PRESETS,
  parsePermissions,
  type Perm,
  type UserRole,
} from '../utils/hasPerm'
import type { AdminUser } from '../stores/useAdminStore'

/**
 * Per-user permission drafts + row expand state for AccessView.
 * Extracted from admin/views/AccessView.vue verbatim.
 */
export function useUserPerms(deps: {
  store: { updateUserRole: (id: number, role: string, permissions?: string) => Promise<void> }
  notify: (msg: string, type?: NotifyType, opts?: NotifyOptions) => number
  t: (key: string) => string
  errorText: (err: unknown) => string
  isSelf: (u: AdminUser) => boolean
  isLastAdmin: (u: AdminUser) => boolean
}) {
  const { store, notify, t, errorText, isSelf, isLastAdmin } = deps

  const expandedId = ref<number | null>(null)
  const savingId = ref<number | null>(null)
  const draft = reactive<Record<number, { role: string; perms: Record<Perm, boolean> }>>({})

  function isExpanded(u: AdminUser): boolean {
    return expandedId.value === u.id
  }

  function isGodUser(u: AdminUser): boolean {
    return u.role === 'god'
  }

  function canEditRole(u: AdminUser): boolean {
    return !isSelf(u) && !isGodUser(u) && !isLastAdmin(u)
  }

  function canEditPerms(u: AdminUser): boolean {
    return !isSelf(u) && !isGodUser(u)
  }

  function canSave(u: AdminUser): boolean {
    return !isGodUser(u)
  }

  // Пресет роли + overlay явных permissions (для отсутствующих ключей — пресет,
  // как в backend has_permission).
  function initPerms(role: string, raw: string | null): Record<Perm, boolean> {
    const preset = ROLE_PRESETS[role as UserRole] ?? ROLE_PRESETS.user
    const out = {} as Record<Perm, boolean>
    for (const p of KNOWN_PERMS) out[p] = preset.includes(p)
    const parsed = parsePermissions(raw)
    if (parsed !== null) {
      for (const p of KNOWN_PERMS) {
        if (p in parsed) out[p] = Boolean(parsed[p])
      }
    }
    return out
  }

  // Панель прав всегда в DOM (анимация grid-rows), поэтому черновик создаётся
  // лениво при любом обращении — v-model не может попасть на undefined.
  function draftFor(u: AdminUser): { role: string; perms: Record<Perm, boolean> } {
    return (draft[u.id] ??= { role: u.role, perms: initPerms(u.role, u.permissions) })
  }

  function toggleExpand(u: AdminUser): void {
    if (expandedId.value === u.id) {
      expandedId.value = null
      return
    }
    draftFor(u)
    expandedId.value = u.id
  }

  // Смена роли → чекбоксы из пресета новой роли (ручные правки теряются).
  function onRoleChange(u: AdminUser): void {
    const d = draftFor(u)
    d.perms = initPerms(d.role, null)
  }

  async function savePermissions(u: AdminUser): Promise<void> {
    const d = draftFor(u)
    savingId.value = u.id
    try {
      await store.updateUserRole(u.id, d.role, JSON.stringify(d.perms))
      notify(t('admin.access.saveSuccess'), 'success')
      delete draft[u.id]
      expandedId.value = null
    } catch (err) {
      notify(`${t('admin.access.saveError')}: ${errorText(err)}`, 'error')
    } finally {
      savingId.value = null
    }
  }

  return {
    expandedId, savingId, draft,
    isExpanded, isGodUser, canEditRole, canEditPerms, canSave,
    initPerms, draftFor, toggleExpand, onRoleChange, savePermissions,
  }
}
