// server/src/db/pool.js
// ─────────────────────────────────────────────────────────────
// 数据库连接池。
//
// 为什么用「池」而不是每次 new Client？
// 建立 TCP + 认证 + 初始化会话，一次要几毫秒到几十毫秒。
// 每个请求都新建连接，QPS 一上来数据库会先被连接数打爆。
// 池 = 复用一批长连接 + 排队 + 超时保护。
//
// 这个文件还负责两件事（统一在这里做，业务代码不用操心）：
// 1. 向 deps 注册 postgres 就绪检查
// 2. 向 deps 注册关停钩子（优雅退出时 pool.end()，否则连接泄漏）
// ─────────────────────────────────────────────────────────────
import pg from 'pg'
import { config } from '../config/index.js'
import { logger } from '../utils/logger.js'
import { registerCheck, onShutdown } from '../services/deps.js'
import { recordSpan } from '../utils/trace.js'

const { Pool } = pg

export const pool = new Pool({
  connectionString: config.db.url,
  max: config.db.poolMax,

  // 空闲连接 30s 后释放，避免占着数据库的连接数不放
  idleTimeoutMillis: 30_000,

  // 从池里拿连接最多等 3s。等不到就报错，而不是让请求无限挂起。
  connectionTimeoutMillis: 3_000,

  // 在 pg_stat_activity 里能一眼看出是谁的连接，排查问题极其有用
  application_name: 'workmind-server',
})

// 空闲连接被数据库单方面断开（比如 DB 重启、网络抖动）时会触发。
// 不监听的话，这个错误会变成 unhandledRejection 把进程带走。
pool.on('error', (err) => {
  logger.error('db.pool_idle_error', { err })
})

/**
 * 执行一条 SQL。参数必须用 $1/$2 占位，绝不要字符串拼接 —— 那是 SQL 注入。
 * @param {string} text
 * @param {unknown[]} [params]
 */
export async function query(text, params) {
  const startedAt = performance.now()
  try {
    const result = await pool.query(text, params)
    const durationMs = performance.now() - startedAt
    recordSpan('db.query', durationMs, { rows: result.rowCount })

    // 慢查询单独标出来：>200ms 就该看执行计划了
    if (durationMs > 200) {
      logger.warn('db.slow_query', {
        durationMs: Math.round(durationMs),
        rows: result.rowCount,
        sql: text.slice(0, 120),
      })
    } else {
      logger.debug('db.query', {
        durationMs: Math.round(durationMs),
        rows: result.rowCount,
        sql: text.slice(0, 120),
      })
    }

    return result
  } catch (err) {
    recordSpan('db.query', performance.now() - startedAt, { error: true })
    // 日志级别要反映「需不需要人介入」：
    // 23505（唯一冲突）是业务上预期内的分支（比如邮箱已注册），
    // 上层会翻译成 409，不该记为 error —— 否则告警会被噪音淹没。
    const level = err.code === '23505' ? 'warn' : 'error'
    logger[level]('db.query_failed', {
      err,
      sql: text.slice(0, 120),
      durationMs: Math.round(performance.now() - startedAt),
    })
    throw err
  }
}

/**
 * 在一个事务里执行 fn。
 *
 * 必须用同一个 client！如果 fn 内部调用了上面的 query()，
 * 那会从池里另拿一个连接，事务根本不会生效 —— 这是最常见的坑。
 * 所以 fn 收到的参数是 client，不是全局 query。
 *
 * @template T
 * @param {(client: pg.PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTransaction(fn) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    // 回滚失败也不能吞掉原始错误，否则排查时只看到 rollback 的错
    await client.query('ROLLBACK').catch((rollbackErr) => {
      logger.error('db.rollback_failed', { err: rollbackErr })
    })
    throw err
  } finally {
    client.release()
  }
}

// ── 注册到健康检查与关停流程 ──────────────────────────────────
registerCheck('postgres', async () => {
  const { rows } = await pool.query('SELECT 1 AS ok')
  if (rows[0].ok !== 1) throw new Error('postgres 探活返回异常')
})

onShutdown('postgres', async () => {
  await pool.end()
})

/**
 * 返回一个「执行器」：
 * - 传了 client（来自 withTransaction）就用它，保证在同一个事务里
 * - 没传就用连接池
 *
 * 为什么需要这个？
 * 仓储函数如果内部硬编码全局 query，就没法组合进事务：
 * 你在 withTransaction 里调仓储，它会从池里另拿一个连接，
 * 这个写入根本不在事务里 —— 回滚也回滚不掉。
 * 所以仓储统一接受一个可选的 client 参数。
 */
export function db(client) {
  if (!client) return query

  // 事务里直接用 client.query，必须单独计时，
  // 否则「事务内的 SQL」在 trace 里是隐形的
  return async (text, params) => {
    const startedAt = performance.now()
    try {
      const result = await client.query(text, params)
      recordSpan('db.query', performance.now() - startedAt, {
        rows: result.rowCount,
        tx: true,
      })
      return result
    } catch (err) {
      recordSpan('db.query', performance.now() - startedAt, { error: true, tx: true })
      throw err
    }
  }
}
