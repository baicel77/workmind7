// frontend/src/main.js
// 应用入口：注册 Vue 插件，挂载应用
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router/index.js'
import './styles/global.css'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

const app = createApp(App)

// 全局注册 Element Plus 图标
for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component)
}

// el-icon 是 Element Plus 的容器组件，不注册的话里面的 SVG 会按默认 300x150 渲染
app.component('ElIcon', ElIcon)

// Pinia：全局状态管理
app.use(createPinia())

// Vue Router：页面路由
app.use(router)

app.mount('#app')
