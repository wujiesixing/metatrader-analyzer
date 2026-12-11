import { createApp } from 'vue'
import App from './App.vue'
import { initPwa } from './composables/usePwaInstall.ts'
import './style.css'

initPwa()
createApp(App).mount('#app')
