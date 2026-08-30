<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import AppHeader from '../shared/AppHeader.vue'
import { useSettingsStore } from './stores/useSettingsStore'
import { useNotify, NotifyHost } from '../shared/notify'

const { t, locale } = useI18n()
const store = useSettingsStore()
const { notify } = useNotify()

// ─── Табы (D6: database-настройки переехали в админку) ──────────────────────
type TabId = 'appearance' | 'account'
const activeTab = ref<TabId>('appearance')

// ─── Локальное состояние формы (синхронизируется со стором) ────────────────
const browserCache = ref('default')
const themeChoice = ref('dark')
const languageChoice = ref<string>(locale.value)

// ─── Уровень эффектов: per-device cookie (T0-скрипт в шаблонах читает
// mv-effects-level при каждой загрузке). Cookie приоритетнее стора. ─────────
function readCookieLevel(): number | null {
  const m = document.cookie.match(/(?:^|; )mv-effects-level=([0-3])/)
  return m ? Number(m[1]) : null
}

const effectsLevelChoice = ref<number>(readCookieLevel() ?? store.effectsLevel)

// ─── Смена пароля / имени ───────────────────────────────────────────────────
const pwCurrent = ref('')
const pwNew = ref('')
const pwConfirm = ref('')
const usernameNew = ref('')
const usernamePassword = ref('')

// ─── Синхронизация формы со стором ──────────────────────────────────────────
function syncFromStore(): void {
  browserCache.value = store.browserCache
  // Cookie отсутствует → активная кнопка едет за стором (иначе после async
  // loadSettings она «застряла» бы на seed-значении). Cookie есть → cookie wins.
  if (readCookieLevel() === null) {
    effectsLevelChoice.value = store.effectsLevel
  }
}

watch(
  () => store.settings,
  () => syncFromStore(),
  { deep: true },
)

onMounted(() => {
  syncFromStore()
  void store.loadSettings()
  void loadTwofaStatus()
})

// ─── Обработчики ─────────────────────────────────────────────────────────────
async function run(action: () => Promise<void>, successMsg: string): Promise<void> {
  try {
    await action()
    notify(successMsg, 'success')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    notify(t('settings.saveFailed', { error: msg }), 'error')
  }
}

function onThemeChange(theme: string): void {
  themeChoice.value = theme
  void run(() => store.setTheme(theme), t('settings.saved'))
}

function onLevelChange(level: number): void {
  // Per-device выбор: пишем cookie (его потребляет T0-скрипт в шаблонах) и сразу
  // применяем атрибуты <html> — те же семантики, что у applyLevel в SetupApp.vue.
  // effects_level НЕ едет на сервер (backend-ключ остаётся дефолтным).
  effectsLevelChoice.value = level
  document.cookie = `mv-effects-level=${level};path=/;max-age=31536000`
  document.documentElement.dataset.effectsLevel = String(level)
  document.documentElement.dataset.threeBg = level >= 3 ? '1' : '0'
  if (level <= 1) document.documentElement.dataset.noEffects = ''
  else delete document.documentElement.dataset.noEffects
}

function onBrowserCacheChange(): void {
  const next = browserCache.value
  void run(() => store.save({ browser_cache: next }), t('settings.saved')).finally(() => {
    // на ошибке стор не изменился → вернуть select к сохранённому значению
    browserCache.value = store.browserCache
  })
}

function onLanguageChange(lang: string): void {
  languageChoice.value = lang
  locale.value = lang as 'en' | 'ru'
  document.documentElement.lang = lang
  try {
    localStorage.setItem('mediavault_lang', lang)
  } catch {
    // localStorage недоступен (приватный режим) — cookie всё равно работает
  }
  document.cookie = `mediavault_lang=${lang};path=/;max-age=31536000`
  document.dispatchEvent(new CustomEvent('languageChanged', { detail: { lang } }))
}

