// server/src/app.js
// ─────────────────────────────────────────────────────────────
// 构建 Express 应用（不监听端口）。
//
// 为什么要把 app 和 listen 拆开？
// 因为测试要用 supertest 直接打 app —— 如果 import 就 listen，
// 测试会占端口、互相冲突、还没法并行。
// 「应用」和「进程」是两个不同的职责。
// ─────────────────────────────────────────────────────────────
import express from 'express'
import helmet from 'helmet'
import compression from 'compression'
import cors from 'cors'
import { config } from './config/index.js'
// 副作用导入：初始化连接池，并把 postgres 注册进健康检查与关停流程
import './db/pool.js'
import { requestContext } from './middleware/index.js'
import { errorMiddleware, notFoundHandler } from './utils/errors.js'
import { requireAuth } from './middleware/auth.js'
import { chatRouter } from './routes/chat.js'
import { knowledgeRouter } from './routes/knowledge.js'
import { agentRouter } from './routes/agent.js'
import { workflowRouter } from './routes/workflow.js'
import { erpRouter } from './routes/erp.js'
import { promptRouter } from './routes/prompt.js'
import { monitorRouter } from './routes/monitor.js'
import { healthRouter } from './routes/health.js'
import { authRouter } from './routes/auth.js'

export const app = express()

app.disable('x-powered-by') // 别告诉攻击者你用什么框架

// ── 基础中间件（顺序很重要）────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }))

// gzip 必须跳过 SSE：否则流式输出会被缓冲，前端一个字都收不到
app.use(
  compression({
    filter: (req, res) => {
      const contentType = res.getHeader('Content-Type') || ''
      if (String(contentType).includes('text/event-stream')) return false
      return compression.filter(req, res)
    },
  })
)

app.use(
  cors({
    origin: config.app.allowedOrigins,
    credentials: true,
  })
)

// 请求上下文要放在 body 解析之前：
// 这样连「JSON 格式错误」这种 400，日志里也有 requestId
app.use(requestContext)

app.use(express.json({ limit: '5mb' }))
app.use(express.urlencoded({ extended: false, limit: '5mb' }))

// ── 路由 ──────────────────────────────────────────────────────
app.use('/health', healthRouter)
app.use('/api/auth', authRouter)
app.use('/api/chat', requireAuth, chatRouter)
app.use('/api/knowledge', requireAuth, knowledgeRouter)
app.use('/api/agent', requireAuth, agentRouter)
app.use('/api/workflow', requireAuth, workflowRouter)
app.use('/api/erp', requireAuth, erpRouter)
app.use('/api/prompt', requireAuth, promptRouter)
app.use('/api/monitor', requireAuth, monitorRouter)

// ── 兜底：404 与统一错误出口（必须在所有路由之后）──────────────
app.use(notFoundHandler)
app.use(errorMiddleware)

export default app
