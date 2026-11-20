# 冲刺 1-B · 鉴权入门（零基础版）

> 前置：读完 [sprint-01-postgres](./sprint-01-postgres.md)，会用 `curl` 发请求。
> 命令看不懂（`curl`、`node -e`、`$(...)`）：见 [postgres 的 0.0.1 命令说明书](./sprint-01-postgres.md)。
> 这一节对应代码：
> [routes/auth.js](../src/routes/auth.js)、
> [services/auth.js](../src/services/auth.js)、
> [middleware/auth.js](../src/middleware/auth.js)、
> [db/repositories/users.js](../src/db/repositories/users.js)

---

## 0. 先搞懂：鉴权到底在解决什么

### 0.1 两个词：认证 vs 授权

| 词 | 回答的问题 | 例子 |
|----|------------|------|
| **认证**（Authentication） | 你是谁？ | 登录 |
| **授权**（Authorization） | 你能干什么？ | 只能看自己的会话 |

这一节讲**认证**（登录、token）；下一节 [sprint-01-authz](./sprint-01-authz.md) 讲**授权**（只能碰自己的数据）。

### 0.2 改造前的问题

```js
const { userId = 'anonymous' } = req.body   // 用户自己说他是谁
```

这不是「不够安全」，是**根本没有身份**。前端改个参数就能冒充任何人。

改造后的流程：

```
注册/登录 → 服务端签发 token → 客户端保存
                                   ↓
每次请求：Authorization: Bearer <token>
                                   ↓
服务端验签 → 得到 userId → 只操作这个人的数据
```

### 0.3 概念急救包（先混个脸熟）

| 词 | 人话 | 前端类比 |
|----|------|----------|
| 哈希 | 把任意内容压成固定长度指纹，**不可逆** | 文件指纹 |
| salt | 每个密码配一个随机值，防彩虹表 | 给密码加随机前缀 |
| bcrypt | 一种**故意很慢**的密码哈希算法 | — |
| JWT | 一种「签名过的身份凭证」 | 带防伪标的工牌 |
| token | 令牌，就是那个凭证字符串 | 登录后拿到的票据 |
| Bearer | HTTP 头的固定前缀，`Bearer <token>` | 约定俗成的格式 |
| 请求头 | HTTP 请求里附带的键值对 | `headers` |
| 401 | 未认证（没登录/凭证无效） | — |
| 中间件 | 请求前后自动执行的函数 | axios 拦截器 |
| 无状态 | 服务端不保存登录状态，只验签名 | 不存 session |

---

## 1. 密码怎么存

> 这一节四个词：**哈希、盐、彩虹表、bcrypt**。一个一个来。

### 1.1 先看一个事故：拖库

假设数据库被拖走（泄露），而你把密码**明文**存在里面：

```
users 表
email             password
alice@x.com       123456
bob@x.com         Passw0rd2024
```

攻击者拿到之后：

- 直接就知道每个人的密码
- 很多人会在多个网站用同一个密码 → **撞库**：拿你的邮箱+密码去试别的网站

**所以：服务器绝不能存密码原文。**

### 1.2 那存什么？哈希

**哈希（hash）= 把任意内容压成一段固定长度的「指纹」，而且不可逆。**

```
"Passw0rd2024"  →  fbbfbffbc5d5e055...（一串十六进制）
```

三个关键性质：

| 性质 | 意思 |
|------|------|
| 确定性 | 同样的输入，永远得到同样的输出 |
| 不可逆 | 从指纹**推不回**原文 |
| 雪崩效应 | 输入差一个字符，输出面目全非 |

> 类比：把肉放进绞肉机，出来是肉馅。**你没法把肉馅还原成肉。**

**那登录时怎么验证？**

不是「解密」，而是：**把用户输入的密码，用同样的方法再哈希一次，比对两个指纹。**

```js
hash(用户输入) === 数据库里存的指纹   // 相等就通过
```

### 1.3 哈希和加密的区别（别混）

| | 加密 | 哈希 |
|---|---|---|
| 可逆吗 | ✅ 有钥匙就能还原 | ❌ 不能还原 |
| 用途 | 传输/存储需要还原的数据 | 存密码、校验完整性 |
| 泄露后果 | 钥匙泄露 = 全完 | 难以直接还原（但弱密码仍可爆破） |

**密码要的是「连你自己也还原不了」，所以用哈希，不用加密。**

### 1.4 为什么必须加「盐」

如果只哈希、不加盐，会有两个问题：

**① 同样的密码 → 同样的指纹**

```
alice 的密码 123456 → 同样的指纹
bob   的密码 123456 → 同样的指纹
```

攻击者一看就知道「这两个人密码一样」。

**② 彩虹表**

攻击者可以提前把所有常见密码的指纹算好，做成一张巨大的表：

```
指纹 fbbfbf... → 123456
指纹 5e8848... → password
...
```

拿到你的指纹，**查表就知道原文**。这叫**彩虹表攻击**。

**盐（salt）= 给每个用户配一个随机字符串，和密码拼在一起再哈希。**

```
alice: hash("123456" + "随机盐A") → 指纹 A
bob:   hash("123456" + "随机盐B") → 指纹 B
```

结果：

- 同样的密码，指纹也不同
- 彩虹表失效：表里没有「盐A + 123456」这一项
- 攻击者只能**对每个用户单独爆破**，成本成倍上升

### 1.5 为什么不能用 md5 / sha256

