<script setup lang="ts">
import { reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhEye, PhEyeSlash } from '@phosphor-icons/vue'
import PortalBackground from './PortalBackground.vue'
import PortalToolbar from './PortalToolbar.vue'

/**
 * LoginApp — glass-карточка входа (portal bundle).
 * Контракт POST /api/login (auth.py): {username,password} → {ok:true} | 401
 * {error: wrong_credentials} | 400 {error: no_users|no data}.
 */
const { t } = useI18n()

/** Фон рендерится только когда three_bg включён на <html> (data-three-bg="1"). */
const threeBg = document.documentElement.dataset.threeBg === '1'

const form = reactive({
  username: '',
  password: '',
})
const error = ref('')
const loading = ref(false)
const showPassword = ref(false)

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
      const data = (await res.json()) as { ok: boolean }
      if (data.ok) {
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
</script>

<template>
  <PortalBackground v-if="threeBg" />
  <PortalToolbar :show-account="false" />
  <div class="portal-shell">
    <!-- Атмосфера логина: два мягких блоба (янтарный + индиго). Полная
         атмосфера разрешена на auth-страницах; гасится data-no-effects. -->
    <div class="m3p-atmo" aria-hidden="true">
      <div class="m3p-blob m3p-blob--a"></div>
      <div class="m3p-blob m3p-blob--b"></div>
    </div>
    <div class="portal-card portal-card--login m3p-login-card">
      <h1>Media<span class="m3p-wordmark-prism">Vault</span></h1>
      <p class="sub">{{ t('portal.login.desc') }}</p>

      <form @submit.prevent="submit">
        <div class="portal-field m3p-field">
          <label for="mv-login-username">{{ t('portal.login.username') }}</label>
          <input
            id="mv-login-username"
            v-model="form.username"
            type="text"
            name="username"
            autocomplete="username"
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

        <p v-if="error" class="portal-error" role="alert">{{ error }}</p>

        <div class="portal-actions">
          <button class="btn btn-primary m3p-btn-primary" type="submit" :disabled="loading">
            <span v-if="loading" class="portal-spinner" aria-hidden="true"></span>
            {{ t('portal.login.signIn') }}
          </button>
        </div>
      </form>

    </div>
  </div>
</template>
