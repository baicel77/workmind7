// server/src/db/repositories/conversations.js
// ─────────────────────────────────────────────────────────────
// 会话仓储。
//
// 最重要的设计：**所有查询都带 user_id 条件**。
// 不是「先查出来再判断是不是自己的」，而是「在 SQL 里就只查自己的」。
//
// 为什么？因为「查出来再判断」有两个坑：
// 1. 一旦某个分支忘了判断，就漏了（越权 bug 大多这么来的）
// 2. 数据已经在内存里了，日志、异常、调试工具都可能把它打出来
//
// 另外：查不到自己名下的会话时，返回 null，由上层翻译成 404（不是 403）。
// 403 等于告诉攻击者「这个 id 确实存在，只是不给你看」。
// ─────────────────────────────────────────────────────────────
import { db } from '../pool.js'

function mapConversation(row) {
  if (!row) return null
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // 列表接口会带消息数；详情接口不一定有，缺省交给前端按 0 处理
    messageCount: row.message_count == null ? undefined : Number(row.message_count),
  }
}

const SELECT_FIELDS = 'id, user_id, title, created_at, updated_at'

/**
 * @param {{ userId: string, title?: string }} input
 * @param {import('pg').PoolClient} [client] 传入则在事务内执行
 */
export async function createConversation({ userId, title = '新对话' }, client) {
  const run = db(client)
  const { rows } = await run(
    `INSERT INTO conversations (user_id, title)
     VALUES ($1, $2)
     RETURNING ${SELECT_FIELDS}`,
    [userId, title]
  )
  return mapConversation(rows[0])
}

/** 只返回当前用户的会话，按最近活跃排序 */
export async function listConversations(userId, { limit = 50 } = {}) {
  const { rows } = await db()(
    `SELECT c.id, c.user_id, c.title, c.created_at, c.updated_at,
            (SELECT count(*)::int
               FROM messages m
              WHERE m.conversation_id = c.id) AS message_count
       FROM conversations c
      WHERE c.user_id = $1
      ORDER BY c.updated_at DESC
      LIMIT $2`,
    [userId, limit]
  )
  return rows.map(mapConversation)
}

/**
 * 按 id 查会话，但**必须同时匹配 user_id**。
 * 别人的会话在这里直接查不到 → 上层返回 404。
 */
export async function findConversationById({ id, userId }) {
  const { rows } = await db()(
    `SELECT ${SELECT_FIELDS}
       FROM conversations
      WHERE id = $1 AND user_id = $2`,
    [id, userId]
  )
  return mapConversation(rows[0])
}

/** 更新最近活跃时间（发消息后调用，用于列表排序） */
export async function touchConversation({ id, userId }, client) {
  const run = db(client)
  await run(
    `UPDATE conversations SET updated_at = now()
      WHERE id = $1 AND user_id = $2`,
    [id, userId]
  )
}

/** 删除会话（messages 靠外键级联删除）。返回是否真的删到了 */
export async function deleteConversation({ id, userId }) {
  const { rowCount } = await db()(
    `DELETE FROM conversations WHERE id = $1 AND user_id = $2`,
    [id, userId]
  )
  return rowCount === 1
}
