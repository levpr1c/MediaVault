import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { MotionPlugin } from 'motion-v'
import i18n from '../i18n'

/**
 * Условный монтаж страницы настроек (T9).
 * Вызывается из main.ts только когда на странице есть #mv-settings.
 * Динамический import — чтобы SettingsApp попал в основной бандл
 * (inlineDynamicImports инлайнит его в lightbox.js), но не исполнялся
 * на страницах, где настроек нет.
 */
export function mountSettingsApp(el: HTMLElement): void {
  void import('./SettingsApp.vue').then(({ default: SettingsApp }) => {
    const app = createApp(SettingsApp)
    app.use(createPinia())
    app.use(i18n)
    app.use(MotionPlugin)
    app.mount(el)
  })
}

export function initSettings(): void {
  const el = document.getElementById('mv-settings')
  if (el) mountSettingsApp(el)
}
