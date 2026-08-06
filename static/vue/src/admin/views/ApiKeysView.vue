<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhEye, PhEyeSlash, PhFloppyDisk, PhWarning } from '@phosphor-icons/vue'

const { t } = useI18n()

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

// ─── Per-site credentials ───
interface CredField {
  id: string
  labelKey: string
  secret: boolean
}

interface SiteCreds {
  id: string
  nameKey: string
  fields: CredField[]
  backends: string[]
}

const sites: SiteCreds[] = [
  {
    id: 'rule34',
    nameKey: 'admin.apiKeys.rule34',
    fields: [
      { id: 'uid', labelKey: 'admin.apiKeys.uid', secret: false },
      { id: 'key', labelKey: 'admin.apiKeys.apiKey', secret: true },
    ],
    backends: ['api_raw', 'gallerydl'],
  },
  {
    id: 'danbooru',
    nameKey: 'admin.apiKeys.danbooru',
    fields: [
      { id: 'login', labelKey: 'admin.apiKeys.login', secret: false },
      { id: 'key', labelKey: 'admin.apiKeys.apiKey', secret: true },
    ],
    backends: ['api_raw', 'gallerydl'],
  },
  {
    id: 'nhentai',
    nameKey: 'admin.apiKeys.nhentai',
    fields: [{ id: 'key', labelKey: 'admin.apiKeys.apiKey', secret: true }],
    backends: ['api_raw', 'gallerydl'],
  },
  {
    id: 'ehentai',
    nameKey: 'admin.apiKeys.ehentai',
    fields: [{ id: 'key', labelKey: 'admin.apiKeys.apiKey', secret: true }],
    backends: ['api_raw', 'gallerydl'],
  },
  {
    id: 'joyreactor',
    nameKey: 'admin.apiKeys.joyreactor',
    fields: [
      { id: 'username', labelKey: 'admin.apiKeys.username', secret: false },
      { id: 'password', labelKey: 'admin.apiKeys.password', secret: true },
    ],
    backends: ['api_raw'],
  },
]

// Компонент-локальные refs — ключи НЕ уходят в стор и не логируются.
const creds = reactive<Record<string, Record<string, string>>>({})
const fetchBackend = reactive<Record<string, string>>({})
for (const site of sites) {
  creds[site.id] = {}
  fetchBackend[site.id] = site.backends[0]
}

// ─── Plugin credentials (schema-driven) ───
interface PluginField {
  type?: string
  title?: string
  format?: string
  default?: string
}

const pluginSchemas = ref<Record<string, Record<string, PluginField>>>({})
const pluginCreds = reactive<Record<string, Record<string, string>>>({})

function isPluginSecret(field: PluginField): boolean {
  return field.format === 'password' || field.type === 'password'
}

// ─── Credential storage backend (Keyring / plain) ───
const credBackend = ref('plain')
const credAvailable = ref<string[]>(['KeyringStore', 'plain'])
const backendBusy = ref(false)
const keyringError = ref('')

// ─── Reveal toggles (secrets stay password-typed by default) ───
const revealed = reactive<Record<string, boolean>>({})

function revealKey(scope: string, name: string, field: string): string {
  return `${scope}:${name}:${field}`
}

function toggleReveal(key: string): void {
  revealed[key] = !revealed[key]
}

// ─── Load / save ───
async function loadAll(): Promise<void> {
  try {
    const [settingsResp, statusResp, pluginResp] = await Promise.all([
      fetch('/api/settings'),
      fetch('/api/credential_status'),
      fetch('/api/admin/plugin-credentials'),
    ])
    if (!settingsResp.ok) throw new Error(`HTTP ${settingsResp.status}`)
    const settingsData = (await settingsResp.json()) as {
      credentials?: Record<string, Record<string, string>>
      fetch_backend?: Record<string, string>
      plugin_credentials?: Record<string, Record<string, string>>
    }
    const status = (await statusResp.json()) as { active?: string; available?: string[] }
    const pluginData = (await pluginResp.json()) as { credentials?: Record<string, Record<string, PluginField>> }

    const rawCreds = settingsData.credentials ?? {}
    for (const site of sites) {
      const raw = rawCreds[site.id] ?? {}
      for (const f of site.fields) creds[site.id][f.id] = raw[f.id] ?? ''
      const fb = settingsData.fetch_backend ?? {}
      fetchBackend[site.id] = fb[site.id] ?? site.backends[0]
    }

    const schemas = pluginData.credentials ?? {}
    pluginSchemas.value = schemas
    const rawPlugin = settingsData.plugin_credentials ?? {}
    for (const name of Object.keys(schemas)) {
      const raw = rawPlugin[name] ?? {}
      pluginCreds[name] = {}
      for (const fk of Object.keys(schemas[name])) {
        pluginCreds[name][fk] = raw[fk] ?? schemas[name][fk]?.default ?? ''
      }
    }

    if (typeof status.active === 'string') credBackend.value = status.active
    if (Array.isArray(status.available)) credAvailable.value = status.available
  } catch (err) {
    showToast('error', errorText(err))
  }
}

