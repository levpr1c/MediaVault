<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { AnimatePresence, motion, MotionConfig } from 'motion-v'
import {
  PhArrowLeft,
  PhArrowRight,
  PhCaretDown,
  PhEye,
  PhEyeSlash,
} from '@phosphor-icons/vue'
import PortalBackground from './PortalBackground.vue'
import BrandWordmark from '../shared/BrandWordmark.vue'

/**
 * SetupApp — мастер первого запуска (portal bundle, 3 шага).
 * Контракт POST /setup (misc.py): {username, password, deployment, media_dir?,
 * theme?, effects_level?, lang?, credentials?} → {ok:true, redirect:'/login'}
 * | 400 {error: invalid_input | username_taken} | 404 {error: already_setup}.
 * Валидация сервера: username непустой (strip().lower()), password ≥ 8,
 * deployment default 'personal'. Схема credentials (misc.py): rule34 [uid,key] ·
 * danbooru [login,key] · nhentai [key] · ehentai [key] · joyreactor
 * [username,password].
 *
 * Макет (D5): ОДНА карточка 880px на всю ширину — правая панель «Что вы
 * получите» удалена, вместо неё в шапке инфо-зона «зачем и почему»
 * (.setup-info-zone): пустая по умолчанию, наполняется при hover/focus на
 * целевых элементах (data-help). Шаг 2 — три секции: режим развёртывания
 * (радио-карточки), оформление (тема | язык, live-применение),
 * производительность (сегменты уровня 3|2|1|0). Шаг 3 —
 * mediaDir слева | rule34+danbooru всегда видимы справа, «Другие источники»
 * (nhentai/ehentai/joyreactor) раскрываются аккордеоном (.portal-collapse.open,
 * тело всегда в DOM — CSS grid-rows 0fr→1fr). Переходы между шагами
 * направленные: <AnimatePresence mode="wait"> + motion.div с :key="step".
 */

const { locale, t } = useI18n()

type CredentialsMap = Record<
  string,
  Record<string, string>
>

const STEPS = ['account', 'deployment', 'media'] as const
type Step = (typeof STEPS)[number]
type StepDirection = 'forward' | 'backward'

/** Задержка перед авто-редиректом после успешного POST /setup (спека E1). */
const SUCCESS_REDIRECT_MS = 600

const stepIndex = ref(0)
const step = computed<Step>(() => STEPS[stepIndex.value] ?? 'account')

/** Направление последнего перехода — им же анимируется exit старого шага. */
const direction = ref<StepDirection>('forward')

const stepMotion = computed(() => {
  const fromRight = direction.value === 'forward'
  return {
    initial: fromRight ? { opacity: 0, x: 56 } : { opacity: 0, x: -56 },
    animate: { opacity: 1, x: 0 },
    exit: fromRight ? { opacity: 0, x: -56 } : { opacity: 0, x: 56 },
  }
})

/** Уровень эффектов по умолчанию: с <html data-effects-level>, иначе 3. */
function initialEffectsLevel(): number {
  const raw = document.documentElement.dataset.effectsLevel
  const n = raw === undefined ? NaN : Number(raw)
  return Number.isInteger(n) && n >= 0 && n <= 3 ? n : 3
}

