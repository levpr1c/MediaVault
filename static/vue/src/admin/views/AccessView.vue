<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhCaretDown,
  PhCaretRight,
  PhCheck,
  PhCrown,
  PhFloppyDisk,
  PhInfo,
  PhKey,
  PhListChecks,
  PhShieldCheck,
  PhShieldStar,
  PhTrash,
  PhUser,
  PhUserPlus,
  PhWarning,
  PhX,
} from '@phosphor-icons/vue'
import { useAdminStore, type AdminUser } from '../stores/useAdminStore'
import {
  ASSIGNABLE_ROLES,
  KNOWN_PERMS,
  ROLE_PRESETS,
  parsePermissions,
  type Perm,
  type UserRole,
} from '../utils/hasPerm'

const { t } = useI18n()
const store = useAdminStore()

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
const addForm = reactive({ username: '', password: '', role: 'user' })

const showPassword = ref(false)
const passwordTarget = ref<AdminUser | null>(null)
const passwordValue = ref('')

const showDelete = ref(false)
const deleteTarget = ref<AdminUser | null>(null)

// ── Toast ──
interface ToastState {
  type: 'success' | 'error'
  message: string
}
const toast = ref<ToastState | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | null = null

function showToast(type: ToastState['type'], message: string): void {
  if (toastTimer !== null) clearTimeout(toastTimer)
  toast.value = { type, message }
  toastTimer = setTimeout(() => {
    toast.value = null
    toastTimer = null
  }, 3500)
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ── Actions ──
onMounted(async () => {
  // Режим развёртывания читается из /api/settings ДО загрузки списка —
  // так fetch-порядок в тестах детерминирован (settings GET первым).
  await store.loadSettings()
  const loaded = store.settings.deployment
  if (typeof loaded === 'string') deployment.value = loaded
  void store.loadUsers()
  void loadPresets()
})

// ── Режим развёртывания (Права доступа) ──
const deployment = ref<string>(typeof store.settings.deployment === 'string' ? store.settings.deployment : 'personal')
const deploymentSaving = ref(false)

async function saveDeployment(): Promise<void> {
  deploymentSaving.value = true
  try {
    await store.saveSettings({ deployment: deployment.value })
    showToast('success', t('admin.access.deploymentSaved'))
  } catch (err) {
    showToast('error', `${t('admin.access.deploymentSaveFailed')}: ${errorText(err)}`)
  } finally {
    deploymentSaving.value = false
  }
}

function openAdd(): void {
  addForm.username = ''
  addForm.password = ''
  addForm.role = 'user'
  showAdd.value = true
}

async function submitAdd(): Promise<void> {
  try {
    await store.addUser(addForm.username.trim(), addForm.password, addForm.role)
    showToast('success', t('admin.access.userAdded'))
    showAdd.value = false
  } catch (err) {
    showToast('error', errorText(err))
  }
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
    showToast('success', t('admin.access.userDeleted'))
    showDelete.value = false
    deleteTarget.value = null
  } catch (err) {
    showToast('error', errorText(err))
  }
}

// ── Раскрывашка прав (D4) ──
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
    showToast('success', t('admin.access.saveSuccess'))
    delete draft[u.id]
    expandedId.value = null
  } catch (err) {
    showToast('error', `${t('admin.access.saveError')}: ${errorText(err)}`)
  } finally {
    savingId.value = null
  }
}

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
    showToast('success', t('admin.access.passwordChanged'))
    showPassword.value = false
    passwordTarget.value = null
  } catch (err) {
    showToast('error', errorText(err))
  }
}

// ── Role presets ──
const PRESET_ROLES = ['user', 'moderator', 'admin'] as const
type PresetRole = (typeof PRESET_ROLES)[number]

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
    showToast('error', errorText(err))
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
    showToast('success', t('admin.access.presetsSaved'))
  } catch (err) {
    showToast('error', `${t('admin.access.presetsSaveFailed')}: ${errorText(err)}`)
  } finally {
    presetsSaving.value = false
  }
}
</script>

