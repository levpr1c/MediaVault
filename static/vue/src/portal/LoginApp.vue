<script setup lang="ts">
import { reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhEye, PhEyeSlash } from '@phosphor-icons/vue'
import PortalToolbar from './PortalToolbar.vue'
import BrandWordmark from '../shared/BrandWordmark.vue'

/**
 * LoginApp — карточка входа (portal bundle, vision 2f).
 * Контракт POST /api/login (auth.py): {username,password} → {ok:true} | 401
 * {error: wrong_credentials} | 400 {error: no_users|no data}.
 * При включённой 2FA login возвращает {ok:true, twofa:true} — тогда второй
 * шаг POST /api/auth/2fa/verify {code} или /api/auth/2fa/recovery {code}.
 *
 * Стиль — язык vision 2f (content-mgmt/style.css): янтарный акцент, радиусы
 * 14 / 10 / 8 / 6, стеклянная карточка с янтарным волоском и двухслойной
 * тенью. Призматический градиент с карточки снят: gradient-text принадлежит
 * `BrandWordmark` и никому больше. Разметка и классы прежние — весь рестайл
 * живёт в `portal/style.css` (.m3p-scope / .m3p-login-card / .m3p-btn-primary).
 */
const { t } = useI18n()

const form = reactive({
  username: '',
  password: '',
})
const error = ref('')
const loading = ref(false)
const showPassword = ref(false)
const twofa = ref(false)
const useRecovery = ref(false)
const code = ref('')

async function submit(): Promise<void> {
  if (loading.value) return
  error.value = ''
  loading.value = true
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: form.username.trim(),
        password: form.password,
      }),
    })
    if (res.ok) {
      const data = (await res.json()) as { ok: boolean; twofa?: boolean }
      if (data.ok && data.twofa) {
        twofa.value = true
        return
      }
      if (data.ok) {
        // Cross-document View Transition is auto-triggered by the browser:
        // portal/style.css opts into it via `@view-transition { navigation: auto; }`.
        window.location.href = '/'
        return
      }
      error.value = t('portal.login.invalidCredentials')
      return
    }
    if (res.status === 401) {
      error.value = t('portal.login.invalidCredentials')
      return
    }
    error.value = t('portal.login.serverError')
  } catch {
    error.value = t('portal.login.serverError')
  } finally {
    loading.value = false
  }
}

async function submitCode(): Promise<void> {
  if (loading.value) return
  error.value = ''
  loading.value = true
  try {
    const res = await fetch(useRecovery.value ? '/api/auth/2fa/recovery' : '/api/auth/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.value.trim() }),
    })
    if (res.ok) {
      window.location.href = '/'
      return
    }
    if (res.status === 429) {
      error.value = t('auth.2fa.tooManyAttempts')
      return
    }
    error.value = t('auth.2fa.invalidCode')
  } catch {
    error.value = t('auth.2fa.invalidCode')
  } finally {
    loading.value = false
  }
}

function backToLogin(): void {
  twofa.value = false
  useRecovery.value = false
  code.value = ''
  error.value = ''
}
</script>

<template>
  <PortalToolbar :show-account="false" />
  <div class="v2c-bg m3p-bg-mirror" aria-hidden="true">
    <div class="blob blob--a"></div>
    <div class="blob blob--b"></div>
  </div>
  <div class="portal-shell">
    <div class="portal-card portal-card--login m3p-login-card">
      <h1><BrandWordmark /></h1>
      <p class="sub">{{ t('portal.login.desc') }}</p>

      <form v-if="!twofa" @submit.prevent="submit">
        <div class="portal-field m3p-field">
          <label for="mv-login-username">{{ t('portal.login.username') }}</label>
          <input
            id="mv-login-username"
            v-model="form.username"
            type="text"
            name="username"
            autocomplete="username"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            :placeholder="t('portal.login.username')"
            autofocus
          />
        </div>

        <div class="portal-field m3p-field">
          <label for="mv-login-password">{{ t('portal.login.password') }}</label>
          <div class="portal-input-wrap">
            <input
              id="mv-login-password"
              v-model="form.password"
              :type="showPassword ? 'text' : 'password'"
              name="password"
              autocomplete="current-password"
              :placeholder="'••••••••'"
            />
            <button
              type="button"
              class="portal-eye m3p-eye"
              :aria-label="showPassword ? t('portal.hidePassword') : t('portal.showPassword')"
              @click="showPassword = !showPassword"
            >
              <PhEye v-if="!showPassword" :size="17" weight="bold" />
              <PhEyeSlash v-else :size="17" weight="bold" />
            </button>
          </div>
        </div>

        <!-- Always mounted with an empty body: a live region announces the
             CHANGE, so the message cannot be missed by a screen reader. -->
        <p class="portal-error" :class="{ 'is-empty': error === '' }" role="alert">{{ error }}</p>

        <div class="portal-actions">
          <button class="btn btn-primary m3p-btn-primary" type="submit" :disabled="loading">
            <span v-if="loading" class="portal-spinner" aria-hidden="true"></span>
            {{ t('portal.login.signIn') }}
          </button>
        </div>
      </form>

      <form v-else @submit.prevent="submitCode">
        <p class="sub">{{ useRecovery ? t('auth.2fa.loginRecoveryStep') : t('auth.2fa.loginStep') }}</p>

        <div class="portal-field m3p-field">
          <label for="mv-login-2fa-code">{{ useRecovery ? t('auth.2fa.recoveryCode') : t('auth.2fa.code') }}</label>
          <input
            id="mv-login-2fa-code"
            v-model="code"
            type="text"
            name="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            :placeholder="useRecovery ? '••••••••••••••••' : '••••••'"
            autofocus
          />
        </div>

        <p class="portal-error" :class="{ 'is-empty': error === '' }" role="alert">{{ error }}</p>

        <div class="portal-actions">
          <button class="btn btn-primary m3p-btn-primary" type="submit" :disabled="loading">
            <span v-if="loading" class="portal-spinner" aria-hidden="true"></span>
            {{ t('auth.2fa.continue') }}
          </button>
        </div>

        <div class="portal-2fa-links">
          <button type="button" class="portal-link" @click="useRecovery = !useRecovery">
            {{ useRecovery ? t('auth.2fa.useCode') : t('auth.2fa.useRecovery') }}
          </button>
          <button type="button" class="portal-link" @click="backToLogin">
            {{ t('auth.2fa.backToLogin') }}
          </button>
        </div>
      </form>

    </div>
  </div>
</template>
