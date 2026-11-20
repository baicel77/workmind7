// server/src/routes/health.js
// ─────────────────────────────────────────────────────────────
// 健康检查分两种，语义完全不同，混用会出生产事故：
//
// /health/live  存活探针：进程还活着吗？
//   → 只返回 200，绝不检查外部依赖。
//   → 因为「数据库挂了」不该重启应用（重启也没用，反而制造雪崩）。
//
// /health/ready 就绪探针：我现在能接流量吗？
//   → 检查 DB / Redis / 向量库等依赖。
//   → 失败返回 503，负载均衡把流量摘走，但容器不重启。
// ─────────────────────────────────────────────────────────────
import express from 'express'
import { readFileSync } from 'node:fs'
import { cache } from '../services/cache.js'
import { listChecks, runChecks } from '../services/deps.js'
import { asyncHandler } from '../utils/errors.js'

export const healthRouter = express.Router()

const startedAt = Date.now()

// 用 import.meta.url 定位 package.json，不依赖进程 cwd
const pkg = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
)

function uptimeSeconds() {
  return Math.floor((Date.now() - startedAt) / 1000)
}

// 存活：只要进程能处理 HTTP，就是活着
healthRouter.get('/live', (req, res) => {
  res.json({ status: 'alive', uptime: uptimeSeconds() })
})

// 就绪：依赖全绿才返回 200
healthRouter.get(
  '/ready',
  asyncHandler(async (req, res) => {
    const result = await runChecks()
    res.status(result.ok ? 200 : 503).json({
      status: result.ok ? 'ready' : 'not_ready',
      uptime: uptimeSeconds(),
      checks: result.checks,
    })
  })
)

// 汇总：给人和调试用，不用于探针（探针只该关心 live / ready）
healthRouter.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'workmind-server',
    version: pkg.version,
    uptime: uptimeSeconds(),
    checks: listChecks(),
    cache: cache.getStats(),
  })
})