它们的设计目标是**快**：

- 普通 CPU：每秒几百万次
- GPU：每秒几十亿次

用它们存密码，攻击者拿到指纹后：

```
8 位纯数字密码 → 几小时穷举完
常见密码字典 → 几秒钟查完
```

**密码哈希是唯一一个「越慢越好」的场景。**

### 1.6 bcrypt：故意慢 + 自带盐

bcrypt 有两个特点：

**① cost 参数：控制慢的程度**

项目里 `cost=12`，单次约 **300ms**：

- 对用户：登录等 0.3 秒，几乎无感
- 对攻击者：每试一个密码 0.3 秒，成本放大几十万倍

**② 盐直接存在哈希字符串里**

bcrypt 的输出长这样：

```
$2b$12$kKZEpIlfk0GOCH9bBVBf0u1H2/.gIUt8e6bRtAbNEDUVo7XNl.VY6
 │   │  └────────────┬────────────┘└──────────┬──────────┘
算法  cost          盐（22 字符）              哈希值
```

所以**不需要单独存盐**——它就在字符串里。

**验证时**，`bcrypt.compare(输入, 存储的哈希)` 会：

1. 从存储的哈希里取出算法、cost、盐
2. 用同样的盐和 cost 重新哈希输入
3. 比对结果

### 1.7 实测：盐的效果

```bash
node --input-type=module -e "
import bcrypt from 'bcryptjs'
const h1 = await bcrypt.hash('Passw0rd2024', 12)
const h2 = await bcrypt.hash('Passw0rd2024', 12)
console.log('第一次:', h1)
console.log('第二次:', h2)
console.log('一样吗:', h1 === h2)
console.log('compare h1:', await bcrypt.compare('Passw0rd2024', h1))
console.log('compare h2:', await bcrypt.compare('Passw0rd2024', h2))
"
```

真实输出：

```
第一次: $2b$12$kKZEpIlfk0GOCH9bBVBf0u1H2/.gIUt8e6bRtAbNEDUVo7XNl.VY6
第二次: $2b$12$iTWVn4QUQsEV4Wm6mefzpu0qKTUPmkTVyLzTz26Wf9ADgf2eerH6O
一样吗: false
compare h1: true
compare h2: true
```

**同一个密码，两次哈希不一样（盐不同），但都能验证通过。**

对比 sha256（无盐）：

```
sha256('Passw0rd2024') = fbbfbffbc5d5e055...
再算一次                = fbbfbffbc5d5e055...   ← 完全一样
```

**这就是「加盐」和「不加盐」的区别。**

### 1.8 一个必须知道的坑：72 字节

bcrypt 只处理前 **72 字节**，超出部分**静默截断**。

```
密码 = "A" * 100
bcrypt 实际只哈希前 72 个 "A"
```

所以两个前 72 字节相同的密码，会被认为是同一个。

注意是**字节**不是字符：

- 英文 1 字符 = 1 字节
- 中文 1 字符 = 3 字节（UTF-8）
- 24 个汉字就到上限

代码里显式拒绝：

```js
.refine((s) => Buffer.byteLength(s, 'utf8') <= 72, '密码不能超过 72 字节')
```

### 1.9 代码在哪

[src/services/auth.js](../src/services/auth.js)：

```js
const BCRYPT_ROUNDS = 12

export function hashPassword(plain) {
  return bcrypt.hash(plain, BCRYPT_ROUNDS)
}

export function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash)
}
```

- `hashPassword`：注册时用
- `verifyPassword`：登录时用（不是解密，是重新哈希比对）

### 1.10 动手（2 分钟）

> `node --input-type=module -e "..."` = 直接执行一段 JS，不用建文件。

```bash
node --input-type=module -e "
import bcrypt from 'bcryptjs'
for (const rounds of [4, 12]) {
  const t = Date.now()
  await bcrypt.hash('Passw0rd2024', rounds)
  console.log('cost=' + rounds + ':', Date.now() - t, 'ms')
}
"
```

预期：

```
cost=4: 17 ms
cost=12: 293 ms
```

**这就是「慢」的直接感受。**

### 1.11 自测

1. 哈希和加密的区别是什么？密码为什么用哈希不用加密？
2. 不加盐会有什么问题？
3. 为什么 md5/sha256 不适合存密码？
4. bcrypt 的盐存在哪里？为什么不单独存？
5. bcrypt 为什么只处理 72 字节？中文密码有什么坑？

---

## 2. JWT 是什么

> 一句话：**JWT 是一张「带防伪封印的工牌」，上面写着你是谁，服务端验一下封印就知道真假。**

### 2.1 先看问题：登录之后，下一个请求怎么认识你

HTTP 有个特点：**每个请求都是独立的，服务器不记得上一个请求是谁**。

所以：

```
第 1 个请求：POST /login   （邮箱 + 密码）→ 服务器：你是 alice
第 2 个请求：GET /conversations → 服务器：嗯？你是谁？
```

**登录成功了，但下一个请求服务器不认识你了。**

怎么让服务器「记住」？两种主流方案：**session** 和 **token**。

### 2.2 两种方案

