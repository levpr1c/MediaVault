<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhSun, PhMoon } from '@phosphor-icons/vue'
import AccountDropdown from './AccountDropdown.vue'

/**
 * Тулбар portal-страниц: переключатель темы (POST /api/theme, fire-and-forget
 * как legacy Shared.toggleTheme) + переключатель языка. Язык — паттерн
 * settings onLanguageChange: vue-i18n locale.value + localStorage +
 * cookie mediavault_lang + CustomEvent('languageChanged') (его слушают
 * легаси-скрипты). Доступен на login, setup и home.
 * AccountDropdown рендерится только при showAccount (Decision 6: на login
 * аккаунт-меню не нужно — там пользователь ещё не вошёл; home передаёт
 * ничего → true, LoginApp передаёт :show-account="false").
 */
withDefaults(
  defineProps<{ showAccount?: boolean }>(),
  { showAccount: true },
)
const { locale, t } = useI18n()

const THEME_KEY = 'mv-theme'

function currentTheme(): 'dark' | 'light' {
  try {
    const stored = localStorage.getItem(THEME_KEY)
    if (stored === 'dark' || stored === 'light') return stored
  } catch {
    // localStorage unavailable (happy-dom / private mode)
  }
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
}

const theme = ref<'dark' | 'light'>(currentTheme())

function toggleTheme(): void {
  const next = theme.value === 'dark' ? 'light' : 'dark'
  theme.value = next
  document.documentElement.dataset.theme = next
  localStorage.setItem(THEME_KEY, next)
  void fetch('/api/theme', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: next }),
  }).catch(() => {
    /* fire-and-forget: сбой сохранения темы не блокирует переключение */
  })
}

function toggleLocale(): void {
  const next = locale.value === 'en' ? 'ru' : 'en'
  locale.value = next
  document.documentElement.lang = next
  try {
    localStorage.setItem('mediavault_lang', next)
  } catch {
    // localStorage недоступен (приватный режим) — cookie всё равно работает
  }
  document.cookie = `mediavault_lang=${next};path=/;max-age=31536000`
  document.dispatchEvent(new CustomEvent('languageChanged', { detail: { lang: next } }))
}
</script>

<template>
  <div class="portal-toolbar">
    <button type="button" :title="t('portal.themeBtn')" @click="toggleTheme">
      <component :is="theme === 'dark' ? PhSun : PhMoon" :size="20" :weight="'duotone'" />
    </button>
    <button type="button" :title="t('portal.langBtn')" @click="toggleLocale">
      {{ t('portal.langBtn') }}
    </button>
    <AccountDropdown v-if="showAccount" />
  </div>
</template>
