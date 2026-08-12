import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { MotionPlugin } from 'motion-v'
import ContentMgmtApp from './ContentMgmtApp.vue'
import router from './router'
import i18n from '../i18n'
import { mountLightbox } from '../lightbox/mount'
import './style.css'

/* Lightbox singleton (window.Lb) — контент-поиск открывает лайтбокс из SPA. */
mountLightbox()

const app = createApp(ContentMgmtApp)
app.use(createPinia())
app.use(i18n)
app.use(router)
app.use(MotionPlugin)
app.mount('#app')
