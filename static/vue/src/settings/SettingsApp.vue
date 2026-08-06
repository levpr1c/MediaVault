<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSettingsStore, type FetchBackend } from './stores/useSettingsStore'

const { t } = useI18n()
const store = useSettingsStore()

const disabled = computed(() => !store.isAdmin)

// ─── Табы ────────────────────────────────────────────────────────────────────
type TabId = 'appearance' | 'database' | 'account'
const activeTab = ref<TabId>('appearance')

// ─── Локальное состояние формы (синхронизируется со стором) ────────────────
const mediaDir = ref('')
const galleryDir = ref('')
const comicsDir = ref('')
const downloadsDir = ref('')
const browserCache = ref('default')
const fetchBackend = ref<FetchBackend>({ rule34: 'api_raw', danbooru: 'api_raw', nhentai: 'api_raw', ehentai: 'api_raw' })
const metricsInterval = ref(300)
const metricsRetention = ref(7)
const metricsToken = ref('')
const themeChoice = ref('dark')

// ─── Смена пароля / имени ───────────────────────────────────────────────────
const pwCurrent = ref('')
const pwNew = ref('')
const pwConfirm = ref('')
const usernameNew = ref('')
const usernamePassword = ref('')

// ─── Тосты ───────────────────────────────────────────────────────────────────
interface Toast {
  id: number
  kind: 'success' | 'error'
  text: string
}
const toasts = ref<Toast[]>([])
let toastSeq = 0

function pushToast(kind: Toast['kind'], text: string): void {
  const id = ++toastSeq
  toasts.value.push({ id, kind, text })
  window.setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }, 4000)
}

// ─── Синхронизация формы со стором ──────────────────────────────────────────
function syncFromStore(): void {
  mediaDir.value = store.mediaDir
  galleryDir.value = store.galleryDir
  comicsDir.value = store.comicsDir
  downloadsDir.value = store.downloadsDir
  browserCache.value = store.browserCache
  fetchBackend.value = { ...store.fetchBackend }
  metricsInterval.value = store.metricsInterval
  metricsRetention.value = store.metricsRetention
  metricsToken.value = store.metricsToken
}

watch(
  () => store.settings,
  () => syncFromStore(),
  { deep: true },
)

onMounted(() => {
  syncFromStore()
  void store.loadSettings()
  void store.mountCheck()
})

// ─── Обработчики ─────────────────────────────────────────────────────────────
async function run(action: () => Promise<void>, successMsg: string): Promise<void> {
  try {
    await action()
    pushToast('success', successMsg)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    pushToast('error', t('settings.saveFailed', { error: msg }))
  }
}

function onThemeChange(theme: string): void {
  themeChoice.value = theme
  void run(() => store.setTheme(theme), t('settings.saved'))
}

function onEffectsChange(): void {
  void run(() => store.toggleEffects(), t('settings.saved'))
}

function onThreeBgChange(): void {
  void run(() => store.save({ three_bg: !store.threeBg }), t('settings.saved'))
}

function onBrowserCacheChange(): void {
  const next = browserCache.value
  void run(() => store.save({ browser_cache: next }), t('settings.saved')).finally(() => {
    // на ошибке стор не изменился → вернуть select к сохранённому значению
    browserCache.value = store.browserCache
  })
}

function onDbSave(): void {
  void run(async () => {
    await store.save({
      media_dir: mediaDir.value.trim(),
      gallery_dir: galleryDir.value.trim(),
      comics_dir: comicsDir.value.trim(),
      downloads_dir: downloadsDir.value.trim(),
      fetch_backend: { ...fetchBackend.value },
      metrics_snapshot_interval_sec: metricsInterval.value,
      metrics_retention_days: metricsRetention.value,
      metrics_token: metricsToken.value.trim(),
    })
  }, t('settings.saved'))
}

function onCreateFolders(): void {
  void run(() => store.createFolders(), t('settings.mount.created'))
}