function saveAll(): void {
  void (async () => {
    const credsOut: Record<string, Record<string, string>> = {}
    for (const site of sites) credsOut[site.id] = { ...creds[site.id] }
    const body: Record<string, unknown> = {
      credentials: credsOut,
      fetch_backend: { ...fetchBackend },
    }
    if (Object.keys(pluginSchemas.value).length > 0) {
      const pluginOut: Record<string, Record<string, string>> = {}
      for (const name of Object.keys(pluginSchemas.value)) pluginOut[name] = { ...pluginCreds[name] }
      body.plugin_credentials = pluginOut
    }
    try {
      const resp = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!resp.ok) throw new Error(await readError(resp))
      showToast('success', t('admin.apiKeys.saved'))
    } catch (err) {
      showToast('error', errorText(err))
    }
  })()
}

async function setCredBackend(name: string): Promise<void> {
  if (backendBusy.value || name === credBackend.value) return
  backendBusy.value = true
  keyringError.value = ''
  try {
    const resp = await fetch('/api/set_credential_backend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backend: name }),
    })
    if (!resp.ok) {
      keyringError.value = await readError(resp)
      showToast('error', keyringError.value)
      return
    }
    const data = (await resp.json()) as { current?: string }
    credBackend.value = data.current || name
    showToast('success', t('admin.apiKeys.saved'))
  } catch (err) {
    keyringError.value = errorText(err)
    showToast('error', errorText(err))
  } finally {
    backendBusy.value = false
  }
}

onMounted(() => {
  void loadAll()
})

onBeforeUnmount(() => {
  // Ключи живут только в жизни компонента — затираем при размонтировании.
  for (const site of sites) {
    for (const f of site.fields) creds[site.id][f.id] = ''
  }
  for (const name of Object.keys(pluginCreds)) {
    for (const fk of Object.keys(pluginCreds[name])) pluginCreds[name][fk] = ''
  }
  pluginSchemas.value = {}
  for (const key of Object.keys(revealed)) delete revealed[key]
})
</script>

<template>
  <div class="api-page">
    <div class="api-header">
      <h1 class="api-title">{{ t('admin.title.apiKeys') }}</h1>
    </div>

    <!-- Per-site credentials -->
    <div class="api-card">
      <div class="api-card-title">{{ t('admin.apiKeys.sites') }}</div>
      <div class="api-card-desc">{{ t('admin.apiKeys.sitesDesc') }}</div>

      <div v-for="site in sites" :key="site.id" class="api-site-card" :data-site="site.id">
        <div class="api-site-header">
          <span class="api-site-name">{{ t(site.nameKey) }}</span>
          <label class="api-backend-field">
            <span class="api-backend-label">{{ t('admin.apiKeys.fetchBackend') }}</span>
            <select v-model="fetchBackend[site.id]" class="api-input api-backend-select" :data-site="site.id">
              <option v-for="b in site.backends" :key="b" :value="b">
                {{ t(b === 'api_raw' ? 'admin.apiKeys.apiRaw' : 'admin.apiKeys.gallerydl') }}
              </option>
            </select>
          </label>
        </div>
        <div class="api-site-fields">
          <div v-for="f in site.fields" :key="f.id" class="api-field">
            <span class="api-field-label">{{ t(f.labelKey) }}</span>
            <div class="api-field-row">
              <input
                v-model="creds[site.id][f.id]"
                class="api-input"
                :type="revealed[revealKey('site', site.id, f.id)] ? 'text' : f.secret ? 'password' : 'text'"
                :data-field="f.id"
              />
              <button
                v-if="f.secret"
                type="button"
                class="api-reveal-btn"
                :aria-label="revealed[revealKey('site', site.id, f.id)] ? t('admin.apiKeys.hide') : t('admin.apiKeys.reveal')"
                @click="toggleReveal(revealKey('site', site.id, f.id))"
              >
                <PhEyeSlash v-if="revealed[revealKey('site', site.id, f.id)]" class="api-reveal-icon" />
                <PhEye v-else class="api-reveal-icon" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <button class="api-btn api-btn-primary api-save-btn" @click="saveAll">
        <PhFloppyDisk class="api-btn-icon" />
        {{ t('admin.apiKeys.save') }}
      </button>
    </div>

    <!-- Plugin credentials -->
    <div v-if="Object.keys(pluginSchemas).length > 0" class="api-card">
      <div class="api-card-title">{{ t('admin.apiKeys.plugins') }}</div>
      <div v-for="(fields, name) in pluginSchemas" :key="name" class="api-site-card" :data-plugin="name">
        <div class="api-site-header">
          <span class="api-site-name">{{ name }}</span>
        </div>
        <div class="api-site-fields">
          <div v-for="(meta, fk) in fields" :key="fk" class="api-field">
            <span class="api-field-label">{{ meta.title || fk }}</span>
            <div class="api-field-row">
              <input
                v-model="pluginCreds[name][fk]"
                class="api-input"
                :type="revealed[revealKey('plugin', name, fk)] ? 'text' : isPluginSecret(meta) ? 'password' : 'text'"
                :data-field="fk"
              />
              <button
                v-if="isPluginSecret(meta)"
                type="button"
                class="api-reveal-btn"
                :aria-label="revealed[revealKey('plugin', name, fk)] ? t('admin.apiKeys.hide') : t('admin.apiKeys.reveal')"
                @click="toggleReveal(revealKey('plugin', name, fk))"
              >
                <PhEyeSlash v-if="revealed[revealKey('plugin', name, fk)]" class="api-reveal-icon" />
                <PhEye v-else class="api-reveal-icon" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Credential storage backend -->
    <div class="api-card">
      <div class="api-card-title">{{ t('admin.apiKeys.credBackend') }}</div>
      <div class="api-card-desc">{{ t('admin.apiKeys.credBackendDesc') }}</div>
      <div
        v-for="name in credAvailable"
        :key="name"
        class="api-cred-option"
        :class="{ 'api-cred-option-active': credBackend === name }"
        :data-backend="name"
        @click="setCredBackend(name)"
      >
        <input type="radio" name="apiCredBackend" class="api-cred-radio" :value="name" :checked="credBackend === name" />
        <div class="api-cred-info">
          <div class="api-cred-title">
            {{ t(name === 'KeyringStore' ? 'admin.apiKeys.keyring' : 'admin.apiKeys.plain') }}
          </div>
          <div class="api-cred-desc">
            {{ t(name === 'KeyringStore' ? 'admin.apiKeys.secKeyring' : 'admin.apiKeys.secPlain') }}
          </div>
        </div>
      </div>
      <div class="api-cred-status">
        {{ t('admin.apiKeys.credStatus') }}: <strong>{{ credBackend }}</strong>
      </div>
      <div v-if="keyringError" class="api-keyring-error">
        <PhWarning class="api-keyring-error-icon" />
        {{ keyringError }}
      </div>
    </div>

    <!-- Toast -->
    <transition name="api-toast">
      <div v-if="toast" class="api-toast" :class="toast.type === 'error' ? 'api-toast-error' : 'api-toast-success'">
        {{ toast.message }}
      </div>
    </transition>
  </div>