<template>
  <div class="uv-page fx-stagger">
    <div class="uv-header">
      <h1 class="uv-title">{{ t('admin.title.access') }}</h1>
      <button class="uv-btn uv-btn-primary uv-add-btn" @click="openAdd">
        <PhUserPlus class="uv-btn-icon" />
        {{ t('admin.access.add') }}
      </button>
    </div>

    <p class="uv-intro">{{ t('admin.access.intro') }}</p>

    <div v-if="loadError" class="uv-banner uv-banner-error">
      <PhWarning class="uv-banner-icon" />
      <span>{{ loadError }}</span>
    </div>

    <div class="uv-card">
      <div v-if="loading && users.length === 0" class="uv-empty">{{ t('common.loading') }}</div>
      <div v-else-if="users.length === 0" class="uv-empty">{{ t('admin.access.empty') }}</div>
      <div v-else class="uv-table-wrap">
        <table class="uv-table">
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
                    @click="toggleExpand(u)"
                  >
                    <PhCaretDown v-if="isExpanded(u)" class="uv-btn-icon" />
                    <PhCaretRight v-else class="uv-btn-icon" />
                    <span>{{ t('admin.access.permissions') }}</span>
                  </button>
                  <button class="uv-btn uv-btn-sm uv-password-btn" :title="t('admin.access.setPassword')" @click="openPassword(u)">
                    <PhKey class="uv-btn-icon" />
                    <span>{{ t('admin.access.setPassword') }}</span>
                  </button>
                  <button
                    class="uv-btn uv-btn-sm uv-btn-danger uv-delete-btn"
                    :disabled="!canDelete(u)"
                    :title="canDelete(u) ? '' : t('admin.access.lastAdminGuard')"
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
    <div class="uv-card uv-presets-card" :class="{ 'uv-presets-open': presetsExpanded }">
      <button class="uv-presets-header" @click="togglePresets">
        <PhListChecks class="uv-presets-icon" />
        <span class="uv-presets-title">{{ t('admin.access.presets') }}</span>
        <PhCaretDown v-if="presetsExpanded" class="uv-presets-caret" />
        <PhCaretRight v-else class="uv-presets-caret" />
      </button>
      <p class="uv-presets-desc">{{ t('admin.access.presetsDesc') }}</p>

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

    <!-- Права доступа: режим развёртывания -->
    <div class="uv-card uv-deploy-card">
      <h2 class="uv-deploy-title">{{ t('admin.access.deploymentTitle') }}</h2>

      <label class="uv-radio" :class="{ 'uv-radio--selected': deployment === 'personal' }">
        <input v-model="deployment" type="radio" name="deployment" value="personal" class="uv-radio-input" />
        <span class="uv-radio-title">{{ t('admin.access.deploymentPersonal') }}</span>
        <span class="uv-radio-desc">{{ t('admin.access.deploymentPersonalDesc') }}</span>
      </label>

      <label class="uv-radio" :class="{ 'uv-radio--selected': deployment === 'public' }">
        <input v-model="deployment" type="radio" name="deployment" value="public" class="uv-radio-input" />
        <span class="uv-radio-title">{{ t('admin.access.deploymentPublic') }}</span>
        <span class="uv-radio-desc">{{ t('admin.access.deploymentPublicDesc') }}</span>
      </label>

      <p class="uv-hint">
        <PhInfo class="uv-hint-icon" />
        {{ t('admin.access.deploymentRestartHint') }}
      </p>

      <button class="uv-btn uv-btn-primary uv-deploy-save" :disabled="deploymentSaving" @click="saveDeployment">
        <PhFloppyDisk class="uv-btn-icon" />
        {{ t('common.save') }}
      </button>
    </div>

    <!-- Add user modal -->
    <div v-if="showAdd" class="uv-modal">
      <div class="uv-modal-box uv-modal-add">
        <div class="uv-modal-header">
          <h3 class="uv-modal-title">{{ t('admin.access.add') }}</h3>
          <button class="uv-modal-close" @click="showAdd = false"><PhX /></button>
        </div>
        <div class="uv-modal-body">
          <label class="uv-field">
            <span class="uv-field-label">{{ t('admin.access.username') }}</span>
            <input id="uv-add-username" v-model="addForm.username" class="uv-input" type="text" />
          </label>
          <label class="uv-field">
            <span class="uv-field-label">{{ t('admin.access.password') }}</span>
            <input id="uv-add-password" v-model="addForm.password" class="uv-input" type="password" />
          </label>
          <label class="uv-field">
            <span class="uv-field-label">{{ t('admin.access.role') }}</span>
            <select id="uv-add-role" v-model="addForm.role" class="uv-input">
              <option value="user">{{ t('admin.access.roleUser') }}</option>
              <option value="admin">{{ t('admin.access.roleAdmin') }}</option>
            </select>
          </label>
        </div>
        <div class="uv-modal-actions">
          <button class="uv-btn uv-modal-cancel" @click="showAdd = false">{{ t('common.cancel') }}</button>
          <button class="uv-btn uv-btn-primary uv-add-submit" @click="submitAdd">
            <PhCheck class="uv-btn-icon" />
            {{ t('admin.access.add') }}
          </button>
        </div>
      </div>
    </div>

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

    <!-- Toast -->
    <transition name="uv-toast">
      <div v-if="toast" class="uv-toast" :class="toast.type === 'error' ? 'uv-toast-error' : 'uv-toast-success'">
        {{ toast.message }}
      </div>
    </transition>
  </div>
