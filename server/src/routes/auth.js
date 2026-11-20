// server/src/routes/auth.js
// ─────────────────────────────────────────────────────────────
// 认证接口：注册 / 登录 / 获取当前用户
//
// 安全细节（每条都能被追问）：
// 1. 登录失败统一返回「邮箱或密码错误」，不区分是哪个错（防账号枚举）
// 2. 用户不存在时也跑一次 bcrypt，抹平响应时间差（防时序攻击）
// 3. 注册不返回 password_hash；登录返回的 user 也剥掉了哈希
// 4. 登录接口有独立的、更严格的限流
// 5. 日志里不记录完整邮箱和密码
// ─────────────────────────────────────────────────────────────
import express from 'express'
import { z } from 'zod'
import { AppError, asyncHandler } from '../utils/errors.js'
import { validate } from '../utils/validate.js'
import { rateLimiter, loginLimiter } from '../middleware/index.js'
import { requireAuth } from '../middleware/auth.js'
import { hashPassword, verifyPassword, signAccessToken, DUMMY_HASH } from '../services/auth.js'
import { createUser, findUserByEmail, findUserById } from '../db/repositories/users.js'
import { logger } from '../utils/logger.js'

export const authRouter = express.Router()

// bcrypt 只处理前 72 字节，超长部分会被静默截断 —— 必须显式拒绝，
// 否则「密码前 72 字节相同」的两个密码会被认为是同一个。
const passwordSchema = z
  .string()
  .min(8, '密码至少 8 位')
  .refine((s) => Buffer.byteLength(s, 'utf8') <= 72, '密码不能超过 72 字节')

const RegisterSchema = z.object({
  email: z.string().email('邮箱格式不正确').max(254),
  password: passwordSchema,
  displayName: z.string().trim().max(50).optional(),
})

const LoginSchema = z.object({
  email: z.string().email('邮箱格式不正确').max(254),
  // 登录时不做 min(8)：老账号的密码规则可能不同，而且不该在登录时提示密码规则
  password: z.string().min(1, '请输入密码').max(200),
})

authRouter.post(
  '/register',
  rateLimiter,
  validate(RegisterSchema),
  asyncHandler(async (req, res) => {
    const { email, password, displayName } = req.body

    const passwordHash = await hashPassword(password)
    const user = await createUser({ email, passwordHash, displayName: displayName || '' })

    const token = signAccessToken(user.id)
    logger.info('auth.register', { userId: user.id })

    res.status(201).json({ user, token })
  })
)

authRouter.post(
  '/login',
  loginLimiter,
  validate(LoginSchema),
  asyncHandler(async (req, res) => {
    const { email, password } = req.body

    const user = await findUserByEmail(email)

    // 无论用户是否存在都执行一次 compare：
    // 不存在时拿 DUMMY_HASH 比，耗时与真实校验相当
    const passwordOk = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH)

    if (!user || !passwordOk) {
      // 只记邮箱域名，不记完整邮箱（日志里不要有 PII）
      logger.warn('auth.login_failed', { emailDomain: email.split('@')[1] || '' })
      throw new AppError('UNAUTHORIZED', { message: '邮箱或密码错误', expose: true })
    }

    const token = signAccessToken(user.id)
    // 剥掉 passwordHash，绝不能返回给客户端
    const { passwordHash, ...publicUser } = user

    logger.info('auth.login', { userId: publicUser.id })
    res.json({ user: publicUser, token })
  })
)

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await findUserById(req.user.id)
    if (!user) {
      // token 有效但用户被删了：按未登录处理
      throw new AppError('UNAUTHORIZED', { message: '账号不存在', expose: true })
    }
    res.json({ user })
  })
)
