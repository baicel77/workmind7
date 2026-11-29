// server/src/routes/chat.js
// ─────────────────────────────────────────────────────────────
// 对话路由：会话 CRUD + 流式对话（落库版）。
//
// 相比改造前，身份和数据的来源全变了：
// - 身份：req.user.id（来自 JWT），不再信任 req.body.userId
// - 历史：Postgres，不再用内存 Map
// - 归属：所有查询都带 user_id
//
// 一个重要的取舍：**精确缓存被移除了**。
// 原因见下面 stream 里的注释 —— 多轮对话里按 message 命中的缓存会返回错误答案。
// ─────────────────────────────────────────────────────────────
import express from 'express'
import { z } from 'zod'
import { HumanMessage, AIMessage, SystemMessage } from '@langchain/core/messages'
import { streamChat } from '../services/llm.js'
import { trackAbort } from '../utils/abort.js'
import { summarizeTrace } from '../utils/trace.js'
import { sleep } from '../utils/async.js'
import { recordSpan } from '../utils/trace.js'
import {
  trimHistory,
  getProfile,
  profileToContext,
  extractAndUpdateProfile,
} from '../services/chat/memory.js'
import { llmRateLimiter, securityCheck } from '../middleware/index.js'
import { validate } from '../utils/validate.js'
import { idempotency } from '../middleware/idempotency.js'
import { AppError, asyncHandler, sendSseError } from '../utils/errors.js'
import { logger } from '../utils/logger.js'
import { withTransaction } from '../db/pool.js'
import {
  createConversation,
  listConversations,
  findConversationById,
  touchConversation,
  deleteConversation,
} from '../db/repositories/conversations.js'
import { appendMessage, listRecentMessages, deleteLastAssistantMessage } from '../db/repositories/messages.js'
import { recordApiCall } from './monitor.js'

export const chatRouter = express.Router()

// 内置角色预设
const ROLES = {
  default: '你是 WorkMind AI，一个智能办公助手，回答简洁专业。',
  tech: '你是资深技术顾问，精通 Vue3、React、Node.js 等前端技术栈。回答要有代码示例，说明清楚原理。',
  hr: '你是 HR 助理，熟悉劳动法规、公司政策、绩效管理、招聘流程。回答要有温度，兼顾政策合规和员工关怀。',
  legal: '你是法务助理，熟悉合同法、知识产权、劳动合同。回答要严谨，必要时建议咨询专业律师。',
}

const StreamSchema = z.object({
  message: z.string().min(1, '消息不能为空').max(4000, '消息过长'),
  conversationId: z.string().uuid('会话 id 格式不正确').optional(),
  role: z.string().max(32).optional(),
  regenerate: z.boolean().optional(),
})

const CreateConversationSchema = z.object({
  title: z.string().trim().max(60).optional(),
})

function makeTitle(message) {
  const title = message.replace(/\s+/g, ' ').trim()
  return title.length > 20 ? `${title.slice(0, 20)}…` : title || '新对话'
}

function toLangChainMessage(row) {
  if (row.role === 'user') return new HumanMessage(row.content)
  if (row.role === 'system') return new SystemMessage(row.content)
  return new AIMessage(row.content)
}

