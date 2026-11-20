# 冲刺 1-B · 用户体系与认证（Repository + JWT）

> 📌 这是密度较高的设计笔记版，适合复习和面试前速查。
> 第一次学请读零基础版：[sprint-01-auth.md](./sprint-01-auth.md)。

> 上一课解决了「数据存哪」，这一课解决「谁在操作数据」。
> 完成后你会有一个能注册、登录、识别身份的 API。**但还没做「资源归属」**——那是对手课。

---

## 0. 这一课解决什么

现在的接口长这样：

```js
const { userId = 'anonymous' } = req.body   // ← 用户自己说他是谁
```

这不是「不够安全」，是**根本没有身份**。改个请求体就能冒充任何人。

这一课要把身份来源从「客户端自报」换成「服务端签发、客户端持有、服务端校验」。

```
注册/登录 ──→ 服务端签发 JWT ──→ 客户端存起来
                                      │
每次请求 ── Authorization: Bearer <token> ──→ 服务端验签 ──→ req.user.id
```

---

## 1. 密码怎么存：为什么不能用 sha256

| 方案 | 问题 |
|------|------|
| 明文 | 拖库即全员裸奔 |
| md5 / sha256 | **太快**。GPU 每秒几十亿次，8 位密码几小时穷举完；而且无 salt，彩虹表直接查 |
| md5 + salt | 好一点，但依然太快，单机每秒仍能试几百万个 |
| **bcrypt** | 故意慢（cost 可调）+ 自带随机 salt + 内存硬 |

bcrypt 的关键是 **cost 因子**：`cost=12` 表示做 2¹² 次迭代，单次约 200~300ms。

- 对登录：用户感觉不到
- 对攻击者：离线爆破的成本放大几十万倍

> 面试话术：**「密码哈希的正确目标是『慢』，不是『快』。加密要快，哈希密码要慢。」**

**一个必须知道的坑**：bcrypt 只处理前 **72 字节**，超出部分被静默截断。
所以两个前 72 字节相同的密码会被认为相同。代码里显式拒绝：

```js
.refine((s) => Buffer.byteLength(s, 'utf8') <= 72, '密码不能超过 72 字节')
```

注意是**字节**不是字符：中文一个字符 3 字节，24 个汉字就到上限了。

---

## 2. JWT：payload 里该放什么

```js
jwt.sign({ sub: userId }, secret, {
  expiresIn: '7d',
  issuer: 'workmind',
  audience: 'workmind-web',
})
```

我们只放了 `sub`（用户 id）。**没放邮箱、姓名、角色。**

原因：

1. **JWT 不是加密，只是签名。** 任何人都能 base64 解码看到 payload。放 PII = 把用户信息发给所有中间代理和日志系统。
2. **token 会长期存在客户端**（localStorage / cookie），一旦 XSS 就全泄露。
3. **角色/权限不该放进 token**：权限会变，token 签发后改不了。应该每次从库里查（或者用很短的过期时间）。

还有一个进阶点，面试常问：

> **JWT 是无状态的，所以无法主动失效。** 用户改密码、管理员踢人、token 被盗，都没法立刻作废。

生产做法：
- 短期 access token（15 分钟）+ 长期 refresh token（存库，可撤销）
- 或者维护一个 `token_version` / 黑名单（Redis，带 TTL）

我们现在是 7 天单 token，够 demo 用，但你要知道它的边界——**能说出「它不能做什么」，比背「它是什么」值钱。**

### 为什么还要校验 issuer / audience

```js
jwt.verify(token, secret, { issuer: 'workmind', audience: 'workmind-web' })
```

如果同一个 secret 被多个系统复用，A 系统的 token 就能拿去打 B 系统。加上 issuer/audience 是最低成本的隔离。

---

## 3. 登录安全：三件容易被忽略的事

### 3.1 错误信息要模糊

```js
// ❌ 等于告诉攻击者「这个邮箱注册过」
if (!user) throw new Error('用户不存在')
if (!ok) throw new Error('密码错误')

// ✅ 统一
throw new AppError('UNAUTHORIZED', { message: '邮箱或密码错误' })
```

### 3.2 时序攻击：用户不存在时也要跑一次 bcrypt

如果「用户不存在」直接返回，会比「密码错误」快 200ms。攻击者测响应时间就能枚举出哪些邮箱注册过。

```js
const passwordOk = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH)
```

`DUMMY_HASH` 是一个固定的 bcrypt 哈希，比较结果必然失败，但耗时相当。

> 这是「安全要考虑时间维度」的经典例子。

### 3.3 登录接口要单独限流

普通接口限流 30 次/秒，登录不行——那是给爆破留门。

```js
export const loginLimiter = createRateLimiter({
  capacity: 5,
  refillRate: 0.2,   // 每 5 秒才恢复 1 次
})
```

**诚实边界**：现在还是「进程内全局桶」，多实例部署时每台各算各的。
真正的做法是 Redis + 按 IP/账号维度计数（冲刺 2 会做）。但**先有，再好**。

---

## 4. Repository 模式：SQL 只出现在一层

见 [`src/db/repositories/users.js`](../src/db/repositories/users.js)：

```js
export async function findUserByEmail(email) {
  const { rows } = await query(
    `SELECT id, email, password_hash, display_name, created_at
       FROM users
      WHERE lower(email) = lower($1)
      LIMIT 1`,
    [email]
  )
  ...
}
```

三个设计点：