| | Session（会话） | JWT（令牌） |
|---|---|---|
| 服务器存什么 | 存一个 `sessionId → userId` 的映射 | **什么都不存** |
| 客户端拿什么 | 一个随机 sessionId（通常放 cookie） | 一个自包含的 token |
| 每次请求 | 拿 sessionId 去存储里查 | 验签名，直接解出 userId |
| 多实例 | 需要共享存储（Redis） | 天然支持（每个实例都能验签） |
| 能主动踢人吗 | ✅ 删掉 session 就行 | ❌ 签发后无法撤销 |

这个项目用的是 **JWT**：服务端不存登录状态，只验签名。

### 2.3 JWT 长什么样

一个真实的 token（我刚生成的）：

```
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9
.
eyJzdWIiOiJ1c2VyLTEiLCJpYXQiOjE3OTQ1MzkyNDMsImV4cCI6MTc5NDU0Mjg0MywiYXVkIjoid29ya21pbmQtd2ViIiwiaXNzIjoid29ya21pbmQifQ
.
bg6G9c3rvt_Xow9AI1dr7VNvI4X0Ubp1zd-ZChxFfug
```

用两个点分成三段：

| 段 | 名字 | 装什么 |
|----|------|--------|
| 第 1 段 | header | 用什么算法签名 |
| 第 2 段 | payload | 身份信息（claims） |
| 第 3 段 | signature | 防伪封印 |

### 2.4 前两段是「编码」，不是加密

把前两段解码（base64url）就能看到内容：

```
header  解码: {"alg":"HS256","typ":"JWT"}
payload 解码: {"sub":"user-1","iat":1794539243,"exp":1794542843,"aud":"workmind-web","iss":"workmind"}
```

**任何人都能解。** 因为 base64 只是「换一种字符表示」，不是加密。

> 类比：把中文翻译成拼音，谁都能拼回来。base64 就是「让二进制能安全放进 URL/文本」的编码方式。

所以：

- ❌ 不能放密码、邮箱、手机号
- ❌ 不能放「我是管理员」这种权限
- ✅ 只放用户 id

### 2.5 payload 里的字段是什么意思

| 字段 | 全称 | 意思 |
|------|------|------|
| `sub` | subject | 这个 token 属于谁（用户 id） |
| `iat` | issued at | 签发时间（Unix 秒） |
| `exp` | expiration | 过期时间 |
| `iss` | issuer | 谁签发的（`workmind`） |
| `aud` | audience | 给谁用的（`workmind-web`） |

> `iat`/`exp` 是 Unix 时间戳：从 1970 年 1 月 1 日开始的秒数。
> 1794542843 约等于 2026 年某天，不是乱码。

### 2.6 第三段：签名怎么防伪造

> **先忘掉 HMAC。签名要解决的问题只有一个：**
> **「这段内容是我写的，而且没被改过」——怎么证明？**

**生活里的签名**

| 东西 | 内容公开吗 | 防伪靠什么 |
|------|------------|------------|
| 合同签字 | ✅ 谁都能看 | 签字难伪造 |
| 信封火漆 | ✅ 信能读 | 拆过就恢复不了 |
| 商品防伪标 | ✅ 包装能看 | 刮开才能验 |

共同点：**内容公开，但「真实性」有一个只有原作者能做出的标记。**

**没有签名会怎样**

JWT 的 payload 是 base64，客户端能解码，也能改：

```
原始：{"sub":"user-1"}
篡改：{"sub":"admin"}
```

如果服务端只看 payload，就会把「admin」当成真的。

**签名怎么解决**

三步：

```
① 服务端用密钥，对内容算一个「防伪码」
   防伪码 = f(内容, 密钥)

② 客户端带着「内容 + 防伪码」一起发回来

③ 服务端用同样的密钥再算一遍，比对
   一样 → 内容没被改
   不一样 → 拒绝
```

**为什么攻击者伪造不了？**

他能读内容、能改内容，但**没有密钥**，算不出匹配的防伪码。

> 这就是签名的全部思想。
> 下面讲的 HMAC-SHA256，只是「f 具体长什么样」。

> **可以理解成「带密钥的哈希」吗？**
>
> **在这个项目（HS256）里，可以。** 签名就是 `HMAC-SHA256(header.payload, secret)`——带密钥的哈希。
>
> 但「签名」是更广的概念：
>
> | 类型 | 怎么签 | 怎么验 | 例子 |
> |------|--------|--------|------|
> | 对称（HMAC） | 用**同一个密钥** | 用同一个密钥重算 | HS256 |
> | 非对称 | 用**私钥**签 | 用**公钥**验 | RS256 / ES256 |
>
> 所以准确说法是：**签名 = 用密钥对消息算出的认证码；HMAC 是其中「对称密钥」那一种实现。**

### 2.6 第三段：签名怎么防伪造（HMAC 细节）

**签名 = 用服务端的密钥，对「header.payload」算一个 HMAC-SHA256。**

#### 先解释：HMAC 是什么

HMAC = **带密钥的哈希**。

普通哈希只有一个输入：

```
sha256("hello") = 2cf24d...
```

HMAC 有两个输入：

```
HMAC-SHA256("hello", "密钥") = 8f4a...
             └──┬──┘   └─┬─┘
              消息      密钥
```

- 同样的消息 + 同样的密钥 → 同样的结果
- **换一个密钥 → 结果完全不同**
- 没有密钥，就算不出正确结果

#### 为什么不用普通哈希

如果用普通 SHA-256：

```
signature = sha256(header.payload)
```

攻击者改了 payload，**自己就能算一个新的 SHA-256** 填进去——签名照样通过。

