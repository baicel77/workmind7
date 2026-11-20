// server/src/services/auth.js
// ─────────────────────────────────────────────────────────────
// 认证服务：密码哈希 + 签发/校验 token。
//
// 密码为什么不用 sha256/md5？
// 因为它们太快了。现代 GPU 每秒能算几十亿次 sha256，
// 8 位密码的哈希几小时就能穷举完。bcrypt 故意「慢」（可调 cost），
// 并且自带随机 salt，让彩虹表和批量破解失效。
// ─────────────────────────────────────────────────────────────
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { config } from '../config/index.js'

// cost=12：单次哈希约 200~300ms。对登录来说可以接受，
// 对暴力破解来说是灾难。每年可以按硬件水平往上调。
const BCRYPT_ROUNDS = 12

// 登录时如果用户不存在，我们仍然要跑一次 bcrypt.compare，
// 否则「查无此人」会比「密码错误」快 200ms，攻击者能据此枚举邮箱。
// 这是一个固定的假哈希（明文是随机串，没人知道也没关系）。
export const DUMMY_HASH = '$2b$12$h3.I0wDVoOV/N89LabVrOedWXJpuzVk6qr6ewEeehBWHyVqoW.vAe'

export function hashPassword(plain) {
  return bcrypt.hash(plain, BCRYPT_ROUNDS)
}

export function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash)
}

/**
 * 签发 access token。
 *
 * payload 里只放 sub（用户 id）：
 * - 不要放邮箱/姓名：JWT 是明文可解码的，而且会被存进 localStorage、被代理日志记录
 * - 不要放权限列表：权限会变，token 签发后无法撤销，应该每次从库里查
 */
export function signAccessToken(userId) {
  return jwt.sign({ sub: userId }, config.auth.jwtSecret, {
    expiresIn: config.auth.jwtTtl,
    issuer: 'workmind',
    audience: 'workmind-web',
  })
}

/**
 * 校验 token。
 * 同时校验 issuer/audience：防止「用别的系统的 token」来冒充。
 */
export function verifyAccessToken(token) {
  return jwt.verify(token, config.auth.jwtSecret, {
    issuer: 'workmind',
    audience: 'workmind-web',
  })
}