const form = reactive({
  username: '',
  password: '',
  confirmPassword: '',
  deployment: 'personal' as 'personal' | 'public',
  mediaDir: '',
  theme: (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark') as
    | 'dark'
    | 'light',
  effectsLevel: initialEffectsLevel(),
  lang: (locale.value === 'ru' ? 'ru' : 'en') as 'en' | 'ru',
})
const credentials = reactive<CredentialsMap>({
  rule34: { uid: '', key: '' },
  danbooru: { login: '', key: '' },
  nhentai: { key: '' },
  ehentai: { key: '' },
  joyreactor: { username: '', password: '' },
})
const otherSourcesOpen = ref(false)
const error = ref('')
const loading = ref(false)
const showPassword = ref(false)
const success = ref(false)

/** Ключ активного хелпа инфо-зоны (суффикс после 'help' в i18n), null — пусто. */
const activeHelpKey = ref<string | null>(null)

/** Динамический подзаголовок по текущему шагу. */
const subByStep = computed(() => t(`portal.setup.subStep${stepIndex.value + 1}`))

/** Текст инфо-зоны: пусто по умолчанию, наполняется при hover/focus на цели. */
const helpText = computed(() =>
  activeHelpKey.value ? t(`portal.setup.help${activeHelpKey.value}`) : '',
)

/** Источники за аккордеоном «Другие источники» (rule34/danbooru видны всегда). */
const OTHER_SOURCES = ['nhentai', 'ehentai', 'joyreactor'] as const

/** Уровни эффектов сегментного контрола (3|2|1|0). */
const LEVELS = [3, 2, 1, 0] as const

const usernameValid = computed(() => form.username.trim().length > 0)
/** Минимальная длина пароля: контракт misc.py — len(password) < 8 → 400 invalid_input. */
const MIN_PASSWORD_LENGTH = 8
const passwordValid = computed(() => form.password.length >= MIN_PASSWORD_LENGTH)
const passwordMatches = computed(() => form.confirmPassword === form.password)
const accountValid = computed(() => usernameValid.value && passwordValid.value && passwordMatches.value)

function validateAccount(): boolean {
  error.value = ''
  if (!usernameValid.value) {
    error.value = t('portal.setup.usernameRequired')
    return false
  }
  if (!passwordValid.value) {
    error.value = t('portal.setup.passwordTooShort')
    return false
  }
  if (!passwordMatches.value) {
    error.value = t('portal.setup.passwordMismatch')
    return false
  }
  return true
}

// ─── Инфо-зона «зачем и почему» ───────────────────────────────────────────────
// Мышь: per-element mouseenter/mouseleave на целях с data-help. Фокус: один
// делегированный focusin/focusout на карточке (события всплывают) + проверка
// relatedTarget, чтобы blur на элемент без data-help очищал зону.

function showHelp(key: string): void {
  activeHelpKey.value = key
}

function onMouseLeave(e: MouseEvent): void {
  // Курсор перешёл на другую цель с data-help — её mouseenter установит свою
  // подсказку; очищаем только когда цель ухода без data-help.
  const next = e.relatedTarget as HTMLElement | null
  if (next && next.closest?.('[data-help]')) return
  activeHelpKey.value = null
}

function onFocusIn(e: FocusEvent): void {
  const el = e.target as HTMLElement
  const key = el.closest?.('[data-help]')?.getAttribute('data-help') ?? null
  if (key) activeHelpKey.value = key
}

function onFocusOut(e: FocusEvent): void {
  const current = e.target as HTMLElement
  const next = e.relatedTarget as HTMLElement | null
  if (next && current.contains(next)) return
  const currentKey = current.closest?.('[data-help]')?.getAttribute('data-help') ?? null
  const nextKey = next?.closest?.('[data-help]')?.getAttribute('data-help') ?? null
  if (currentKey && nextKey !== currentKey) activeHelpKey.value = nextKey ?? null
}

function nextStep(): void {
  if (step.value === 'account' && !validateAccount()) return
  error.value = ''
  activeHelpKey.value = null
  direction.value = 'forward'
  stepIndex.value = Math.min(stepIndex.value + 1, STEPS.length - 1)
}

function prevStep(): void {
  error.value = ''
  activeHelpKey.value = null
  direction.value = 'backward'
  stepIndex.value = Math.max(stepIndex.value - 1, 0)
}

/** Кнопка «Вперёд» в нижней навигации: на последнем шаге — завершение. */
function onForward(): void {
  if (step.value === 'media') void finish()
  else nextStep()
}

const forwardDisabled = computed(() =>
  loading.value || (step.value === 'account' && !accountValid.value),
)

// ─── Live-применение оформления (тема/язык/уровень эффектов) ─────────────────
const THEME_KEY = 'mv-theme'

/** Тема: атрибут <html> + localStorage + POST /api/theme (fire-and-forget). */
function applyTheme(theme: 'dark' | 'light'): void {
  form.theme = theme
  document.documentElement.dataset.theme = theme
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    // localStorage недоступен (приватный режим) — атрибут уже применён
  }
  void fetch('/api/theme', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme }),
  }).catch(() => {
    /* fire-and-forget: сбой сохранения темы не блокирует переключение */
  })
}

/** Язык: vue-i18n locale + localStorage + cookie mediavault_lang + CustomEvent. */
function applyLang(lang: 'en' | 'ru'): void {
  form.lang = lang
  locale.value = lang
  document.documentElement.lang = lang
  try {
    localStorage.setItem('mediavault_lang', lang)
  } catch {
    // localStorage недоступен (приватный режим) — cookie всё равно работает
  }
  document.cookie = `mediavault_lang=${lang};path=/;max-age=31536000`
  document.dispatchEvent(new CustomEvent('languageChanged', { detail: { lang } }))
}

