import { describe, it, expect } from 'vitest'
import { isRetryable, backoffDelay, retry, streamWithRetry } from '../../src/services/resilience.js'

function errWith(code, status) {
  const err = new Error(code || 'boom')
  if (code) err.code = code
  if (status) err.status = status
  return err
}

async function* gen(items) {
  for (const item of items) yield { content: item }
}

describe('isRetryable', () => {
  it('429 与 5xx 可重试', () => {
    expect(isRetryable(errWith('X', 429))).toBe(true)
    expect(isRetryable(errWith('X', 503))).toBe(true)
  })

  it('4xx 不可重试', () => {
    expect(isRetryable(errWith('X', 400))).toBe(false)
    expect(isRetryable(errWith('X', 401))).toBe(false)
  })

  it('网络错误可重试，主动取消不可重试', () => {
    expect(isRetryable(errWith('ECONNRESET'))).toBe(true)
    expect(isRetryable(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(false)
  })
})

describe('backoffDelay', () => {
  it('始终落在 [1, ceiling] 区间内', () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const ceiling = Math.min(5000, 300 * 2 ** attempt)
      const delay = backoffDelay(attempt, { baseMs: 300, maxMs: 5000 })
      expect(delay).toBeGreaterThanOrEqual(1)
      expect(delay).toBeLessThanOrEqual(ceiling)
    }
  })
})

describe('retry', () => {
  it('瞬时失败后重试成功', async () => {
    let calls = 0
    const value = await retry(
      async () => {
        calls += 1
        if (calls < 3) throw errWith('ECONNRESET')
        return 'ok'
      },
      { retries: 3, baseMs: 1, maxMs: 2 }
    )
    expect(value).toBe('ok')
    expect(calls).toBe(3)
  })

  it('不可重试错误只调用一次', async () => {
    let calls = 0
    await expect(
      retry(
        async () => {
          calls += 1
          throw errWith('X', 400)
        },
        { retries: 3, baseMs: 1 }
      )
    ).rejects.toThrow()
    expect(calls).toBe(1)
  })

  it('重试耗尽后抛出', async () => {
    let calls = 0
    await expect(
      retry(
        async () => {
          calls += 1
          throw errWith('ECONNRESET')
        },
        { retries: 2, baseMs: 1, maxMs: 2 }
      )
    ).rejects.toThrow()
    expect(calls).toBe(3)
  })
})

describe('streamWithRetry', () => {
  it('首 token 前失败可重试', async () => {
    let created = 0
    const chunks = []
    for await (const chunk of streamWithRetry(
      async () => {
        created += 1
        if (created < 3) throw errWith('ECONNRESET')
        return gen(['a', 'b'])
      },
      { retries: 2, firstTokenTimeoutMs: 1000, totalTimeoutMs: 2000 }
    )) {
      chunks.push(chunk.content)
    }
    expect(chunks.join('')).toBe('ab')
    expect(created).toBe(3)
  })

  it('吐字后失败不重试（避免重复输出）', async () => {
    let created = 0
    const consume = async () => {
      for await (const _ of streamWithRetry(
        async () => {
          created += 1
          return (async function* () {
            yield { content: 'x' }
            throw new Error('mid-stream')
          })()
        },
        { retries: 2, firstTokenTimeoutMs: 1000, totalTimeoutMs: 2000 }
      )) {
        // 消费
      }
    }
    await expect(consume()).rejects.toThrow('mid-stream')
    expect(created).toBe(1)
  })

  it('外部取消立即停止且不重试', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new Error('client gone')), 20)

    let created = 0
    const consume = async () => {
      for await (const _ of streamWithRetry(
        async (signal) => {
          created += 1
          return (async function* () {
            await new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            })
          })()
        },
        { retries: 3, firstTokenTimeoutMs: 5000, signal: controller.signal }
      )) {
        // 消费
      }
    }

    await expect(consume()).rejects.toThrow()
    expect(created).toBe(1)
  })
})