function onChangePassword(): void {
  const current = pwCurrent.value
  const next = pwNew.value
  if (next.length < 4) {
    pushToast('error', t('settings.account.passwordShort'))
    return
  }
  if (next !== pwConfirm.value) {
    pushToast('error', t('settings.account.passwordMismatch'))
    return
  }
  void run(async () => {
    await store.changePassword(current, next)
    pwCurrent.value = ''
    pwNew.value = ''
    pwConfirm.value = ''
    pushToast('success', t('settings.account.passwordChanged'))
  }, '')
}

function onChangeUsername(): void {
  void run(async () => {
    await store.changeUsername(usernameNew.value.trim(), usernamePassword.value)
    usernameNew.value = ''
    usernamePassword.value = ''
    pushToast('success', t('settings.account.usernameChanged'))
  }, '')
}

// ─── Состояние mount-индикатора ─────────────────────────────────────────────
const mountText = computed(() => {
  const m = store.mountState
  if (m.mounted === null) return t('settings.mount.checkFailed')
  if (m.mounted && m.empty) return t('settings.mount.empty')
  return m.mounted ? t('settings.mount.mounted') : t('settings.mount.notMounted')
})
const mountDotClass = computed(() => {
  const m = store.mountState
  if (m.mounted === null) return 'st-mount-dot st-mount-unknown'
  if (m.mounted) return m.empty ? 'st-mount-dot st-mount-warn' : 'st-mount-dot st-mount-ok'
  return 'st-mount-dot st-mount-bad'
})
</script>

