// server/scripts/migrate.mjs
// ─────────────────────────────────────────────────────────────
// 数据库迁移执行器。
//
// 设计要点（面试高频）：
// 1. 迁移表记录「哪些版本已执行」——幂等性由表保证，不靠 IF NOT EXISTS
// 2. 每个迁移在自己的事务里执行：失败就回滚，不会留下半截 schema
// 3. checksum 校验：已执行的迁移文件被改动过就报错，防止「本地改了但线上没改」
// 4. advisory lock：多实例同时启动时只有一个能跑迁移，其余等待
//
// 用法：
//   pnpm migrate           执行所有待执行迁移
//   pnpm migrate:status    只查看状态，不执行
//
// 注意：这里故意不 import 完整的 config —— 迁移脚本只需要数据库，
// 不应该依赖 DEEPSEEK_API_KEY。否则 CI 里跑迁移还得配模型密钥。
// 配置按需加载，是工程上的基本素养。
// ─────────────────────────────────────────────────────────────
import 'dotenv/config'
import { readdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const { Client } = pg
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url))
const LOCK_KEY = 'workmind:migrations'

function requireDatabaseUrl() {
  const url = process.env.DATABASE_URL
  if (!url) {
    console.error('✖ 缺少 DATABASE_URL，请先在 server/.env 中配置')
    process.exit(1)
  }
  return url
}

async function main() {
  const statusOnly = process.argv.includes('--status')

  const client = new Client({
    connectionString: requireDatabaseUrl(),
    application_name: 'workmind-migrate',
  })

  await client.connect()

  try {
    // 会话级锁：多个实例同时部署时，只有一个真正执行迁移
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [LOCK_KEY])

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `)

    const files = (await readdir(MIGRATIONS_DIR))
      .filter((f) => f.endsWith('.sql'))
      .sort()

    const appliedRows = await client.query('SELECT version, checksum FROM schema_migrations')
    const applied = new Map(appliedRows.rows.map((r) => [r.version, r.checksum]))

    let pending = 0

    for (const file of files) {
      const version = path.basename(file, '.sql')
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex').slice(0, 16)

      if (applied.has(version)) {
        if (applied.get(version) !== checksum) {
          throw new Error(
            `迁移 ${version} 已执行过，但文件内容被修改过（checksum 不一致）。\n` +
              '  已执行的迁移不允许改写，请新增一个迁移文件。'
          )
        }
        console.log(`= ${version} 已执行，跳过`)
        continue
      }

      pending += 1

      if (statusOnly) {
        console.log(`· ${version} 待执行`)
        continue
      }

      console.log(`→ 执行 ${version} ...`)
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query(
          'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
          [version, checksum]
        )
        await client.query('COMMIT')
        console.log(`✓ ${version} 完成`)
      } catch (err) {
        await client.query('ROLLBACK')
        throw new Error(`迁移 ${version} 失败：${err.message}`)
      }
    }

    if (!statusOnly && pending === 0) {
      console.log('没有待执行的迁移')
    }
  } finally {
    // 释放锁（连接断开时也会自动释放，这里显式做是为了可读性）
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_KEY]).catch(() => {})
    await client.end()
  }
}

main().catch((err) => {
  console.error('✖ 迁移失败：', err.message)
  process.exit(1)
})
