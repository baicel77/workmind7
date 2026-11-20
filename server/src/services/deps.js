// server/src/services/deps.js
// ─────────────────────────────────────────────────────────────
// 依赖健康检查 + 关停钩子。
//
// 为什么单独抽一个注册表？
// 因为 M2 会接入 Postgres、M4 会接入 Redis、之后还有向量库。
// 健康检查和优雅退出都应该「谁接入谁注册」，而不是让 health.js 认识所有依赖。
// 这叫控制反转：health 只负责「挨个跑」，不负责「知道有哪些」。
// ─────────────────────────────────────────────────────────────
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { withTimeout } from '../utils/async.js'
import { logger } from '../utils/logger.js'

/** @type {Map<string, () => Promise<void> | void>} */
const checks = new Map()

/** @type {Array<{ name: string, fn: () => Promise<void> | void }>} */
const shutdownHooks = []

/**
 * 注册一个就绪检查。fn 抛错 = 该依赖不可用。
 * @param {string} name
 * @param {() => Promise<void> | void} fn
 */
export function registerCheck(name, fn) {
  checks.set(name, fn)
}

export function listChecks() {
  return [...checks.keys()]
}

/**
 * 注册一个关停钩子（关连接池、flush 缓冲……）。
 * 关停时按注册的逆序执行 —— 先启动的依赖最后关。
 */
export function onShutdown(name, fn) {
  shutdownHooks.push({ name, fn })
}

export async function closeDependencies() {
  for (const { name, fn } of [...shutdownHooks].reverse()) {
    try {
      await fn()
      logger.info('deps.closed', { dependency: name })
    } catch (err) {
      logger.error('deps.close_failed', { dependency: name, err })
    }
  }
}

/**
 * 把错误转成一句能看的话。
 * 有些底层错误（比如 Node 的 AggregateError）message 是空字符串，
 * 直接写 err.message 会让你在 health 输出里看到 "error": ""，等于没信息。
 */
function errorText(err) {
  if (!err) return 'unknown error'
  if (err.message) return err.message
  if (Array.isArray(err.errors) && err.errors.length) {
    return err.errors.map((e) => e.message || e.code || String(e)).join('; ')
  }
  return err.code || String(err)
}

/**
 * 跑所有就绪检查。每个检查独立超时，避免一个卡死的依赖拖垮整个探针。
 * 返回 { ok, checks: [{ name, ok, latencyMs, error? }] }
 */
export async function runChecks({ timeoutMs = 800 } = {}) {
  const entries = [...checks.entries()]

  const results = await Promise.all(
    entries.map(async ([name, fn]) => {
      const startedAt = performance.now()
      try {
        await withTimeout(Promise.resolve().then(fn), timeoutMs, `依赖检查 ${name}`)
        return { name, ok: true, latencyMs: Math.round(performance.now() - startedAt) }
      } catch (err) {
        return {
          name,
          ok: false,
          latencyMs: Math.round(performance.now() - startedAt),
          error: errorText(err),
        }
      }
    })
  )

  return {
    ok: results.every((r) => r.ok),
    checks: results,
  }
}

// ── 内置检查：事件循环延迟 ────────────────────────────────────
// Node 是单线程的。事件循环一旦被同步代码阻塞，所有请求都会卡住，
// 而 CPU 利用率可能看起来很正常 —— 这是最难排查的线上问题之一。
// 用 perf_hooks 持续采样，p99 超过阈值就认为「我不健康」。
const EVENT_LOOP_P99_LIMIT_MS = 200

const eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 })
eventLoopHistogram.enable()

registerCheck('event_loop', () => {
  const p99Ms = eventLoopHistogram.percentile(99) / 1e6
  if (p99Ms > EVENT_LOOP_P99_LIMIT_MS) {
    throw new Error(`事件循环延迟 p99=${p99Ms.toFixed(0)}ms，超过阈值 ${EVENT_LOOP_P99_LIMIT_MS}ms`)
  }
})
