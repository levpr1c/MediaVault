<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { MotionConfig, motion, useReducedMotion } from 'motion-v'
import AppHeader from '../shared/AppHeader.vue'
import SettingsDropdown from './SettingsDropdown.vue'
import GalleryCardStyleToggle from './components/GalleryCardStyleToggle.vue'
import { useSettingsStore } from './stores/useSettingsStore'
import { useNotify, NotifyHost } from '../shared/notify'

const { t, locale } = useI18n()
const store = useSettingsStore()
const { notify } = useNotify()

// ─── Motion gate (A4) ───────────────────────────────────────────────────────
// motion-v's own default is `reducedMotion: 'never'`, so the springs below would
// ignore the OS setting completely. `MotionConfig reduced-motion="user"` (template
// root) makes motion-v collapse POSITIONAL keys (y / scale); opacity is not
// positional and would still fade, so `reveal()` also zeroes the transition and
// skips `initial`. Same idiom as LightboxToolbar.vue / PageFilmstrip.vue.
const reduceMotion = useReducedMotion()

interface Reveal {
  initial: false | { opacity: number; y: number }
  animate: { opacity: number; y: number }
  transition: { duration: number } | { type: 'spring'; stiffness: number; damping: number; delay?: number }
}

/** Entrance for a group (one per section) or a panel (one per card).
 *  Everything that animates is routed through here, so no spring can be written
 *  inline and skip the reduced-motion gate. */
