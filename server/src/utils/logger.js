// server/src/utils/logger.js
// ─────────────────────────────────────────────────────────────
// 结构化日志：输出 JSON（生产）或彩色行（开发）。
//
// 和 console.log 的区别不是「好看」，而是「可被机器处理」：
//   console.log('[INFO] POST /api/chat 200 123ms')
//   → 想统计「今天 5xx 有多少」？只能正则硬抠。
//
//   logger.info('http.request', { method:'POST', path:'/api/chat', status:200, durationMs:123 })
//   → {"level":"info","time":"...","requestId":"...","msg":"http.request","method":"POST",...}
//   → 直接 group by status / 按 requestId 串起整条链路。
//
// 三个核心能力：
// 1. 上下文注入：requestId 由 AsyncLocalStorage 自动带出（mixin）
// 2. 敏感信息脱敏：密钥、token、cookie 一律不能进日志（redact）
// 3. 级别：error 需要人介入 / warn 可自愈 / info 业务事件 / debug 排查用
// ─────────────────────────────────────────────────────────────
import pino from 'pino'
import { config } from '../config/index.js'
import { getContext } from './context.js'

// 需要脱敏的字段。宁可多写，也不要赌「这个字段不会有密钥」。
const REDACT_PATHS = [
  'password',
  'token',
  'secret',
  'apiKey',
  'api_key',
  'authorization',
  '*.password',
  '*.token',
  '*.secret',
  '*.apiKey',
  '*.api_key',
  '*.authorization',
  'req.headers.authorization',
  'req.headers.cookie',
]

const root = pino({
  level: config.log.level,

  // 每条日志都带的基础字段：多服务日志混在一起时，靠它区分来源
  base: {
    service: 'workmind-server',
    env: config.app.env,
  },

  timestamp: pino.stdTimeFunctions.isoTime,

  // 把默认的数字级别（30）换成字符串（"info"），肉眼可读
  formatters: {
    level(label) {
      return { level: label }
    },
  },

  // 每次打日志时执行：把当前请求上下文合并进日志对象。
  // 这是「不用改函数签名就能带上 requestId」的关键。
  mixin() {
    const ctx = getContext()
    const fields = {}
    if (ctx.requestId) fields.requestId = ctx.requestId
    if (ctx.userId) fields.userId = ctx.userId
    return fields
  },

  redact: {
    paths: REDACT_PATHS,
    censor: '[REDACTED]',
  },

  // 开发环境用 pino-pretty，生产环境输出纯 JSON（给 ELK / Loki / CloudWatch 吃）
  transport: config.app.isProd
    ? undefined
    : {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss.l',
          ignore: 'pid,hostname,service,env',
        },
      },
})

/**
 * 把 Error 变成 pino 认识的 { err } 形态（会输出 stack）。
 * 其余对象原样透传。
 */
function normalizeCtx(ctx) {
  if (ctx instanceof Error) return { err: ctx }
  return ctx ?? {}
}

function bindLog(instance) {
  const at = (level) => (msg, ctx) => instance[level](normalizeCtx(ctx), msg)
  return {
    fatal: at('fatal'),
    error: at('error'),
    warn: at('warn'),
    info: at('info'),
    debug: at('debug'),
    trace: at('trace'),
    /** 带固定字段的子 logger，例如 logger.child({ module: 'rag' }) */
    child: (bindings) => bindLog(instance.child(bindings)),
    /** 进程退出前刷盘：异步 transport 还没写完就 exit 会丢最后几条日志 */
    flush: (cb) => instance.flush(cb),
  }
}

export const logger = bindLog(root)
