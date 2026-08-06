<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhPuzzlePiece, PhWarning } from '@phosphor-icons/vue'

const { t } = useI18n()

// ─── Plugin row (контракт GET /api/admin/plugins) ───
interface PluginInfo {
  name: string
  version: string
  author: string
  description: string
  plugin_type: string
  status: string
  enabled: boolean
}

const plugins = ref<PluginInfo[]>([])
const loading = ref(true)
const loadError = ref('')
const busy = ref<Record<string, boolean>>({})
const note = ref('')

// ─── Toast ───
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

async function readError(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string }
    return data.error || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

// ─── Load ───
async function loadPlugins(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const resp = await fetch('/api/admin/plugins')
    if (!resp.ok) throw new Error(await readError(resp))
    const data = (await resp.json()) as { plugins?: PluginInfo[] }
    plugins.value = data.plugins ?? []
  } catch (err) {
    loadError.value = errorText(err)
  } finally {
    loading.value = false
  }
}

// ─── Toggle ───
// Не-оптимистичный toggle: строка меняется только на успешном ответе,
// при 400 остаётся прежней (QA-сценарий "row unchanged + toast").
async function togglePlugin(p: PluginInfo): Promise<void> {
  if (busy.value[p.name]) return
  busy.value[p.name] = true
  try {
    const resp = await fetch(`/api/admin/plugins/${encodeURIComponent(p.name)}/toggle`, { method: 'POST' })
    if (!resp.ok) throw new Error(await readError(resp))
    const data = (await resp.json()) as { enabled?: boolean; note?: string }
    p.enabled = data.enabled ?? !p.enabled
    p.status = p.enabled ? 'loaded' : 'disabled'
    if (typeof data.note === 'string' && data.note.length > 0) note.value = data.note
  } catch (err) {
    showToast('error', errorText(err))
  } finally {
    busy.value[p.name] = false
  }
}

onMounted(() => {
  void loadPlugins()
})
</script>