function reveal(kind: 'section' | 'panel', delay = 0): Reveal {
  if (reduceMotion.value) {
    return { initial: false, animate: { opacity: 1, y: 0 }, transition: { duration: 0 } }
  }
  const spring = kind === 'section'
    ? { stiffness: 240, damping: 24 }
    : { stiffness: 220, damping: 22 }
  return {
    initial: { opacity: 0, y: kind === 'section' ? 12 : 8 },
    animate: { opacity: 1, y: 0 },
    transition: { type: 'spring', ...spring, delay },
  }
}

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
  // Apply it to THIS page immediately, exactly as the shared AppHeader does.
  // Without this the button only wrote the setting: the page kept its old
  // colours until the next load, so a freshly selected "Light" sat on a dark
  // screen and looked like a control that did nothing.
  document.documentElement.setAttribute('data-theme', theme)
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
  <!-- A4: motion-v defaults to `reducedMotion: "never"`; this is what makes the
       springs below obey the OS setting instead of ignoring it. -->
  <MotionConfig reduced-motion="user" :skip-animations="reduceMotion">
    <div class="st-shell">
      <AppHeader app="mv" brand="#6366f1" />

      <div class="st-settings">
        <!-- ─── APPEARANCE ─── -->
        <motion.section class="st-section" v-bind="reveal('section')">
          <h2 class="st-section-title">{{ t('settings.tabs.appearance') }}</h2>

          <motion.div class="st-card" v-bind="reveal('panel', 0.04)">
            <div class="st-row">
              <span class="st-label" id="st-lang-label">{{ t('settings.language.label') }}</span>
              <div class="st-row-control" role="group" :aria-labelledby="'st-lang-label'">
                <button
                  v-for="lg in ['en', 'ru']" :key="lg" type="button"
                  class="st-btn st-btn-outline st-lang-btn"
                  :class="{ 'st-btn-active': languageChoice === lg }"
                  :aria-pressed="languageChoice === lg ? 'true' : 'false'"
                  @click="onLanguageChange(lg)"
                >
                  {{ t(`settings.language.${lg}`) }}
                </button>
              </div>
            </div>

            <div class="st-row">
              <span class="st-label" id="st-theme-label">{{ t('settings.theme.label') }}</span>
              <div class="st-row-control" role="group" :aria-labelledby="'st-theme-label'">
                <button
                  v-for="th in ['dark', 'light']" :key="th" type="button"
                  class="st-btn st-btn-outline"
                  :class="{ 'st-btn-active': themeChoice === th }"
                  :aria-pressed="themeChoice === th ? 'true' : 'false'"
                  @click="onThemeChange(th)"
                >
                  {{ t(`settings.theme.${th}`) }}
                </button>
              </div>
            </div>

            <div class="st-row">
              <span class="st-label" id="st-effects-label">{{ t('settings.effects.label') }}</span>
              <div class="st-seg" role="group" :aria-labelledby="'st-effects-label'">
                <button
                  v-for="n in [3, 2, 1, 0]" :key="n" type="button"
                  class="st-seg-btn"
                  :class="{ 'st-seg-active': effectsLevelChoice === n }"
                  :data-effects-level="n"
                  :aria-pressed="effectsLevelChoice === n ? 'true' : 'false'"
                  @click="onLevelChange(n)"
                >
                  <span class="st-seg-num">{{ n }}</span>
                  <span class="st-seg-label">{{ t(`portal.setup.level${n}Label`) }}</span>
                </button>
              </div>
            </div>

            <div class="st-row">
              <label class="st-label" for="st-browser-cache">{{ t('settings.browserCache.label') }}</label>
              <SettingsDropdown
                id="st-browser-cache"
                v-model="browserCache"
                :label="t('settings.browserCache.label')"
                :options="[
                  { value: 'default', label: t('settings.browserCache.default') },
                  { value: 'nocache', label: t('settings.browserCache.nocache') },
                ]"
                @change="onBrowserCacheChange"
              />
            </div>
          </motion.div>
        </motion.section>

        <!-- ─── GALLERY ─── -->
        <!-- `show_gallery_tags` (config.py:186) is owned here and nowhere else;
             the control lives in its own child so the key has one writer. -->
        <motion.section class="st-section" v-bind="reveal('section', 0.06)">
          <h2 class="st-section-title">{{ t('settings.tabs.gallery') }}</h2>
          <motion.div class="st-card" v-bind="reveal('panel', 0.08)">
            <GalleryCardStyleToggle />
          </motion.div>
        </motion.section>

        <!-- ─── ACCOUNT ─── -->
        <motion.section class="st-section" v-bind="reveal('section', 0.12)">
          <h2 class="st-section-title">{{ t('settings.tabs.account') }}</h2>

          <motion.div class="st-card" v-bind="reveal('panel', 0.14)">
            <div class="st-row st-row-value">
              <span class="st-label">{{ t('settings.account.usernameLabel') }}</span>
              <span class="st-username">{{ store.username }}</span>
            </div>
          </motion.div>

          <motion.div class="st-card" v-bind="reveal('panel', 0.16)">
            <h3 class="st-card-title">{{ t('settings.account.passwordTitle') }}</h3>
            <div class="st-form">
              <label class="st-field">
                <span class="st-label">{{ t('settings.account.currentPassword') }}</span>
                <input id="st-pw-current" v-model="pwCurrent" type="password" autocomplete="current-password" class="st-input">
              </label>
              <label class="st-field">
                <span class="st-label">{{ t('settings.account.newPassword') }}</span>
                <input id="st-pw-new" v-model="pwNew" type="password" autocomplete="new-password" class="st-input">
              </label>
              <label class="st-field">
                <span class="st-label">{{ t('settings.account.confirmPassword') }}</span>
                <input id="st-pw-confirm" v-model="pwConfirm" type="password" autocomplete="new-password" class="st-input">
              </label>
            </div>
            <div class="st-row st-row-end">
              <button type="button" class="st-btn st-btn-primary st-pw-submit" @click="onChangePassword">
                {{ t('settings.account.changePassword') }}
              </button>
            </div>
          </motion.div>

          <motion.div class="st-card" v-bind="reveal('panel', 0.18)">
            <h3 class="st-card-title">{{ t('settings.account.usernameTitle') }}</h3>
            <div class="st-form st-form-2">
              <label class="st-field">
                <span class="st-label">{{ t('settings.account.newUsername') }}</span>
                <input id="st-username-new" v-model="usernameNew" type="text" autocomplete="username" class="st-input">
              </label>
              <label class="st-field">
                <span class="st-label">{{ t('settings.account.usernamePassword') }}</span>
                <input id="st-username-password" v-model="usernamePassword" type="password" autocomplete="current-password" class="st-input">
              </label>
            </div>
            <div class="st-row st-row-end">
              <button type="button" class="st-btn st-btn-primary" @click="onChangeUsername">
                {{ t('settings.account.changeUsername') }}
              </button>
            </div>
          </motion.div>

          <motion.div class="st-card" v-bind="reveal('panel', 0.20)">
            <h3 class="st-card-title">{{ t('settings.2fa.title') }}</h3>

            <template v-if="!twofaEnabled && !twofaSetupData && !twofaDisabling">
              <div class="st-row st-2fa-row">
                <span class="st-2fa-status">{{ t('settings.2fa.disabled') }}</span>
                <button type="button" class="st-btn st-btn-primary" :disabled="twofaBusy" @click="onEnable2fa">
                  {{ t('settings.2fa.enable') }}
                </button>
              </div>
            </template>

            <template v-else-if="twofaSetupData">
              <div class="st-2fa-qr" v-html="twofaSetupData.qr_svg"></div>
              <div class="st-hint">{{ t('settings.2fa.scanQr') }}</div>
              <div class="st-row st-row-stack">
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
              <div class="st-row st-row-stack">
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
              <div class="st-row st-2fa-row">
                <span class="st-2fa-status">{{ t('settings.2fa.enabled') }}</span>
                <button type="button" class="st-btn st-btn-outline" :disabled="twofaBusy" @click="startDisable2fa">
                  {{ t('settings.2fa.disable') }}
                </button>
              </div>
            </template>
          </motion.div>
        </motion.section>

        <NotifyHost />
      </div>
    </div>
  </MotionConfig>
