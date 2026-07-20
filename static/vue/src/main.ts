import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import 'primeicons/primeicons.css'
import { VueLightboxBridge } from './bridge/lightbox-bridge'

const app = createApp(App)
app.mount('#app')

;(window as any)['Lightbox'] = VueLightboxBridge
