<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhCaretDown,
  PhCaretRight,
  PhCheck,
  PhCrown,
  PhDownloadSimple,
  PhFloppyDisk,
  PhKey,
  PhListChecks,
  PhLockKeyOpen,
  PhShieldCheck,
  PhShieldStar,
  PhTrash,
  PhUser,
  PhUserPlus,
  PhWarning,
  PhX,
} from '@phosphor-icons/vue'
import { useAdminStore, type AdminUser } from '../stores/useAdminStore'
import UserAddModal from '../components/UserAddModal.vue'
import DeploymentSelector from '../components/DeploymentSelector.vue'
import {
  ASSIGNABLE_ROLES,
  KNOWN_PERMS,
} from '../utils/hasPerm'
import { useUserPerms } from '../composables/useUserPerms'
import { useRolePresets } from '../composables/useRolePresets'
import { useDownloadMatrix } from '../composables/useDownloadMatrix'
import { useNotify } from '../../shared/notify'

const { t } = useI18n()
const store = useAdminStore()
const { notify } = useNotify()

const users = computed(() => store.users)
const adminCount = computed(() => users.value.filter((u) => u.role === 'admin').length)
const loading = computed(() => store.loading)
const loadError = computed(() => store.error)

function parseSelfId(): number {
  const raw = document.getElementById('mv-admin-app')?.dataset.selfId
  const n = raw ? Number(raw) : 0
  return Number.isFinite(n) ? n : 0
}
const selfId = ref(parseSelfId())

function isSelf(u: AdminUser): boolean {
  return u.id === selfId.value
}

function isLastAdmin(u: AdminUser): boolean {
  return u.role === 'admin' && adminCount.value <= 1
}

function canDelete(u: AdminUser): boolean {
  return !isSelf(u) && !isLastAdmin(u)
}

function roleLabel(role: string): string {
  if (role === 'god') return t('admin.access.roleGod')
  if (role === 'moderator') return t('admin.access.roleModerator')
  if (role === 'admin') return t('admin.access.roleAdmin')
  return t('admin.access.roleUser')
}

function roleBadgeClass(role: string): string {
  if (role === 'god') return 'uv-role-god'
  if (role === 'moderator') return 'uv-role-moderator'
  if (role === 'admin') return 'uv-role-admin'
  return 'uv-role-user'
}

function roleOptionLabel(role: string): string {
  if (role === 'admin') return t('admin.access.roleAdmin')
  if (role === 'moderator') return t('admin.access.roleModerator')
  return t('admin.access.roleUser')
}