function onChangePassword(): void {
  const current = pwCurrent.value
  const next = pwNew.value
  if (next.length < 4) {
    notify(t('settings.account.passwordShort'), 'error')
    return
  }
  if (next !== pwConfirm.value) {
    notify(t('settings.account.passwordMismatch'), 'error')
    return
  }
  void run(async () => {
    await store.changePassword(current, next)
    pwCurrent.value = ''
    pwNew.value = ''
    pwConfirm.value = ''
    notify(t('settings.account.passwordChanged'), 'success')
  }, '')
}

function onChangeUsername(): void {
  void run(async () => {
    await store.changeUsername(usernameNew.value.trim(), usernamePassword.value)
    usernameNew.value = ''
    usernamePassword.value = ''
    notify(t('settings.account.usernameChanged'), 'success')
  }, '')
}

// ─── TOTP 2FA (Phase D) ──────────────────────────────────────────────────────
const twofaEnabled = ref(false)
const twofaDisabling = ref(false)
const twofaSetupData = ref<{ secret: string; qr_svg: string } | null>(null)
const twofaRecoveryCodes = ref<string[]>([])
const twofaCode = ref('')
const twofaBusy = ref(false)

async function loadTwofaStatus(): Promise<void> {
  try {
    const status = await store.twofaStatus()
    twofaEnabled.value = status.enabled
  } catch {
    // Статус недоступен (сеть/ошибка) — оставляем состояние «выключено».
  }
}

async function onEnable2fa(): Promise<void> {
  twofaBusy.value = true
  try {
    twofaSetupData.value = await store.twofaSetup()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    notify(msg, 'error')
  } finally {
    twofaBusy.value = false
  }
}

async function onConfirmEnable2fa(): Promise<void> {
  if (twofaBusy.value) return
  twofaBusy.value = true
  try {
    const data = await store.twofaEnable(twofaCode.value.trim())
    twofaRecoveryCodes.value = data.recovery_codes
    twofaEnabled.value = true
    twofaSetupData.value = null
    twofaCode.value = ''
    notify(t('settings.2fa.enabledSuccess'), 'success')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    notify(msg, 'error')
  } finally {
    twofaBusy.value = false
  }
}

async function onDisable2fa(): Promise<void> {
  if (twofaBusy.value) return
  twofaBusy.value = true
  try {
    await store.twofaDisable(twofaCode.value.trim())
    twofaEnabled.value = false
    twofaDisabling.value = false
    twofaRecoveryCodes.value = []
    twofaCode.value = ''
    notify(t('settings.2fa.disabledSuccess'), 'success')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    notify(msg, 'error')
  } finally {
    twofaBusy.value = false
  }
}

function cancelEnable2fa(): void {
  twofaSetupData.value = null
  twofaCode.value = ''
}

function startDisable2fa(): void {
  twofaDisabling.value = true
  twofaCode.value = ''
}

function cancelDisable2fa(): void {
  twofaDisabling.value = false
  twofaCode.value = ''
}
</script>

