import { createApp } from 'vue'
import AdminApp from './AdminApp.vue'
import router from './router'
import './style.css'

const app = createApp(AdminApp)
app.use(router)
app.mount('#mv-admin-app')
