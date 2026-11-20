// server/scripts/verify-authz.mjs
// ─────────────────────────────────────────────────────────────
// 越权验收脚本：注册两个用户，用 B 的身份去碰 A 的数据。
//
// 核心断言：**别人的资源必须返回 404，不是 403。**
// 403 等于告诉攻击者「这个 id 确实存在，只是不给你看」；
// 404 让「不存在」和「无权访问」无法区分，攻击者连枚举都做不到。
//
// 用法：
//   1. 另开终端 pnpm dev
//   2. node scripts/verify-authz.mjs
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
const userA = { email: `alice_${suffix}@test.local`, password: 'Passw0rd!2024' }
const userB = { email: `bob_${suffix}@test.local`, password: 'Passw0rd!2024' }

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

async function register(user) {
  const { status, data } = await api('/api/auth/register', {
    method: 'POST',
    body: user,
  })
  if (status !== 201) throw new Error(`注册失败：${status} ${JSON.stringify(data)}`)
  return data.token
}

const tokenA = await register(userA)
const tokenB = await register(userB)

// ── A 建一个会话 ─────────────────────────────────────────────
const created = await api('/api/chat/conversations', {
  method: 'POST',
  token: tokenA,
  body: { title: 'A 的私密会话' },
})
check('A 创建会话 → 201', created.status === 201, `status=${created.status}`)
const convId = created.data.conversation?.id

// ── 列表隔离 ─────────────────────────────────────────────────
const listA = await api('/api/chat/conversations', { token: tokenA })
check(
  'A 的列表里能看到自己的会话',
  listA.data.conversations?.some((c) => c.id === convId)
)

const listB = await api('/api/chat/conversations', { token: tokenB })
check(
  'B 的列表里看不到 A 的会话',
  !listB.data.conversations?.some((c) => c.id === convId),
  `B 有 ${listB.data.conversations?.length ?? 0} 个会话`
)

// ── 读消息：越权必须是 404 ───────────────────────────────────
const readA = await api(`/api/chat/conversations/${convId}/messages`, { token: tokenA })
check('A 能读自己的会话消息', readA.status === 200, `status=${readA.status}`)

const readB = await api(`/api/chat/conversations/${convId}/messages`, { token: tokenB })
check('B 读 A 的会话消息 → 404', readB.status === 404, `status=${readB.status}`)
check(
  '返回 404 而不是 403（防止 id 枚举）',
  readB.data?.error?.code === 'NOT_FOUND'
)

// ── 删除：越权必须是 404，且不能真的删掉 ─────────────────────
const delB = await api(`/api/chat/conversations/${convId}`, { method: 'DELETE', token: tokenB })
check('B 删 A 的会话 → 404', delB.status === 404, `status=${delB.status}`)

const stillThere = await api(`/api/chat/conversations/${convId}/messages`, { token: tokenA })
check('A 的会话没被 B 删掉', stillThere.status === 200)

// ── 匿名访问 ─────────────────────────────────────────────────
const anon = await api('/api/chat/conversations')
check('匿名访问会话列表 → 401', anon.status === 401, `status=${anon.status}`)

// ── A 自己删，必须成功 ───────────────────────────────────────
const delA = await api(`/api/chat/conversations/${convId}`, { method: 'DELETE', token: tokenA })
check('A 删除自己的会话 → 200', delA.status === 200, `status=${delA.status}`)

const afterDelete = await api(`/api/chat/conversations/${convId}/messages`, { token: tokenA })
check('删除后 A 也读不到 → 404', afterDelete.status === 404)

// ── 清理测试用户（级联删除会话）──────────────────────────────
const client = new Client({ connectionString: process.env.DATABASE_URL })
await client.connect()
try {
  await client.query('DELETE FROM users WHERE lower(email) = ANY($1)', [
    [userA.email.toLowerCase(), userB.email.toLowerCase()],
  ])
} finally {
  await client.end()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（${results.length} 项检查）`)
process.exit(failed.length === 0 ? 0 : 1)