<template>
  <div class="st-settings">
    <div v-if="!store.isAdmin" class="st-readonly-note">{{ t('settings.readonlyNote') }}</div>

    <nav class="st-tabs" role="tablist">
      <button type="button" class="st-tab" :class="{ active: activeTab === 'appearance' }" @click="activeTab = 'appearance'">
        {{ t('settings.tabs.appearance') }}
      </button>
      <button type="button" class="st-tab" :class="{ active: activeTab === 'database' }" @click="activeTab = 'database'">
        {{ t('settings.tabs.database') }}
      </button>
      <button type="button" class="st-tab" :class="{ active: activeTab === 'account' }" @click="activeTab = 'account'">
        {{ t('settings.tabs.account') }}
      </button>
    </nav>

    <!-- ─── APPEARANCE ─── -->
    <section v-show="activeTab === 'appearance'" class="st-pane">
      <div class="st-card">
        <div class="st-card-title">{{ t('settings.theme.label') }}</div>
        <div class="st-row st-row-wrap">
          <button
            v-for="th in ['dark', 'light']" :key="th" type="button"
            class="st-btn st-btn-outline"
            :class="{ 'st-btn-active': themeChoice === th }"
            :disabled="disabled"
            @click="onThemeChange(th)"
          >
            {{ t(`settings.theme.${th}`) }}
          </button>
        </div>
      </div>

      <div class="st-card">
        <div class="st-row st-row-between">
          <div>
            <div class="st-label">{{ t('settings.effects.label') }}</div>
            <div class="st-hint">{{ t('settings.effects.description') }}</div>
          </div>
          <label class="st-switch">
            <input type="checkbox" :checked="store.effects" :disabled="disabled" @change="onEffectsChange">
            <span class="st-switch-slider"></span>
          </label>
        </div>
        <div class="st-row st-row-between">
          <div>
            <div class="st-label">{{ t('settings.threeBg.label') }}</div>
            <div class="st-hint">{{ t('settings.threeBg.description') }}</div>
          </div>
          <label class="st-switch">
            <input type="checkbox" :checked="store.threeBg" :disabled="disabled" @change="onThreeBgChange">
            <span class="st-switch-slider"></span>
          </label>
        </div>
      </div>

      <div class="st-card">
        <label class="st-label" for="st-browser-cache">{{ t('settings.browserCache.label') }}</label>
        <select id="st-browser-cache" v-model="browserCache" :disabled="disabled" class="st-input st-select" @change="onBrowserCacheChange">
          <option value="default">{{ t('settings.browserCache.default') }}</option>
          <option value="nocache">{{ t('settings.browserCache.nocache') }}</option>
        </select>
      </div>
    </section>

    <!-- ─── DATABASE ─── -->
    <section v-show="activeTab === 'database'" class="st-pane">
      <div class="st-card">
        <div class="st-card-title">{{ t('settings.paths.title') }}</div>
        <div class="st-field">
          <label class="st-label" for="st-media-dir">{{ t('settings.mediaDir.label') }}</label>
          <input id="st-media-dir" v-model="mediaDir" type="text" :disabled="disabled" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-gallery-dir">{{ t('settings.galleryDir.label') }}</label>
          <input id="st-gallery-dir" v-model="galleryDir" type="text" :disabled="disabled" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-comics-dir">{{ t('settings.comicsDir.label') }}</label>
          <input id="st-comics-dir" v-model="comicsDir" type="text" :disabled="disabled" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-downloads-dir">{{ t('settings.downloadsDir.label') }}</label>
          <input id="st-downloads-dir" v-model="downloadsDir" type="text" :disabled="disabled" class="st-input">
        </div>
      </div>

      <div class="st-card">
        <div class="st-card-title">{{ t('settings.backends.title') }}</div>
        <div class="st-field">
          <label class="st-label" for="st-fetch-backend-rule34">{{ t('settings.backends.rule34') }}</label>
          <select id="st-fetch-backend-rule34" v-model="fetchBackend.rule34" :disabled="disabled" class="st-input st-select">
            <option value="api_raw">{{ t('settings.backends.apiRaw') }}</option>
            <option value="gallerydl">{{ t('settings.backends.gallerydl') }}</option>
          </select>
        </div>
        <div class="st-field">
          <label class="st-label" for="st-fetch-backend-danbooru">{{ t('settings.backends.danbooru') }}</label>
          <select id="st-fetch-backend-danbooru" v-model="fetchBackend.danbooru" :disabled="disabled" class="st-input st-select">
            <option value="api_raw">{{ t('settings.backends.apiRaw') }}</option>
            <option value="gallerydl">{{ t('settings.backends.gallerydl') }}</option>
          </select>
        </div>
        <div class="st-field">
          <label class="st-label" for="st-fetch-backend-nhentai">{{ t('settings.backends.nhentai') }}</label>
          <select id="st-fetch-backend-nhentai" v-model="fetchBackend.nhentai" :disabled="disabled" class="st-input st-select">
            <option value="api_raw">{{ t('settings.backends.apiRaw') }}</option>
            <option value="gallerydl">{{ t('settings.backends.gallerydl') }}</option>
          </select>
        </div>
        <div class="st-field">
          <label class="st-label" for="st-fetch-backend-ehentai">{{ t('settings.backends.ehentai') }}</label>
          <select id="st-fetch-backend-ehentai" v-model="fetchBackend.ehentai" :disabled="disabled" class="st-input st-select">
            <option value="api_raw">{{ t('settings.backends.apiRaw') }}</option>
            <option value="gallerydl">{{ t('settings.backends.gallerydl') }}</option>
          </select>
        </div>
      </div>

      <div class="st-card">
        <div class="st-card-title">{{ t('settings.mount.title') }}</div>
        <div class="st-row st-row-between">
          <div class="st-row">
            <span :class="mountDotClass"></span>
            <span class="st-mount-text" :class="{ 'st-mount-loading': store.mountLoading }">{{ mountText }}</span>
          </div>
          <button
            v-if="store.mountState.mounted && store.mountState.empty"
            type="button" class="st-btn st-btn-primary" :disabled="disabled || store.creatingFolders"
            @click="onCreateFolders"
          >
            {{ store.creatingFolders ? t('settings.mount.creating') : t('settings.mount.createFolders') }}
          </button>
        </div>
      </div>

      <div class="st-card">
        <div class="st-card-title">{{ t('settings.metrics.title') }}</div>
        <div class="st-hint">{{ t('settings.metrics.description') }}</div>
        <div class="st-field">
          <label class="st-label" for="st-metrics-interval">{{ t('settings.metrics.interval') }}</label>
          <input id="st-metrics-interval" v-model.number="metricsInterval" type="number" min="30" max="86400" :disabled="disabled" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-metrics-retention">{{ t('settings.metrics.retention') }}</label>
          <input id="st-metrics-retention" v-model.number="metricsRetention" type="number" min="1" max="365" :disabled="disabled" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-metrics-token">{{ t('settings.metrics.token') }}</label>
          <input id="st-metrics-token" v-model="metricsToken" type="password" autocomplete="off" :disabled="disabled" class="st-input">
        </div>
      </div>

      <div class="st-row st-row-end">
        <button type="button" class="st-btn st-btn-primary st-db-save" :disabled="disabled" @click="onDbSave">
          {{ t('settings.save') }}
        </button>
      </div>
    </section>

    <!-- ─── ACCOUNT ─── -->
    <section v-show="activeTab === 'account'" class="st-pane">
      <div class="st-card">
        <div class="st-card-title">{{ t('settings.account.usernameLabel') }}</div>
        <div class="st-row st-row-between">
          <span class="st-username">{{ store.username }}</span>
        </div>
      </div>

      <div class="st-card">
        <div class="st-card-title">{{ t('settings.account.passwordTitle') }}</div>
        <div class="st-field">
          <label class="st-label" for="st-pw-current">{{ t('settings.account.currentPassword') }}</label>
          <input id="st-pw-current" v-model="pwCurrent" type="password" autocomplete="current-password" :disabled="disabled" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-pw-new">{{ t('settings.account.newPassword') }}</label>
          <input id="st-pw-new" v-model="pwNew" type="password" autocomplete="new-password" :disabled="disabled" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-pw-confirm">{{ t('settings.account.confirmPassword') }}</label>
          <input id="st-pw-confirm" v-model="pwConfirm" type="password" autocomplete="new-password" :disabled="disabled" class="st-input">
        </div>
        <div class="st-row st-row-end">
          <button type="button" class="st-btn st-btn-primary st-pw-submit" :disabled="disabled" @click="onChangePassword">
            {{ t('settings.account.changePassword') }}
          </button>
        </div>
      </div>

      <div class="st-card">
        <div class="st-card-title">{{ t('settings.account.usernameTitle') }}</div>
        <div class="st-field">
          <label class="st-label" for="st-username-new">{{ t('settings.account.newUsername') }}</label>
          <input id="st-username-new" v-model="usernameNew" type="text" :disabled="disabled" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-username-password">{{ t('settings.account.usernamePassword') }}</label>
          <input id="st-username-password" v-model="usernamePassword" type="password" autocomplete="current-password" :disabled="disabled" class="st-input">
        </div>
        <div class="st-row st-row-end">
          <button type="button" class="st-btn st-btn-primary" :disabled="disabled" @click="onChangeUsername">
            {{ t('settings.account.changeUsername') }}
          </button>
        </div>
      </div>
    </section>

    <!-- ─── Тосты ─── -->
    <div class="st-toasts">
      <div
        v-for="toast in toasts" :key="toast.id"
        class="st-toast"
        :class="toast.kind === 'error' ? 'st-toast-error' : 'st-toast-success'"
      >
        {{ toast.text }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.st-settings {
  --st-bg: var(--bg, #121212);
  --st-surface: var(--surface, #1e1e1e);
  --st-surface2: var(--surface2, #2a2a2a);
  --st-text: var(--text, #e0e0e0);
  --st-text2: var(--text2, #999);
  --st-accent: var(--accent, #64b5f6);
  --st-border: var(--border, #333);
  --st-danger: var(--danger, #ef5350);
  --st-success: var(--success, #66bb6a);
  font-family: var(--font, 'IBM Plex Sans', sans-serif);
  color: var(--st-text);
  max-width: 860px;
  margin: 0 auto;
  padding: 20px 16px 48px;
}

.st-readonly-note {
  background: color-mix(in srgb, var(--st-accent) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--st-accent) 40%, transparent);
  color: var(--st-text);
  border-radius: var(--radius, 8px);
  padding: 10px 14px;
  font-size: 13px;
  margin-bottom: 16px;
}

.st-tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--st-border);
  margin-bottom: 20px;
  flex-wrap: wrap;
}
.st-tab {
  appearance: none;
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  color: var(--st-text2);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  padding: 10px 16px;
  cursor: pointer;
  transition: color var(--transition, 0.2s), border-color var(--transition, 0.2s);
}
.st-tab:hover { color: var(--st-text); }
.st-tab.active {
  color: var(--st-accent);
  border-bottom-color: var(--st-accent);
}

.st-pane { display: block; }
.st-card {
  background: var(--st-surface);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
  padding: 16px;
  margin-bottom: 14px;
}
.st-card-title {
  font-weight: 600;
  font-size: 14px;
  margin-bottom: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.st-row { display: flex; align-items: center; gap: 10px; }
.st-row-wrap { flex-wrap: wrap; }
.st-row-between { justify-content: space-between; }
.st-row-end { justify-content: flex-end; margin-top: 4px; }

.st-label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 6px;
  color: var(--st-text);
}
.st-hint { font-size: 12px; color: var(--st-text2); margin-top: 2px; }

.st-input {
  width: 100%;
  background: var(--st-bg);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
  color: var(--st-text);
  font: inherit;
  font-size: 13px;
  padding: 8px 10px;
  transition: border-color var(--transition, 0.2s), box-shadow var(--transition, 0.2s);
}
.st-input:focus-visible {
  outline: none;
  border-color: var(--st-accent);
  box-shadow: 0 0 0 3px var(--accent-glow, rgba(100, 181, 246, 0.12));
}
.st-input:disabled { opacity: 0.6; cursor: not-allowed; }
.st-select { width: 100%; }
.st-field { margin-bottom: 12px; }

.st-btn {
  appearance: none;
  border-radius: var(--radius, 8px);
  border: 1px solid transparent;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  padding: 8px 16px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background var(--transition, 0.2s), border-color var(--transition, 0.2s), color var(--transition, 0.2s);
}
.st-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.st-btn-primary {
  background: var(--st-accent);
  color: #0a0a0a;
}
.st-btn-primary:hover:not(:disabled) { background: var(--accent-hover, #42a5f5); }
.st-btn-outline {
  background: transparent;
  border-color: var(--st-border);
  color: var(--st-text);
}
.st-btn-outline:hover:not(:disabled) { border-color: var(--st-accent); color: var(--st-accent); }
.st-btn-outline.st-btn-active {
  border-color: var(--st-accent);
  color: var(--st-accent);
  background: var(--accent-glow, rgba(100, 181, 246, 0.12));
}

.st-switch { position: relative; display: inline-flex; cursor: pointer; }
.st-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
.st-switch input:disabled + .st-switch-slider { opacity: 0.55; cursor: not-allowed; }
.st-switch-slider {
  width: 40px;
  height: 22px;
  border-radius: 11px;
  background: var(--st-surface2);
  border: 1px solid var(--st-border);
  position: relative;
  transition: background var(--transition, 0.2s);
}
.st-switch-slider::before {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--st-text2);
  transition: transform var(--transition, 0.2s), background var(--transition, 0.2s);
}
.st-switch input:checked + .st-switch-slider { background: var(--st-accent); border-color: var(--st-accent); }
.st-switch input:checked + .st-switch-slider::before { transform: translateX(18px); background: #0a0a0a; }

.st-mount-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  display: inline-block;
  flex: none;
}
.st-mount-ok { background: var(--st-success); }
.st-mount-warn { background: #ffb74d; }
.st-mount-bad { background: var(--st-danger); }
.st-mount-unknown { background: var(--st-text2); }
.st-mount-text { font-size: 13px; }
.st-mount-loading { opacity: 0.6; }
.st-username { font-size: 14px; font-weight: 600; }

.st-toasts {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: var(--z-toast, 10000);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.st-toast {
  border-radius: var(--radius, 8px);
  padding: 10px 14px;
  font-size: 13px;
  max-width: 340px;
  box-shadow: 0 4px 16px var(--shadow, rgba(0, 0, 0, 0.3));
  background: var(--st-surface);
  border: 1px solid var(--st-border);
}
.st-toast-success { border-color: var(--st-success); }
.st-toast-error { border-color: var(--st-danger); color: var(--st-danger); }
</style>
