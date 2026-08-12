import { createApp } from 'vue'
import { MotionPlugin } from 'motion-v'
import i18n from '../i18n'
import LoginApp from './LoginApp.vue'
import SetupApp from './SetupApp.vue'

/**
 * Монтаж portal-страниц (login + setup, TODO E1).
 * Вызывается из portal.ts только когда на странице есть #mv-setup или #mv-login.
 * Синхронные import'ы — portal это отдельный standalone-бандл (свой Vite-конфиг),
 * ленивость, как в settings/mount.ts, здесь не нужна.
 */
export function mountPortalApp(el: HTMLElement): void {
  const isSetup = el.id === 'mv-setup'
  const app = createApp(isSetup ? SetupApp : LoginApp)
  app.use(i18n)
  app.use(MotionPlugin)
  app.mount(el)
}
