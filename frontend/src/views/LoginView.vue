<!-- frontend/src/views/LoginView.vue -->
<!-- 登录 / 注册：整页表单，不依赖 Element Plus -->
<template>
  <div class="login-page">
    <div class="login-card">
      <div class="brand">WorkMind AI</div>
      <h2 class="title">{{ isRegister ? '创建账号' : '登录' }}</h2>
      <p class="subtitle">{{ isRegister ? '注册后自动登录' : '登录后开始使用' }}</p>

      <form class="form" @submit.prevent="submit">
        <label class="field">
          <span class="label">邮箱</span>
          <input
            v-model.trim="email"
            type="email"
            autocomplete="email"
            placeholder="you@example.com"
            :disabled="loading"
          />
        </label>

        <label class="field">
          <span class="label">密码</span>
          <input
            v-model="password"
            type="password"
            :autocomplete="isRegister ? 'new-password' : 'current-password'"
            :placeholder="isRegister ? '至少 8 位' : '请输入密码'"
            :disabled="loading"
          />
        </label>

        <label v-if="isRegister" class="field">
          <span class="label">昵称（可选）</span>
          <input
            v-model.trim="displayName"
            type="text"
            autocomplete="nickname"
            placeholder="怎么称呼你"
            :disabled="loading"
          />
        </label>

        <p v-if="error" class="error">{{ error }}</p>

        <button class="submit" type="submit" :disabled="loading">{{ buttonText }}</button>
      </form>

      <button class="switch" type="button" :disabled="loading" @click="toggleMode">
        {{ isRegister ? '已有账号？去登录' : '没有账号？去注册' }}
      </button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useUserStore } from '@/stores/user.js'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()

const email = ref('')
const password = ref('')
const displayName = ref('')
const isRegister = ref(false)
const loading = ref(false)
const error = ref('')

const buttonText = computed(() => {
  if (loading.value) return '请稍候…'
  return isRegister.value ? '注册并登录' : '登录'
})

function toggleMode() {
  isRegister.value = !isRegister.value
  error.value = ''
}

async function submit() {
  error.value = ''

  if (!email.value) {
    error.value = '请输入邮箱'
    return
  }
  if (!password.value) {
    error.value = '请输入密码'
    return
  }
  if (isRegister.value && password.value.length < 8) {
    error.value = '密码至少 8 位'
    return
  }

  loading.value = true
  try {
    if (isRegister.value) {
      await userStore.register(email.value, password.value, displayName.value || undefined)
    } else {
      await userStore.login(email.value, password.value)
    }

    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/chat'
    router.replace(redirect)
  } catch {
    // 具体错误由 http 拦截器统一提示（401/409/429/5xx）
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.login-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-xl);
  background: var(--color-bg);
}

.login-card {
  width: 100%;
  max-width: 380px;
  padding: 32px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
}

.brand {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-primary);
  margin-bottom: 18px;
}

.title {
  font-size: 24px;
  font-weight: 700;
  color: var(--color-text);
  margin: 0 0 6px;
}

.subtitle {
  font-size: 13px;
  color: var(--color-text-muted);
  margin: 0 0 24px;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.label {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-sub);
}

.field input {
  height: 40px;
  padding: 0 12px;
  font-size: 14px;
  color: var(--color-text);
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  outline: none;
  transition: border-color var(--transition), box-shadow var(--transition);
}

.field input:focus {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px var(--color-primary-bg);
}

.field input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.error {
  margin: 0;
  font-size: 12px;
  color: var(--color-danger);
}

.submit {
  height: 42px;
  margin-top: 4px;
  font-size: 14px;
  font-weight: 600;
  color: #fff;
  background: var(--color-primary);
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background var(--transition);
}

.submit:hover:not(:disabled) {
  background: var(--color-primary-dark);
}

.submit:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.switch {
  display: block;
  margin: 18px auto 0;
  padding: 0;
  font-size: 12px;
  color: var(--color-primary);
  background: none;
  border: none;
  cursor: pointer;
}

.switch:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