</template>

<style scoped>
.uv-page {
  padding: 28px 32px;
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  height: 100%;
  overflow-y: auto;
}

/* ─── Header ─── */
.uv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 20px;
}

.uv-title {
  font-size: 22px;
  font-weight: 700;
  color: var(--text);
  margin: 0;
}

.uv-intro {
  margin: -6px 0 20px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text2);
}

/* ─── Buttons ─── */
.uv-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 9px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: var(--font);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all var(--transition);
  white-space: nowrap;
  position: relative;
  overflow: hidden;
}

.uv-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.uv-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.uv-btn-primary {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  color: var(--accent);
}

.uv-btn-primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 26%, transparent);
  color: var(--accent-hover);
  transform: translateY(-1px);
  box-shadow: 0 4px 12px var(--accent-glow);
}

.uv-btn-danger {
  border-color: color-mix(in srgb, var(--danger) 40%, transparent);
  color: var(--danger);
}

.uv-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-color: var(--danger);
}

.uv-btn-sm {
  padding: 6px 12px;
  font-size: 12px;
  gap: 6px;
}

.uv-btn-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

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

/* ─── Card / table ─── */
.uv-card {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  overflow: hidden;
}

.uv-empty {
  padding: 32px 16px;
  text-align: center;
  color: var(--text2);
  font-style: italic;
}

.uv-table-wrap {
  overflow-x: auto;
}

.uv-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 14px;
}

.uv-table th {
  text-align: left;
  padding: 12px 16px;
  font-weight: 600;
  font-size: 11px;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}

.uv-table td {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  vertical-align: middle;
}

