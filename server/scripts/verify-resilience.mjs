// server/scripts/verify-resilience.mjs
// ─────────────────────────────────────────────────────────────
// 可靠性验收：重试/退避/流式超时/取消，以及上传与限流。
//
// Part A 不需要网络和模型：全部用假的异步生成器验证语义。
// Part B 需要服务在跑（pnpm dev）：验证上传校验和登录限流。
// ─────────────────────────────────────────────────────────────
import 'dotenv/config'
import fs from 'node:fs/promises'
import pg from 'pg'
import { createRateLimiter } from '../src/middleware/index.js'
import {
  isRetryable,
  backoffDelay,
  retry,
  streamWithRetry,
  sleep,
} from '../src/services/resilience.js'

const BASE = process.env.BASE_URL || 'http://localhost:3000'
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`)
}

function errWith(code, status) {
  const err = new Error(code || 'boom')
  if (code) err.code = code
  if (status) err.status = status
  return err
}

// ══════════════════════════════════════════════════════════════
// Part A · 纯逻辑
// ══════════════════════════════════════════════════════════════

check('429 可重试', isRetryable(errWith('X', 429)))
check('5xx 可重试', isRetryable(errWith('X', 503)))
check('4xx 不可重试', !isRetryable(errWith('X', 400)))
check('ECONNRESET 可重试', isRetryable(errWith('ECONNRESET')))
check(
  'AbortError 不可重试',
  !isRetryable(Object.assign(new Error('aborted'), { name: 'AbortError' }))
)

let boundsOk = true
for (let i = 0; i < 8; i++) {
  const delay = backoffDelay(i, { baseMs: 300, maxMs: 5000 })
  const ceiling = Math.min(5000, 300 * 2 ** i)
  if (delay < 1 || delay > ceiling) boundsOk = false
}
check('退避时间在 [1, ceiling] 内（有 jitter 上界）', boundsOk)

let calls = 0
const value = await retry(
  async () => {
    calls += 1
    if (calls < 3) throw errWith('ECONNRESET')
    return 'ok'
  },
  { retries: 3, baseMs: 5, maxMs: 10 }
)
check('瞬时失败后重试成功', value === 'ok' && calls === 3, `calls=${calls}`)

let calls2 = 0
await retry(
  async () => {
    calls2 += 1
    throw errWith('X', 400)
  },
  { retries: 3, baseMs: 5 }
).catch(() => {})
check('不可重试错误直接抛出（只调用 1 次）', calls2 === 1, `calls=${calls2}`)

let calls3 = 0
await retry(
  async () => {
    calls3 += 1
    throw errWith('ECONNRESET')
  },
  { retries: 2, baseMs: 5, maxMs: 10 }
).catch(() => {})
check('重试耗尽后抛出', calls3 === 3, `calls=${calls3}`)

// ── 流式：首 token 前失败可重试 ───────────────────────────────
async function* gen(items) {
  for (const item of items) yield { content: item }
}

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
check('流式：首 token 前失败可重试', chunks.join('') === 'ab' && created === 3, `created=${created}`)

// ── 流式：吐字后失败不重试 ───────────────────────────────────
created = 0
let midStreamError = null
try {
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
    // 消费掉
  }
} catch (err) {
  midStreamError = err
}
check(
  '流式：吐字后失败不重试（避免重复输出）',
  created === 1 && midStreamError?.message === 'mid-stream',
  `created=${created}`
)

// ── 流式：首 token 超时（模拟一个遵守 signal 的上游）──────────
created = 0
const start = Date.now()
try {
  for await (const _ of streamWithRetry(
    async (signal) => {
      created += 1
      return (async function* () {
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })()
    },
    { retries: 1, firstTokenTimeoutMs: 80, totalTimeoutMs: 5000 }
  )) {
    // 消费掉
  }
} catch {
  // 预期超时
}
const elapsed = Date.now() - start
check(
  '首 token 超时：中断并重试一次',
  created === 2 && elapsed < 2000,
  `created=${created}, ${elapsed}ms`
)

// ── 流式：外部取消立即停止，不重试 ───────────────────────────
const ac = new AbortController()
setTimeout(() => ac.abort(new Error('client gone')), 50)
created = 0
try {
  for await (const _ of streamWithRetry(
    async (signal) => {
      created += 1
      return (async function* () {
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })()
    },
    { retries: 3, firstTokenTimeoutMs: 5000, signal: ac.signal }
  )) {
    // 消费掉
  }
} catch {
  // 预期取消
}
check('外部取消立即停止且不重试', created === 1, `created=${created}`)

// ── 限流：按用户隔离 ─────────────────────────────────────────
const limiter = createRateLimiter({ capacity: 2, refillRate: 0 })
const fakeReq = (id) => ({ user: { id }, ip: '127.0.0.1' })
const fakeRes = { headers: {}, setHeader(k, v) { this.headers[k] = v } }

let blockedA = false
let blockedB = false
const pass = () => {}

limiter(fakeReq('A'), fakeRes, pass)
limiter(fakeReq('A'), fakeRes, pass)
limiter(fakeReq('A'), fakeRes, (err) => { if (err) blockedA = true })
limiter(fakeReq('B'), fakeRes, (err) => { if (err) blockedB = true })

check('A 超出额度被限流', blockedA)
check('A 被限流不影响 B（按用户分桶）', !blockedB)

// ══════════════════════════════════════════════════════════════
// Part B · HTTP（需要服务在跑）
// ══════════════════════════════════════════════════════════════
const suffix = Math.random().toString(36).slice(2, 8)
const email = `res_${suffix}@test.local`
const password = 'Passw0rd!2024'

const reg = await fetch(`${BASE}/api/auth/register`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password }),
})
const { token } = await reg.json()

// 记录上传目录当前文件数
const before = (await fs.readdir('./uploads')).length

async function upload(name, bytes, type) {
  const form = new FormData()
  form.append('file', new Blob([Buffer.from(bytes)], { type }), name)
  return fetch(`${BASE}/api/knowledge/documents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  })
}

const fakePdf = await upload('fake.pdf', '这根本不是 PDF', 'application/pdf')
check('伪装成 PDF 的文本 → 422', fakePdf.status === 422, `status=${fakePdf.status}`)

const fakeTxt = await upload('evil.txt', Buffer.from([0x41, 0x00, 0x42]), 'text/plain')
check('含 NUL 字节的文本 → 422', fakeTxt.status === 422, `status=${fakeTxt.status}`)

const after = (await fs.readdir('./uploads')).length
check('上传失败后临时文件被清理', after === before, `before=${before}, after=${after}`)

// ── 登录限流：5 次容量，第 6 次应该 429 ─────────────────────
const statuses = []
let retryAfter = null
for (let i = 0; i < 6; i++) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'wrong-password' }),
  })
  statuses.push(res.status)
  if (res.status === 429) retryAfter = res.headers.get('retry-after')
}
check(
  '登录连续失败会被限流（第 6 次 429）',
  statuses.slice(0, 5).every((s) => s === 401) && statuses[5] === 429,
  `statuses=${statuses.join(',')}`
)
check('429 返回 Retry-After 头', retryAfter !== null, `Retry-After=${retryAfter}`)

// 清理
const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
await client.connect()
try {
  await client.query('DELETE FROM users WHERE lower(email) = lower($1)', [email])
} finally {
  await client.end()
}

const failed = results.filter((r) => !r.ok)
console.log(
  `\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（${results.length} 项检查）`
)
process.exit(failed.length === 0 ? 0 : 1)