<template>
  <div class="st-shell">
    <!-- Общий хедер (D2): единый AppHeader как в Admin/MV/CM — brand mv
         #6366f1 (тот же цвет, что у админки), справа стандартные 3 кнопки
         (язык/тема/home). Навигация разделов — табы st-tabs ниже. -->
    <AppHeader app="mv" brand="#6366f1" />

    <div class="st-settings">
      <nav class="st-tabs" role="tablist">
      <button type="button" class="st-tab" :class="{ active: activeTab === 'appearance' }" @click="activeTab = 'appearance'">
        {{ t('settings.tabs.appearance') }}
      </button>
      <button type="button" class="st-tab" :class="{ active: activeTab === 'account' }" @click="activeTab = 'account'">
        {{ t('settings.tabs.account') }}
      </button>
    </nav>

    <!-- ─── APPEARANCE ─── -->
    <section v-show="activeTab === 'appearance'" class="st-pane">
      <div class="st-card">
        <div class="st-card-title">{{ t('settings.language.label') }}</div>
        <div class="st-row st-row-wrap">
          <button
            v-for="lg in ['en', 'ru']" :key="lg" type="button"
            class="st-btn st-btn-outline st-lang-btn"
            :class="{ 'st-btn-active': languageChoice === lg }"
            @click="onLanguageChange(lg)"
          >
            {{ t(`settings.language.${lg}`) }}
          </button>
        </div>
      </div>

      <div class="st-card">
        <div class="st-card-title">{{ t('settings.theme.label') }}</div>
        <div class="st-row st-row-wrap">
          <button
            v-for="th in ['dark', 'light']" :key="th" type="button"
            class="st-btn st-btn-outline"
            :class="{ 'st-btn-active': themeChoice === th }"
            @click="onThemeChange(th)"
          >
            {{ t(`settings.theme.${th}`) }}
          </button>
        </div>
      </div>

      <div class="st-card">
        <div class="st-label">{{ t('settings.effects.label') }}</div>
        <div class="st-hint">{{ t('settings.effects.description') }}</div>
        <div class="st-seg" role="group" aria-label="Effects level">
          <button
            v-for="n in [3, 2, 1, 0]" :key="n" type="button"
            class="st-seg-btn"
            :class="{ 'st-seg-active': effectsLevelChoice === n }"
            :data-effects-level="n"
            @click="onLevelChange(n)"
          >
            <span class="st-seg-num">{{ n }}</span>
            <span class="st-seg-label">{{ t(`portal.setup.level${n}Label`) }}</span>
          </button>
        </div>
      </div>

      <div class="st-card">
        <label class="st-label" for="st-browser-cache">{{ t('settings.browserCache.label') }}</label>
        <select id="st-browser-cache" v-model="browserCache" class="st-input st-select" @change="onBrowserCacheChange">
          <option value="default">{{ t('settings.browserCache.default') }}</option>
          <option value="nocache">{{ t('settings.browserCache.nocache') }}</option>
        </select>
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
          <input id="st-pw-current" v-model="pwCurrent" type="password" autocomplete="current-password" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-pw-new">{{ t('settings.account.newPassword') }}</label>
          <input id="st-pw-new" v-model="pwNew" type="password" autocomplete="new-password" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-pw-confirm">{{ t('settings.account.confirmPassword') }}</label>
          <input id="st-pw-confirm" v-model="pwConfirm" type="password" autocomplete="new-password" class="st-input">
        </div>
        <div class="st-row st-row-end">
          <button type="button" class="st-btn st-btn-primary st-pw-submit" @click="onChangePassword">
            {{ t('settings.account.changePassword') }}
          </button>
        </div>
      </div>

      <div class="st-card">
        <div class="st-card-title">{{ t('settings.account.usernameTitle') }}</div>
        <div class="st-field">
          <label class="st-label" for="st-username-new">{{ t('settings.account.newUsername') }}</label>
          <input id="st-username-new" v-model="usernameNew" type="text" class="st-input">
        </div>
        <div class="st-field">
          <label class="st-label" for="st-username-password">{{ t('settings.account.usernamePassword') }}</label>
          <input id="st-username-password" v-model="usernamePassword" type="password" autocomplete="current-password" class="st-input">
        </div>
        <div class="st-row st-row-end">
          <button type="button" class="st-btn st-btn-primary" @click="onChangeUsername">
            {{ t('settings.account.changeUsername') }}
          </button>
        </div>
      </div>

      <div class="st-card">
        <div class="st-card-title">{{ t('settings.2fa.title') }}</div>
        <div class="st-hint">{{ t('settings.2fa.description') }}</div>

        <template v-if="!twofaEnabled && !twofaSetupData && !twofaDisabling">
          <div class="st-row st-row-end st-2fa-row">
            <span class="st-2fa-status">{{ t('settings.2fa.disabled') }}</span>
            <button type="button" class="st-btn st-btn-primary" :disabled="twofaBusy" @click="onEnable2fa">
              {{ t('settings.2fa.enable') }}
            </button>
          </div>
        </template>

        <template v-else-if="twofaSetupData">
          <div class="st-2fa-qr" v-html="twofaSetupData.qr_svg"></div>
          <div class="st-hint">{{ t('settings.2fa.scanQr') }}</div>
          <div class="st-field">
            <label class="st-label" for="st-2fa-code">{{ t('settings.2fa.code') }}</label>
            <input id="st-2fa-code" v-model="twofaCode" type="text" inputmode="numeric" autocomplete="one-time-code" class="st-input" placeholder="••••••">
          </div>
          <div class="st-row st-row-end">
            <button type="button" class="st-btn st-btn-outline" :disabled="twofaBusy" @click="cancelEnable2fa">
              {{ t('settings.2fa.disable') }}
            </button>
            <button type="button" class="st-btn st-btn-primary" :disabled="twofaBusy" @click="onConfirmEnable2fa">
              {{ t('settings.2fa.verify') }}
            </button>
          </div>
        </template>

        <template v-else-if="twofaRecoveryCodes.length">
          <div class="st-hint">{{ t('settings.2fa.recoveryCodesWarning') }}</div>
          <div class="st-2fa-codes">
            <code v-for="c in twofaRecoveryCodes" :key="c" class="st-2fa-code">{{ c }}</code>
          </div>
        </template>

        <template v-else-if="twofaDisabling">
          <div class="st-field">
            <label class="st-label" for="st-2fa-disable-code">{{ t('settings.2fa.code') }}</label>
            <input id="st-2fa-disable-code" v-model="twofaCode" type="text" inputmode="numeric" autocomplete="one-time-code" class="st-input" placeholder="••••••">
          </div>
          <div class="st-row st-row-end">
            <button type="button" class="st-btn st-btn-outline" :disabled="twofaBusy" @click="cancelDisable2fa">
              {{ t('settings.2fa.disable') }}
            </button>
            <button type="button" class="st-btn st-btn-primary" :disabled="twofaBusy" @click="onDisable2fa">
              {{ t('settings.2fa.verify') }}
            </button>
          </div>
        </template>

        <template v-else>
          <div class="st-row st-row-end st-2fa-row">
            <span class="st-2fa-status">{{ t('settings.2fa.enabled') }}</span>
            <button type="button" class="st-btn st-btn-outline" :disabled="twofaBusy" @click="startDisable2fa">
              {{ t('settings.2fa.disable') }}
            </button>
          </div>
        </template>
      </div>
    </section>

    <NotifyHost />
  </div>