**① 返回 camelCase 领域对象**，不把 `display_name` 这种数据库形状泄漏到路由层。
好处：换表结构时，只改这一层。

**② 唯一冲突靠数据库判断，不靠先查后插**

```js
if (err.code === '23505') throw new AppError('CONFLICT', ...)
```

为什么？并发下两个请求会同时查到「不存在」，然后一个成功一个失败。先查后插在高并发下必然出竞态。

**③ 所有参数用 `$1/$2` 占位**，绝不字符串拼接。

> Repository 不是「为了分层而分层」。它的价值是：**SQL 集中 → 能审查、能优化、能替换。**

---

## 5. 把 userId 送进请求上下文

[`src/middleware/auth.js`](../src/middleware/auth.js) 里最关键的一行不是验签，是：

```js
setContext({ userId: payload.sub })
```

M1 建的 `AsyncLocalStorage` 在这里派上用场：**从这行之后，整条请求链路上所有日志自动带 `userId`**，不用改任何函数签名。

你可以在验收日志里看到：

```
INFO: auth.login { userId: "..." }
```

这个 `userId` 不是手动传进 logger 的，是从上下文里取的。

---

## 6. 验收（15 项，全过才算完成）

```bash
# 终端 1
pnpm dev

# 终端 2
node scripts/verify-auth.mjs
```

实测输出：

```
✓ 注册返回 201
✓ 注册返回 token
✓ 注册响应不含密码哈希
✓ 注册响应不含明文密码
✓ token 只含 sub，不含邮箱/姓名  (keys=sub,iat,exp,aud,iss)
✓ 大小写不同的邮箱也能登录
✓ 登录返回 token
✓ 带 token 能取到当前用户
✓ 不带 token → 401
✓ 伪造 token → 401
✓ 密码错误 → 401
✓ 登录失败不区分「邮箱不存在」和「密码错误」
✓ 重复邮箱 → 409
✓ 数据库中没有明文密码
✓ 数据库中是 bcrypt 哈希

全部通过（15 项检查）
```

注意第 5 项：**token 解码后只有 `sub`，没有 `email`/`displayName`**。这是你自己写脚本验证出来的，不是嘴上说的。

---

## 7. 面试话术（用自己的话重写）

**Q：密码怎么存的？**
> bcrypt，cost 12，自带 salt。选择它是为了「慢」——sha256 太快，GPU 爆破成本太低。另外 bcrypt 只取前 72 字节，我在校验层显式拒绝了超长密码，避免截断导致的两个密码等价。

**Q：JWT 里放什么？为什么？**
> 只放 sub（用户 id）。JWT 是签名不是加密，payload 谁都能解码，所以不放邮箱、姓名这些 PII；也不放角色，因为权限会变而 token 签发后无法撤销。issuer/audience 也校验，防止跨系统 token 复用。

**Q：JWT 有什么缺点？**
> 无状态所以无法主动失效。改密码、踢人、token 被盗都没法立刻作废。生产上要用短期 access token + 可撤销的 refresh token，或者维护 token 版本号/黑名单。

**Q：怎么防暴力破解和账号枚举？**
> 登录接口独立限流（5 次容量、慢恢复）；登录失败统一返回「邮箱或密码错误」；用户不存在时也执行一次 bcrypt 比较，抹平响应时间差。

**Q：为什么用 409 而不是 422 表示邮箱重复？**
> 422 是「字段格式不对」，409 是「与现有资源冲突」。语义不同，前端处理方式也不同（409 应该提示「去登录」而不是「改格式」）。

---

## 8. 练习

1. **给登录加一个「失败次数」日志维度**：不用改表，先用内存 Map 统计同一邮箱 1 分钟内的失败次数，超过 5 次直接返回 429。
   （提示：这正是冲刺 2 用 Redis 做分布式限流的雏形）
2. **试一下 token 过期**：把 `JWT_TTL` 改成 `10s`，登录后等 11 秒再调 `/api/auth/me`，确认返回 401 且 message 是「登录已过期」。
3. **验证令牌篡改**：把 token 最后一位改掉，调 `/me`，确认 401（签名验证失败）。
4. **思考题**：如果攻击者拿到了 `JWT_SECRET`，他能做什么？你怎么发现？怎么补救？

---

## 9. 自测

- [ ] 为什么密码哈希要慢，而数据加密要快？
- [ ] bcrypt 的 salt 存在哪？为什么不用自己生成？
- [ ] JWT 的 payload 能被解密吗？
- [ ] 为什么 token 里不放角色？
- [ ] DUMMY_HASH 解决什么问题？
- [ ] 为什么唯一约束要靠数据库，而不是先 SELECT 再 INSERT？
- [ ] 409 和 422 的区别？
- [ ] 现在这套认证还缺什么？（至少说 3 个）

---

## 10. 下一课：1-C 资源归属与越权

这一课做完了「你是谁」，但还没做「你能不能碰这条数据」。

1-C 要做的：

- `conversations` / `messages` 仓储层
- **所有查询强制带 `user_id` 条件**（不是查出来再判断，是在 SQL 里就过滤）
- 越权测试：拿 A 的 token 读 B 的会话，必须是 **404 而不是 403**
  （为什么是 404？——防止通过状态码枚举出「这个 id 存在」）
- 把 `/api/chat/stream` 从「内存 + 前端传 userId」切到「数据库 + token」
- 给前端补一个最小登录页（否则整个 demo 会 401）

到那时，「重启不丢」才真正成立。
