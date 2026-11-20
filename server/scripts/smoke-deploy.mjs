// server/scripts/smoke-deploy.mjs
// ─────────────────────────────────────────────────────────────
// 线上冒烟测试：给一个已部署的 URL，自动跑完上线验收。
//
// 用法：
//   BASE_URL=https://workmind-api.onrender.com pnpm smoke
//
// 会创建两个临时账号（随机邮箱）。如果本地环境有 DATABASE_URL，
// 脚本结束时会自动清理；否则会留下两条测试数据（可接受，但要知道）。
// ─────────────────────────────────────────────────────────────
import 'dotenv/config'

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '')
const TIMEOUT_MS = 15_000

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`)
}

async function api(path, { method = 'GET', token, body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, headers: res.headers, data }
}

const suffix = Math.random().toString(36).slice(2, 8)
const password = 'Passw0rd!2024'
const emailA = `smoke_a_${suffix}@test.local`
const emailB = `smoke_b_${suffix}@test.local`

console.log(`\n=== 线上冒烟：${BASE} ===\n`)

// ── 1. 健康检查 ──────────────────────────────────────────────
try {
  const live = await api('/health/live')
  check('存活探针 200', live.status === 200 && live.data.status === 'alive', `status=${live.status}`)
  check('响应带 X-Request-Id', Boolean(live.headers.get('x-request-id')))

  const ready = await api('/health/ready')
  const postgres = ready.data.checks?.find((c) => c.name === 'postgres')
  check('就绪探针 200', ready.status === 200, `status=${ready.status}`)
  check('数据库依赖正常', postgres?.ok === true, postgres?.error || '')
} catch (err) {
  check('服务可达', false, err.message)
  process.exit(1)
}

// ── 2. 错误契约 ──────────────────────────────────────────────
const notFound = await api('/api/does-not-exist')
check('未知路由返回 404', notFound.status === 404, `status=${notFound.status}`)
check('错误体含 code 与 requestId', Boolean(notFound.data.error?.code && notFound.data.error?.requestId))

const anonymous = await api('/api/chat/conversations')
check('未登录访问业务接口 → 401', anonymous.status === 401, `status=${anonymous.status}`)

// ── 3. 注册与登录 ─────────────────────────────────────────────
const regA = await api('/api/auth/register', {
  method: 'POST',
  body: { email: emailA, password },
})
check('注册返回 201', regA.status === 201, `status=${regA.status}`)
check('注册不泄漏密码哈希', !JSON.stringify(regA.data).includes('$2b$'))
const tokenA = regA.data.token

const login = await api('/api/auth/login', {
  method: 'POST',
  body: { email: emailA.toUpperCase(), password },
})
check('大小写不同也能登录', login.status === 200, `status=${login.status}`)

const me = await api('/api/auth/me', { token: tokenA })
check('带 token 获取当前用户', me.status === 200 && me.data.user?.email === emailA)

const wrong = await api('/api/auth/login', {
  method: 'POST',
  body: { email: emailA, password: 'wrong-password' },
})
check('密码错误 → 401 且不区分原因', wrong.status === 401 && wrong.data.error?.message === '邮箱或密码错误')

const badToken = await api('/api/auth/me', { token: 'not-a-real-token' })
check('伪造 token → 401', badToken.status === 401, `status=${badToken.status}`)

// ── 4. 越权隔离 ──────────────────────────────────────────────
const regB = await api('/api/auth/register', {
  method: 'POST',
  body: { email: emailB, password },
})
check('第二个账号注册成功', regB.status === 201, `status=${regB.status}`)
const tokenB = regB.data.token

const created = await api('/api/chat/conversations', {
  method: 'POST',
  token: tokenA,
  body: { title: 'smoke 会话' },
})
check('创建会话 201', created.status === 201, `status=${created.status}`)
const convId = created.data.conversation?.id

const crossRead = await api(`/api/chat/conversations/${convId}/messages`, { token: tokenB })
check('B 读 A 的会话 → 404', crossRead.status === 404, `status=${crossRead.status}`)

// ── 5. 幂等 ──────────────────────────────────────────────────
const idemKey = `smoke-${suffix}-0001`
const idemHeaders = { 'idempotency-key': idemKey }

const idem1 = await api('/api/chat/conversations', {
  method: 'POST',
  token: tokenA,
  body: { title: '幂等冒烟' },
  headers: idemHeaders,
})
const idem2 = await api('/api/chat/conversations', {
  method: 'POST',
  token: tokenA,
  body: { title: '幂等冒烟' },
  headers: idemHeaders,
})

check('幂等：首次 201', idem1.status === 201, `status=${idem1.status}`)
check(
  '幂等：重放返回同一 id',
  idem2.data.conversation?.id === idem1.data.conversation?.id,
  idem1.data.conversation?.id
)

// ── 6. 清理（仅本地跑时执行，避免误删本地库）──────────────────
const isLocal = /localhost|127\.0\.0\.1/.test(BASE)

if (process.env.DATABASE_URL && isLocal) {
  try {
    const { default: pg } = await import('pg')
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    await client.query('DELETE FROM users WHERE lower(email) = ANY($1)', [
      [emailA.toLowerCase(), emailB.toLowerCase()],
    ])
    await client.end()
    console.log('\n本地临时账号已清理')
  } catch (err) {
    console.log(`\n清理失败（不影响结果）：${err.message}`)
  }
} else if (!isLocal) {
  console.log('\n提示：线上冒烟会留下两个 @test.local 账号，可手动清理')
}

const failed = results.filter((r) => !r.ok)
console.log(
  `\n${failed.length === 0 ? '上线验收全部通过' : `${failed.length} 项失败`}（${results.length} 项检查）`
)
if (failed.length > 0) {
  console.log('\n失败项：')
  for (const item of failed) console.log(` - ${item.name}`)
}
process.exit(failed.length === 0 ? 0 : 1)
