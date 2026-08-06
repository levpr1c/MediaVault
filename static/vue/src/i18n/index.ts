import { createI18n } from 'vue-i18n'
import en from './locales/en.json'
import ru from './locales/ru.json'

/**
 * Единый i18n-инстанс для Vue-компонентов.
 * Локаль берётся из <html lang="..."> (backend рендерит по settings),
 * fallback — 'en'. В админ-бандле (T6) и в основном (T9) используется
 * один и тот же инстанс, чтобы переводы жили в одном месте.
 */
export default createI18n({
  legacy: false,
  locale: document.documentElement.lang || 'en',
  fallbackLocale: 'en',
  messages: { en, ru },
})