所以必须加一个「只有服务端知道」的密钥。

#### 服务端怎么验证

```js
// 收到 token 后
const [header, payload, signature] = token.split('.')

// 用同样的密钥，对「header.payload」再算一次
const expected = HMAC_SHA256(header + '.' + payload, secret)

// 比对
if (expected !== signature) reject()
```

**关键：服务端不需要「解密」签名，只需要重算一遍比对。**

#### 攻击者视角

| 攻击者能做什么 | 为什么 |
|----------------|--------|
| 读 header/payload | ✅ base64 解码就行 |
| 改 payload | ✅ 改得了 |
| 算出匹配的新签名 | ❌ **没有密钥** |
| 把签名一起改掉 | ❌ 改出来的对不上 |

我实测把 payload 里的 `sub` 改成 `admin`：

```
篡改 payload 后验证: invalid signature
原 token 验证: {"sub":"user-1", ...}   ✅
```

#### 实测：HMAC 的三个性质

```js
const sign = (msg, key) => createHmac('sha256', key).update(msg).digest('base64url')
```

```
正确签名:       ZBKNzuAQO3uVq6VD6tLTf6VFmW1J1yphxvxW2M2t66g
同样输入再算:   ZBKNzuAQO3uVq6VD6tLTf6VFmW1J1yphxvxW2M2t66g   ← 一样
换一个密钥:     Iwa3PYsm2DcWYuBgpxaJlLzKUE8d19JQhtbdrcGuQlU   ← 完全不同
改一个字符:     ZZy29A23_9bs78I2Tj_ym7koOTf1BG4OzC5n3-v7qhY   ← 完全不同
```

**改一个字符，签名就面目全非**——这叫雪崩效应。

#### HMAC 在代码里在哪？

**在 `jsonwebtoken` 内部，我们的代码里看不到。**

调用链：

```
jwt.sign(payload, secret, { algorithm: 'HS256' })     ← 我们写的
  → jws.sign(...)
    → jwa.sign('HS256', ...)
      → crypto.createHmac('sha256', secret)          ← HMAC 在这里
```

具体位置（pnpm 安装的依赖里）：

```
node_modules/.pnpm/jwa@2.0.1/node_modules/jwa/index.js:131
  var hmac = crypto.createHmac('sha' + bits, secret);
```

所以文档里说「HMAC-SHA256」，代码里只有 `jwt.sign` —— **不是文档写错了，是库帮你做了。**

**可以手动验证：**

```js
import jwt from 'jsonwebtoken'
import { createHmac } from 'node:crypto'

const secret = 'x'.repeat(32)
const token = jwt.sign({ sub: 'user-1' }, secret, { algorithm: 'HS256', expiresIn: '1h' })

const [h, p, s] = token.split('.')
const manual = createHmac('sha256', secret).update(h + '.' + p).digest('base64url')

console.log('token 第三段:', s)
console.log('手动 HMAC:   ', manual)
```

真实输出：

```
token 第三段: I6Gbbt8zYGNT4E1QZqEZVY-Mm-gVc3PEX-Pp0Ds7sSY
手动 HMAC:    I6Gbbt8zYGNT4E1QZqEZVY-Mm-gVc3PEX-Pp0Ds7sSY
完全一致: true
```

**这就证明了：JWT 的签名就是 `HMAC-SHA256(header.payload, secret)`。**

> **`digest()` 是什么？**
>
> Node 的哈希 API 分两步：
>
> ```js
> createHmac('sha256', secret)
>   .update(数据)        // ① 喂数据（可以多次）
>   .digest('base64url') // ② 收尾，输出结果
> ```
>
> - `update()`：把数据喂进去，可以调用多次（流式）
> - `digest()`：告诉它「数据喂完了，给我结果」
>
> **同一个摘要，不同输出格式：**
>
> ```js
> make().digest('hex')        // 2cf24dba5fb0a30e...
> make().digest('base64')     // LPJNul+wow4m6Dsq...
> make().digest('base64url')  // LPJNul-wow4m6Dsq...
> make().digest()             // <Buffer 2c f2 4d ba ...>
> ```
>
> - `hex`：十六进制，适合看
> - `base64url`：URL 安全编码，JWT 用这个
> - 不传：返回原始 `Buffer`
>
> **两个特性：**
>
> 1. `digest()` 只能调用一次，第二次报 `Digest already called`
> 2. `update()` 可以分多次，等价于一次喂完
>
> > 类比：`update` 是往榨汁机里放水果，`digest` 是出汁；出完这一轮就结束了。

**为什么不自己调 HMAC？**

库还帮你处理了：

- header 的 base64url 编码
- payload 的 JSON 序列化
- `iat` / `exp` 自动填充
- 验证时的签名比对（防时序攻击）
- `iss` / `aud` 校验

自己拼容易漏，库是更安全的选择。

---

#### 签名保护什么，不保护什么

| 保护 | 不保护 |
|------|--------|
| ✅ 完整性：内容没被改 | ❌ 保密性：payload 仍可读 |
| ✅ 来源：是我签发的 | ❌ 重放：偷到 token 仍能用 |
| | ❌ 撤销：签发后无法作废 |

> 类比：一封信谁都能读，但信封上有火漆封印。
> 你改了信的内容，封印就对不上——**能读 ≠ 能改**。

> `HS256` = HMAC + SHA-256。HMAC 是「带密钥的哈希」，和上一节存密码的哈希不是一回事：
> 这里要的是「只有拿密钥的人才能算出来」，不是「慢」。

