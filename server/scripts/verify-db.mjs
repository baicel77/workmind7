// server/scripts/verify-db.mjs
// ─────────────────────────────────────────────────────────────
// 数据库层验收脚本：不依赖测试框架，直接验证「约束真的生效」。
//
// 为什么要有这个脚本？
// 因为你写了 schema 不等于约束生效了。外键、CHECK、唯一索引、事务回滚，
// 每一条都要用「故意做坏事」的方式验证一次，否则线上才发现就晚了。
//
// 用法：node scripts/verify-db.mjs
// 安全：所有测试数据都在事务里，最后 ROLLBACK，不污染库。
// ─────────────────────────────────────────────────────────────
import 'dotenv/config'
import pg from 'pg'
import { pool, query, withTransaction } from '../src/db/pool.js'

const { Client } = pg

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`)
}

const suffix = Math.random().toString(36).slice(2, 8)
const email = `verify_${suffix}@test.local`

const client = new Client({ connectionString: process.env.DATABASE_URL })
await client.connect()

try {
  // ── 1. 邮箱唯一性必须不区分大小写 ─────────────────────────
  await client.query('BEGIN')
  await client.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [
    `Case_${suffix}@Test.local`,
    'hash',
  ])

  let duplicateBlocked = false
  try {
    await client.query('SAVEPOINT sp_dup')
    await client.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [
      `case_${suffix}@test.local`,
      'hash2',
    ])
  } catch {
    duplicateBlocked = true
  }
  await client.query('ROLLBACK')
  check('邮箱唯一性不区分大小写', duplicateBlocked)

  // ── 2. 外键 ON DELETE CASCADE ─────────────────────────────
  await client.query('BEGIN')
  const user = await client.query(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
    [email, 'hash']
  )
  const userId = user.rows[0].id

  const conv = await client.query(
    'INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING id',
    [userId, '验证用会话']
  )
  const convId = conv.rows[0].id

  await client.query(
    'INSERT INTO messages (conversation_id, role, content) VALUES ($1, $2, $3)',
    [convId, 'user', '你好']
  )

  await client.query('DELETE FROM users WHERE id = $1', [userId])

  const leftovers = await client.query(
    `SELECT
       (SELECT count(*) FROM conversations WHERE user_id = $1)::int AS conversations,
       (SELECT count(*) FROM messages WHERE conversation_id = $2)::int AS messages`,
    [userId, convId]
  )
  check(
    '删除用户级联清理会话与消息',
    leftovers.rows[0].conversations === 0 && leftovers.rows[0].messages === 0,
    `conversations=${leftovers.rows[0].conversations}, messages=${leftovers.rows[0].messages}`
  )
  await client.query('ROLLBACK')

  // ── 3. CHECK 约束拦住非法 role ────────────────────────────
  await client.query('BEGIN')
  const u2 = await client.query(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
    [`check_${suffix}@test.local`, 'hash']
  )
  const c2 = await client.query(
    'INSERT INTO conversations (user_id) VALUES ($1) RETURNING id',
    [u2.rows[0].id]
  )

  let invalidRoleBlocked = false
  try {
    await client.query('SAVEPOINT sp_role')
    await client.query(
      'INSERT INTO messages (conversation_id, role, content) VALUES ($1, $2, $3)',
      [c2.rows[0].id, 'hacker', '注入']
    )
  } catch {
    invalidRoleBlocked = true
  }
  await client.query('ROLLBACK')
  check('CHECK 约束拦住非法 role', invalidRoleBlocked)

  // ── 4. 事务抛错必须回滚 ───────────────────────────────────
  const rollbackEmail = `tx_rollback_${suffix}@test.local`
  await withTransaction(async (tx) => {
    await tx.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [
      rollbackEmail,
      'hash',
    ])
    throw new Error('故意抛错，验证回滚')
  }).catch(() => {})

  const afterRollback = await query('SELECT 1 FROM users WHERE email = $1', [rollbackEmail])
  check('事务抛错后自动回滚', afterRollback.rowCount === 0)

  // ── 5. 事务正常提交必须可见 ───────────────────────────────
  const commitEmail = `tx_commit_${suffix}@test.local`
  await withTransaction(async (tx) => {
    await tx.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [
      commitEmail,
      'hash',
    ])
  })

  const afterCommit = await query('SELECT 1 FROM users WHERE email = $1', [commitEmail])
  check('事务提交后数据可见', afterCommit.rowCount === 1)

  // 清理
  await query('DELETE FROM users WHERE email = ANY($1)', [[commitEmail]])
} finally {
  await client.end()
  await pool.end()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（${results.length} 项检查）`)
process.exit(failed.length === 0 ? 0 : 1)
