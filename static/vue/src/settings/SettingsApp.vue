<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { MotionConfig, motion, useReducedMotion } from 'motion-v'
import AppHeader from '../shared/AppHeader.vue'
import SettingsDropdown from './SettingsDropdown.vue'
import GalleryCardStyleToggle from './components/GalleryCardStyleToggle.vue'
import { useSettingsStore } from './stores/useSettingsStore'
import { useNotify, NotifyHost } from '../shared/notify'
import { useMediaQuery } from '../composables/useMediaQuery'

const { t, locale } = useI18n()
const store = useSettingsStore()
const { notify } = useNotify()

// ─── Layout: one column on a phone, two on a desktop ────────────────────────
// Which group sits in which column is decided in the template (two `st-col`
// wrappers in DOM order: appearance + gallery, then account), so the reading
// order is the same at every width and no CSS placement has to be undone on a
// phone. This flag only supplies the track LIST, which is why it lives here and
// not in a media query: a test can read the real value off the element.
const twoColumns = useMediaQuery('(min-width: 900px)', true)

const layoutStyle = computed<Record<string, string>>(() => ({
  gridTemplateColumns: twoColumns.value ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
}))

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
      <!-- The ground: one static plate under everything (solid --bg, a brand-blue
           haze at the top, and in dark a corner vignette). No image file, no
           filter, no backdrop-filter, nothing moves — so it needs no
           reduced-motion branch. It sits at z-index -1, which is why `.st-shell`
           itself must stay unpainted. -->
      <div class="st-ground" aria-hidden="true" />

      <AppHeader app="mv" brand="#6366f1" />

      <div
        class="st-settings"
        :data-layout="twoColumns ? 'columns' : 'single'"
        :style="layoutStyle"
      >
        <div class="st-col">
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

              <div class="st-row st-row-effects">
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
        </div>

        <div class="st-col">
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
                <label class="st-field st-field-span">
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
        </div>

        <NotifyHost />
      </div>
    </div>
  </MotionConfig>
</template>

<style scoped>
/* ============================================================================
   Settings — one page, one reading order, two columns on a desktop.
   A group is a heading plus its cards; a card is a stack of label/control rows
   separated by a hairline. The page only states what can be changed and shows
   its current value. The one atmosphere is `st-ground`, a static plate.
   Phone: still ONE column and 32px gaps (the 44px targets live in the ≤560
   block); desktop (≥900px): two tracks, appearance+gallery | account.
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
  display: grid;
  grid-template-columns: minmax(0, 1fr); /* one track until the layout flag says twice */
  align-items: start;
  gap: 32px;
}

/* ---------- shell ---------- */
.st-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  /* Deliberately unpainted: `.st-ground` is the plate and it sits at z-index -1,
     so an opaque shell here would hide it. The canvas behind it is `html`'s
     `--bg` (settings/style.css), not `body`'s. */
  background: transparent;
}

/* ---------- ground: one static plate, nothing moves ----------
   Same idea as the gallery's ground (mediavault/views/gallery/ui/GalleryBackground):
   a solid token colour, one soft gradient, no image, no `filter`, no
   `backdrop-filter`, no transition. It is fixed so the plate does not scroll
   with the column and the page never looks like it ran out of background. */
.st-ground {
  position: fixed;
  inset: 0;
  z-index: -1;
  background-color: var(--bg, #121212);
  /* Layer 1: the product's own accent as a haze above the fold — the page's only
     colour, and the same blue the cards already use. Layer 2: a corner vignette,
     which lifts the 1px card hairline instead of thinning it: #333 on #121212 is
     1.48:1, and 1.58:1 where the vignette reaches its 50 % black at the corners.
     Both layers fade out well before the section labels, so no text sits on the
     tint (the accent peaks behind the 56px header). */
  background-image:
    radial-gradient(88% 56% at 50% -6%, color-mix(in srgb, var(--accent, #64b5f6) 27%, transparent), transparent 72%),
    radial-gradient(118% 92% at 50% 26%, transparent 36%, rgba(0, 0, 0, 0.5) 100%);
}

/* Light: the haze only. Light `--surface` is #ffffff on a #f5f5f5 ground and its
   hairline is already the thin one (1.25:1) — a vignette there would darken the
   ground toward #ddd and erase the card edge, which is the only edge cards have. */
[data-theme='light'] .st-ground {
  background-image:
    radial-gradient(88% 56% at 50% -6%, color-mix(in srgb, var(--accent, #64b5f6) 12%, transparent), transparent 74%);
}

/* ---------- desktop: two tracks ----------
   The track LIST is inline (`layoutStyle` in the script) so the component, not a
   stylesheet, is the thing a test reads. The width is here: two 472px columns at
   1440 instead of one 672px strip, and 32px of side padding instead of 24. */
.st-settings[data-layout='columns'] {
  max-width: 1040px;
  padding-inline: 32px;
}

/* A column is a stack of groups — wrappers rather than `grid-row: span 2`,
   because a spanning item stretches the row it shares and would push the Gallery
   group away from Appearance.

   WHICH GROUP GOES WHERE IS SETTLED BY MEASUREMENT, not taste. At 1440×900 the
   groups are appearance 328, gallery 125, account 688. Appearance + gallery on
   the left against account on the right is 485 / 688 — the CLOSEST the three can
   get, because the only other assignments are [appearance] | [gallery + account]
   = 328 / 845 and [appearance + account] | [gallery] = 1048 / 125 (which also
   breaks the reading order). The left column therefore ends ~200px higher than
   the right, and that is the floor: no group is split across columns, no card is
   stretched and no filler is added to close it. */
.st-col {
  display: flex;
  flex-direction: column;
  gap: 32px;
  min-width: 0;
}

/* The four-step effects segment is ~430px wide unbroken. In a 472px column it
   cannot share a line with its label without either shaving the label or
   scrolling the page sideways, so on a desktop it takes its own full-width band
   and wraps inside it (the same thing the ≤560 block does, one control at a time). */
.st-settings[data-layout='columns'] .st-row-effects {
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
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

/* In a two-column layout a form gets ~440px of card, so `auto-fit` seats two
   fields per row and the third one lands alone at HALF width — a hole beside it,
   which reads as a layout mistake rather than a wrap. A lone field therefore
   takes the whole row: the pair stays on top, `Confirm new password` finishes
   the block at full width, and the "Change username" pair keeps the same two
   tracks. Wide single-column layouts (561–899px) keep their three-across form
   untouched, and below 560px the form is one track anyway, where this is a
   no-op. `.st-form-2` never has a third field, so it needs no span.

   WHY NOT ONE FULL-WIDTH FIELD PER ROW? Measured at 1440×900 on the same
   revision: stacking all three takes the account column 688 → 846 and the page
   768 → 926, so the 2FA card falls below the fold at 1440×900 and the column
   imbalance goes 203 → 361. Spanning the lone field keeps the page inside the
   viewport and leaves every field a usable 213px on the top row. */
.st-settings[data-layout='columns'] .st-field-span {
  grid-column: 1 / -1;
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

  /* The group-to-group gap on a phone is the 24px it always was: the columns
     just stop being columns and stack, so the two `st-col` gaps have to match. */
  .st-col { gap: 24px; }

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
