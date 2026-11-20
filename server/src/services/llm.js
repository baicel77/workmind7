// server/src/services/llm.js
// ─────────────────────────────────────────────────────────────
// 模型调用的统一入口：超时 + 重试 + 取消。
//
// 业务代码不应该直接调 chatModel.stream —— 那样每个调用点都要自己处理
// 超时、重试、客户端断开。这些是横切关注点，必须收敛到一处。
// ─────────────────────────────────────────────────────────────
import { chatModel } from './model.js'
import { retry, streamWithRetry } from './resilience.js'
import { recordSpan } from '../utils/trace.js'

// 首 token 30s：连不上或上游卡住时要快速失败，别让用户干等
const FIRST_TOKEN_TIMEOUT_MS = 30_000
// 总时长 120s：防止极端长尾请求一直占着连接
const TOTAL_TIMEOUT_MS = 120_000

/**
 * 流式对话（带首 token 超时、总时长超时、失败重试、外部取消）。
 *
 * @param {object} options
 * @param {any[]} options.messages LangChain 消息数组
 * @param {AbortSignal} [options.signal] 外部取消信号（客户端断开 / 服务关停）
 * @param {number} [options.retries] 吐字之前的最大重试次数
 */
export async function* streamChat({
  messages,
  signal,
  retries = 1,
  firstTokenTimeoutMs = FIRST_TOKEN_TIMEOUT_MS,
  totalTimeoutMs = TOTAL_TIMEOUT_MS,
} = {}) {
  const startedAt = performance.now()
  let firstTokenMs = null
  let chars = 0

  try {
    for await (const chunk of streamWithRetry(
      (attemptSignal) => chatModel.stream(messages, { signal: attemptSignal }),
      { retries, signal, firstTokenTimeoutMs, totalTimeoutMs }
    )) {
      if (firstTokenMs === null && chunk?.content) {
        firstTokenMs = Math.round(performance.now() - startedAt)
      }
      if (chunk?.content) chars += chunk.content.length
      yield chunk
    }
  } finally {
    // 客户端中断、超时、正常结束都会走到这里 —— 失败路径的耗时同样有价值
    recordSpan('llm', performance.now() - startedAt, {
      firstTokenMs,
      chars,
    })
  }
}

/**
 * 非流式调用（结构化输出、工具决策、评分等）。
 * 重试 2 次：这些调用是幂等的（同样的输入应该得到同样的结果），可以放心重试。
 */
export async function invokeChat({ messages, signal, retries = 2, timeoutMs = TOTAL_TIMEOUT_MS } = {}) {
  const startedAt = performance.now()

  try {
    return await retry(
      () => {
        const timeoutSignal = AbortSignal.timeout(timeoutMs)
        const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
        return chatModel.invoke(messages, { signal: combined })
      },
      { retries, signal }
    )
  } finally {
    recordSpan('llm.invoke', performance.now() - startedAt)
  }
}