</template>

<style scoped>
.api-page {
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

.api-header {
  margin-bottom: 20px;
}

.api-title {
  font-size: 22px;
  font-weight: 700;
  color: var(--text);
  margin: 0;
}

.api-card {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  padding: 18px 20px;
  margin-bottom: 16px;
}

.api-card-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.4px;
  margin-bottom: 4px;
}

.api-card-desc {
  font-size: 13px;
  color: var(--text2);
  margin-bottom: 14px;
}

.api-btn {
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
}

.api-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.api-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.api-btn-primary {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  color: var(--accent);
}

.api-btn-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

/* ─── Site cards ─── */
.api-site-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface2);
  padding: 14px 16px;
  margin-bottom: 12px;
}

.api-site-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.api-site-name {
  font-size: 14px;
  font-weight: 700;
  color: var(--text);
}

.api-backend-field {
  display: flex;
  align-items: center;
  gap: 8px;
}

.api-backend-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.4px;
}

.api-site-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.api-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.api-field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
  text-transform: uppercase;
  letter-spacing: 0.4px;
}

.api-field-row {
  display: flex;
  gap: 8px;
}

.api-input {
  flex: 1;
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  transition: border-color var(--transition);
}

.api-input:focus {
  outline: none;
  border-color: var(--accent);
}

.api-reveal-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text2);
  cursor: pointer;
  transition: all var(--transition);
}

.api-reveal-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.api-reveal-icon {
  width: 15px;
  height: 15px;
}

.api-save-btn {
  margin-top: 4px;
}

/* ─── Credential backend options ─── */
.api-cred-option {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  cursor: pointer;
  transition: all var(--transition);
  margin-bottom: 8px;
}

.api-cred-option:hover {
  border-color: var(--accent);
}

.api-cred-option-active {
  border-color: color-mix(in srgb, var(--accent) 50%, transparent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface2));
}

.api-cred-radio {
  margin-top: 2px;
  accent-color: var(--accent);
  flex-shrink: 0;
}

.api-cred-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.api-cred-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.api-cred-desc {
  font-size: 12px;
  color: var(--text2);
}

.api-cred-status {
  font-size: 12px;
  color: var(--text2);
  margin-top: 10px;
}

.api-cred-status strong {
  color: var(--text);
}

.api-keyring-error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
  font-size: 13px;
}

.api-keyring-error-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

/* ─── Toast ─── */
.api-toast {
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

.api-toast-success {
  background: color-mix(in srgb, var(--success) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--success) 40%, transparent);
  color: var(--success);
}

.api-toast-error {
  background: color-mix(in srgb, var(--danger) 18%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
  color: var(--danger);
}

.api-toast-enter-active,
.api-toast-leave-active {
  transition: all 0.25s ease;
}

.api-toast-enter-from,
.api-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

/* ─── Responsive ─── */
@media (max-width: 768px) {
  .api-page {
    padding: 16px;
  }

  .api-title {
    font-size: 18px;
  }

  .api-site-fields {
    grid-template-columns: 1fr;
  }
}
</style>
