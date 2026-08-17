import { createApp } from 'vue'
import { MotionPlugin } from 'motion-v'
import i18n from '../i18n'
import HomeApp from './HomeApp.vue'
import LoginApp from './LoginApp.vue'
import SetupApp from './SetupApp.vue'

/**
 * Монтаж portal-страниц (home, login, setup).
 * Вызывается из portal.ts когда на странице есть #mv-home, #mv-setup или #mv-login.
 * Синхронные import'ы — portal это отдельный standalone-бандл (свой Vite-конфиг),
 * ленивость, как в settings/mount.ts, здесь не нужна.
 */
export function mountPortalApp(el: HTMLElement): void {
  const component = el.id === 'mv-home' ? HomeApp
    : el.id === 'mv-setup' ? SetupApp
    : LoginApp
  const app = createApp(component)
  app.use(i18n)
  app.use(MotionPlugin)
  app.mount(el)
}
