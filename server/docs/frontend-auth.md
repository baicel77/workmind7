# 前端适配：登录 + 会话切换（10 分钟改完）

> 后端已经强制鉴权了，现在前端每个请求都会 401。这是**预期行为**。
> 这份补丁让前端从「本地假会话」切到「服务端真会话」。

改动 6 个文件，按顺序做。

---

## 1. 新增 `src/stores/user.js`

```js
// frontend/src/stores/user.js
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import http from '@/utils/http.js'

const TOKEN_KEY = 'workmind_token'

export const useUserStore = defineStore('user', () => {
  const token = ref(localStorage.getItem(TOKEN_KEY) || '')
  const user = ref(null)
  const isLoggedIn = computed(() => !!token.value)

  function setToken(t) {
    token.value = t || ''
    if (t) localStorage.setItem(TOKEN_KEY, t)
    else localStorage.removeItem(TOKEN_KEY)
  }

  async function login(email, password) {
    const data = await http.post('/auth/login', { email, password })
    setToken(data.token)
    user.value = data.user
  }

  async function register(email, password, displayName) {
    const data = await http.post('/auth/register', { email, password, displayName })
    setToken(data.token)
    user.value = data.user
  }

  async function fetchMe() {
    if (!token.value) return
    try {
      user.value = (await http.get('/auth/me')).user
    } catch {
      setToken('')
    }
  }

  function logout() {
    setToken('')
    user.value = null
  }

  return { token, user, isLoggedIn, login, register, fetchMe, logout }
})
```

---

## 2. 改 `src/utils/http.js`

### 2.1 请求拦截器加 token

```js
import { useUserStore } from '@/stores/user.js'

http.interceptors.request.use((config) => {
  const token = useUserStore().token
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})
```

### 2.2 响应拦截器修两处

现在的代码是：

```js
const msg = error.response.data?.error || '请求失败'
```

后端错误格式已经统一成 `{ error: { code, message } }`，直接取 `error` 会拿到 `[object Object]`。改成：

```js
const msg = error.response.data?.error?.message || '请求失败'

if (status === 401) {
  useUserStore().logout()
  if (location.pathname !== '/login') location.href = '/login'
  return Promise.reject(error)
}
```

### 2.3 `fetchStream` 加 token

```js
export async function fetchStream(url, body, { onToken, onEvent, onDone, onError } = {}) {
  const token = useUserStore().token
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
```

错误解析也顺手改成：

```js
const data = await response.json().catch(() => ({}))
throw new Error(data.error?.message || data.message || `HTTP ${response.status}`)
```

---

## 3. 新增 `src/views/LoginView.vue`

```vue
<template>
  <div class="login-page">
    <el-card class="login-card">
      <h2>{{ isRegister ? '注册' : '登录' }}</h2>
      <el-form @submit.prevent="submit">
        <el-form-item>
          <el-input v-model="email" placeholder="邮箱" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="password" type="password" placeholder="密码（至少 8 位）" show-password />
        </el-form-item>
        <el-form-item v-if="isRegister">
          <el-input v-model="displayName" placeholder="昵称（可选）" />
        </el-form-item>
        <el-button type="primary" :loading="loading" native-type="submit" style="width:100%">
          {{ isRegister ? '注册并登录' : '登录' }}
        </el-button>
      </el-form>
      <el-button link @click="isRegister = !isRegister" style="margin-top:12px">
        {{ isRegister ? '已有账号？去登录' : '没有账号？去注册' }}
      </el-button>
    </el-card>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useUserStore } from '@/stores/user.js'
import { useAppStore } from '@/stores/app.js'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()
const appStore = useAppStore()

const email = ref('')
const password = ref('')
const displayName = ref('')
const isRegister = ref(false)
const loading = ref(false)

async function submit() {
  if (!email.value || !password.value) return
  loading.value = true
  try {
    if (isRegister.value) {
      await userStore.register(email.value, password.value, displayName.value)
    } else {
      await userStore.login(email.value, password.value)
    }
    router.replace(route.query.redirect || '/chat')
  } catch (e) {
    appStore.toast.error(e.response?.data?.error?.message || '操作失败')
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.login-page { height: 100vh; display: flex; align-items: center; justify-content: center; background: var(--color-bg); }
.login-card { width: 360px; }
</style>
```

---

## 4. 改 `src/router/index.js`

