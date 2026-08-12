import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { MotionPlugin } from 'motion-v'
import AdminApp from './AdminApp.vue'
import router from './router'
import i18n from '../i18n'
import './style.css'

const app = createApp(AdminApp)
app.use(createPinia())
app.use(i18n)
app.use(router)
app.use(MotionPlugin)
app.mount('#mv-admin-app')
