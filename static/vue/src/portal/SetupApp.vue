<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { AnimatePresence, motion } from 'motion-v'
import { PhArrowLeft, PhArrowRight, PhEye, PhEyeSlash } from '@phosphor-icons/vue'
import PortalBackground from './PortalBackground.vue'
import PortalToolbar from './PortalToolbar.vue'

/**
 * SetupApp — мастер первого запуска (portal bundle, 3 шага).
 * Контракт POST /setup (misc.py): {username, password, deployment, media_dir?,
 * credentials?} → {ok:true, redirect:'/login'} | 400 {error: invalid_input |
 * username_taken} | 404 {error: already_setup}. Валидация сервера: username
 * непустой (strip().lower()), password ≥ 4, deployment default 'personal'.
 * Схема credentials (misc.py): rule34 [uid,key] · danbooru [login,key] ·
 * nhentai [key] · ehentai [key] · joyreactor [username,password].
 *
 * Макет (решение D4): ОДНА длинная карточка — внутри grid (слева ввод/выбор,
 * справа панель «Что вы получите»), внизу по центру степпер, навигация по
 * бокам (назад слева / вперёд справа; на последнем шаге — «Завершить»).
 * Переходы между шагами направленные: вперёд — слайд справа налево, назад —
 * слева направо. Реализация: <AnimatePresence mode="wait"> + motion.div
 * с :key="step" и :initial/:animate/:exit, :reduced-motion="'user'".
 * exit старого шага и initial нового читают уже обновлённый direction
 * в одном тике → слайд непрерывен в обе стороны.
 */

const { t } = useI18n()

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

const form = reactive({
  username: '',
  password: '',
  confirmPassword: '',
  deployment: 'personal' as 'personal' | 'public',
  mediaDir: '',
})
const credentials = reactive<CredentialsMap>({
  rule34: { uid: '', key: '' },
  danbooru: { login: '', key: '' },
  nhentai: { key: '' },
  ehentai: { key: '' },
  joyreactor: { username: '', password: '' },
})
const apiKeysOpen = ref(false)
const error = ref('')
const loading = ref(false)
const showPassword = ref(false)
const success = ref(false)

const usernameValid = computed(() => form.username.trim().length > 0)
const passwordValid = computed(() => form.password.length >= 4)
const passwordMatches = computed(() => form.confirmPassword === form.password)
const accountValid = computed(() => usernameValid.value && passwordValid.value && passwordMatches.value)

/** Заполненные API-ключи для живого превью (шаг 3): секретные поля маскируем. */
const filledCredentials = computed(() => {
  const out: Array<{ source: string; summary: string }> = []
  for (const [source, fields] of Object.entries(credentials)) {
    const parts: string[] = []
    for (const [key, value] of Object.entries(fields)) {
      if (!value.trim()) continue
      const shown = key === 'key' || key === 'password' ? '••••••' : value.trim()
      parts.push(`${key}: ${shown}`)
    }
    if (parts.length > 0) out.push({ source, summary: parts.join(', ') })
  }
  return out
})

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

function nextStep(): void {
  if (step.value === 'account' && !validateAccount()) return
  error.value = ''
  direction.value = 'forward'
  stepIndex.value = Math.min(stepIndex.value + 1, STEPS.length - 1)
}

function prevStep(): void {
  error.value = ''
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
    direction.value = 'backward'
    stepIndex.value = 0
    return
  }
  error.value = ''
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

/** Фон рендерится только когда three_bg включён на <html> (data-three-bg="1"). */
const threeBg = document.documentElement.dataset.threeBg === '1'
</script>

