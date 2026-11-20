// server/src/index.js
// ─────────────────────────────────────────────────────────────
// 进程入口：监听端口 + 优雅退出。
// 应用本身的构建在 app.js（方便测试用 supertest 直接打 app）。
// ─────────────────────────────────────────────────────────────
import { app } from './app.js'
import { config, describeConfig } from './config/index.js'
import { logger } from './utils/logger.js'
import { getInFlight, onDrained } from './middleware/index.js'
import { closeDependencies } from './services/deps.js'
import { abortAll, activeAborts } from './utils/abort.js'

const server = app.listen(config.app.port, () => {
  logger.info('server.started', {
    url: `http://localhost:${config.app.port}`,
    ...describeConfig(),
  })
})

// 教学点：keepAliveTimeout 必须比负载均衡器的 idle timeout 长，
// 否则会出现「LB 以为连接可用，后端刚好关掉」的 502 闪断。
server.keepAliveTimeout = 65_000
server.headersTimeout = 66_000

server.on('error', (err) => {
  logger.fatal('server.listen_failed', { err })
  process.exit(1)
})

// ── 优雅退出 ──────────────────────────────────────────────────
const SHUTDOWN_TIMEOUT_MS = 10_000
let shuttingDown = false

async function shutdown(signal) {
  if (shuttingDown) {
    logger.warn('server.shutdown.ignored', { signal })
    return
  }
  shuttingDown = true

  logger.info('server.shutdown.start', {
    signal,
    inFlight: getInFlight(),
  })

  // 兜底：K8s 默认 30s 后 SIGKILL，这里 10s 还没完就自己退，避免死等
  const forceExit = setTimeout(() => {
    logger.error('server.shutdown.force_exit', { inFlight: getInFlight() })
    process.exit(1)
  }, SHUTDOWN_TIMEOUT_MS)
  forceExit.unref()

  // 1. 停止接收新连接
  server.close()
  // 2. 立刻断掉空闲的 keep-alive 连接，不用等 keepAliveTimeout
  server.closeIdleConnections?.()

  // 3. 中止所有在途的模型调用 / SSE 流。
  //    不中止的话，一个挂着的 SSE 会让 onDrained() 一直等。
  const streamCount = activeAborts()
  if (streamCount > 0) {
    logger.info('server.shutdown.aborting_streams', { count: streamCount })
    abortAll(new Error('服务正在关闭'))
  }

  // 4. 等在途请求处理完
  await onDrained()
  logger.info('server.shutdown.drained')

  // 5. 关闭依赖（数据库连接池等）
  await closeDependencies()

  clearTimeout(forceExit)
  logger.info('server.shutdown.complete')
  // 6. 异步日志刷盘后再退出，否则最后几条日志会丢
  logger.flush(() => process.exit(0))
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

// 未捕获异常：进程状态已不可信，必须退出，让编排系统重启
process.on('uncaughtException', (err) => {
  logger.fatal('process.uncaught_exception', { err })
  logger.flush(() => process.exit(1))
})

// 未处理的 Promise rejection：通常是忘了 await。
// 记录并告警，但不直接退出（可能只是个无关紧要的后台任务）。
process.on('unhandledRejection', (reason) => {
  logger.error('process.unhandled_rejection', {
    err: reason instanceof Error ? reason : { message: String(reason) },
  })
})

export default server