**HMAC、HMAC-SHA256、HS256 到底什么关系？**

| 名字 | 是什么 | 完整吗 |
|------|--------|--------|
| **SHA-256** | 一个哈希函数 | ✅ 完整 |
| **HMAC** | 一个「构造」：用某个哈希函数 + 密钥做 MAC | ❌ 不完整，必须指定用哪个哈希 |
| **HMAC-SHA256** | 用 SHA-256 作为底层哈希的 HMAC | ✅ 完整 |
| **HS256** | JWT 里对 HMAC-SHA256 的简写 | ✅ 完整 |

- `HMAC` 像一个「模板」，本身不能直接用：你还要说「用哪个哈希」
- `HMAC-SHA256` = 模板 + 具体哈希
- `HS256` = JWT 规范里的名字：`HS` = HMAC + SHA，`256` = 输出位数

所以在这个项目里，这三个说法指的都是同一件事：

```js
createHmac('sha256', secret)   // ← 这就是 HMAC-SHA256
```

JWT header 里的 `"alg": "HS256"`，就是告诉验证方「我用的是 HMAC-SHA256」。

> 如果换成 `HS384` / `HS512`，就是换一个更长的 SHA 版本；
> `RS256` 则是 RSA 签名，不是 HMAC。

### 2.7 为什么只放 `sub`

因为 payload 是**公开可读**的，而且**签发后改不了**。

| 放什么 | 问题 |
|--------|------|
| 邮箱 / 姓名 | 泄露 PII（token 会出现在日志、浏览器、代理里） |
| 角色 / 权限 | 管理员被降级了，旧 token 还是管理员，直到过期 |
| 余额 / 状态 | 数据变了，token 里还是旧值 |

所以只放 `sub`，其他信息每次请求去数据库查。

**一个时间线，看清「角色放 token」的风险：**

```
第 0 天：alice 是管理员
         登录 → token 里写入 role: "admin"

第 1 天：alice 被降级为普通用户
         数据库里 role 已经改成 "user"

第 2 天：alice 还拿着第 0 天的 token
         服务端验签通过 → 读到 role: "admin"
         → 她还能干管理员的事，直到 token 过期（7 天后）
```

**问题不在「签名」，在「数据过期」**：token 里的信息是签发那一刻的快照，之后不会自动更新。

**那为什么不能改 token 里的角色？**

改了 payload，签名就对不上；客户端没有密钥，算不出新签名。所以**只能等过期**。

> 类比：工牌上只印**工号**，不印职位和薪资。
> 职位变了、离职了，门禁系统查一下就知道；
> 如果把「管理员」印在工牌上，收回来之前他一直能进机房。

**那 `sub` 为什么可以放？**

- 它是用户 id，**不会变**
- 它是 uuid，**不敏感**
- 它很短，**不占空间**

**其他信息怎么办？**

每次请求用 `sub` 去数据库查（或者查一个短 TTL 的缓存）。
多一次查询，换来「数据永远是新的 + 能随时撤销权限」。

### 2.8 无状态的代价：不能主动撤销

> **先解释「撤销」**
>
> 凭证失效有两种方式：
>
> | 方式 | 怎么失效 | 需要服务端记住吗 |
> |------|----------|------------------|
> | **过期**（expire） | 时间到了，自动失效 | ❌ 不需要，token 里写了 `exp` |
> | **撤销**（revoke） | 人主动让它**提前**失效 | ✅ 需要，得记住「这个已作废」 |
>
> 什么时候需要撤销：
>
> - 用户改了密码 → 旧 token 应该立刻不能用
> - 管理员踢人 → 那个人的 token 应该立刻失效
> - 用户登出 → 当前 token 应该作废
> - token 被盗 → 想远程作废
>
> **类比：会员卡**
>
> - 过期 = 卡上印着有效期，到日子自然不能用
> - 撤销 = 卡丢了去挂失，系统里标记一下，立刻失效
>
> 挂失（撤销）需要「系统里有记录」；而 JWT 恰恰不记录。

JWT 签发后，服务端**没有记录**。所以：

| 场景 | JWT 能做到吗 |
|------|--------------|
| 用户改密码 | ❌ 旧 token 还能用到过期 |
| 管理员踢人 | ❌ 要等过期 |
| token 被盗 | ❌ 无法立即作废 |

这个项目 token 有效期 **7 天**，意味着最坏情况下，被盗的 token 能用 7 天。

**为什么「没有记录」就不能撤销？**

撤销的本质是：**服务端要能认出「这个 token 已经失效了」。**

但 JWT 的验证只做两件事：

1. 签名对不对
2. 过期没有

一个签名有效、还没过期的 token，服务端**无法区分**它是本人拿着，还是小偷偷了。

> **类比：纸质门票 vs 会员卡**
>
> - JWT = 纸质门票：谁拿着都能进场，丢了没法挂失，只能等这场结束
> - Session = 会员卡：系统里有记录，挂失立刻失效
>
> JWT 无状态 = 检票员只看票真不真，不看「这张票是不是被偷了」。

**想撤销，就得把「状态」加回来**，三种常见做法：

