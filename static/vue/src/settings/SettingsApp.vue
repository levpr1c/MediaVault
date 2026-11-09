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
// motion-v's own default is `reducedMotion: 'never'`, so the eleven springs this
// file used to hardcode ignored the OS setting completely. `MotionConfig
// reduced-motion="user"` (template root) makes motion-v collapse POSITIONAL keys
// (y / scale); opacity is not positional and would still fade, so `reveal()`
// below also zeroes the transition and skips `initial`. Same idiom as
// LightboxToolbar.vue / PageFilmstrip.vue.
const reduceMotion = useReducedMotion()

interface Reveal {
  initial: false | { opacity: number; y: number }
  animate: { opacity: number; y: number }
  transition: { duration: number } | { type: 'spring'; stiffness: number; damping: number; delay?: number }
}

/** Entrance for a section (y 20, 240/24) or a card (y 14, 220/22).
 *  Delays are the hand-tuned cascade the restyle shipped with — kept as-is. */
function reveal(kind: 'section' | 'card', delay = 0): Reveal {
  if (reduceMotion.value) {
    return { initial: false, animate: { opacity: 1, y: 0 }, transition: { duration: 0 } }
  }
  const spring = kind === 'section'
    ? { stiffness: 240, damping: 24 }
    : { stiffness: 220, damping: 22 }
  return {
    initial: { opacity: 0, y: kind === 'section' ? 20 : 14 },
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
       eleven springs above obey the OS setting instead of ignoring it. -->
  <MotionConfig reduced-motion="user" :skip-animations="reduceMotion">
    <div class="st-shell">
      <!-- Общий хедер (D2): единый AppHeader как в Admin/MV/CM -->
      <AppHeader app="mv" brand="#6366f1" />

      <div class="st-settings">
        <!-- Blob atmospheric background -->
        <div class="st-bg" aria-hidden="true">
          <div class="st-blob st-blob--a" />
          <div class="st-blob st-blob--b" />
        </div>

        <!-- ─── APPEARANCE SECTION ─── -->
        <motion.section
          class="st-section"
          :style="{ '--sec-accent': 'var(--accent-settings, #38bdf8)' }"
          v-bind="reveal('section')"
        >
          <div class="st-section-head">
            <span class="st-section-dot" />
            <h2 class="st-section-title">{{ t('settings.tabs.appearance') }}</h2>
          </div>

          <motion.div
            class="st-card"
            v-bind="reveal('card', 0.05)"
          >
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
          </motion.div>

          <motion.div
            class="st-card"
            v-bind="reveal('card', 0.10)"
          >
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
          </motion.div>

          <motion.div
            class="st-card"
            v-bind="reveal('card', 0.15)"
          >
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
          </motion.div>

          <motion.div
            class="st-card"
            v-bind="reveal('card', 0.20)"
          >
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
          </motion.div>
        </motion.section>

        <!-- ─── GALLERY CARD STYLE (Todo 25) ─── -->
        <!-- Owns the pre-existing `show_gallery_tags` key (config.py:186). It is a
             CHILD, not another inline card body: this file is already 848 lines and
             the control owns its own wrapping, its own labels and its own write
             path. Deliberately NOT in the gallery toolbar — the toolbar's "card
             style" is the store `layout`, a different setting. -->
        <motion.div
          class="st-card"
          v-bind="reveal('card', 0.175)"
        >
          <GalleryCardStyleToggle />
        </motion.div>

        <!-- ─── ACCOUNT SECTION ─── -->
        <motion.section
          class="st-section"
          :style="{ '--sec-accent': 'var(--accent-account, #6366f1)' }"
          v-bind="reveal('section', 0.12)"
        >
          <div class="st-section-head">
            <span class="st-section-dot" />
            <h2 class="st-section-title">{{ t('settings.tabs.account') }}</h2>
          </div>

          <motion.div
            class="st-card"
            v-bind="reveal('card', 0.18)"
          >
            <div class="st-card-title">{{ t('settings.account.usernameLabel') }}</div>
            <div class="st-row st-row-between">
              <span class="st-username">{{ store.username }}</span>
            </div>
          </motion.div>

          <div class="st-grid-2">
            <motion.div
              class="st-card"
              v-bind="reveal('card', 0.23)"
            >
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
            </motion.div>

            <motion.div
              class="st-card"
              v-bind="reveal('card', 0.28)"
            >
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
            </motion.div>
          </div>

          <motion.div
            class="st-card"
            v-bind="reveal('card', 0.33)"
          >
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
          </motion.div>
        </motion.section>

        <NotifyHost />
      </div>
    </div>
  </MotionConfig>
</template>

<style scoped>
/* ============================================================================
   Settings — M3 Prismatic Restyle
   Two-column color-accented sections (Appearance sky on the left,
   Account indigo on the right; collapses to one column on narrow screens),
   blob atmosphere anchoring the whole content block, M3 tonal cards,
   spring motion-v animations. All .st-* selectors preserved for tests.
   ========================================================================== */

/* ---------- M3 color tokens ---------- */
.st-settings {
  --st-bg: var(--bg, #121212);
  --st-surface: var(--surface, #1e1e1e);
  --st-surface2: var(--surface2, #2a2a2a);
  --st-surface-high: var(--surface3, #383838);
  --st-text: var(--text, #e0e0e0);
  --st-text2: var(--text2, #999);
  --st-accent: var(--accent, #64b5f6);
  --st-border: var(--border, #333);
  --st-danger: var(--danger, #ef5350);
  --st-success: var(--success, #66bb6a);
  --st-accent-glow: var(--accent-glow, rgba(100, 181, 246, 0.12));
  /* M3 Prismatic — per-section accents */
  --accent-settings: #38bdf8;
  --accent-settings-container: rgba(56, 189, 248, 0.14);
  --accent-account: #6366f1;
  --accent-account-container: rgba(99, 102, 241, 0.14);
  font-family: var(--font, 'Medeo Sans', sans-serif);
  color: var(--st-text);
  max-width: 1080px;
  margin: 0 auto;
  padding: 20px 16px 48px;
  position: relative;
  /* Two-column: Appearance (left) | Account (right), collapses to one column */
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 28px 28px;
  align-items: start;
}

@media (max-width: 920px) {
  .st-settings {
    grid-template-columns: 1fr;
  }
}

[data-theme="light"] .st-settings {
  --accent-settings: #0284c7;
  --accent-settings-container: rgba(2, 132, 199, 0.10);
  --accent-account: #5558e0;
  --accent-account-container: rgba(85, 88, 224, 0.10);
}

/* ---------- shell ---------- */
.st-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--st-bg);
}

/* Regression fix (S1 follow-up): .st-bg is position:fixed + opaque and paints
   over the static AppHeader (positioned z-index:0 wins over normal flow).
   Lift the shared header above the bg layer — same layer as .st-section (2). */
.st-shell > .app-header {
  position: relative;
  z-index: 2;
}

/* ---------- atmospheric background: blobs (frame the whole content block) ---------- */
.st-bg {
  position: fixed;
  inset: 0;
  z-index: 0; /* above shell flat bg, below .st-section (z-index:2) content */
  overflow: hidden;
  background: var(--st-bg);
  transition: background-color 0.35s;
  pointer-events: none;
}
.st-blob {
  position: absolute;
  border-radius: 50%;
  filter: blur(96px);
  will-change: transform;
}
.st-blob--a {
  width: 520px;
  height: 520px;
  left: -160px;
  top: -40px;
  opacity: 0.38;
  background: radial-gradient(circle at 35% 35%, var(--accent-settings, #38bdf8), transparent 70%);
  animation: stDriftA 18s ease-in-out infinite alternate;
}
.st-blob--b {
  width: 480px;
  height: 480px;
  right: -140px;
  bottom: -120px;
  opacity: 0.28;
  background: radial-gradient(circle at 60% 40%, var(--accent-account, #6366f1), transparent 70%);
  animation: stDriftB 22s ease-in-out infinite alternate;
}
@keyframes stDriftA {
  to { transform: translate(80px, 50px) scale(1.1); }
}
@keyframes stDriftB {
  to { transform: translate(-70px, -60px) scale(1.08); }
}
[data-theme="light"] .st-blob {
  opacity: 0.20;
}

/* ---------- section (replaces tab pane) ---------- */
.st-section {
  margin-bottom: 32px;
  position: relative;
  z-index: 2;
}
.st-section-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 18px;
}
.st-section-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--sec-accent);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--sec-accent, #38bdf8) 14%, transparent);
}
.st-section-title {
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 11px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--sec-accent);
  white-space: nowrap;
}

/* ---------- card: M3 tonal surface ---------- */
.st-card {
  position: relative;
  overflow: hidden;
  background: var(--st-surface);
  border: 1px solid var(--st-border);
  border-radius: 20px;
  padding: 18px 20px;
  margin-bottom: 14px;
  transition: border-color 0.3s var(--ease-out, cubic-bezier(0.22,1,0.36,1)),
              box-shadow 0.3s var(--ease-out, cubic-bezier(0.22,1,0.36,1));
}
.st-card:hover {
  border-color: color-mix(in srgb, var(--sec-accent, #38bdf8) 18%, transparent);
  box-shadow: 0 2px 12px color-mix(in srgb, var(--sec-accent, #38bdf8) 10%, transparent);
}
/* corner highlight on hover */
.st-card::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  background:
    radial-gradient(ellipse 120px 80px at 8% 8%, color-mix(in srgb, var(--sec-accent, #38bdf8) 16%, transparent), transparent 70%),
    radial-gradient(ellipse 90px 70px at 92% 92%, color-mix(in srgb, var(--sec-accent, #38bdf8) 10%, transparent), transparent 70%);
  opacity: 0;
  transition: opacity 0.35s;
  z-index: 1;
}
.st-card:hover::before {
  opacity: 1;
}

.st-card-title {
  font-family: var(--font-display);
  font-weight: 600;
  font-size: 14px;
  letter-spacing: 0.01em;
  margin-bottom: 12px;
  display: block;
  align-items: center;
  gap: 8px;
  position: relative;
  z-index: 2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---------- layout helpers ---------- */
.st-row { display: flex; align-items: center; gap: 10px; position: relative; z-index: 2; }
.st-row-wrap { flex-wrap: wrap; }
.st-row-between { justify-content: space-between; }
.st-row-end { justify-content: flex-end; margin-top: 4px; }

/* ---------- labels & hints ---------- */
.st-label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 6px;
  color: var(--st-text);
  position: relative;
  z-index: 2;
  white-space: nowrap;
}
.st-hint { font-size: 12px; color: var(--st-text2); margin-top: 2px; position: relative; z-index: 2; }

/* ---------- inputs ---------- */
.st-input {
  width: 100%;
  background: var(--st-bg);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
  color: var(--st-text);
  font: inherit;
  font-size: 13px;
  padding: 8px 10px;
  transition: border-color 0.2s, box-shadow 0.2s;
  position: relative;
  z-index: 2;
}
.st-input:focus-visible {
  outline: none;
  border-color: var(--sec-accent, var(--st-accent));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--sec-accent, var(--st-accent, #38bdf8)) 18%, transparent);
}
.st-input:disabled { opacity: 0.6; cursor: not-allowed; }
.st-select { width: 100%; }
.st-field { margin-bottom: 12px; position: relative; z-index: 2; }

/* ---------- buttons ---------- */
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
  position: relative;
  z-index: 2;
  transition: background 0.2s, border-color 0.2s, color 0.2s;
}
.st-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.st-btn-primary {
  background: var(--sec-accent, var(--st-accent));
  color: #0a0a0a;
}
.st-btn-primary:hover:not(:disabled) { filter: brightness(1.1); }
.st-btn-outline {
  background: transparent;
  border-color: var(--st-border);
  color: var(--st-text);
}
.st-btn-outline:hover:not(:disabled) {
  border-color: var(--sec-accent, var(--st-accent));
  color: var(--sec-accent, var(--st-accent));
}
.st-btn-outline.st-btn-active {
  border-color: var(--sec-accent, var(--st-accent));
  color: var(--sec-accent, var(--st-accent));
  background: color-mix(in srgb, var(--sec-accent, var(--st-accent, #38bdf8)) 14%, transparent);
}

/* ---------- segmented control (effects level) ---------- */
.st-seg {
  display: inline-flex;
  gap: 2px;
  margin-top: 10px;
  padding: 3px;
  background: var(--st-surface2);
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
  position: relative;
  z-index: 2;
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
  transition: background 0.2s, color 0.2s, border-color 0.2s;
}
.st-seg-btn:hover:not(.st-seg-active) { color: var(--st-text); }
.st-seg-btn.st-seg-active {
  background: color-mix(in srgb, var(--sec-accent, var(--st-accent, #38bdf8)) 14%, transparent);
  border-color: var(--sec-accent, var(--st-accent));
  color: var(--sec-accent, var(--st-accent));
}
.st-seg-num { min-width: 14px; text-align: center; font-variant-numeric: tabular-nums; }

/* ---------- account-specific ---------- */
.st-username { font-size: 14px; font-weight: 600; position: relative; z-index: 2; }

/* ---------- 2FA ---------- */
.st-2fa-row { margin-top: 10px; }
.st-2fa-status { font-size: 13px; color: var(--st-text2); }
.st-2fa-qr {
  margin: 10px 0;
  padding: 10px;
  background: #fff;
  border-radius: var(--radius, 8px);
  display: inline-block;
  position: relative;
  z-index: 2;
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

/* ---------- 2-column sub-grid (account password + username) ---------- */
.st-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 560px) {
  .st-grid-2 {
    grid-template-columns: 1fr;
  }
}

/* ---------- reduced motion ----------
   Every animated declaration above must appear here: `.st-bg` cross-fades the
   canvas on theme switch and `.st-card::before` fades the corner highlight —
   both shipped ungated until 2026-11-09. The eleven motion-v springs are gated
   in `reveal()` + the `MotionConfig` at the top of the template, not here. */
@media (prefers-reduced-motion: reduce) {
  .st-blob { animation: none; }
  .st-bg { transition: none; }
  .st-card { transition: none; }
  .st-card::before { transition: none; }
  .st-btn { transition: none; }
  .st-seg-btn { transition: none; }
  .st-input { transition: none; }
}
</style>

<style>
/* Regression fix (dropdown clipping): .st-card keeps overflow:hidden for
   rounded corners, but that clips the open SettingsDropdown listbox
   (.st-dd-menu lives inside the child component, so this block is
   intentionally unscoped). While the menu is in the DOM, :has() lifts the
   clipping and raises card + section above neighbours so the menu paints
   fully and stays clickable. Closed state is untouched. */
.st-card:has(.st-dd-menu) {
  overflow: visible;
  z-index: 5;
}
.st-section:has(.st-dd-menu) {
  z-index: 5;
}
</style>