/** Уровень эффектов: атрибуты <html> для level-CSS (style.css/base.css). */
function applyLevel(level: number): void {
  form.effectsLevel = level
  document.documentElement.dataset.effectsLevel = String(level)
  document.documentElement.dataset.threeBg = level >= 3 ? '1' : '0'
  if (level <= 1) document.documentElement.dataset.noEffects = ''
  else delete document.documentElement.dataset.noEffects
  // Персист на уровне cookie — templates читают его при следующей загрузке
  // (inline-скрипт в <head>, регекс mv-effects-level=([0-3])).
  document.cookie = `mv-effects-level=${level};path=/;max-age=31536000`
}

function cleanCredentials(): CredentialsMap {
  const cleaned: CredentialsMap = {}
  for (const [source, fields] of Object.entries(credentials)) {
    const nonEmpty: Record<string, string> = {}
    for (const [key, value] of Object.entries(fields)) {
      if (value.trim()) nonEmpty[key] = value.trim()
    }
    if (Object.keys(nonEmpty).length > 0) cleaned[source] = nonEmpty
  }
  return cleaned
}

function clearMedia(): void {
  form.mediaDir = ''
  for (const fields of Object.values(credentials)) {
    for (const key of Object.keys(fields)) {
      fields[key] = ''
    }
  }
}

/** «Пропустить» на шаге 3: отправляет /setup с пустыми media_dir/credentials. */
function skipMedia(): void {
  clearMedia()
  void finish()
}

async function finish(): Promise<void> {
  if (loading.value || success.value) return
  if (!validateAccount()) {
    activeHelpKey.value = null
    direction.value = 'backward'
    stepIndex.value = 0
    return
  }
  error.value = ''
  activeHelpKey.value = null
  loading.value = true
  try {
    const res = await fetch('/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: form.username.trim(),
        password: form.password,
        deployment: form.deployment,
        media_dir: form.mediaDir.trim(),
        theme: form.theme,
        effects_level: form.effectsLevel,
        lang: form.lang,
        credentials: cleanCredentials(),
      }),
    })
    if (res.ok) {
      success.value = true
      setTimeout(() => {
        window.location.href = '/login'
      }, SUCCESS_REDIRECT_MS)
      return
    }
    if (res.status === 400) {
      const data = (await res.json()) as { error?: string }
      if (data.error === 'username_taken') {
        error.value = t('portal.setup.usernameTaken')
      } else {
        error.value = t('portal.setup.invalidInput')
      }
      return
    }
    if (res.status === 404) {
      error.value = t('portal.setup.alreadySetup')
      return
    }
    error.value = t('portal.setup.serverError')
  } catch {
    error.value = t('portal.setup.serverError')
  } finally {
    loading.value = false
  }
}

const fieldsFor = {
  rule34: () => [
    { key: 'uid', label: t('portal.setup.credUid') },
    { key: 'key', label: t('portal.setup.credKey') },
  ],
  danbooru: () => [
    { key: 'login', label: t('portal.setup.credLogin') },
    { key: 'key', label: t('portal.setup.credApiKey') },
  ],
  nhentai: () => [{ key: 'key', label: t('portal.setup.credApiKey') }],
  ehentai: () => [{ key: 'key', label: t('portal.setup.credApiKey') }],
  joyreactor: () => [
    { key: 'username', label: t('portal.setup.credUsername') },
    { key: 'password', label: t('portal.setup.credPassword') },
  ],
} as const

interface OtherSourceEntry {
  source: string
  field: { key: string; label: string }
  idx: number
}

/** Поля «Других источников» (nhentai/ehentai/joyreactor) с глобальным индексом
    каскада --i для анимации раскрытия аккордеона. */
const otherSourceFields = computed<OtherSourceEntry[]>(() => {
  const out: OtherSourceEntry[] = []
  for (const source of OTHER_SOURCES) {
    for (const field of fieldsFor[source]()) {
      out.push({ source, field: { key: field.key, label: field.label }, idx: out.length })
    }
  }
  return out
})

/** Фон рендерится только когда three_bg включён на <html> (data-three-bg="1"). */
const threeBg = document.documentElement.dataset.threeBg === '1'
</script>