```js
import { useUserStore } from '@/stores/user.js'

// routes 里加一条
{ path: '/login', name: 'Login', component: () => import('@/views/LoginView.vue'), meta: { public: true } }

// 在 createRouter 之后加
router.beforeEach((to) => {
  const user = useUserStore()
  if (!to.meta.public && !user.isLoggedIn) {
    return { path: '/login', query: { redirect: to.fullPath } }
  }
  if (to.path === '/login' && user.isLoggedIn) return '/chat'
  return true
})
```

---

## 5. 改 `src/stores/chat.js`（核心）

后端契约变了：

| 旧 | 新 |
|---|---|
| 前端自己生成 `session_xxx` | 服务端建会话，返回 uuid |
| 请求传 `sessionId` / `userId` | 传 `conversationId`，身份来自 token |
| `/chat/sessions/:id` | `/chat/conversations/:id` |
| `/chat/profile/:userId` | `/chat/profile` |

改动点：

### 5.1 会话对象加 `serverId`

```js
function newSession() {
  const id = `local_${Date.now()}`
  sessions.value.unshift({
    id,
    serverId: null,      // 第一次发消息后由服务端填入
    title: '新对话',
    messages: [],
    loaded: true,
    createdAt: new Date().toISOString(),
  })
  currentId.value = id
  return id
}
```

### 5.2 初始化改成从服务端拉

```js
async function init() {
  if (!currentId.value) await loadConversations()
}

async function loadConversations() {
  const data = await http.get('/chat/conversations')
  sessions.value = data.conversations.map((c) => ({
    id: c.id,
    serverId: c.id,
    title: c.title,
    messages: [],
    loaded: false,
    createdAt: c.createdAt,
  }))
  if (!sessions.value.length) newSession()
  currentId.value = sessions.value[0]?.id || null
  if (currentId.value) await loadMessages(currentSession.value)
}

async function loadMessages(session) {
  if (!session?.serverId || session.loaded) return
  const data = await http.get(`/chat/conversations/${session.serverId}/messages`)
  session.messages = data.messages.map((m) => ({
    id: `m_${m.id}`,
    role: m.role,
    content: m.content,
    time: m.createdAt,
    streaming: false,
  }))
  session.loaded = true
}
```

### 5.3 切换会话时懒加载消息

```js
async function switchSession(id) {
  currentId.value = id
  await loadMessages(currentSession.value)
}
```

### 5.4 发送消息：传 conversationId，从 start 事件拿服务端 id

```js
await fetchStream(
  '/api/chat/stream',
  {
    message: text,
    conversationId: session.serverId || undefined,
    role: selectedRole.value,
  },
  {
    onToken: (token) => { aiMsg.content += token },
    onEvent: (event, data) => {
      if (event === 'start' && data.conversationId) {
        session.serverId = data.conversationId   // 首条消息后绑定
        session.id = data.conversationId
        currentId.value = data.conversationId
      }
      if (event === 'profile_updated') loadProfile()
    },
    onDone: (data) => { /* 同原来，去掉 fromCache 分支可选 */ },
    onError: (err) => { /* 同原来 */ },
  }
)
```

### 5.5 删除会话

```js
async function deleteSession(id) {
  const session = sessions.value.find((s) => s.id === id)
  if (session?.serverId) {
    await http.delete(`/chat/conversations/${session.serverId}`).catch(() => {})
  }
  // 剩下的本地清理同原来
}
```

### 5.6 画像

```js
async function loadProfile() {
  try {
    profile.value = await http.get('/chat/profile')
  } catch {}
}
```

并删掉 `userId` 这个 ref（身份不再由前端提供）。

---

## 6. 改 `src/components/layout/AppHeader.vue`（可选但建议）

加一个退出按钮：

```vue
<el-button link @click="logout">退出登录</el-button>

<script setup>
import { useRouter } from 'vue-router'
import { useUserStore } from '@/stores/user.js'
const router = useRouter()
const userStore = useUserStore()
function logout() {
  userStore.logout()
  router.replace('/login')
}
</script>
```

---

## 7. 验证清单

- [ ] 未登录访问 `/chat` → 跳 `/login`
- [ ] 注册后自动进入对话页
- [ ] 发一条消息 → 服务端 `conversations` 表出现记录
- [ ] 刷新页面 → 历史消息还在（从数据库读）
- [ ] 退出 → 再登录另一个账号 → 看不到上一个账号的会话
- [ ] 把 localStorage 里的 token 改一个字符 → 请求 401 并跳登录

最后一条是真正的验收：**身份不是前端说了算的**。