function formatCreated(value: string | number | null): string {
  if (!value) return '—'
  if (typeof value === 'number') {
    const d = new Date(value * 1000)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  return value.slice(0, 10)
}

// ── Модалки ──
const showAdd = ref(false)

const showPassword = ref(false)
const passwordTarget = ref<AdminUser | null>(null)
const passwordValue = ref('')

const showDelete = ref(false)
const deleteTarget = ref<AdminUser | null>(null)

const showReset2fa = ref(false)
const reset2faTarget = ref<AdminUser | null>(null)
const reset2faBusy = ref(false)

// ── Error helper ──
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ── Actions ──
onMounted(async () => {
  // Режим развёртывания читается из /api/settings ДО загрузки списка —
  // так fetch-порядок в тестах детерминирован (settings GET первым).
  await store.loadSettings()
  loadMatrix()
  void store.loadUsers()
  void loadPresets()
})


function openAdd(): void {
  showAdd.value = true
}


function openDelete(u: AdminUser): void {
  deleteTarget.value = u
  showDelete.value = true
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value
  if (target === null) return
  try {
    await store.deleteUser(target.id)
    notify(t('admin.access.userDeleted'), 'success')
    showDelete.value = false
    deleteTarget.value = null
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

// 2FA reset (lockout escape hatch). The access payload does NOT expose
// totp_enabled, so the button cannot be hidden for accounts without 2FA;
// the backend refuses role 'god' (400 cannot_modify_god_account) — mirror that gate.
function canReset2fa(u: AdminUser): boolean {
  return u.role !== 'god'
}

function openReset2fa(u: AdminUser): void {
  if (!canReset2fa(u) || reset2faBusy.value) return
  reset2faTarget.value = u
  showReset2fa.value = true
}

async function confirmReset2fa(): Promise<void> {
  const target = reset2faTarget.value
  if (target === null || reset2faBusy.value) return
  reset2faBusy.value = true
  try {
    await store.resetUser2fa(target.id)
    notify(t('admin.access.reset2faDone'), 'success')
    showReset2fa.value = false
    reset2faTarget.value = null
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    reset2faBusy.value = false
  }
}

const {
  savingId,
  isExpanded, canEditRole, canEditPerms, canSave,
  draftFor, toggleExpand, onRoleChange, savePermissions,
} = useUserPerms({ store, notify, t, errorText, isSelf, isLastAdmin })
const {
  PRESET_ROLES, presetsExpanded, presetsLoading, presetsSaving, presetsDraft,
  loadPresets, togglePresets, isAdminPermForcedChecked, savePresets,
} = useRolePresets({ store, notify, t, errorText })
const {
  MATRIX_ROLES, matrixExpanded, matrixSaving, matrixDraft,
  loadMatrix, toggleMatrix, isGodServerForced, saveMatrix,
} = useDownloadMatrix({ store, notify, t, errorText })

function openPassword(u: AdminUser): void {
  passwordTarget.value = u
  passwordValue.value = ''
  showPassword.value = true
}

async function confirmPassword(): Promise<void> {
  const target = passwordTarget.value
  if (target === null) return
  try {
    await store.setPassword(target.id, passwordValue.value)
    notify(t('admin.access.passwordChanged'), 'success')
    showPassword.value = false
    passwordTarget.value = null
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

// ── Role presets ──
</script>

<template>
  <div class="uv-page adm-page fx-stagger">
    <div class="adm-head">
      <h1 class="adm-title">{{ t('admin.title.access') }}</h1>
      <button class="uv-btn uv-btn-primary uv-add-btn" @click="openAdd">
        <PhUserPlus class="uv-btn-icon" />
        {{ t('admin.access.add') }}
      </button>
    </div>

    <div v-if="loadError" class="uv-banner uv-banner-error">
      <PhWarning class="uv-banner-icon" />
      <span>{{ loadError }}</span>
    </div>

    <div class="uv-card">
      <div v-if="loading && users.length === 0" class="uv-empty">{{ t('common.loading') }}</div>
      <div v-else-if="users.length === 0" class="uv-empty">{{ t('admin.access.empty') }}</div>
      <div v-else class="uv-table-wrap adm-scroll-x">
        <table class="uv-table adm-table">
          <thead>
            <tr>
              <th>{{ t('admin.access.username') }}</th>
              <th>{{ t('admin.access.role') }}</th>
              <th>{{ t('admin.access.created') }}</th>
              <th class="uv-th-actions">{{ t('admin.access.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="u in users" :key="u.id">
              <tr class="uv-user-row">
                <td>
                  <span class="uv-username">{{ u.username }}</span>
                  <span v-if="isSelf(u)" class="uv-self-badge">{{ t('admin.access.you') }}</span>
                </td>
                <td>
                  <span class="uv-role-badge" :class="roleBadgeClass(u.role)">
                    <PhCrown v-if="u.role === 'god'" class="uv-role-icon" />
                    <PhShieldStar v-else-if="u.role === 'moderator'" class="uv-role-icon" />
                    <PhShieldCheck v-else-if="u.role === 'admin'" class="uv-role-icon" />
                    <PhUser v-else class="uv-role-icon" />
                    {{ roleLabel(u.role) }}
                  </span>
                </td>
                <td class="uv-created">{{ formatCreated(u.created_at) }}</td>
                <td class="uv-actions">
                  <button
                    class="uv-btn uv-btn-sm uv-expand-btn"
                    :class="{ 'uv-expand-open': isExpanded(u) }"
                    :aria-expanded="isExpanded(u)"
                    :aria-label="t('admin.access.permissions')"
                    @click="toggleExpand(u)"
                  >
                    <PhCaretDown v-if="isExpanded(u)" class="uv-btn-icon" />
                    <PhCaretRight v-else class="uv-btn-icon" />
                    <span>{{ t('admin.access.permissions') }}</span>
                  </button>
                  <button
                    class="uv-btn uv-btn-sm uv-password-btn"
                    :title="t('admin.access.setPassword')"
                    :aria-label="t('admin.access.setPassword')"
                    @click="openPassword(u)"
                  >
                    <PhKey class="uv-btn-icon" />
                    <span>{{ t('admin.access.setPassword') }}</span>
                  </button>
                  <button
                    class="uv-btn uv-btn-sm uv-reset-2fa-btn"
                    :disabled="!canReset2fa(u) || reset2faBusy"
                    :title="canReset2fa(u) ? t('admin.access.reset2fa') : t('admin.access.reset2faGodGuard')"
                    :aria-label="t('admin.access.reset2fa')"
                    @click="openReset2fa(u)"
                  >
                    <PhLockKeyOpen class="uv-btn-icon" />
                    <span>{{ t('admin.access.reset2fa') }}</span>
                  </button>
                  <button
                    class="uv-btn uv-btn-sm uv-btn-danger uv-delete-btn"
                    :disabled="!canDelete(u)"
                    :title="canDelete(u) ? '' : t('admin.access.lastAdminGuard')"
                    :aria-label="t('common.delete')"
                    @click="openDelete(u)"
                  >
                    <PhTrash class="uv-btn-icon" />
                    <span>{{ t('common.delete') }}</span>
                  </button>
                </td>
              </tr>
              <!-- Строка прав всегда в DOM: выезжающее меню анимируется через
                   grid-template-rows 0fr↔1fr (transition не срабатывал под v-if) -->
              <tr class="uv-perm-row" :class="{ 'uv-perm-open': isExpanded(u) }">
                <td colspan="4" class="uv-perm-cell">
                  <div class="uv-perm-collapse">
                    <div class="uv-perm-clip">
                      <div class="uv-perm-panel">
                        <div class="uv-perm-field">
                          <span class="uv-field-label">{{ t('admin.access.role') }}</span>
                          <select
                            class="uv-input uv-perm-select"
                            v-model="draftFor(u).role"
                            :disabled="!canEditRole(u)"
                            :title="isLastAdmin(u) ? t('admin.access.lastAdminGuard') : ''"
                            @change="onRoleChange(u)"
                          >
                            <template v-if="u.role === 'god'">
                              <option value="god">{{ t('admin.access.roleGod') }}</option>
                            </template>
                            <template v-else>
                              <option v-for="r in ASSIGNABLE_ROLES" :key="r" :value="r">{{ roleOptionLabel(r) }}</option>
                            </template>
                          </select>
                        </div>
                        <div class="uv-perm-checks">
                          <span class="uv-field-label uv-perm-checks-label">{{ t('admin.access.permissions') }}</span>
                          <label v-for="p in KNOWN_PERMS" :key="p" class="uv-perm-check">
                            <input type="checkbox" v-model="draftFor(u).perms[p]" :disabled="!canEditPerms(u)" />
                            <span>{{ t('admin.access.perm.' + p) }}</span>
                          </label>
                        </div>
                        <button
                          class="uv-btn uv-btn-sm uv-btn-primary uv-perm-save"
                          :disabled="!canSave(u) || savingId === u.id"
                          @click="savePermissions(u)"
                        >
                          <PhFloppyDisk class="uv-btn-icon" />
                          {{ t('admin.access.save') }}
                        </button>
                      </div>
                    </div>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Role presets -->
    <div class="uv-card adm-card uv-presets-card" :class="{ 'uv-presets-open': presetsExpanded }">
      <button class="uv-presets-header" @click="togglePresets">
        <PhListChecks class="uv-presets-icon" />
        <span class="uv-presets-title">{{ t('admin.access.presets') }}</span>
        <PhCaretDown v-if="presetsExpanded" class="uv-presets-caret" />
        <PhCaretRight v-else class="uv-presets-caret" />
      </button>

      <div class="uv-presets-collapse">
        <div class="uv-presets-clip">
          <div v-if="presetsLoading" class="uv-presets-loading">{{ t('common.loading') }}</div>
          <div v-else class="uv-presets-grid">
            <div v-for="role in PRESET_ROLES" :key="role" class="uv-presets-col">
              <h3 class="uv-presets-col-title">
                <PhShieldStar v-if="role === 'moderator'" class="uv-presets-col-icon" />
                <PhShieldCheck v-else-if="role === 'admin'" class="uv-presets-col-icon" />
                <PhUser v-else class="uv-presets-col-icon" />
                {{ roleOptionLabel(role) }}
              </h3>
              <label v-for="p in KNOWN_PERMS" :key="p" class="uv-perm-check">
                <input
                  type="checkbox"
                  v-model="presetsDraft[role][p]"
                  :disabled="isAdminPermForcedChecked(role, p)"
                />
                <span>{{ t('admin.access.perm.' + p) }}</span>
              </label>
            </div>
          </div>
          <button
            class="uv-btn uv-btn-primary uv-presets-save"
            :disabled="presetsLoading || presetsSaving"
            @click="savePresets"
          >
            <PhFloppyDisk class="uv-btn-icon" />
            {{ t('common.save') }}
          </button>
        </div>
      </div>
    </div>

    <!-- W5-7 download matrix: device preset + server roles per role -->
    <div class="uv-card adm-card uv-matrix-card" :class="{ 'uv-matrix-open': matrixExpanded }">
      <button class="uv-matrix-header" @click="toggleMatrix">
        <PhDownloadSimple class="uv-matrix-icon" />
        <span class="uv-matrix-title">{{ t('admin.access.downloads') }}</span>
        <PhCaretDown v-if="matrixExpanded" class="uv-matrix-caret" />
        <PhCaretRight v-else class="uv-matrix-caret" />
      </button>

      <div class="uv-matrix-collapse">
        <div class="uv-matrix-clip">
          <div class="uv-matrix-grid">
            <div v-for="role in MATRIX_ROLES" :key="role" class="uv-matrix-col">
              <h3 class="uv-matrix-col-title">
                <PhCrown v-if="role === 'god'" class="uv-matrix-col-icon" />
                <PhShieldStar v-else-if="role === 'moderator'" class="uv-matrix-col-icon" />
                <PhShieldCheck v-else-if="role === 'admin'" class="uv-matrix-col-icon" />
                <PhUser v-else class="uv-matrix-col-icon" />
                {{ roleLabel(role) }}
              </h3>
              <label class="uv-perm-check">
                <input type="checkbox" v-model="matrixDraft.devicePreset[role]" />
                <span>{{ t('admin.access.downloadsDevice') }}</span>
              </label>
              <label class="uv-perm-check">
                <input
                  type="checkbox"
                  v-model="matrixDraft.serverRoles[role]"
                  :disabled="isGodServerForced(role)"
                />
                <span>{{ t('admin.access.downloadsServer') }}</span>
              </label>
            </div>
          </div>
          <button
            class="uv-btn uv-btn-primary uv-matrix-save"
            data-testid="uv-downloads-save"
            :disabled="matrixSaving"
            @click="saveMatrix"
          >
            <PhFloppyDisk class="uv-btn-icon" />
            {{ t('common.save') }}
          </button>
        </div>
      </div>
    </div>

    <DeploymentSelector />


    <!-- Add user modal -->
    <UserAddModal v-if="showAdd" @close="showAdd = false" />


    <!-- Delete confirm modal -->
    <div v-if="showDelete && deleteTarget" class="uv-modal">
      <div class="uv-modal-box uv-modal-delete">
        <div class="uv-modal-header">
          <h3 class="uv-modal-title">{{ t('admin.access.deleteTitle') }}</h3>
          <button class="uv-modal-close" @click="showDelete = false"><PhX /></button>
        </div>
        <div class="uv-modal-body">
          <p class="uv-modal-text">{{ t('admin.access.deleteConfirm', { name: deleteTarget.username }) }}</p>
        </div>
        <div class="uv-modal-actions">
          <button class="uv-btn uv-modal-cancel" @click="showDelete = false">{{ t('common.cancel') }}</button>
          <button class="uv-btn uv-btn-danger uv-delete-confirm" @click="confirmDelete">
            <PhTrash class="uv-btn-icon" />
            {{ t('common.delete') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Set password modal -->
    <div v-if="showPassword && passwordTarget" class="uv-modal">
      <div class="uv-modal-box uv-modal-password">
        <div class="uv-modal-header">
          <h3 class="uv-modal-title">{{ t('admin.access.setPassword') }}: {{ passwordTarget.username }}</h3>
          <button class="uv-modal-close" @click="showPassword = false"><PhX /></button>
        </div>
        <div class="uv-modal-body">
          <label class="uv-field">
            <span class="uv-field-label">{{ t('admin.access.newPassword') }}</span>
            <input id="uv-password" v-model="passwordValue" class="uv-input" type="password" />
          </label>
        </div>
        <div class="uv-modal-actions">
          <button class="uv-btn uv-modal-cancel" @click="showPassword = false">{{ t('common.cancel') }}</button>
          <button class="uv-btn uv-btn-primary uv-password-submit" @click="confirmPassword">
            <PhCheck class="uv-btn-icon" />
            {{ t('common.save') }}
          </button>
        </div>
      </div>
    </div>
    <!-- Reset 2FA confirm modal -->
    <div v-if="showReset2fa && reset2faTarget" class="uv-modal uv-modal-2fa">
      <div class="uv-modal-box uv-modal-reset-2fa">
        <div class="uv-modal-header">
          <h3 class="uv-modal-title">{{ t('admin.access.reset2faTitle') }}</h3>
          <button class="uv-modal-close" @click="showReset2fa = false"><PhX /></button>
        </div>
        <div class="uv-modal-body">
          <p class="uv-modal-text">{{ t('admin.access.reset2faConfirm', { name: reset2faTarget.username }) }}</p>
        </div>
        <div class="uv-modal-actions">
          <button class="uv-btn uv-modal-cancel" @click="showReset2fa = false">{{ t('common.cancel') }}</button>
          <button
            class="uv-btn uv-btn-danger uv-reset-2fa-confirm"
            :disabled="reset2faBusy"
            @click="confirmReset2fa"
          >
            <PhLockKeyOpen class="uv-btn-icon" />
            {{ t('admin.access.reset2fa') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Page frame, title and card are `.adm-*` in admin/style.css. `.uv-page` stays
   as a test-visible hook and adds nothing but its 100%-height removal: the shell
   owns the scroll container. */

/* ─── Banner ─── */
.uv-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: var(--radius);
  margin-bottom: 16px;
  font-size: 13px;
}

.uv-banner-error {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger) 30%, transparent);
  color: var(--danger);
}

.uv-banner-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

/* ─── Card / table (shared uv-card — в style.css) ─── */
.uv-table-wrap {
  overflow-x: auto;
}

.uv-table tbody tr:hover td {
  background: var(--accent-glow);
}

.uv-th-actions {
  text-align: right;
}

.uv-username {
  font-weight: 600;
  color: var(--text);
}

.uv-self-badge {
  margin-left: 8px;
  padding: 2px 8px;
  border-radius: 20px;
  font-size: 11px;
  font-weight: 600;
  background: color-mix(in srgb, var(--text2) 15%, transparent);
  color: var(--text2);
}

.uv-created {
  color: var(--text2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.uv-actions {
  text-align: right;
  white-space: nowrap;
}

.uv-actions .uv-btn + .uv-btn {
  margin-left: 8px;
}

/* ─── Role badge ─── */
.uv-role-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: 20px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.uv-role-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.uv-role-admin {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--accent);
}

.uv-role-moderator {
  background: color-mix(in srgb, var(--success) 16%, transparent);
  color: var(--success);
}

.uv-role-god {
  background: color-mix(in srgb, #f59e0b 18%, transparent);
  color: #f59e0b;
}

.uv-role-user {
  background: color-mix(in srgb, var(--text2) 14%, transparent);
  color: var(--text2);
}

/* ─── Permissions expander (D4): открытое состояние ─── */
.uv-expand-btn.uv-expand-open {
  border-color: var(--accent);
  color: var(--accent);
}

.uv-perm-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 180px;
}

.uv-perm-select {
  cursor: pointer;
}

.uv-perm-select:disabled {
  cursor: not-allowed;
}

.uv-perm-checks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 18px;
}

.uv-perm-checks-label {
  margin-right: 2px;
}

.uv-perm-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  font-size: 13px;
  color: var(--text);
  white-space: nowrap;
}

.uv-perm-check input[type='checkbox'] {
  accent-color: var(--accent);
  width: 14px;
  height: 14px;
  cursor: pointer;
}

.uv-perm-check input[type='checkbox']:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.uv-perm-check:has(input:disabled) {
  cursor: not-allowed;
}

.uv-perm-save {
  margin-left: auto;
}

/* ─── Role presets card + W5-7 download matrix card (shared looks) ─── */
.uv-presets-card,
.uv-matrix-card {
  margin-top: 0;
}

.uv-presets-header,
.uv-matrix-header {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0;
  font-family: var(--font);
  color: var(--text);
  text-align: left;
}

.uv-presets-icon,
.uv-matrix-icon {
  width: 20px;
  height: 20px;
  color: var(--accent);
  flex-shrink: 0;
}

.uv-presets-title,
.uv-matrix-title {
  font-size: 15px;
  font-weight: 700;
}

.uv-presets-caret,
.uv-matrix-caret {
  width: 14px;
  height: 14px;
  color: var(--text2);
  margin-left: auto;
  transition: transform 0.2s ease;
}

.uv-presets-desc,
.uv-matrix-desc {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text2);
  line-height: 1.5;
}

/* ─── Presets expander: same grid-rows pattern as per-user ─── */
.uv-presets-collapse,
.uv-matrix-collapse {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.35s cubic-bezier(0.4, 0, 0.2, 1);
}

.uv-presets-card.uv-presets-open .uv-presets-collapse {
  grid-template-rows: 1fr;
}

.uv-matrix-card.uv-matrix-open .uv-matrix-collapse {
  grid-template-rows: 1fr;
}

.uv-presets-clip,
.uv-matrix-clip {
  min-height: 0;
  overflow: hidden;
}

.uv-presets-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20px;
  padding: 16px 0 8px;
  opacity: 0;
  transform: translateY(-6px);
  transition: opacity 0.3s ease, transform 0.3s ease;
}

.uv-presets-card.uv-presets-open .uv-presets-grid {
  opacity: 1;
  transform: translateY(0);
}

.uv-matrix-card.uv-matrix-open .uv-matrix-grid {
  opacity: 1;
  transform: translateY(0);
}

/* Matrix grid: 4 role columns (god included). */
.uv-matrix-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 20px;
  padding: 16px 0 8px;
  opacity: 0;
  transform: translateY(-6px);
  transition: opacity 0.3s ease, transform 0.3s ease;
}

.uv-presets-col,
.uv-matrix-col {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.uv-presets-col-title,
.uv-matrix-col-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
}

.uv-presets-col-icon,
.uv-matrix-col-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--accent);
}

.uv-presets-loading {
  padding: 16px 0;
  text-align: center;
  color: var(--text2);
  font-style: italic;
}

.uv-presets-save,
.uv-matrix-save {
  margin-top: 12px;
}

@media (max-width: 768px) {
  .uv-presets-grid {
    grid-template-columns: 1fr;
    gap: 16px;
  }
  .uv-matrix-grid {
    grid-template-columns: repeat(2, 1fr);
    gap: 16px;
  }
}

/* ─── Form fields (shared uv-field/uv-input — в style.css; остальное parent-only) ─── */
/* ─── Permissions expander: «выезжающее меню» (grid-rows 0fr↔1fr) ─── */
/* Прокладка .uv-perm-clip обязательна: паддинг на анимируемом элементе
   не схлопывается с треком и давал бы «призрачную» строку в свёрнутом виде. */
/* Специфичность выше .uv-table td: scoped `.uv-perm-cell[data-v]` (0,2,0)
   проигрывает `.uv-table td[data-v]` (0,2,1) и давал «призрачную» строку 25px. */
.uv-table td.uv-perm-cell {
  padding: 0;
  border-bottom: none;
}

.uv-perm-open .uv-perm-cell {
  border-bottom: 1px solid var(--border);
}

.uv-perm-collapse {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.35s cubic-bezier(0.4, 0, 0.2, 1);
}

.uv-perm-open .uv-perm-collapse {
  grid-template-rows: 1fr;
}

.uv-perm-clip {
  min-height: 0;
  overflow: hidden;
}

.uv-perm-panel {
  display: flex;
  align-items: flex-end;
  gap: 20px 28px;
  flex-wrap: wrap;
  padding: 4px 16px 12px;
  opacity: 0;
  transform: translateY(-6px);
  transition: opacity 0.3s ease, transform 0.3s ease;
}

.uv-perm-open .uv-perm-panel {
  opacity: 1;
  transform: translateY(0);
}

/* ─── Responsive ───
   The users table becomes a stack of records on a phone: the four action
   buttons were the fourth and fifth columns, i.e. off-screen inside a scroller
   nobody knows to swipe. Stacked, every control is on screen at once. */
@media (max-width: 720px) {
  .uv-table-wrap {
    overflow: visible;
  }

  .uv-table,
  .uv-table tbody {
    display: block;
  }

  .uv-table thead {
    display: none;
  }

  .uv-user-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    padding: 12px;
    border-bottom: 1px solid var(--border);
  }

  .uv-user-row td {
    display: block;
    padding: 0;
    border: 0;
  }

  .uv-actions {
    display: flex;
    gap: 8px;
    width: 100%;
    text-align: left;
  }

  .uv-actions .uv-btn span {
    display: none; /* icon-only: four targets fit one row */
  }

  .uv-actions .uv-btn {
    min-width: 44px;
    min-height: 44px;
    justify-content: center;
    padding: 6px;
  }

  .uv-table td.uv-perm-cell {
    display: block;
  }

  .uv-presets-grid,
  .uv-matrix-grid {
    grid-template-columns: 1fr;
  }

  .uv-presets-header,
  .uv-matrix-header {
    min-height: 44px;
  }

  .uv-perm-check {
    min-height: 32px;
  }
}

/* ─── prefers-reduced-motion: эффекты кнопок и экспандера отключены ─── */
@media (prefers-reduced-motion: reduce) {
  .uv-btn,
  .uv-btn::after,
  .uv-btn svg,
  .uv-perm-collapse,
  .uv-perm-panel,
  .uv-presets-collapse,
  .uv-presets-grid,
  .uv-matrix-collapse,
  .uv-matrix-grid {
    animation: none !important;
    transition: none !important;
  }
}
</style>