// ── POST /api/chat/stream ─────────────────────────────────────
chatRouter.post(
  '/stream',
  llmRateLimiter,
  validate(StreamSchema),
  securityCheck,
  asyncHandler(async (req, res) => {
    const { message, conversationId, role = 'default', regenerate = false } = req.body
    const userId = req.user.id
    const startedAt = Date.now()

    // ── 1. 先确定会话（在写 SSE header 之前，失败可以正常返回 JSON 错误）──
    let conversation

    let promptText = message

    if (conversationId) {
      conversation = await findConversationById({ id: conversationId, userId })
      if (!conversation) {
        // 别人的会话 / 不存在的会话，都返回 404：
        // 如果用 403，等于告诉攻击者「这个 id 确实存在」
        throw new AppError('NOT_FOUND', { message: '会话不存在', expose: true })
      }

      if (regenerate) {
        const history = await listRecentMessages({
          conversationId: conversation.id,
          userId,
          limit: 40,
        })
        const lastUser = [...history].reverse().find((m) => m.role === 'user')
        if (!lastUser) {
          throw new AppError('NOT_FOUND', {
            message: '没有可重新生成的用户消息',
            expose: true,
          })
        }
        // 删掉旧回答，避免重载后新旧两条 assistant 都在
        await deleteLastAssistantMessage({ conversationId: conversation.id, userId })
        promptText = lastUser.content
      } else {
        await appendMessage({ conversationId: conversation.id, role: 'user', content: message })
      }
    } else {
      if (regenerate) {
        throw new AppError('BAD_REQUEST', {
          message: '重新生成需要 conversationId',
          expose: true,
        })
      }
      // 新建会话 + 写入第一条消息，必须在同一个事务里：
      // 否则可能出现「会话建了但消息没写进去」的空会话
      conversation = await withTransaction(async (client) => {
        const created = await createConversation(
          { userId, title: makeTitle(message) },
          client
        )
        await appendMessage(
          { conversationId: created.id, role: 'user', content: message },
          client
        )
        return created
      })
    }

    // ── 2. 从这里开始是 SSE，错误只能往流里写 ──
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')

    const send = (event, data) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }
    }

    // 客户端断开（关页面/断网）时，取消在途的模型调用。
    // 不取消的话，模型会继续生成、继续计费，而结果没人要。
    const controller = new AbortController()
    const untrack = trackAbort(controller)
    const onClientClose = () => {
      if (!res.writableFinished) controller.abort(new Error('客户端已断开'))
    }
    res.once('close', onClientClose)

    // 放在 try 外：用户中途停止时，catch 里要保存已生成的部分
    let fullReply = ''
    let inputTokens = 0
    let outputTokens = 0

    try {
      send('start', { conversationId: conversation.id })

      // ── 3. 取上下文（已包含刚写入的这条用户消息）──
      const rows = await listRecentMessages({
        conversationId: conversation.id,
        userId,
        limit: 40,
      })
      const trimmed = trimHistory(rows.map(toLangChainMessage), 2000)

      const baseSystem = ROLES[role] || ROLES.default
      const profileCtx = profileToContext(getProfile(userId))
      const systemPrompt = baseSystem + profileCtx

      // 关于缓存：原来用「system + 当前 message」做 key，这在多轮对话里是错的。
      // 同一个问题在不同上下文下的正确回答不同，命中了缓存就会答非所问。
      // 要做缓存应该做「语义缓存」（问题向量相似才命中），那是冲刺 6 的事。
      // 这里选择不做，而不是做一个错的。

      const stream = streamChat({
        messages: [new SystemMessage(systemPrompt), ...trimmed],
        signal: controller.signal,
      })

      for await (const chunk of stream) {
        if (chunk.content) {
          fullReply += chunk.content
          send('token', { token: chunk.content })
        }
        if (chunk.usage_metadata) {
          inputTokens = chunk.usage_metadata.input_tokens || 0
          outputTokens = chunk.usage_metadata.output_tokens || 0
        }
      }

      // ── 4. 助手回复落库 + 更新会话活跃时间（同一事务）──
      // 注意：绝不能把 LLM 调用包在事务里 —— 一个 30 秒的请求会占着连接，
      // 连接池很快就被打满。事务只包 DB 写。
      await withTransaction(async (client) => {
        await appendMessage(
          {
            conversationId: conversation.id,
            role: 'assistant',
            content: fullReply,
            inputTokens,
            outputTokens,
          },
          client
        )
        await touchConversation({ id: conversation.id, userId }, client)
      })

      // ── 5. 更新用户画像（增强功能，最多等 1.5s）──
      // 画像提取走结构化输出，模型/网络抖动时可能卡很久。
      // 它不该阻塞用户看到回答，所以给一个硬上限：超过就先返回。
      const profileStartedAt = performance.now()
      const profileTask = extractAndUpdateProfile(userId, promptText, fullReply).catch((e) => {
        logger.warn('profile.extract_failed', { userId, error: e.message })
      })
      const profileFinished = await Promise.race([
        profileTask.then(() => true),
        sleep(1500).then(() => false),
      ])
      recordSpan('profile', performance.now() - profileStartedAt, {
        timedOut: !profileFinished,
      })
      if (!profileFinished) {
        logger.warn('profile.timeout', { userId, waitedMs: 1500 })
      }
      if (!res.writableEnded) send('profile_updated', {})

      send('done', {
        conversationId: conversation.id,
        fromCache: false,
        inputTokens,
        outputTokens,
        // 前端/调试可以直接看到这次请求的时间花在哪
        timings: summarizeTrace(),
      })

      recordApiCall({
        feature: 'chat',
        inputTokens,
        outputTokens,
        latencyMs: Date.now() - startedAt,
        fromCache: false,
      })
    } catch (err) {
      // 用户主动停止：连接已断，不需要再写错误事件
      if (controller.signal.aborted) {
        // 关键：把已经生成的部分落库，否则刷新后只剩用户消息
        const partial = fullReply.trim()
        const content = partial ? `${partial}\n\n（已停止生成）` : '（已停止生成）'

        try {
          await withTransaction(async (client) => {
            await appendMessage(
              { conversationId: conversation.id, role: 'assistant', content, inputTokens, outputTokens },
              client
            )
            await touchConversation({ id: conversation.id, userId }, client)
          })
        } catch (persistErr) {
          logger.warn('chat.partial_persist_failed', { err: persistErr })
        }

        logger.info('chat.stream_aborted', { userId, partialChars: partial.length })
        return
      }
      logger.error('chat.stream_error', { err })
      sendSseError(res, err)
    } finally {
      res.off('close', onClientClose)
      untrack()
      if (!res.writableEnded) res.end()
    }
  })
)

