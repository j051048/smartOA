import { createApp } from 'vue'
import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/drawer/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import './style.css'
import './office.css'
import './interaction.css'
import './workspace-polish.css'
import App from './App.vue'
import { registerPwa } from './pwa'

createApp(App).mount('#app')
void registerPwa({ enabled: import.meta.env.PROD })
