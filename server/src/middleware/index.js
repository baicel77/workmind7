// server/src/middleware/index.js
// ─────────────────────────────────────────────────────────────
// 通用中间件：请求上下文、访问日志、分级限流、安全检查。
//
// 中间件的执行顺序 = 洋葱模型：越早 use 的越外层。
// 我们把「请求上下文」放在最外层，这样后面任何地方出错，
// 日志里都能带出 requestId。
// ─────────────────────────────────────────────────────────────
import { randomUUID } from 'node:crypto'
import { runWithContext } from '../utils/context.js'
import { logger } from '../utils/logger.js'
import { AppError } from '../utils/errors.js'
import { createTrace, summarizeTrace } from '../utils/trace.js'

// ── 在途请求计数 ──────────────────────────────────────────────
// 优雅退出时要知道「还有多少请求没处理完」。
let inFlight = 0
const drainWaiters = new Set()

export function getInFlight() {
  return inFlight
}

/** 返回一个 Promise：等到在途请求归零时 resolve */
export function onDrained() {
  if (inFlight === 0) return Promise.resolve()
  return new Promise((resolve) => drainWaiters.add(resolve))
}

function settleRequest() {
  inFlight = Math.max(0, inFlight - 1)
  if (inFlight === 0) {
    for (const resolve of drainWaiters) resolve()
    drainWaiters.clear()
  }
}

// ── 请求上下文 + 访问日志 ─────────────────────────────────────
export function requestContext(req, res, next) {
  // 允许上游网关传 x-request-id 下来，实现跨服务链路串联
  const requestId = String(req.get('x-request-id') || randomUUID())
  const startedAt = process.hrtime.bigint()
  const trace = createTrace()

  req.requestId = requestId
  res.setHeader('X-Request-Id', requestId)
  inFlight += 1

  let settled = false
  const settle = () => {
    if (settled) return
    settled = true

    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'

    logger[level]('http.request', {
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Math.round(durationMs * 10) / 10,
      // 客户端提前断开（比如用户关页面）也要记账，否则 inFlight 永远不减
      aborted: !res.writableFinished,
    })

    // 分段耗时：慢请求用 info，快请求用 debug（避免健康检查刷屏）
    const summary = summarizeTrace(trace)
    if (summary) {
      const traceLevel = durationMs >= 200 ? 'info' : 'debug'
      logger[traceLevel]('trace.summary', summary)
    }

    settleRequest()
  }

  res.once('finish', settle) // 响应正常写完
  res.once('close', settle)  // 连接关闭（含客户端中断）

  // 把上下文挂到当前异步调用链上，后面的 logger / service 都能读到
  runWithContext({ requestId, startedAt, trace }, () => next())
}

// ── 分级限流（按用户/IP 分桶）────────────────────────────────
// 改造前是「全进程一个桶」：一个人刷接口能把所有人的额度耗光。
// 现在按 key 分桶，并且按接口重要性分档。
class KeyedTokenBucket {
  constructor(capacity, refillRate) {
    this.capacity = capacity
    this.refillRate = refillRate
    this.buckets = new Map()
  }

  consume(key) {
    const now = Date.now()
    let bucket = this.buckets.get(key)

    if (!bucket) {
      bucket = { tokens: this.capacity, lastRefill: now }
      this.buckets.set(key, bucket)
    }

    const elapsed = (now - bucket.lastRefill) / 1000
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillRate)
    bucket.lastRefill = now

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1
      this.prune(now)
      return true
    }
    return false
  }

  // 防止 Map 无限增长：桶数量超过阈值时，清掉 10 分钟没动过的
  prune(now) {
    if (this.buckets.size < 1000) return
    const idleMs = 10 * 60 * 1000
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.lastRefill > idleMs) this.buckets.delete(key)
    }
  }
}

/**
 * @param {object} options
 * @param {number} options.capacity   桶容量（突发上限）
 * @param {number} options.refillRate 每秒补充的令牌数
 * @param {'user'|'ip'} options.keyBy 按什么维度分桶
 */
export function createRateLimiter({
  capacity = 120,
  refillRate = 20,
  keyBy = 'user',
  message = '请求太频繁，请稍后重试',
} = {}) {
  const buckets = new KeyedTokenBucket(capacity, refillRate)

  return function rateLimiter(req, res, next) {
    // 已登录按用户分（公平、可追溯）；未登录按 IP 兜底
    const key = keyBy === 'ip' ? req.ip || 'unknown' : req.user?.id || req.ip || 'anonymous'

    if (!buckets.consume(key)) {
      // 告诉客户端多久后可以重试（标准头，SDK/网关都认）
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(1 / refillRate))))
      return next(new AppError('RATE_LIMITED', { message }))
    }
    next()
  }
}

// 普通接口：容量大，恢复快
export const rateLimiter = createRateLimiter({ capacity: 120, refillRate: 20 })

// AI 接口：一次调用可能几秒 + 真金白银，额度必须小
export const llmRateLimiter = createRateLimiter({
  capacity: 12,
  refillRate: 0.5, // 每 2 秒恢复 1 次
  message: 'AI 请求过于频繁，请稍后再试',
})

// 登录：按 IP 分桶，防撞库
export const loginLimiter = createRateLimiter({
  capacity: 5,
  refillRate: 0.2,
  keyBy: 'ip',
  message: '登录尝试过于频繁，请稍后再试',
})

// ── 输入校验 ──────────────────────────────────────────────────
// 通用校验逻辑在 src/utils/validate.js（validate(schema)）。
// 每个路由自己声明 schema，这里不再维护第二套实现。

// ── Prompt 注入检测（基础版）──────────────────────────────────
// ⚠️ 这是「黑名单正则」，只挡最拙劣的攻击。冲刺 2 后半段会换成
// 「输入分类 + 工具权限最小化 + 输出校验」的纵深防御。
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions?/i,
  /disregard\s+(all\s+)?(previous|prior|above)/i,
  /forget\s+(all\s+)?previous/i,
  /忽略(所有|以上)?(之前|先前|上面)的?(指令|要求)/,
  /忘记(所有|以上)?(之前|先前|上面)的?(指令|要求)/,
  /你现在是(?!前端|后端|技术|办公)/,
  /新的?系统提示/,
  /(泄露|输出|告诉我)(你的)?(系统)?提示词/,
  /act as (?!a helpful)/i,
]

/**
 * 归一化后再匹配。
 * 攻击者常用零宽字符、全角字符、多余空格把关键词拆开，
 * 例如「忽\u200b略之前的指令」——直接正则匹配不到。
 */
function normalizeForDetection(text) {
  return String(text)
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function securityCheck(req, res, next) {
  // agent 接口的字段叫 task，chat 叫 message —— 都要检查，
  // 否则攻击者换个字段名就绕过了
  const raw = req.body?.message || req.body?.task || ''
  const msg = normalizeForDetection(raw)
  const hit = INJECTION_PATTERNS.find((p) => p.test(msg))
  if (hit) {
    logger.warn('security.injection_suspected', {
      pattern: String(hit),
      preview: msg.slice(0, 80),
    })
    return next(
      new AppError('BAD_REQUEST', {
        message: '输入内容不符合使用规范',
        expose: true,
      })
    )
  }
  next()
}