// ── GET /api/chat/conversations ──────────────────────────────
chatRouter.get(
  '/conversations',
  asyncHandler(async (req, res) => {
    const conversations = await listConversations(req.user.id)
    res.json({ conversations })
  })
)

// ── POST /api/chat/conversations ─────────────────────────────
chatRouter.post(
  '/conversations',
  validate(CreateConversationSchema),
  idempotency(),
  asyncHandler(async (req, res) => {
    const conversation = await createConversation({
      userId: req.user.id,
      title: req.body.title || '新对话',
    })
    res.status(201).json({ conversation })
  })
)

// ── GET /api/chat/conversations/:id/messages ─────────────────
chatRouter.get(
  '/conversations/:id/messages',
  asyncHandler(async (req, res) => {
    const conversation = await findConversationById({
      id: req.params.id,
      userId: req.user.id,
    })
    if (!conversation) {
      throw new AppError('NOT_FOUND', { message: '会话不存在', expose: true })
    }

    const messages = await listRecentMessages({
      conversationId: conversation.id,
      userId: req.user.id,
      limit: 200,
    })
    res.json({ conversation, messages })
  })
)

// ── DELETE /api/chat/conversations/:id ───────────────────────
chatRouter.delete(
  '/conversations/:id',
  asyncHandler(async (req, res) => {
    const removed = await deleteConversation({
      id: req.params.id,
      userId: req.user.id,
    })
    if (!removed) {
      throw new AppError('NOT_FOUND', { message: '会话不存在', expose: true })
    }
    res.json({ success: true })
  })
)

// ── GET /api/chat/profile ────────────────────────────────────
// 只返回当前登录用户的画像，不再接受路径参数（那是越权入口）
chatRouter.get('/profile', (req, res) => {
  res.json(getProfile(req.user.id))
})

// ── GET /api/chat/roles ──────────────────────────────────────
chatRouter.get('/roles', (req, res) => {
  res.json({
    roles: [
      { id: 'default', label: '通用助手', icon: '🤖', desc: '日常问答、通用任务' },
      { id: 'tech', label: '技术顾问', icon: '💻', desc: '代码、架构、技术方案' },
      { id: 'hr', label: 'HR 助理', icon: '📋', desc: '人事政策、绩效、招聘' },
      { id: 'legal', label: '法务助理', icon: '⚖️', desc: '合同、合规、法律问题' },
    ],
  })
})