</div>
</template>

<style scoped>
/* Оболочка под общий AppHeader (D2): колонка на весь вьюпорт, как
   .mv-shell/.cm-shell у MV/CM. Токены (--bg, --surface…) — из style.css. */
.st-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--bg, #121212);
}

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

.st-seg {
  display: inline-flex;
  gap: 2px;
  margin-top: 10px;
  padding: 3px;
  background: var(--st-surface2);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
}
.st-seg-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid transparent;
  border-radius: calc(var(--radius, 8px) - 3px);
  background: transparent;
  color: var(--st-text2);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition, 0.2s), color var(--transition, 0.2s), border-color var(--transition, 0.2s);
}
.st-seg-btn:hover:not(.st-seg-active) { color: var(--st-text); }
.st-seg-btn.st-seg-active {
  background: var(--accent-glow, rgba(100, 181, 246, 0.12));
  border-color: var(--st-accent);
  color: var(--st-accent);
}
.st-seg-num { min-width: 14px; text-align: center; font-variant-numeric: tabular-nums; }

.st-username { font-size: 14px; font-weight: 600; }

.st-2fa-row { margin-top: 10px; }
.st-2fa-status { font-size: 13px; color: var(--st-text2); }
.st-2fa-qr {
  margin: 10px 0;
  padding: 10px;
  background: #fff;
  border-radius: var(--radius, 8px);
  display: inline-block;
}
.st-2fa-qr :deep(svg) { display: block; }
.st-2fa-codes {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.st-2fa-code {
  font-family: var(--font-mono, monospace);
  font-size: 13px;
  padding: 6px 10px;
  background: var(--st-surface2);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
}
</style>