<template>
  <PortalBackground v-if="threeBg" />
  <PortalToolbar />
  <div class="portal-shell">
    <div class="portal-card portal-card--setup">
      <header class="setup-header">
        <div>
          <h1>MediaVault</h1>
          <p class="sub">{{ t('portal.setup.desc') }}</p>
        </div>
      </header>

      <div v-if="success" class="portal-success" role="status">
        <div class="portal-success-icon" aria-hidden="true">✓</div>
        <p>{{ t('portal.setup.success') }}</p>
      </div>

      <template v-else>
        <div class="portal-grid">
          <!-- Левая колонка: ввод/выбор текущего шага -->
          <div class="setup-form">
            <p class="portal-step-label">
              {{ t(`portal.setup.step${stepIndex + 1}`) }}
            </p>

            <!-- Направленный слайд+фейд между шагами (AnimatePresence mode=wait
                 ждёт exit старого шага, затем монтирует новый с initial) -->
            <AnimatePresence mode="wait">
              <motion.div
                :key="step"
                :initial="stepMotion.initial"
                :animate="stepMotion.animate"
                :exit="stepMotion.exit"
                :transition="{ duration: 0.24, ease: 'easeOut' }"
                :reduced-motion="'user'"
              >
                <!-- Шаг 1: аккаунт -->
                <form v-if="step === 'account'" @submit.prevent="nextStep">
                  <div class="portal-field">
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

                  <div class="portal-field">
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
                    <p class="portal-hint">{{ t('portal.setup.passwordHint') }}</p>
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

                <!-- Шаг 2: развёртывание -->
                <form v-else-if="step === 'deployment'" @submit.prevent="nextStep">
                  <div class="portal-radio">
                    <label :class="{ selected: form.deployment === 'personal' }">
                      <input
                        v-model="form.deployment"
                        type="radio"
                        name="deployment"
                        value="personal"
                      />
                      <span class="radio-title">{{ t('portal.setup.deploymentPersonal') }}</span>
                      <span class="radio-desc">{{ t('portal.setup.deploymentPersonalDesc') }}</span>
                    </label>
                    <label :class="{ selected: form.deployment === 'public' }">
                      <input
                        v-model="form.deployment"
                        type="radio"
                        name="deployment"
                        value="public"
                      />
                      <span class="radio-title">{{ t('portal.setup.deploymentPublic') }}</span>
                      <span class="radio-desc">{{ t('portal.setup.deploymentPublicDesc') }}</span>
                    </label>
                  </div>
                  <button type="submit" class="visually-hidden" tabindex="-1" aria-hidden="true"></button>
                </form>

                <!-- Шаг 3: медиа + API-ключи -->
                <form v-else @submit.prevent="finish">
                  <div class="portal-field">
                    <label for="mv-setup-mediadir">{{ t('portal.setup.mediaDir') }}</label>
                    <input
                      id="mv-setup-mediadir"
                      v-model="form.mediaDir"
                      type="text"
                      name="media_dir"
                      :placeholder="t('portal.setup.mediaDirPlaceholder')"
                    />
                    <p class="portal-hint">{{ t('portal.setup.mediaDirHint') }}</p>
                  </div>

                  <div class="portal-collapse">
                    <button
                      class="portal-collapse-toggle"
                      type="button"
                      @click="apiKeysOpen = !apiKeysOpen"
                    >
                      {{ apiKeysOpen ? t('portal.setup.apiKeysHide') : t('portal.setup.apiKeysShow') }}
                    </button>
                    <div v-if="apiKeysOpen" class="portal-collapse-body">
                      <p class="portal-hint" style="margin: 0 0 12px">{{ t('portal.setup.apiKeysHint') }}</p>

                      <template v-for="source in Object.keys(credentials)" :key="source">
                        <p class="portal-step-label" style="margin: 6px 0 4px">{{ source }}</p>
                        <div
                          v-for="field in fieldsFor[source as keyof typeof fieldsFor]()"
                          :key="field.key"
                          class="portal-field"
                        >
                          <label :for="`mv-setup-${source}-${field.key}`">{{ field.label }}</label>
                          <input
                            :id="`mv-setup-${source}-${field.key}`"
                            v-model="credentials[source][field.key]"
                            type="text"
                            :name="`${source}_${field.key}`"
                            :autocomplete="field.key === 'password' ? 'new-password' : 'off'"
                          />
                        </div>
                      </template>
                    </div>
                  </div>

                  <p v-if="error" class="portal-error" role="alert">{{ error }}</p>
                  <button type="submit" class="visually-hidden" tabindex="-1" aria-hidden="true"></button>
                </form>
              </motion.div>
            </AnimatePresence>
          </div>

          <!-- Правая колонка: «Что вы получите» (живое превью текущего шага) -->
          <aside class="portal-info">
            <h2>{{ t('portal.setup.infoTitle') }}</h2>

            <!-- Шаг 1: что получит пользователь -->
            <div v-if="step === 'account'" class="portal-info-body">
              <ul class="portal-info-list">
                <li>{{ t('portal.setup.infoAccountOwner') }}</li>
                <li>{{ t('portal.setup.infoAccountLocal') }}</li>
                <li>{{ t('portal.setup.infoAccountPrivacy') }}</li>
              </ul>
              <p v-if="form.username.trim()" class="portal-info-user">
                {{ t('portal.setup.infoSignInAs') }} <strong>{{ form.username.trim() }}</strong>
              </p>
            </div>

            <!-- Шаг 2: выбранная опция разворачивается -->
            <div v-else-if="step === 'deployment'" class="portal-info-body">
              <div
                class="portal-info-option"
                :class="{ expanded: form.deployment === 'personal', muted: form.deployment !== 'personal' }"
              >
                <div class="portal-info-option-title">{{ t('portal.setup.deploymentPersonal') }}</div>
                <p v-if="form.deployment === 'personal'" class="portal-info-option-detail">
                  {{ t('portal.setup.infoDeploymentPersonalDetail') }}
                </p>
              </div>
              <div
                class="portal-info-option"
                :class="{ expanded: form.deployment === 'public', muted: form.deployment !== 'public' }"
              >
                <div class="portal-info-option-title">{{ t('portal.setup.deploymentPublic') }}</div>
                <p v-if="form.deployment === 'public'" class="portal-info-option-detail">
                  {{ t('portal.setup.infoDeploymentPublicDetail') }}
                </p>
              </div>
            </div>

            <!-- Шаг 3: живое превью media_dir + заполненные ключи -->
            <div v-else class="portal-info-body">
              <div class="portal-info-row">
                <span class="portal-info-label">{{ t('portal.setup.mediaDir') }}</span>
                <span class="portal-info-value">
                  {{ form.mediaDir.trim() || t('portal.setup.infoNotSet') }}
                </span>
              </div>
              <div class="portal-info-keys-title">{{ t('portal.setup.infoKeysTitle') }}</div>
              <template v-for="entry in filledCredentials" :key="entry.source">
                <div class="portal-info-row">
                  <span class="portal-info-label">{{ entry.source }}</span>
                  <span class="portal-info-value">{{ entry.summary }}</span>
                </div>
              </template>
              <p v-if="filledCredentials.length === 0" class="portal-info-empty">
                {{ t('portal.setup.infoNoKeys') }}
              </p>
            </div>
          </aside>
        </div>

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
