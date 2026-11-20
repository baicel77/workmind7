// server/src/services/resilience.js
// ─────────────────────────────────────────────────────────────
// 可靠性原语：重试、退避、流式超时。
//
// 三个必须想清楚的问题：
// 1. 什么错能重试？（4xx 不能，429/5xx/网络抖动可以）
// 2. 重试几次、隔多久？（指数退避 + jitter，防止重试风暴）
// 3. 流式输出吐了一半失败了，能重试吗？（不能，用户会看到重复内容）
// ─────────────────────────────────────────────────────────────
import { logger } from '../utils/logger.js'

const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
])

/**
 * 判断一个错误是否值得重试。
 *
 * 核心原则：**只重试「重试了结果可能不同」的错误**。
 * - 401/403/400：重试一百次也一样，不重试
 * - 429：上游限流，等一会儿再来
 * - 5xx：上游临时故障，可以重试
 * - 网络错误：典型的瞬时故障，可以重试
 */
export function isRetryable(err) {
  if (!err) return false
  if (err.name === 'AbortError' || err.code === 'ABORT_ERR') return false

  const status = err.status ?? err.statusCode
  if (status === 429) return true
  if (status >= 500 && status < 600) return true
  if (status >= 400 && status < 500) return false

  if (RETRYABLE_CODES.has(err.code)) return true
  return /timeout|timed out|超时|socket hang up|ECONNRESET/i.test(err.message || '')
}

/**
 * 指数退避 + 全抖动（full jitter）。
 *
 * 为什么需要 jitter？
 * 假设上游挂了，1000 个客户端同时失败、同时等 1s、同时重试 —— 上游刚恢复就被打垮。
 * 把等待时间随机化，能把重试流量打散。
 */
export function backoffDelay(attempt, { baseMs = 300, maxMs = 5000 } = {}) {
  const ceiling = Math.min(maxMs, baseMs * 2 ** attempt)
  return Math.max(1, Math.floor(Math.random() * ceiling))
}

/** 可被 abort 的 sleep：关停/客户端断开时要能立刻醒 */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(signal.reason ?? new Error('aborted'))
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    function onAbort() {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('aborted'))
    }

    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 执行一个异步函数，失败时按退避策略重试。
 * 注意：fn 必须是「幂等」的，否则重试会产生副作用（重复扣款、重复发通知）。
 */
export async function retry(fn, { retries = 2, baseMs = 300, maxMs = 5000, signal, onRetry } = {}) {
  let attempt = 0

  while (true) {
    try {
      return await fn(attempt)
    } catch (err) {
      if (signal?.aborted) throw err
      if (!isRetryable(err) || attempt >= retries) throw err

      const delay = backoffDelay(attempt, { baseMs, maxMs })
      onRetry?.({ attempt: attempt + 1, delay, err })
      await sleep(delay, signal)
      attempt += 1
    }
  }
}

const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 30_000
const DEFAULT_TOTAL_TIMEOUT_MS = 120_000

/**
 * 流式生成器的「可重试」包装。
 *
 * 两种超时要分开：
 * - 首 token 超时（30s）：连不上 / 上游卡住，应该快速失败
 * - 总时长超时（120s）：防止极端长尾一直占着连接
 *
 * 重试规则：**一旦已经吐过字，就绝不重试**。
 * 否则用户会看到前半段回答重复两遍。
 *
 * @param {(signal: AbortSignal) => Promise<AsyncIterable<any>>} createStream
 */
export async function* streamWithRetry(createStream, {
  retries = 1,
  firstTokenTimeoutMs = DEFAULT_FIRST_TOKEN_TIMEOUT_MS,
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  signal,
  onRetry,
} = {}) {
  let attempt = 0
  let emitted = false

  while (true) {
    const attemptController = new AbortController()

    const totalTimer = setTimeout(
      () => attemptController.abort(new Error('模型总时长超时')),
      totalTimeoutMs
    )
    const firstTokenTimer = setTimeout(
      () => attemptController.abort(new Error('模型首 token 超时')),
      firstTokenTimeoutMs
    )

    // 外部取消（客户端断开 / 服务关停）与内部超时取并集
    const attemptSignal = signal
      ? AbortSignal.any([signal, attemptController.signal])
      : attemptController.signal

    try {
      const stream = await createStream(attemptSignal)

      for await (const chunk of stream) {
        if (!emitted && chunk?.content) {
          emitted = true
          clearTimeout(firstTokenTimer) // 已经开始吐字，首 token 超时不再适用
        }
        yield chunk
      }
      return
    } catch (err) {
      // 我们自己触发的超时（外部 signal 没动），且还没吐过字 → 可以重试
      const abortedByTimeout = attemptController.signal.aborted && !signal?.aborted
      const canRetry = !emitted && (abortedByTimeout || isRetryable(err))

      if (!canRetry || signal?.aborted || attempt >= retries) {
        throw err
      }

      const delay = backoffDelay(attempt)
      onRetry?.({ attempt: attempt + 1, delay, err })
      logger.warn('resilience.retry', {
        attempt: attempt + 1,
        delayMs: delay,
        code: err.code,
        message: err.message?.slice(0, 100),
      })
      await sleep(delay, signal)
      attempt += 1
    } finally {
      clearTimeout(totalTimer)
      clearTimeout(firstTokenTimer)
    }
  }
}