.uv-table tr:last-child td {
  border-bottom: none;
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

/* ─── Все кнопки: shine-sweep + spring иконки (паттерн .db-tool) ─── */
.uv-btn::after {
  content: '';
  position: absolute;
  top: 0;
  left: -25%;
  width: 50%;
  height: 100%;
  background: linear-gradient(105deg, transparent, rgba(255, 255, 255, 0.22), transparent);
  transform: translateX(-120%);
  pointer-events: none;
  z-index: 1;
  transition: transform 0.5s ease;
}

.uv-btn:hover:not(:disabled)::after {
  transform: translateX(280%);
}

.uv-btn svg {
  transition: transform 0.45s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.uv-btn:hover:not(:disabled) svg {
  transform: scale(1.15);
}

.uv-btn:active:not(:disabled) svg {
  transform: scale(0.9);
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

/* ─── Deployment card (Права доступа) ─── */
.uv-deploy-card {
  margin-top: 20px;
  padding: 24px;
}

.uv-deploy-title {
  margin: 0 0 16px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
}

.uv-radio {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  margin-bottom: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  cursor: pointer;
  transition: border-color var(--transition), background var(--transition);
}

.uv-radio:last-of-type {
  margin-bottom: 0;
}

.uv-radio--selected {
  border-color: color-mix(in srgb, var(--accent) 60%, transparent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

.uv-radio-input {
  accent-color: var(--accent);
  width: 15px;
  height: 15px;
  cursor: pointer;
}

.uv-radio-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.uv-radio-desc {
  font-size: 12px;
  color: var(--text2);
  line-height: 1.45;
}

.uv-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 16px 0 0;
  font-size: 12px;
  color: var(--text2);
}

.uv-hint-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.uv-deploy-save {
  margin-top: 20px;
}

/* ─── Role presets card ─── */
.uv-presets-card {
  margin-top: 20px;
  padding: 24px;
}

.uv-presets-header {
  display: flex;
  align-items: center;
  gap: 8px;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0;
  font-family: var(--font);
  color: var(--text);
}

.uv-presets-icon {
  width: 20px;
  height: 20px;
  color: var(--accent);
  flex-shrink: 0;
}

.uv-presets-title {
  font-size: 15px;
  font-weight: 700;
}

.uv-presets-caret {
  width: 14px;
  height: 14px;
  color: var(--text2);
  margin-left: 4px;
  transition: transform 0.2s ease;
}

.uv-presets-desc {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text2);
  line-height: 1.5;
}

/* ─── Presets expander: same grid-rows pattern as per-user ─── */
.uv-presets-collapse {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.35s cubic-bezier(0.4, 0, 0.2, 1);
}

.uv-presets-card.uv-presets-open .uv-presets-collapse {
  grid-template-rows: 1fr;
}

.uv-presets-clip {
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

.uv-presets-col {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.uv-presets-col-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
}

.uv-presets-col-icon {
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

.uv-presets-save {
  margin-top: 12px;
}

@media (max-width: 768px) {
  .uv-presets-grid {
    grid-template-columns: 1fr;
    gap: 16px;
  }
}

/* ─── Modal ─── */
.uv-modal {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.6);
  padding: 16px;
}

.uv-modal-box {
  width: 100%;
  max-width: 420px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
}

.uv-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border);
}

.uv-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text);
}

.uv-modal-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: all var(--transition);
}

.uv-modal-close:hover {
  background: var(--surface2);
  color: var(--text);
}

.uv-modal-body {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.uv-modal-text {
  margin: 0;
  color: var(--text);
  font-size: 14px;
}

.uv-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 20px;
  border-top: 1px solid var(--border);
}

/* ─── Form fields ─── */
.uv-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.uv-field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.4px;
}

.uv-input {
  padding: 9px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  transition: border-color var(--transition);
}

.uv-input:focus {
  outline: none;
  border-color: var(--accent);
}

/* ─── Toast ─── */
.uv-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 200;
  max-width: 360px;
  padding: 12px 18px;
  border-radius: var(--radius);
  font-size: 13px;
  font-weight: 600;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}

.uv-toast-success {
  background: color-mix(in srgb, var(--success) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--success) 40%, transparent);
  color: var(--success);
}

.uv-toast-error {
  background: color-mix(in srgb, var(--danger) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
  color: var(--danger);
}

.uv-toast-enter-active,
.uv-toast-leave-active {
  transition: all 0.25s ease;
}

.uv-toast-enter-from,
.uv-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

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

/* ─── Responsive ─── */
@media (max-width: 768px) {
  .uv-page {
    padding: 16px;
  }

  .uv-title {
    font-size: 18px;
  }

  .uv-header {
    flex-direction: column;
    align-items: flex-start;
  }

  .uv-actions .uv-btn span {
    display: none;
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
  .uv-presets-grid {
    animation: none !important;
    transition: none !important;
  }
}
</style>
