// server/scripts/verify-auth.mjs
// ─────────────────────────────────────────────────────────────
// 认证验收脚本：对着真实运行的服务跑一遍攻击与正常流程。
//
// 用法：
//   1. 另开终端 pnpm dev
//   2. node scripts/verify-auth.mjs
//
// 覆盖：
// - 注册 / 登录 / 获取当前用户
// - 密码只存哈希（直接查库验证）
// - token 里没有 PII
// - 无 token / 坏 token / 错误密码 → 401
// - 重复邮箱 → 409
// ─────────────────────────────────────────────────────────────
import 'dotenv/config'
import pg from 'pg'

const BASE = process.env.BASE_URL || 'http://localhost:3000'
const { Client } = pg

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`)
}

const suffix = Math.random().toString(36).slice(2, 8)
const email = `auth_${suffix}@test.local`
const password = 'Passw0rd!2024'
const displayName = '验收用户'

async function post(path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json().catch(() => ({})) }
}

// ── 1. 注册 ──────────────────────────────────────────────────
const reg = await post('/api/auth/register', { email, password, displayName })
check('注册返回 201', reg.status === 201, `status=${reg.status}`)
check('注册返回 token', typeof reg.body.token === 'string' && reg.body.token.length > 20)
check('注册响应不含密码哈希', !JSON.stringify(reg.body).includes('$2b$'))
check('注册响应不含明文密码', !JSON.stringify(reg.body).includes(password))

const payload = JSON.parse(Buffer.from(reg.body.token.split('.')[1], 'base64url').toString())
check(
  'token 只含 sub，不含邮箱/姓名',
  payload.sub && !payload.email && !payload.displayName,
  `keys=${Object.keys(payload).join(',')}`
)

// ── 2. 登录 ──────────────────────────────────────────────────
const login = await post('/api/auth/login', { email: email.toUpperCase(), password })
check('大小写不同的邮箱也能登录', login.status === 200, `status=${login.status}`)
check('登录返回 token', typeof login.body.token === 'string')

const token = login.body.token

// ── 3. 当前用户 ──────────────────────────────────────────────
const meRes = await fetch(`${BASE}/api/auth/me`, {
  headers: { authorization: `Bearer ${token}` },
})
const me = await meRes.json()
check('带 token 能取到当前用户', meRes.status === 200 && me.user?.email === email)

// ── 4. 未授权场景 ────────────────────────────────────────────
const noToken = await fetch(`${BASE}/api/auth/me`)
check('不带 token → 401', noToken.status === 401, `status=${noToken.status}`)

const badToken = await fetch(`${BASE}/api/auth/me`, {
  headers: { authorization: 'Bearer not-a-real-token' },
})
check('伪造 token → 401', badToken.status === 401, `status=${badToken.status}`)

const wrongPassword = await post('/api/auth/login', { email, password: 'wrong-password' })
check('密码错误 → 401', wrongPassword.status === 401, `status=${wrongPassword.status}`)
check(
  '登录失败不区分「邮箱不存在」和「密码错误」',
  wrongPassword.body?.error?.message === '邮箱或密码错误'
)

// ── 5. 重复注册 ──────────────────────────────────────────────
const dup = await post('/api/auth/register', { email, password })
check('重复邮箱 → 409', dup.status === 409, `status=${dup.status}`)

// ── 6. 直接查库：确认只存哈希 ────────────────────────────────
const client = new Client({ connectionString: process.env.DATABASE_URL })
await client.connect()
try {
  const { rows } = await client.query(
    'SELECT password_hash FROM users WHERE lower(email) = lower($1)',
    [email]
  )
  check('数据库中没有明文密码', rows[0]?.password_hash !== password)
  check('数据库中是 bcrypt 哈希', /^\$2[aby]\$/.test(rows[0]?.password_hash || ''))
} finally {
  await client.query('DELETE FROM users WHERE lower(email) = lower($1)', [email])
  await client.end()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（${results.length} 项检查）`)
process.exit(failed.length === 0 ? 0 : 1)
