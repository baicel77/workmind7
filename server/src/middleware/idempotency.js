// server/src/middleware/idempotency.js
// ─────────────────────────────────────────────────────────────
// 幂等键中间件：同一个用户 + 同一个 Idempotency-Key，请求体相同 → 只执行一次。
//
// 解决的真实问题：用户手抖点两下「提交」、网络超时后客户端自动重试、
// 网关重放 —— 都会产生两条一模一样的业务记录。
//
// 实现要点：
// 1. 用数据库唯一约束「抢锁」，而不是先查后插（并发下先查后插必错）
// 2. 抢到锁的请求执行完，把响应写回去；后来者直接重放这个响应
// 3. 同一个 key 配不同请求体 → 422（防止复用 key 篡改参数）
// 4. 处理中的请求 → 409（让客户端等，而不是重复执行）
// 5. 5xx 不落库并释放 key（失败应该允许重试）
// ─────────────────────────────────────────────────────────────
import { createHash } from 'node:crypto'
import { query } from '../db/pool.js'
import { AppError } from '../utils/errors.js'
import { logger } from '../utils/logger.js'

// 处理中超过 5 分钟视为「进程崩了/请求中断」，允许重新执行
const PROCESSING_STALE_MS = 5 * 60 * 1000
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,200}$/

let insertsSinceCleanup = 0

function cleanupOldKeys() {
  insertsSinceCleanup += 1
  if (insertsSinceCleanup < 100) return

  insertsSinceCleanup = 0
  query("DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours'").catch((err) => {
    logger.warn('idempotency.cleanup_failed', { err })
  })
}

function hashRequest(req) {
  const payload = JSON.stringify({
    method: req.method,
    path: req.baseUrl + req.path,
    body: req.body ?? null,
  })
  return createHash('sha256').update(payload).digest('hex')
}

export function idempotency() {
  return async function idempotencyMiddleware(req, res, next) {
    const key = req.get('idempotency-key')

    // 没带这个头就退化成普通请求（幂等是「可选增强」，不是强制要求）
    if (!key) return next()

    if (!KEY_PATTERN.test(key)) {
      return next(
        new AppError('BAD_REQUEST', {
          message: 'Idempotency-Key 必须是 8~200 位的字母/数字/下划线/中划线',
          expose: true,
        })
      )
    }

    const userId = req.user?.id
    if (!userId) {
      return next(new AppError('UNAUTHORIZED', { message: '请先登录', expose: true }))
    }

    const requestHash = hashRequest(req)

    try {
      // 抢锁：唯一约束保证并发下只有一个请求能插进去
      const inserted = await query(
        `INSERT INTO idempotency_keys (key, user_id, request_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, key) DO NOTHING`,
        [key, userId, requestHash]
      )

      if (inserted.rowCount === 0) {
        const { rows } = await query(
          `SELECT request_hash, status, response_status, response_body, created_at
             FROM idempotency_keys
            WHERE user_id = $1 AND key = $2`,
          [userId, key]
        )
        const existing = rows[0]

        // 同一个 key 换了请求体：拒绝。否则客户端可以拿一个 key 反复改参数。
        if (existing.request_hash !== requestHash) {
          throw new AppError('VALIDATION_FAILED', {
            message: '同一个 Idempotency-Key 不能用于不同的请求体',
            expose: true,
          })
        }

        if (existing.status === 'completed') {
          res.setHeader('Idempotent-Replayed', 'true')
          return res.status(existing.response_status).json(existing.response_body)
        }

        const ageMs = Date.now() - new Date(existing.created_at).getTime()
        if (ageMs < PROCESSING_STALE_MS) {
          throw new AppError('CONFLICT', {
            message: '相同请求正在处理中，请稍后重试',
            expose: true,
          })
        }

        // 陈旧的处理中记录：允许重新执行
        await query(
          'UPDATE idempotency_keys SET created_at = now() WHERE user_id = $1 AND key = $2',
          [userId, key]
        )
      }

      cleanupOldKeys()

      // 接管响应：成功/业务失败都记录，5xx 释放 key
      const originalJson = res.json.bind(res)
      res.json = async (body) => {
        try {
          if (res.statusCode < 500) {
            await query(
              `UPDATE idempotency_keys
                  SET status = 'completed',
                      response_status = $1,
                      response_body = $2,
                      completed_at = now()
                WHERE user_id = $3 AND key = $4`,
              [res.statusCode, body, userId, key]
            )
          } else {
            // 5xx 是「这次没干成」，必须释放 key 让客户端能重试
            await query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [
              userId,
              key,
            ])
          }
        } catch (err) {
          logger.error('idempotency.persist_failed', { err })
        }
        return originalJson(body)
      }

      next()
    } catch (err) {
      next(err)
    }
  }
}
