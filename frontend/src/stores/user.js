// frontend/src/stores/user.js
// 登录态：token 持久化在 localStorage，user 是当前用户信息
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import http, { TOKEN_KEY } from '@/utils/http.js'

function readToken() {
  return localStorage.getItem(TOKEN_KEY) || ''
}

export const useUserStore = defineStore('user', () => {
  const token = ref(readToken())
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
    return data.user
  }

  async function register(email, password, displayName) {
    const data = await http.post('/auth/register', { email, password, displayName })
    setToken(data.token)
    user.value = data.user
    return data.user
  }

  async function fetchMe() {
    if (!token.value) return null
    try {
      const data = await http.get('/auth/me')
      user.value = data.user
      return data.user
    } catch {
      setToken('')
      user.value = null
      return null
    }
  }

  function logout() {
    setToken('')
    user.value = null
  }

  return { token, user, isLoggedIn, login, register, fetchMe, logout }
})
