// server/src/utils/errors.js
// ─────────────────────────────────────────────────────────────
// 错误契约：错误码 → HTTP 状态码 → 是否可重试 → 给用户看什么。
//
// 后端错误处理最容易犯的三个错：
// 1. 把第三方错误原样抛给用户（泄漏 stack / 内部实现 / 密钥）
// 2. 401/403 当成 500 报（认证失败是「你」的问题，不是服务器坏了）
// 3. 响应里没有 requestId（用户报障时你无法定位是哪次请求）
//
// 我们统一成：{ error: { code, message, retryable, requestId } }
// 前端只需要认这 4 个字段。
// ─────────────────────────────────────────────────────────────
import { logger } from './logger.js'

/**
 * 错误码表 —— 全项目唯一真相。
 * status: HTTP 状态码
 * retryable: 客户端是否可以原样重试（429/5xx 可，4xx 不可）
 */
export const ERROR_CODES = Object.freeze({
  BAD_REQUEST:          { status: 400, retryable: false, message: '请求参数有误' },
  UNAUTHORIZED:         { status: 401, retryable: false, message: '请先登录' },
  FORBIDDEN:            { status: 403, retryable: false, message: '没有权限执行该操作' },
  NOT_FOUND:            { status: 404, retryable: false, message: '资源不存在' },
  PAYLOAD_TOO_LARGE:    { status: 413, retryable: false, message: '请求体过大' },
  CONFLICT:             { status: 409, retryable: false, message: '资源已存在' },
  VALIDATION_FAILED:    { status: 422, retryable: false, message: '参数校验失败' },
  RATE_LIMITED:         { status: 429, retryable: true,  message: '请求过于频繁，请稍后再试' },

  INTERNAL:             { status: 500, retryable: true,  message: '服务内部错误' },
  UPSTREAM_UNAVAILABLE: { status: 502, retryable: true,  message: '上游服务不可用，请稍后重试' },
  UPSTREAM_AUTH:        { status: 502, retryable: false, message: '服务配置错误，请联系管理员' },
  UPSTREAM_TIMEOUT:     { status: 504, retryable: true,  message: '上游服务响应超时，请重试' },
})

export class AppError extends Error {
  /**
   * @param {keyof typeof ERROR_CODES} code
   * @param {{ message?: string, cause?: Error, details?: unknown, expose?: boolean }} [options]
   */
  constructor(code = 'INTERNAL', { message, cause, details, expose } = {}) {
    const def = ERROR_CODES[code] ?? ERROR_CODES.INTERNAL
    super(message || def.message)

    this.name = 'AppError'
    this.code = ERROR_CODES[code] ? code : 'INTERNAL'
    this.statusCode = def.status
    this.retryable = def.retryable

    // expose = 这条 message 能不能给用户看。
    // 默认规则：4xx 可以（是用户输入问题），5xx 不行（是我们内部问题）。
    this.expose = expose ?? def.status < 500
    this.details = details
    if (cause) this.cause = cause

    Error.captureStackTrace?.(this, AppError)
  }
}

/**
 * 把任何错误（第三方 SDK、Node 系统错误、zod、multer……）翻译成 AppError。
 * 这是「隔离边界」：外部世界千奇百怪，内部只认一套错误模型。
 */
export function classifyError(err) {
  if (err instanceof AppError) return err
  if (!err) return new AppError('INTERNAL')

  const status = err.status ?? err.statusCode
  const code = err.code
  const message = String(err.message || '')

  // Express body-parser 的错误
  if (err.type === 'entity.parse.failed') {
    return new AppError('BAD_REQUEST', { message: '请求体不是合法 JSON', cause: err, expose: true })
  }
  if (err.type === 'entity.too.large') {
    return new AppError('PAYLOAD_TOO_LARGE', { cause: err })
  }
  if (err.name === 'MulterError') {
    return new AppError('VALIDATION_FAILED', { message: '文件上传失败：' + message, cause: err, expose: true })
  }
  if (err.name === 'ZodError') {
    return new AppError('VALIDATION_FAILED', { message, cause: err, expose: true })
  }

  // 上游超时
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED' || /timeout/i.test(message)) {
    return new AppError('UPSTREAM_TIMEOUT', { cause: err })
  }

  // 上游 401/403：说明我们的密钥/权限配置有问题，不是「用户没登录」
  if (status === 401 || status === 403) {
    return new AppError('UPSTREAM_AUTH', { cause: err })
  }

  if (status === 429) return new AppError('RATE_LIMITED', { cause: err })

  if (status >= 500 || ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code || '')) {
    return new AppError('UPSTREAM_UNAVAILABLE', { cause: err })
  }

  // 兜底：未知错误一律 500，message 不暴露给用户
  return new AppError('INTERNAL', { message, cause: err })
}

/**
 * Express 错误中间件：全项目唯一的错误出口。
 * 注意：必须放在所有路由之后注册。
 */
export function errorMiddleware(err, req, res, next) {
  const appErr = classifyError(err)
  const requestId = req.requestId
  const isServerError = appErr.statusCode >= 500

  // 5xx 用 error（需要人介入），4xx 用 warn（用户输入问题，噪音足够低）
  logger[isServerError ? 'error' : 'warn']('http.error', {
    code: appErr.code,
    status: appErr.statusCode,
    method: req.method,
    path: req.originalUrl,
    requestId,
    // err 交给 pino 的 err 序列化器，会输出 stack
    err: appErr,
    cause: appErr.cause?.message,
  })

  // 响应已经发出去了（比如 SSE 中途出错），交给 Express 默认处理，避免重复写 header
  if (res.headersSent) return next(appErr)

  res.status(appErr.statusCode).json({
    error: {
      code: appErr.code,
      // 只暴露安全信息：5xx 统一话术，绝不泄漏 stack / SQL / 上游原文
      message: appErr.expose ? appErr.message : '服务暂时不可用，请稍后重试',
      retryable: appErr.retryable,
      requestId,
      ...(appErr.details ? { details: appErr.details } : {}),
    },
  })
}

/** 404：没匹配到任何路由 */
export function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: '接口不存在',
      retryable: false,
      requestId: req.requestId,
    },
  })
}

/**
 * 包装 async 路由：Express 4 不会捕获 async 函数里抛出的 Promise rejection，
 * 不包一层的话错误会变成 unhandledRejection，请求永远挂起直到超时。
 */
export function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
}

/**
 * SSE 流里的错误：HTTP 状态码已经发出去了（200），改不了，
 * 只能把 error 事件塞进流里。前端 fetchStream 读的是 data.message。
 */
export function sendSseError(res, err) {
  const appErr = classifyError(err)
  // 客户端已断开时 writableEnded 可能还是 false，但 socket 已经没了 ——
  // 往已销毁的响应写会抛 ERR_STREAM_DESTROYED
  if (res.writableEnded || res.destroyed) return

  logger[appErr.statusCode >= 500 ? 'error' : 'warn']('sse.error', {
    code: appErr.code,
    status: appErr.statusCode,
    err: appErr,
  })

  res.write(
    `event: error\ndata: ${JSON.stringify({
      code: appErr.code,
      message: appErr.expose ? appErr.message : '服务暂时不可用，请稍后重试',
      retryable: appErr.retryable,
      requestId: res.req?.requestId,
    })}\n\n`
  )
  res.end()
}