| 做法 | 思路 | 代价 |
|------|------|------|
| 短 access + refresh | access 15 分钟就过期，refresh 存服务端、可撤销 | 多一次换 token 的流程 |
| 黑名单（jti） | 给每个 token 一个 id，撤销时记进黑名单，每次请求查 | 又变成有状态了 |
| token 版本号 | 用户表存 `tokenVersion`，改密码时 +1；token 里带版本，验证时比对 | 每次请求查一次库 |

**这个项目选的是「短有效期」的简化版**：7 天，不做撤销。
够 demo 用，但你要知道它的边界——面试被问到「token 被盗怎么办」，这就是答案。

#### 「短 access + refresh」具体怎么跑

**先记住两种凭证：**

| 凭证 | 有效期 | 存哪 | 能撤销吗 |
|------|--------|------|----------|
| **access token** | 15 分钟 | 客户端（内存） | ❌ 但很快过期 |
| **refresh token** | 30 天 | **服务端数据库** | ✅ 删掉就失效 |

**关键：只有 refresh token 是有状态的，access token 仍然无状态。**

**① 登录**

```
POST /auth/login
→ { accessToken: "15分钟有效", refreshToken: "30天有效" }
```

服务端把 refresh token 的**哈希**存进数据库：

```sql
refresh_tokens(id, user_id, token_hash, expires_at, revoked_at)
```

**② 日常请求**

```
GET /api/chat/conversations
Authorization: Bearer <accessToken>
```

服务端只验签名，**不查库**——热路径仍然是无状态的。

**③ access 过期**

15 分钟后，请求返回 401。客户端拿 refresh token 换新的：

```
POST /auth/refresh  { refreshToken }
→ { accessToken: "新的", refreshToken: "新的" }
```

服务端这一步**要查库**：refresh token 存在、没过期、没被撤销，才发新的。

**④ 撤销（关键）**

```
用户改密码 / 管理员踢人 / 用户登出
→ 服务端把该用户的 refresh token 标记为 revoked（或直接删掉）
```

效果：

- 小偷手里的 access token：最多再用 15 分钟
- 15 分钟后，他拿 refresh token 来换 → 数据库里已撤销 → 拒绝
- **撤销窗口从 7 天缩短到 15 分钟**

**⑤ 时间线：token 被盗**

```
t=0     用户登录：access 15 分钟，refresh 30 天
t=10m   小偷拿到 access + refresh
t=15m   access 过期，小偷用 refresh 换新的
        → 如果用户已经改密码（refresh 已撤销）→ 拒绝
        → 如果还没改 → 小偷还能续，但用户一改密码就断
t=16m   用户改密码 → 撤销所有 refresh
        → 小偷手里的 refresh 失效
```

**⑥ 轮换（rotation）**

每次 refresh 都发一个新的 refresh token，旧的立刻作废。

如果旧的又被使用 → 说明可能被盗 → 把这一串 refresh 全部撤销。

> 这就是「检测 token 被盗」的常见做法。

**为什么这样设计？**

| 做法 | 热路径查库吗 | 能撤销吗 |
|------|--------------|----------|
| 纯 JWT（7 天） | ❌ | ❌ |
| 每个请求查 session | ✅ | ✅ |
| **短 access + refresh** | ❌（只有 refresh 时查） | ✅（15 分钟窗口） |

**它是在「无状态的性能」和「可撤销的安全」之间取平衡。**

生产上的做法：

- 短期 access token（15 分钟）+ 可撤销的 refresh token
- 或者维护一个「黑名单」（但那就不是完全无状态了）

> **能说出这个边界，比假装 JWT 完美更加分。**

### 2.9 完整流程

```
① 注册/登录
   服务端验证密码 → jwt.sign({ sub: userId }) → 返回 token

② 客户端保存
   localStorage / 内存 / cookie

③ 每次请求
   Authorization: Bearer <token>

④ 服务端验证
   jwt.verify(token, secret) → 得到 { sub: userId }
   → 后续只操作这个 userId 的数据
```

### 2.10 代码在哪

[src/services/auth.js](../src/services/auth.js)：

```js
export function signAccessToken(userId) {
  return jwt.sign({ sub: userId }, config.auth.jwtSecret, {
    expiresIn: config.auth.jwtTtl,   // 7d
    issuer: 'workmind',
    audience: 'workmind-web',
  })
}

export function verifyAccessToken(token) {
  return jwt.verify(token, config.auth.jwtSecret, {
    issuer: 'workmind',
    audience: 'workmind-web',
  })
}
```

验证时会检查：

- 签名对不对
- 过期没有（`exp`）
- `iss` / `aud` 是不是预期的

### 2.11 动手（10 分钟）

#### 先认识这几个符号

| 写法 | 意思 | 类比 |
|------|------|------|
| `$(...)` | 先执行括号里的命令，把**输出**当成值 | 先算括号里的 |
| `\|` | 管道：前一个命令的输出，交给后一个 | 流水线 |
| `curl -s` | 发 HTTP 请求，静默模式 | 浏览器 |
| `-X POST` | 指定方法 | — |
| `-H 'k: v'` | 加请求头 | headers |
| `-d '...'` | 请求体 | body |
| `-o /dev/null` | 丢掉响应体 | 不看内容 |
| `-w "%{http_code}"` | 只打印状态码 | 只看结果 |
| `node -e "..."` | 执行一段 JS 字符串 | 控制台跑代码 |
| `node -p "..."` | 执行并**打印**结果 | 带 console.log 的 -e |
| `readFileSync(0)` | 读标准输入（fd 0） | 读管道传来的内容 |

