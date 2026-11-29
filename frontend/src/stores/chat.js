// frontend/src/stores/chat.js
// 对话模块全局状态：会话列表、当前会话消息、角色、用户画像
// 数据来源：服务端（身份来自 token，前端不再传 userId）
import { defineStore } from 'pinia'
import { ref, computed, reactive } from 'vue'
import { fetchStream } from '@/utils/http.js'
import http from '@/utils/http.js'
import { useAppStore } from './app.js'
import { useMonitorStore } from './monitor.js'

export const useChatStore = defineStore('chat', () => {
  const appStore     = useAppStore()
  const monitorStore = useMonitorStore()

  // ── 会话列表 ──────────────────────────────────────────────────
  // 每个会话：{ id, serverId, title, messages: [], loaded, createdAt }
  // serverId 为 null 表示「还没发过消息的本地新会话」，首条消息后由服务端绑定
  const sessions    = ref([])
  const currentId   = ref(null)

  const currentSession = computed(() =>
    sessions.value.find(s => s.id === currentId.value) || null
  )

  const messages = computed(() =>
    currentSession.value?.messages || []
  )

  // ── 初始化：从服务端拉会话列表 ────────────────────────────────
  async function init() {
    if (sessions.value.length) return
    try {
      await loadConversations()
    } catch {
      // 拉取失败（拦截器已提示）：先给一个本地空会话，至少能输入
      if (!sessions.value.length) newSession()
    }
  }

  async function loadConversations() {
    const data = await http.get('/chat/conversations')

    sessions.value = (data.conversations || []).map((c) => ({
      id: c.id,
      serverId: c.id,
      title: c.title,
      messages: [],
      loaded: false,
      messageCount: c.messageCount ?? 0,
      createdAt: c.createdAt,
    }))

    if (!sessions.value.length) newSession()

    currentId.value = sessions.value[0]?.id || null
    await loadMessages(currentSession.value)
  }

  function newSession() {
    const id = `local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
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

  async function switchSession(id) {
    currentId.value = id
    try {
      await loadMessages(currentSession.value)
    } catch {
      // 拦截器已提示；保留未加载状态，下次可重试
    }
  }

  async function loadMessages(session) {
    if (!session?.serverId || session.loaded) return

    const data = await http.get(`/chat/conversations/${session.serverId}/messages`)

    session.messages = (data.messages || []).map((m) => ({
      id: `m_${m.id}`,
      role: m.role,
      content: m.content,
      time: m.createdAt,
      streaming: false,
    }))
    session.messageCount = session.messages.length
    session.loaded = true
  }

  async function deleteSession(id) {
    const session = sessions.value.find(s => s.id === id)
    if (!session) return

    // 先删服务端（失败也继续清本地，避免界面卡死）
    if (session.serverId) {
      await http.delete(`/chat/conversations/${session.serverId}`).catch(() => {})
    }

    const idx = sessions.value.findIndex(s => s.id === id)
    if (idx !== -1) sessions.value.splice(idx, 1)

    // 如果删的是当前会话，切到第一个
    if (currentId.value === id) {
      currentId.value = sessions.value[0]?.id || null
      if (!currentId.value) newSession()
      else {
        try {
          await loadMessages(currentSession.value)
        } catch {}
      }
    }
  }

  // 根据第一条消息自动生成会话标题
  function updateTitle(sessionId, firstMessage) {
    const s = sessions.value.find(s => s.id === sessionId)
    if (s && s.title === '新对话') {
      s.title = firstMessage.slice(0, 20) + (firstMessage.length > 20 ? '...' : '')
    }
  }

  // ── 角色 ──────────────────────────────────────────────────────
  const selectedRole = ref('default')
  const roles = ref([])

  async function loadRoles() {
    try {
      const data = await http.get('/chat/roles')
      roles.value = data.roles
    } catch {}
  }

  // ── 用户画像 ──────────────────────────────────────────────────
  // 身份来自 token，不再需要 userId
  const profile = ref({})

  async function loadProfile() {
    try {
      profile.value = await http.get('/chat/profile')
    } catch {}
  }

  // ── 发送消息（核心）──────────────────────────────────────────
  const loading = ref(false)
  let activeController = null

  async function sendMessage(text, { appendUser = true, regenerate = false } = {}) {
    if (!text.trim() || loading.value) return
    if (!currentId.value) newSession()

    const session = currentSession.value
    if (!session) return

    loading.value = true

    // 重新生成时，用户消息已经在列表里，不要重复添加
    if (appendUser) {
      const userMsg = {
        id:      `msg_${Date.now()}`,
        role:    'user',
        content: text,
        time:    new Date().toISOString(),
      }
      session.messages.push(userMsg)
      updateTitle(currentId.value, text)
    }

    // 添加 AI 消息占位（流式填充）
    // 必须用 reactive() 包裹，使本地引用也是响应式代理
    const aiMsg = reactive({
      id:         `msg_${Date.now() + 1}`,
      role:       'assistant',
      content:    '',
      fromCache:  false,
      streaming:  true,
      time:       new Date().toISOString(),
    })
    session.messages.push(aiMsg)

    const controller = new AbortController()
    activeController = controller

    await fetchStream(
      '/api/chat/stream',
      {
        message:        text,
        conversationId: session.serverId || undefined,
        role:           selectedRole.value,
        regenerate,
      },
      {
        signal: controller.signal,
        onAbort: () => {
          aiMsg.streaming = false
        },
        onToken: (token) => {
          aiMsg.content += token
        },
        onEvent: (event, data) => {
          if (event === 'cache_hit') aiMsg.fromCache = true

          if (event === 'start') {
            aiMsg.streaming = true
            // 首条消息：服务端创建了会话，把本地会话绑定到 serverId
            if (data.conversationId && !session.serverId) {
              session.serverId = data.conversationId
              session.id = data.conversationId
              currentId.value = data.conversationId
            }
          }

          // 后端画像提取完成后精准刷新
          if (event === 'profile_updated') loadProfile()
        },
        onDone: (data) => {
          aiMsg.streaming = false
          // 记录用量
          if (!data.fromCache) {
            monitorStore.recordCall({
              inputTokens:  data.inputTokens || 0,
              outputTokens: data.outputTokens || 0,
              fromCache:    false,
              feature:      'chat',
            })
          } else {
            monitorStore.recordCall({ fromCache: true, feature: 'chat' })
          }
        },
        onError: (err) => {
          aiMsg.streaming = false
          aiMsg.content   = aiMsg.content || '抱歉，出现了一些问题，请重试。'
          appStore.toast.error(err.message || '发送失败')
        },
      }
    )

    if (activeController === controller) activeController = null
    loading.value = false
  }

  // 停止生成：中断 fetch + 通知后端断开（后端会 abort 模型调用）
  function stopStreaming() {
    if (activeController) {
      activeController.abort()
      activeController = null
    }
    loading.value = false

    const last = currentSession.value?.messages?.at(-1)
    if (last?.role === 'assistant') {
      last.streaming = false
      // 和后端落库的内容保持一致，刷新后不会只剩用户消息
      if (!last.stopped) {
        last.content = last.content ? `${last.content}\n\n（已停止生成）` : '（已停止生成）'
        last.stopped = true
      }
    }

    appStore.toast.info('已停止生成')
  }

  // 重新生成最后一条 AI 回复
  async function regenerate() {
    const msgs = currentSession.value?.messages || []
    // 找最后一条用户消息
    const lastUser = [...msgs].reverse().find(m => m.role === 'user')
    if (!lastUser) return

    // 移除最后一条 AI 消息（服务端也会删掉旧回答）
    const lastAiIdx = msgs.length - 1
    if (msgs[lastAiIdx]?.role === 'assistant') {
      msgs.splice(lastAiIdx, 1)
    }

    await sendMessage(lastUser.content, { appendUser: false, regenerate: true })
  }

  // 复制消息内容
  async function copyMessage(content) {
    try {
      await navigator.clipboard.writeText(content)
    } catch {
      // 非 HTTPS / 权限被拒时的兜底
      const textarea = document.createElement('textarea')
      textarea.value = content
      textarea.style.position = 'fixed'
      textarea.style.left = '-9999px'
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      document.body.removeChild(textarea)
    }
    appStore.toast.success('已复制到剪贴板')
  }

  // 退出登录时清空内存状态（切换账号不串数据）
  function reset() {
    sessions.value = []
    currentId.value = null
    profile.value = {}
    selectedRole.value = 'default'
  }

  return {
    sessions, currentId, currentSession, messages,
    selectedRole, roles,
    profile,
    loading,
    init, newSession, switchSession, deleteSession,
    loadRoles, loadProfile,
    sendMessage, stopStreaming, regenerate, copyMessage, reset,
  }
})