<template>
  <PortalBackground v-if="threeBg" />
  <div class="portal-shell">
    <div class="portal-card portal-card--setup m3p-setup-card" @focusin="onFocusIn" @focusout="onFocusOut">
      <header class="setup-header">
        <div class="setup-header-title-row">
          <h1><BrandWordmark /></h1>
          <p class="sub">{{ subByStep }}</p>
        </div>
        <!-- Инфо-зона «зачем и почему»: пустая по умолчанию, наполняется при
             hover/focus на целях. Постоянного резерва нет — v-text оставляет
             элемент без дочерних узлов при пустом тексте, и CSS :empty гасит
             зону (opacity 0 + margin-top 0), текст появляется микро-фейдом. -->
        <div class="setup-info-zone" role="status" v-text="helpText"></div>
      </header>

      <div v-if="success" class="portal-success" role="status">
        <div class="portal-success-icon" aria-hidden="true">✓</div>
        <p>{{ t('portal.setup.success') }}</p>
      </div>

      <template v-else>
        <!-- Прогресс-бар вместо текстовой метки «шаг N»: сегменты с
             title-подсказками (ключи portal.setup.stepN), состояние
             active/done; движение гейтится prefers-reduced-motion в CSS. -->
        <div
          class="m3p-progress"
          role="progressbar"
          :aria-valuemin="1"
          :aria-valuemax="STEPS.length"
          :aria-valuenow="stepIndex + 1"
          :aria-label="t('portal.setup.progressAria', { current: stepIndex + 1, total: STEPS.length })"
        >
          <span
            v-for="(s, i) in STEPS"
            :key="s"
            class="m3p-progress-seg"
            :class="{ active: i === stepIndex, done: i < stepIndex }"
            :title="t(`portal.setup.step${i + 1}`)"
          ></span>
        </div>

        <!-- Направленный слайд+фейд между шагами (AnimatePresence mode=wait
             ждёт exit старого шага, затем монтирует новый с initial) -->
        <MotionConfig reduced-motion="user">
        <AnimatePresence mode="wait">
          <motion.div
            :key="step"
            :initial="stepMotion.initial"
            :animate="stepMotion.animate"
            :exit="stepMotion.exit"
            :transition="{ duration: 0.24, ease: 'easeOut' }"
          >
            <!-- Шаг 1: аккаунт -->
            <form v-if="step === 'account'" @submit.prevent="nextStep">
              <div
                class="portal-field"
                data-help="Username"
                @mouseenter="showHelp('Username')"
                @mouseleave="onMouseLeave"
              >
                <label for="mv-setup-username">{{ t('portal.setup.username') }}</label>
                <input
                  id="mv-setup-username"
                  v-model="form.username"
                  type="text"
                  name="username"
                  autocomplete="username"
                  :placeholder="t('portal.setup.username')"
                  autofocus
                />
              </div>

              <div
                class="portal-field"
                data-help="Password"
                @mouseenter="showHelp('Password')"
                @mouseleave="onMouseLeave"
              >
                <label for="mv-setup-password">{{ t('portal.setup.password') }}</label>
                <div class="portal-input-wrap">
                  <input
                    id="mv-setup-password"
                    v-model="form.password"
                    :type="showPassword ? 'text' : 'password'"
                    name="password"
                    autocomplete="new-password"
                    :placeholder="'••••••••'"
                  />
                  <button
                    type="button"
                    class="portal-eye"
                    :aria-label="showPassword ? t('portal.hidePassword') : t('portal.showPassword')"
                    @click="showPassword = !showPassword"
                  >
                    <PhEye v-if="!showPassword" :size="17" weight="bold" />
                    <PhEyeSlash v-else :size="17" weight="bold" />
                  </button>
                </div>
                <p
                  class="portal-hint"
                  :class="{ 'portal-hint-bad': form.password.length > 0 && !passwordValid }"
                >
                  {{ t('portal.setup.passwordHint') }}
                </p>
              </div>

              <div class="portal-field">
                <label for="mv-setup-confirm">{{ t('portal.setup.confirmPassword') }}</label>
                <input
                  id="mv-setup-confirm"
                  v-model="form.confirmPassword"
                  type="password"
                  name="confirm_password"
                  autocomplete="new-password"
                  :placeholder="'••••••••'"
                />
              </div>

              <p v-if="error" class="portal-error" role="alert">{{ error }}</p>

              <!-- Невидимая submit-кнопка: кнопки навигации вне формы, но Enter
                   в полях должен по-прежнему двигать мастера вперёд -->
              <button type="submit" class="visually-hidden" tabindex="-1" aria-hidden="true"></button>
            </form>

            <!-- Шаг 2: режим развёртывания | оформление | производительность -->
            <form v-else-if="step === 'deployment'" @submit.prevent="nextStep">
              <div class="setup-step2-grid">
                <div class="setup-section">
                  <h2 class="setup-section-title">{{ t('portal.setup.deploymentSection') }}</h2>
                  <div class="portal-radio">
                    <label
                      :class="{ selected: form.deployment === 'personal' }"
                      data-help="Personal"
                      @mouseenter="showHelp('Personal')"
                      @mouseleave="onMouseLeave"
                    >
                      <input
                        v-model="form.deployment"
                        type="radio"
                        name="deployment"
                        value="personal"
                      />
                      <span class="radio-title">{{ t('portal.setup.deploymentPersonal') }}</span>
                    </label>
                    <label
                      :class="{ selected: form.deployment === 'public' }"
                      data-help="Public"
                      @mouseenter="showHelp('Public')"
                      @mouseleave="onMouseLeave"
                    >
                      <input
                        v-model="form.deployment"
                        type="radio"
                        name="deployment"
                        value="public"
                      />
                      <span class="radio-title">{{ t('portal.setup.deploymentPublic') }}</span>
                    </label>
                  </div>
                </div>

                <div class="setup-section">
                  <h2 class="setup-section-title">{{ t('portal.setup.appearanceSection') }}</h2>
                  <div class="segmented">
                    <button
                      type="button"
                      class="segmented-btn"
                      :class="{ active: form.theme === 'dark' }"
                      @click="applyTheme('dark')"
                    >
                      {{ t('portal.setup.themeDark') }}
                    </button>
                    <button
                      type="button"
                      class="segmented-btn"
                      :class="{ active: form.theme === 'light' }"
                      @click="applyTheme('light')"
                    >
                      {{ t('portal.setup.themeLight') }}
                    </button>
                  </div>
                  <div class="segmented">
                    <button
                      type="button"
                      class="segmented-btn"
                      :class="{ active: form.lang === 'en' }"
                      @click="applyLang('en')"
                    >
                      {{ t('portal.setup.langEn') }}
                    </button>
                    <button
                      type="button"
                      class="segmented-btn"
                      :class="{ active: form.lang === 'ru' }"
                      @click="applyLang('ru')"
                    >
                      {{ t('portal.setup.langRu') }}
                    </button>
                  </div>
                </div>

                <div class="setup-section">
                  <h2 class="setup-section-title">{{ t('portal.setup.performanceSection') }}</h2>
                  <div class="segmented">
                    <button
                      v-for="lvl in LEVELS"
                      :key="lvl"
                      type="button"
                      class="segmented-btn"
                      :class="{ active: form.effectsLevel === lvl }"
                      :data-help="`Level${lvl}`"
                      @mouseenter="showHelp(`Level${lvl}`)"
                      @mouseleave="onMouseLeave"
                      @click="applyLevel(lvl)"
                    >
                      <span class="seg-num">{{ lvl }}</span>
                      {{ t(`portal.setup.level${lvl}Label`) }}
                    </button>
                  </div>
                </div>
              </div>

              <button type="submit" class="visually-hidden" tabindex="-1" aria-hidden="true"></button>
            </form>

            <!-- Шаг 3: mediaDir | API-ключи + «Другие источники» -->
            <form v-else @submit.prevent="finish">
              <div class="setup-media-row">
                <div
                  class="portal-field"
                  data-help="MediaDir"
                  @mouseenter="showHelp('MediaDir')"
                  @mouseleave="onMouseLeave"
                >
                  <label for="mv-setup-mediadir">{{ t('portal.setup.mediaDir') }}</label>
                  <div class="keys-group-title setup-media-title-gap" aria-hidden="true">&nbsp;</div>
                  <input
                    id="mv-setup-mediadir"
                    v-model="form.mediaDir"
                    type="text"
                    name="media_dir"
                    :placeholder="t('portal.setup.mediaDirPlaceholder')"
                  />
                </div>

                <div>
                  <h3 class="keys-group-title">{{ t('portal.setup.apiKeysSection') }}</h3>
                  <div class="keys-grid">
                    <div
                      class="keys-group"
                      data-help="Rule34"
                      @mouseenter="showHelp('Rule34')"
                      @mouseleave="onMouseLeave"
                    >
                      <h4 class="keys-group-title">rule34</h4>
                      <div v-for="field in fieldsFor.rule34()" :key="field.key" class="portal-field">
                        <label :for="`mv-setup-rule34-${field.key}`">{{ field.label }}</label>
                        <input
                          :id="`mv-setup-rule34-${field.key}`"
                          v-model="credentials.rule34[field.key]"
                          type="text"
                          :name="`rule34_${field.key}`"
                          autocomplete="off"
                        />
                      </div>
                    </div>
                    <div
                      class="keys-group"
                      data-help="Danbooru"
                      @mouseenter="showHelp('Danbooru')"
                      @mouseleave="onMouseLeave"
                    >
                      <h4 class="keys-group-title">danbooru</h4>
                      <div v-for="field in fieldsFor.danbooru()" :key="field.key" class="portal-field">
                        <label :for="`mv-setup-danbooru-${field.key}`">{{ field.label }}</label>
                        <input
                          :id="`mv-setup-danbooru-${field.key}`"
                          v-model="credentials.danbooru[field.key]"
                          type="text"
                          :name="`danbooru_${field.key}`"
                          autocomplete="off"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <!-- «Другие источники»: тело всегда в DOM, раскрытие по классу .open
                   (grid-rows 0fr→1fr + каскад полей по --i в P2-CSS) -->
              <div class="portal-collapse" :class="{ open: otherSourcesOpen }">
                <button
                  type="button"
                  class="portal-collapse-toggle"
                  data-help="OtherSources"
                  @mouseenter="showHelp('OtherSources')"
                  @mouseleave="onMouseLeave"
                  @click="otherSourcesOpen = !otherSourcesOpen"
                >
                  <span>
                    {{ otherSourcesOpen ? t('portal.setup.otherSourcesHide') : t('portal.setup.otherSourcesShow') }}
                  </span>
                  <PhCaretDown class="chevron" :size="15" weight="bold" />
                </button>
                <div class="portal-collapse-body">
                  <div
                    v-for="entry in otherSourceFields"
                    :key="`${entry.source}-${entry.field.key}`"
                    class="portal-field"
                    :style="{ '--i': entry.idx }"
                  >
                    <label :for="`mv-setup-${entry.source}-${entry.field.key}`">
                      {{ entry.field.label }}
                    </label>
                    <input
                      :id="`mv-setup-${entry.source}-${entry.field.key}`"
                      v-model="credentials[entry.source][entry.field.key]"
                      type="text"
                      :name="`${entry.source}_${entry.field.key}`"
                      :autocomplete="entry.field.key === 'password' ? 'new-password' : 'off'"
                    />
                  </div>
                </div>
              </div>

              <p v-if="error" class="portal-error" role="alert">{{ error }}</p>
              <button type="submit" class="visually-hidden" tabindex="-1" aria-hidden="true"></button>
            </form>
          </motion.div>
        </AnimatePresence>
        </MotionConfig>

        <!-- Нижняя навигация: степпер по центру, кнопки по бокам карточки -->
        <div class="setup-footer">
          <div class="setup-nav setup-nav--left">
            <button
              v-if="stepIndex > 0"
              class="btn btn-ghost setup-nav-btn"
              type="button"
              @click="prevStep"
            >
              <PhArrowLeft :size="15" weight="bold" />
              {{ t('portal.setup.back') }}
            </button>
            <span v-else class="setup-nav-btn setup-nav-spacer" aria-hidden="true"></span>
          </div>

          <div class="portal-steps" role="tablist" aria-label="setup steps">
            <div
              v-for="(s, i) in STEPS"
              :key="s"
              class="step"
              :class="{ active: i === stepIndex, done: i < stepIndex }"
            ></div>
          </div>

          <div class="setup-nav setup-nav--right">
            <button
              v-if="step === 'media'"
              class="btn btn-ghost setup-nav-btn"
              type="button"
              @click="skipMedia"
            >
              {{ t('portal.setup.skip') }}
            </button>
            <button
              class="btn btn-primary setup-nav-btn setup-nav-btn--forward"
              type="button"
              :disabled="forwardDisabled"
              @click="onForward"
            >
              <span v-if="loading" class="portal-spinner" aria-hidden="true"></span>
              <template v-else>
                <span>{{ step === 'media' ? t('portal.setup.finish') : t('portal.setup.next') }}</span>
                <PhArrowRight :size="15" weight="bold" />
              </template>
            </button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