#### ① 拿到 token

```bash
TOKEN=$(curl -s -X POST localhost:3000/api/auth/register \
  -H 'content-type: application/json' \
  -d "{\"email\":\"jwt_$(date +%s)@example.com\",\"password\":\"Passw0rd2024\"}" \
  | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).token")
```

**拆成 4 步看：**

```
① curl 发注册请求
      ↓ 返回 JSON：{"user":{...},"token":"eyJ..."}
② | 把 JSON 交给 node
      ↓
③ node 读 stdin，JSON.parse，取出 .token
      ↓ 打印出 token 字符串
④ $(...) 把打印结果赋给 TOKEN
```

**逐段解释：**

| 片段 | 在干嘛 |
|------|--------|
| `TOKEN=$(...)` | 把括号里命令的输出存进变量 `TOKEN` |
| `curl -s -X POST ...` | 发 POST 请求 |
| `-H 'content-type: application/json'` | 告诉服务器：我发的是 JSON |
| `-d "{...}"` | 请求体（邮箱 + 密码） |
| `\"` | 在双引号里表示一个普通的 `"` |
| `$(date +%s)` | 当前时间戳，用来生成不重复的邮箱 |
| `\|` | 把 curl 的输出交给下一步 |
| `node -pe "..."` | 执行并打印 |
| `readFileSync(0)` | 读管道送进来的 JSON |
| `.token` | 取出 JSON 里的 token 字段 |

**确认拿到了：**

```bash
echo ${#TOKEN}
```

`${#TOKEN}` = 变量长度。正常是 200 多，`0` 说明注册失败。

#### ② 解码 token

```bash
node -e "
const t = process.argv[1]
const [h, p] = t.split('.')
console.log('header :', JSON.parse(Buffer.from(h, 'base64url')))
console.log('payload:', JSON.parse(Buffer.from(p, 'base64url')))
" "$TOKEN"
```

**逐行解释：**

| 代码 | 在干嘛 |
|------|--------|
| `node -e "..." "$TOKEN"` | 执行 JS，把 `$TOKEN` 作为参数传进去 |
| `process.argv[1]` | 取第一个参数（就是 token） |
| `t.split('.')` | 按点切成三段 |
| `const [h, p] = ...` | 解构：第一段给 `h`，第二段给 `p` |
| `Buffer.from(h, 'base64url')` | 把 base64url 解码成原始字符串 |
| `JSON.parse(...)` | 把 JSON 字符串变成对象 |

预期：

```
header : { alg: 'HS256', typ: 'JWT' }
payload: { sub: '...', iat: ..., exp: ..., aud: 'workmind-web', iss: 'workmind' }
```

#### ③ 篡改 token

```bash
TAMPERED=$(node -e "
const t = process.argv[1]
const last = t.endsWith('A') ? 'B' : 'A'
console.log(t.slice(0, -1) + last)
" "$TOKEN")
```

| 代码 | 在干嘛 |
|------|--------|
| `t.slice(0, -1)` | 去掉最后一个字符 |
| `t.endsWith('A') ? 'B' : 'A'` | 最后一位是 A 就换 B，否则换 A |
| `+ last` | 拼回去 |

然后对比：

```bash
# 原 token → 200
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "authorization: Bearer $TOKEN" localhost:3000/api/auth/me

# 篡改后 → 401
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "authorization: Bearer $TAMPERED" localhost:3000/api/auth/me
```

#### ④ 观察过期

```bash
JWT_TTL=10s pnpm dev
```

`JWT_TTL=10s` 写在命令前面 = **只对这一次启动生效**的环境变量。

然后登录拿 token，等 11 秒，再请求 `/api/auth/me` → 401。

### 2.12 自测

1. JWT 的 payload 能被别人看到吗？为什么？
2. 为什么 token 里不放角色/权限？
3. 签名防的是什么？它防不了什么？
4. JWT 和 session 各有什么优缺点？
5. `sub`、`iat`、`exp`、`iss`、`aud` 分别是什么？

---

## 3. 注册与登录

### 3.1 注册流程

```
POST /api/auth/register
  → zod 校验（邮箱格式、密码长度）
  → bcrypt 哈希密码
  → INSERT 到 users 表
  → 签发 token
  → 返回 { user, token }
```

### 3.2 登录流程

```
POST /api/auth/login
  → 按邮箱查用户（lower(email)）
  → bcrypt 比对密码
  → 签发 token
  → 返回 { user, token }
```

### 3.3 三个容易被忽略的安全细节

**① 错误信息要模糊**

```js
// ❌ 等于告诉攻击者「这个邮箱注册过」
if (!user) throw new Error('用户不存在')
if (!ok) throw new Error('密码错误')

// ✅ 统一
throw new AppError('UNAUTHORIZED', { message: '邮箱或密码错误' })
```

**② 时序攻击：用户不存在也要跑一次 bcrypt**

如果「用户不存在」直接返回，会比「密码错误」快 300ms。
攻击者测响应时间，就能枚举出哪些邮箱注册过。

```js
const passwordOk = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH)
```

`DUMMY_HASH` 是一个固定的假哈希，比较结果必然失败，但耗时相当。

**③ 登录接口单独限流**

普通接口 120 次容量，登录只有 5 次、每 5 秒恢复 1 次。防撞库。

### 3.4 代码在哪

[src/routes/auth.js](../src/routes/auth.js)：