<template>
  <div class="plugins-page">
    <div class="plugins-header">
      <h1 class="plugins-title">
        <PhPuzzlePiece class="plugins-title-icon" />
        {{ t('admin.title.plugins') }}
      </h1>
    </div>

    <div class="plugins-card">
      <div v-if="loading" class="plugins-message">{{ t('common.loading') }}</div>

      <div v-else-if="loadError" class="plugins-error">
        <PhWarning class="plugins-error-icon" />
        {{ loadError }}
      </div>

      <template v-else>
        <!-- Empty state -->
        <div v-if="plugins.length === 0" class="plugins-empty">{{ t('admin.plugins.empty') }}</div>

        <template v-else>
          <div class="plugins-table-wrap">
            <table class="plugins-table">
              <thead>
                <tr>
                  <th>{{ t('admin.plugins.name') }}</th>
                  <th>{{ t('admin.plugins.version') }}</th>
                  <th>{{ t('admin.plugins.author') }}</th>
                  <th>{{ t('admin.plugins.type') }}</th>
                  <th>{{ t('admin.plugins.status') }}</th>
                  <th class="plugins-th-enabled">{{ t('admin.plugins.enabled') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in plugins" :key="p.name" class="plugins-row" :data-plugin="p.name">
                  <td class="plugins-name-cell">
                    <div class="plugins-name">{{ p.name }}</div>
                    <div v-if="p.description" class="plugins-desc">{{ p.description }}</div>
                  </td>
                  <td class="plugins-version">{{ p.version || '—' }}</td>
                  <td class="plugins-author">{{ p.author || '—' }}</td>
                  <td class="plugins-type">{{ p.plugin_type || 'both' }}</td>
                  <td>
                    <span
                      class="plugins-status"
                      :class="p.status === 'loaded' ? 'plugins-status-loaded' : 'plugins-status-disabled'"
                    >
                      {{ t(p.status === 'loaded' ? 'admin.plugins.statusLoaded' : 'admin.plugins.statusDisabled') }}
                    </span>
                  </td>
                  <td class="plugins-td-switch">
                    <button
                      type="button"
                      class="plugins-switch"
                      :class="{ 'plugins-switch-on': p.enabled }"
                      role="switch"
                      :aria-checked="p.enabled"
                      :aria-label="t(p.enabled ? 'admin.plugins.disablePlugin' : 'admin.plugins.enablePlugin', { name: p.name })"
                      :disabled="busy[p.name]"
                      :data-plugin-name="p.name"
                      @click="togglePlugin(p)"
                    >
                      <span class="plugins-switch-knob"></span>
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="note" class="plugins-note">{{ note }}</div>
        </template>
      </template>
    </div>

    <!-- Toast -->
    <transition name="plugins-toast">
      <div
        v-if="toast"
        class="plugins-toast"
        :class="toast.type === 'error' ? 'plugins-toast-error' : 'plugins-toast-success'"
      >
        {{ toast.message }}
      </div>
    </transition>
  </div>
</template>

<style scoped>
.plugins-page {
  --surface: var(--surface, #1e1e1e);
  --surface2: var(--surface2, #2a2a2a);
  --text: var(--text, #e0e0e0);
  --text2: var(--text2, #999);
  --accent: var(--accent, #64b5f6);
  --accent-hover: var(--accent-hover, #42a5f5);
  --border: var(--border, #333);
  --danger: var(--danger, #ef5350);
  --success: var(--success, #66bb6a);
  --font: var(--font, 'IBM Plex Sans', sans-serif);
  --radius: var(--radius, 8px);
  --transition: var(--transition, 0.2s ease);

  padding: 28px 32px;
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  height: 100%;
  overflow-y: auto;
}

.plugins-header {
  margin-bottom: 20px;
}

.plugins-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 22px;
  font-weight: 700;
  color: var(--text);
  margin: 0;
}

.plugins-title-icon {
  width: 22px;
  height: 22px;
  color: var(--accent);
}

.plugins-card {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  padding: 18px 20px;
  margin-bottom: 16px;
}

.plugins-message {
  padding: 24px 0;
  text-align: center;
  color: var(--text2);
  font-size: 13px;
}

.plugins-error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 0;
  color: var(--danger);
  font-size: 13px;
}

.plugins-error-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.plugins-empty {
  padding: 32px 0;
  text-align: center;
  color: var(--text2);
  font-size: 14px;
}

/* ─── Table ─── */
.plugins-table-wrap {
  overflow-x: auto;
}

.plugins-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.plugins-table th {
  text-align: left;
  padding: 10px 12px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}

.plugins-th-enabled {
  text-align: center;
}

.plugins-table td {
  padding: 12px;
  border-bottom: 1px solid var(--border);
  vertical-align: middle;
}

.plugins-row:last-child td {
  border-bottom: none;
}

.plugins-row:hover td {
  background: color-mix(in srgb, var(--accent) 4%, transparent);
}

.plugins-name-cell {
  min-width: 180px;
}

.plugins-name {
  font-weight: 700;
  color: var(--text);
  font-size: 13px;
}

.plugins-desc {
  margin-top: 2px;
  font-size: 11px;
  color: var(--text2);
  max-width: 340px;
}

.plugins-version,
.plugins-author,
.plugins-type {
  color: var(--text);
  white-space: nowrap;
}

/* ─── Status badge ─── */
.plugins-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  border-radius: 20px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.plugins-status-loaded {
  background: color-mix(in srgb, var(--success) 20%, transparent);
  color: var(--success);
}

.plugins-status-disabled {
  background: color-mix(in srgb, var(--danger) 20%, transparent);
  color: var(--danger);
}

/* ─── Toggle switch (role="switch") ─── */
.plugins-td-switch {
  text-align: center;
}

.plugins-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 42px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface2);
  cursor: pointer;
  transition: all var(--transition);
}

.plugins-switch:hover:not(:disabled) {
  border-color: var(--accent);
}

.plugins-switch:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 35%, transparent);
}

.plugins-switch:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.plugins-switch-on {
  background: color-mix(in srgb, var(--accent) 60%, var(--surface2));
  border-color: color-mix(in srgb, var(--accent) 70%, transparent);
}

.plugins-switch-knob {
  position: absolute;
  left: 3px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--text2);
  transition: all var(--transition);
}

.plugins-switch-on .plugins-switch-knob {
  left: calc(100% - 19px);
  background: var(--text);
}

/* ─── Restart note ─── */
.plugins-note {
  margin-top: 14px;
  padding: 10px 14px;
  border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  color: var(--text);
  font-size: 13px;
}

/* ─── Toast ─── */
.plugins-toast {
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

.plugins-toast-success {
  background: color-mix(in srgb, var(--success) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--success) 40%, transparent);
  color: var(--success);
}

.plugins-toast-error {
  background: color-mix(in srgb, var(--danger) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
  color: var(--danger);
}

.plugins-toast-enter-active,
.plugins-toast-leave-active {
  transition: all 0.25s ease;
}

.plugins-toast-enter-from,
.plugins-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

/* ─── Responsive ─── */
@media (max-width: 768px) {
  .plugins-page {
    padding: 16px;
  }

  .plugins-title {
    font-size: 18px;
  }

  .plugins-table td,
  .plugins-table th {
    padding: 10px 8px;
  }
}
</style>
