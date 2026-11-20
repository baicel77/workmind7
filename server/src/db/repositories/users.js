// server/src/db/repositories/users.js
// ─────────────────────────────────────────────────────────────
// 用户仓储层：所有 users 表的 SQL 只出现在这里。
//
// 为什么要有 Repository？
// 1. 路由/服务层不写 SQL：换表结构、加缓存、加分库时只改这一层
// 2. SQL 集中：一眼能看出哪些查询走了索引、有没有拼接字符串
// 3. 可测试：可以 mock 这一层，不必连数据库测业务逻辑
//
// 约定：对外返回 camelCase 的领域对象，不把 snake_case 的数据库行泄漏出去。
// ─────────────────────────────────────────────────────────────
import { query } from '../pool.js'
import { AppError } from '../../utils/errors.js'

function mapUser(row) {
  if (!row) return null
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at,
  }
}

/**
 * 创建用户。邮箱重复由数据库唯一索引兜底，这里翻译成 409。
 */
export async function createUser({ email, passwordHash, displayName = '' }) {
  try {
    const { rows } = await query(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES ($1, $2, $3)
       RETURNING id, email, display_name, created_at`,
      [email, passwordHash, displayName]
    )
    return mapUser(rows[0])
  } catch (err) {
    // 23505 = unique_violation。不要先 SELECT 再 INSERT：
    // 并发下两个请求会同时查到「不存在」，然后一个插入失败、一个插入成功，
    // 但错误信息会变成丑陋的 500。交给数据库约束判断才可靠。
    if (err.code === '23505') {
      throw new AppError('CONFLICT', { message: '该邮箱已注册', expose: true, cause: err })
    }
    throw err
  }
}

/**
 * 按邮箱查用户（登录用）。返回包含 passwordHash 的完整对象。
 * 注意 lower(email) = lower($1)：必须和 users_email_lower_uq 表达式一致，才会走索引。
 */
export async function findUserByEmail(email) {
  const { rows } = await query(
    `SELECT id, email, password_hash, display_name, created_at
       FROM users
      WHERE lower(email) = lower($1)
      LIMIT 1`,
    [email]
  )
  if (!rows[0]) return null
  return { ...mapUser(rows[0]), passwordHash: rows[0].password_hash }
}

/** 按 id 查用户（返回公开字段，不含密码哈希） */
export async function findUserById(id) {
  const { rows } = await query(
    `SELECT id, email, display_name, created_at
       FROM users
      WHERE id = $1`,
    [id]
  )
  return mapUser(rows[0])
}