```js
authRouter.post('/register', rateLimiter, validate(RegisterSchema), asyncHandler(async (req, res) => {
  const passwordHash = await hashPassword(password)
  const user = await createUser({ email, passwordHash, displayName })
  const token = signAccessToken(user.id)
  res.status(201).json({ user, token })
}))
```

登录里的关键几行：

```js
const passwordOk = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH)
if (!user || !passwordOk) {
  throw new AppError('UNAUTHORIZED', { message: '邮箱或密码错误' })
}
```

> `createUser` 里还有一个细节：邮箱重复时数据库报 `23505`（唯一约束冲突），仓储把它翻译成 409。
> 为什么不先查再插？因为并发下两个请求会同时查到「不存在」，然后一个插入失败。

### 3.5 动手（10 分钟）

```bash
# 注册
curl -s -X POST localhost:3000/api/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"demo@example.com","password":"Passw0rd2024"}'

# 重复注册 → 409
# 登录 → 200
# 密码错误 → 401，且 message 是「邮箱或密码错误」
```

---

## 4. `requireAuth` 中间件

> 忘了中间件怎么执行？看 [Express 中间件速览](./express-middleware.md)。

### 4.1 中间件是什么

一个函数：`(req, res, next) => {}`。

它在请求到达路由**之前**执行，可以：

- 修改 `req`
- 直接返回响应（拦住）
- 调 `next()` 继续

前端类比：axios 拦截器。

### 4.2 它做三件事

```js
export function requireAuth(req, res, next) {
  const header = req.get('authorization') || ''
  const [scheme, token] = header.split(' ')

  if (scheme !== 'Bearer' || !token) {
    return next(new AppError('UNAUTHORIZED', { message: '请先登录' }))
  }

  try {
    const payload = verifyAccessToken(token)
    req.user = { id: payload.sub }
    setContext({ userId: payload.sub })   // 让日志自动带 userId
    next()
  } catch (err) {
    next(new AppError('UNAUTHORIZED', { message: '登录凭证无效' }))
  }
}
```

1. 从 `Authorization: Bearer xxx` 里取出 token
2. 验签，失败返回 401
3. 把 `userId` 放进请求和日志上下文

### 4.3 为什么 `setContext`

`setContext` 复用模块 1 的 AsyncLocalStorage。

从这行之后，**这个请求里所有 `logger.info` 都会自动带 `userId`**，不用改任何函数签名。

你可以在日志里看到：

```json
{"msg":"auth.login","userId":"8f3a...","requestId":"..."}
```

### 4.4 挂在哪

[src/app.js](../src/app.js)：

```js
app.use('/api/chat', requireAuth, chatRouter)
app.use('/api/knowledge', requireAuth, knowledgeRouter)
// ...
```

`/api/auth/*` 和 `/health` **不挂**，否则没法注册登录。

### 4.5 动手（5 分钟）

```bash
# 不带 token → 401
curl -s -i localhost:3000/api/chat/conversations | head -3

# 带上 token → 200
curl -s -H "authorization: Bearer $TOKEN" localhost:3000/api/chat/conversations
```

---

## 5. 这套方案的边界（要能说出来）

| 没做什么 | 后果 / 下一步 |
|----------|----------------|
| 没有 refresh token | 7 天后要重新登录 |
| 没有登出/撤销 | token 泄露后无法立即作废 |
| 没有角色权限 | 只能区分「登录/未登录」，不能区分管理员 |
| 前端还没接 | 老前端会 401，补丁见 [frontend-auth.md](./frontend-auth.md) |

**能说出边界，比假装全能强。**

---

## 6. 练习（挑 2 个做）

### 练习 1：观察 token 过期（10 分钟）

```bash
JWT_TTL=10s pnpm dev
# 登录拿 token，等 11 秒，再调 /api/auth/me
# 应该 401，message 是「登录已过期」
# 改回默认 7d
```

### 练习 2：篡改 token（5 分钟）

把 token 最后一位改掉，再调 `/api/auth/me`。应该 401（签名验证失败）。

### 练习 3：看日志里的 userId（10 分钟）

登录后调一次 `/api/chat/conversations`，在终端日志里找 `userId` 字段。
再想：这个 userId 是哪一行代码放进去的？

---

## 7. 小结（三句话）

```
问题：没有身份，前端传什么 userId 就是谁
做法：bcrypt 存哈希 + JWT 签发/验签 + requireAuth 中间件
边界：单 token 无法撤销、没有角色权限、前端要配合
```

---

## 8. 自测

1. 为什么密码哈希要慢，而数据加密要快？
2. JWT 的 payload 能被别人看到吗？
3. 为什么 token 里不放角色权限？
4. 用户不存在时，为什么还要跑一次 bcrypt？
5. 401 和 403 的区别？

---

## 9. 代码对照表

| 想看 | 打开 |
|------|------|
| 哈希/token 签发 | [services/auth.js](../src/services/auth.js) |
| 注册/登录接口 | [routes/auth.js](../src/routes/auth.js) |
| 鉴权中间件 | [middleware/auth.js](../src/middleware/auth.js) |
| 用户仓储 | [db/repositories/users.js](../src/db/repositories/users.js) |
| 验收脚本 | [scripts/verify-auth.mjs](../scripts/verify-auth.mjs) |

---

## 附：设计笔记版

[sprint-01-auth-notes.md](./sprint-01-auth-notes.md)
