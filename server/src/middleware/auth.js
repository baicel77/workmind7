// server/src/middleware/auth.js
// ─────────────────────────────────────────────────────────────
// 鉴权中间件：把「你是谁」从 token 里解析出来。
//
// 核心原则：**永远不要相信客户端传来的 userId**。
// 改造前 chat 接口用的是 req.body.userId —— 那等于让用户自己填身份，
// 改个参数就能读别人的数据。现在所有 /api 业务路由都已切到 req.user.id。
// ─────────────────────────────────────────────────────────────
import { AppError } from '../utils/errors.js'
import { setContext } from '../utils/context.js'
import { verifyAccessToken } from '../services/auth.js'

export function requireAuth(req, res, next) {
  const header = req.get('authorization') || ''
  const [scheme, token] = header.split(' ')

  // 统一用 401：不区分「没带 token」和「token 格式错」，
  // 避免给攻击者额外信息。
  if (scheme !== 'Bearer' || !token) {
    return next(new AppError('UNAUTHORIZED', { message: '请先登录', expose: true }))
  }

  try {
    const payload = verifyAccessToken(token)
    req.user = { id: payload.sub }

    // 关键一步：把 userId 写进 M1 的 AsyncLocalStorage。
    // 从此这个请求链路上所有 logger 输出都会自动带 userId，不用改任何函数签名。
    setContext({ userId: payload.sub })

    next()
  } catch (err) {
    const expired = err.name === 'TokenExpiredError'
    next(
      new AppError('UNAUTHORIZED', {
        message: expired ? '登录已过期，请重新登录' : '登录凭证无效',
        expose: true,
        cause: err,
      })
    )
  }
}
