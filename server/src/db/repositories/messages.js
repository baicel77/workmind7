// server/src/db/repositories/messages.js
// ─────────────────────────────────────────────────────────────
// 消息仓储。
//
// 两个细节值得注意：
// 1. 取「最近 N 条」不能直接 ORDER BY id ASC LIMIT N —— 那是最老的 N 条。
//    正确做法是子查询 DESC LIMIT，外层再 ASC 还原顺序。
// 2. 查询里 JOIN conversations 校验 user_id，是「纵深防御」：
//    即使上层忘了校验归属，这里也查不出别人的消息。
// ─────────────────────────────────────────────────────────────
import { db } from '../pool.js'

function mapMessage(row) {
  if (!row) return null
  return {
    id: Number(row.id),
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    createdAt: row.created_at,
  }
}

/**
 * 追加一条消息。
 * @param {{ conversationId: string, role: 'user'|'assistant'|'system', content: string, inputTokens?: number, outputTokens?: number }} input
 * @param {import('pg').PoolClient} [client]
 */
export async function appendMessage(
  { conversationId, role, content, inputTokens = 0, outputTokens = 0 },
  client
) {
  const run = db(client)
  const { rows } = await run(
    `INSERT INTO messages (conversation_id, role, content, input_tokens, output_tokens)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, conversation_id, role, content, input_tokens, output_tokens, created_at`,
    [conversationId, role, content, inputTokens, outputTokens]
  )
  return mapMessage(rows[0])
}

/**
 * 取某会话最近 limit 条消息（按时间正序返回）。
 * JOIN conversations 确保只能读到自己名下的会话。
 */
export async function listRecentMessages({ conversationId, userId, limit = 40 }) {
  const { rows } = await db()(
    `SELECT *
       FROM (
         SELECT m.id, m.conversation_id, m.role, m.content,
                m.input_tokens, m.output_tokens, m.created_at
           FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
          WHERE m.conversation_id = $1
            AND c.user_id = $2
          ORDER BY m.id DESC
          LIMIT $3
       ) recent
      ORDER BY id ASC`,
    [conversationId, userId, limit]
  )
  return rows.map(mapMessage)
}

/**
 * 删除某会话最后一条 assistant 消息。
 * 用于「重新生成」：避免旧回答和新回答都留在库里。
 */
export async function deleteLastAssistantMessage({ conversationId, userId }) {
  const { rowCount } = await db()(
    `DELETE FROM messages
      WHERE id = (
        SELECT m.id
          FROM messages m
          JOIN conversations c ON c.id = m.conversation_id
         WHERE m.conversation_id = $1
           AND c.user_id = $2
           AND m.role = 'assistant'
         ORDER BY m.id DESC
         LIMIT 1
      )`,
    [conversationId, userId]
  )
  return rowCount
}