</template>

<style scoped>
/* ============================================================================
   Settings — one column of labelled groups.
   A group is a heading plus one card; a card is a stack of label/control rows
   separated by a hairline. No decorative copy, no atmospheric layers: the page
   only states what can be changed and shows its current value.
   Spacing ladder: 8 / 12 / 16 / 24 / 32.
   ========================================================================== */

/* ---------- tokens (this build's own :root, see settings/style.css) ---------- */
.st-settings {
  --st-bg: var(--bg, #121212);
  --st-surface: var(--surface, #1e1e1e);
  --st-surface2: var(--surface2, #2a2a2a);
  --st-text: var(--text, #e0e0e0);
  --st-text2: var(--text2, #999);
  --st-accent: var(--accent, #64b5f6);
  --st-border: var(--border, #333);
  --st-danger: var(--danger, #ef5350);
  font-family: var(--font, 'Medeo Sans', sans-serif);
  color: var(--st-text);
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  padding: 32px 24px 48px;
  display: flex;
  flex-direction: column;
  gap: 32px;
}

/* ---------- shell ---------- */
.st-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--st-bg);
}

/* ---------- group ---------- */
.st-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.st-section-title {
  margin: 0;
  padding: 0 2px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--st-text2);
}

/* ---------- card: the only surface on the page ---------- */
.st-card {
  position: relative;
  background: var(--st-surface);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
  padding: 4px 16px;
  min-width: 0;
}

.st-card-title {
  margin: 12px 0 12px;
  font-size: 14px;
  font-weight: 600;
  color: var(--st-text);
}

/* ---------- row: label left, control right, hairline between ---------- */
.st-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  padding: 12px 0;
  min-width: 0;
}

.st-row + .st-row,
.st-form + .st-row,
.st-card-title + .st-row {
  border-top: 1px solid color-mix(in srgb, var(--st-border) 60%, transparent);
}

/* A control that must take the full width sits under its label. */
.st-row-stack {
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}

.st-row-end {
  grid-template-columns: minmax(0, 1fr);
  justify-items: end;
  border-top: 0;
  padding-top: 0;
}

.st-row-control {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

/* ---------- labels ---------- */
.st-label {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--st-text);
  min-width: 0;
}

.st-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--st-text2);
}

/* ---------- inputs ---------- */
.st-input {
  width: 100%;
  min-height: 40px;
  background: var(--st-bg);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
  color: var(--st-text);
  font: inherit;
  font-size: 14px;
  padding: 8px 10px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.st-input:focus-visible {
  outline: none;
  border-color: var(--st-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--st-accent) 22%, transparent);
}

.st-input:disabled { opacity: 0.6; cursor: not-allowed; }

.st-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.st-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  padding-bottom: 12px;
}

/* ---------- buttons ---------- */
.st-btn {
  appearance: none;
  min-height: 36px;
  border-radius: var(--radius, 8px);
  border: 1px solid transparent;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  padding: 8px 14px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.st-btn:disabled { opacity: 0.55; cursor: not-allowed; }

.st-btn-primary {
  background: var(--st-accent);
  color: #0a0a0a;
}

.st-btn-primary:hover:not(:disabled) { filter: brightness(1.08); }

.st-btn-outline {
  background: transparent;
  border-color: var(--st-border);
  color: var(--st-text);
}

.st-btn-outline:hover:not(:disabled) {
  border-color: var(--st-accent);
  color: var(--st-accent);
}

.st-btn-outline.st-btn-active {
  border-color: var(--st-accent);
  color: var(--st-accent);
  background: color-mix(in srgb, var(--st-accent) 12%, transparent);
}

/* ---------- segmented control (effects level) ---------- */
.st-seg {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 3px;
  background: var(--st-surface2);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
  min-width: 0;
}

.st-seg-btn {
  appearance: none;
  flex: 1 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: calc(var(--radius, 8px) - 3px);
  background: transparent;
  color: var(--st-text2);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.st-seg-btn:hover:not(.st-seg-active) { color: var(--st-text); }

.st-seg-btn.st-seg-active {
  background: color-mix(in srgb, var(--st-accent) 12%, transparent);
  border-color: var(--st-accent);
  color: var(--st-accent);
}

.st-seg-num {
  font-variant-numeric: tabular-nums;
  opacity: 0.7;
}

/* ---------- account ---------- */
.st-username {
  font-size: 14px;
  font-weight: 600;
  text-align: right;
  overflow-wrap: anywhere;
}

/* ---------- 2FA ---------- */
.st-2fa-status { font-size: 14px; color: var(--st-text2); }

.st-2fa-qr {
  margin: 0 0 12px;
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
  margin: 8px 0 12px;
}

.st-2fa-code {
  font-family: var(--font-mono, monospace);
  font-size: 13px;
  padding: 6px 10px;
  background: var(--st-surface2);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
}

/* ---------- narrow screens ---------- */
@media (max-width: 560px) {
  .st-settings {
    padding: 20px 12px 40px;
    gap: 24px;
  }

  .st-card { padding: 4px 12px; }

  /* Label above its control: nothing can be squeezed out of the row. */
  .st-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    padding: 12px 0;
  }

  /* A read-only value stays on its label's line: stacking it would put a lone
     word under a lone word. */
  .st-row-value {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 16px;
  }

  .st-row-end { justify-items: stretch; }

  /* The shared AppHeader's buttons are 36×32; on a phone the page's three
     chrome controls are the only targets above the fold, so they get the
     44×44 floor. :deep() because the header is another component's markup. */
  :deep(.app-header .app-btn) {
    min-width: 44px;
    min-height: 44px;
    height: 44px;
  }

  /* Effects: 2×2 instead of one line of four. */
  .st-seg {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .st-btn,
  .st-seg-btn { min-height: 44px; }

  .st-input { min-height: 44px; }
}

/* ---------- reduced motion ----------
   Every animated declaration above must appear here; the motion-v springs are
   gated in `reveal()` + the MotionConfig at the top of the template. */
@media (prefers-reduced-motion: reduce) {
  .st-btn { transition: none; }
  .st-seg-btn { transition: none; }
  .st-input { transition: none; }
}
</style>

<style>
/* Regression fix (dropdown clipping): the panel keeps its own bounds for the
   rounded corners, but the open SettingsDropdown listbox must paint outside it.
   `.st-dd-menu` lives in the child component, so this block is intentionally
   unscoped. While the menu is in the DOM, :has() lifts the clipping. */
.st-card:has(.st-dd-menu) {
  overflow: visible;
  z-index: 5;
}
</style>
