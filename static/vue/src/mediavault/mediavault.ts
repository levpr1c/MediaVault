// MediaVault SPA entry point.
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { MotionPlugin } from 'motion-v'
import MediaVaultApp from './MediaVaultApp.vue'
import router from './router'
import i18n from '../i18n'
import { mountLightbox } from '../lightbox/mount'
import './style.css'

/* Lightbox singleton (window.Lb) — контент-поиск (D1) открывает лайтбокс из SPA. */
mountLightbox()

const app = createApp(MediaVaultApp)
app.use(createPinia())
app.use(i18n)
app.use(router)
app.use(MotionPlugin)
app.mount('#app')
