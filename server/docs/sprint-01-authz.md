# 冲刺 1-C · 权限隔离入门（零基础版）

> 前置：读完 [sprint-01-auth](./sprint-01-auth.md)。
> 命令看不懂：见 [postgres 的 0.0.1 命令说明书](./sprint-01-postgres.md)。
> 这一节对应代码：
> [db/repositories/conversations.js](../src/db/repositories/conversations.js)、
> [db/repositories/messages.js](../src/db/repositories/messages.js)、
> [routes/chat.js](../src/routes/chat.js)、
> [services/rag/ingest.js](../src/services/rag/ingest.js)

---

## 0. 先搞懂：登录了 ≠ 什么都能看

上一节解决了「你是谁」（认证）。这一节解决「你能碰什么」（授权）。

**没有这一节会发生什么：**

```
用户 A 登录，创建会话 conv_123
用户 B 登录，把请求里的 id 改成 conv_123
→ B 读到了 A 的聊天记录
```

这就叫**越权**（Broken Access Control），是 Web 应用最常见的安全问题之一。

### 0.1 概念急救包

| 词 | 人话 | 前端类比 |
|----|------|----------|
| 授权 | 判断「你能不能碰这个资源」 | 路由守卫 |
| 资源归属 | 这条数据属于谁（`user_id`） | `post.authorId` |
| 越权 | 访问了不属于自己的资源 | 改了 URL 里的 id 就能看别人订单 |
| ID 枚举 | 挨个试 id，看哪些存在 | 试 `/user/1`、`/user/2` |
| 404 / 403 | 不存在 / 没权限 | — |
| SQL WHERE | 查询的过滤条件 | `array.filter()` |
| 纵深防御 | 不只靠一层校验 | 表单校验 + 后端校验 |
| 事务 client | 事务绑定的那条数据库连接 | — |
| JOIN | 把两张表按关系连起来查 | `users.find(u => u.id === post.userId)` |

---

## 1. 核心原则：在 SQL 里过滤，不是查出来再判断

### 1.1 反面教材

```js
// ❌ 先查出来，再判断
const conv = await query('SELECT * FROM conversations WHERE id = $1', [id])
if (conv.user_id !== userId) {
  throw new AppError('FORBIDDEN')
}
```

看起来没问题，但有三个坑：

1. **忘判断就漏了**：越权漏洞 90% 是「某个分支忘了加 if」
2. **数据已经进内存了**：日志、异常堆栈、调试工具都可能把它带出去
3. **多一次无用功**：查出来又不用

### 1.2 正确写法

```sql
SELECT id, user_id, title, created_at, updated_at
  FROM conversations
 WHERE id = $1 AND user_id = $2
```

**权限条件和查询条件写在一起。** 查不到就是 `null`。

代码在 [conversations.js](../src/db/repositories/conversations.js)：

```js
export async function findConversationById({ id, userId }) {
  const { rows } = await db()(
    `SELECT id, user_id, title, created_at, updated_at
       FROM conversations
      WHERE id = $1 AND user_id = $2`,
    [id, userId]
  )
  return rows[0] ? mapConversation(rows[0]) : null
}
```

注意：

- 每个查询函数都**必须**接收 `userId`
- 列表查询按 `user_id` 过滤
- 删除也是 `WHERE id = $1 AND user_id = $2`

---

## 2. 越权为什么返回 404，而不是 403

### 2.1 两种返回的区别

| 返回 | 攻击者能推断出什么 |
|------|--------------------|
| 403 禁止访问 | 「这个 id **存在**，只是我没权限」→ 可以枚举出系统里有哪些会话 |
| **404 不存在** | 「不存在」和「无权」**无法区分** → 什么都推断不出来 |

所以代码里：

```js
const conversation = await findConversationById({ id, userId })
if (!conversation) {
  throw new AppError('NOT_FOUND', { message: '会话不存在' })
}
```

### 2.2 代价

调试时会有点麻烦：你分不清是真不存在还是没权限。

解法：**日志里记清楚，响应里统一 404**。

---

## 3. 纵深防御：消息查询也校验归属

即使上层已经查过会话归属，`messages` 仓储仍然 JOIN 一次：

```sql
SELECT m.*
  FROM messages m
  JOIN conversations c ON c.id = m.conversation_id
 WHERE m.conversation_id = $1
   AND c.user_id = $2
```

> **能直接在 psql 里跑吗？**
>
> 不能原样跑。`$1` / `$2` 是**驱动层**的参数占位符，psql 不认，会报：
>
> ```
> ERROR: there is no parameter $1
> ```
>
> 手动执行有两种办法：
>
> ```sql
> -- ① 换成字面量（uuid 要加单引号）
> SELECT m.* FROM messages m
>   JOIN conversations c ON c.id = m.conversation_id
>  WHERE m.conversation_id = '真实会话uuid'
>    AND c.user_id = '真实用户uuid';
>
> -- ② PREPARE + EXECUTE（必须同一个 psql 会话）
> PREPARE msg_by_owner (uuid, uuid) AS
> SELECT m.* FROM messages m
>   JOIN conversations c ON c.id = m.conversation_id
>  WHERE m.conversation_id = $1 AND c.user_id = $2;
>
> EXECUTE msg_by_owner('真实会话uuid', '真实用户uuid');
> ```
>
> 应用代码里能直接用 `$1/$2`，是因为 `client.query(sql, [id, userId])` 由驱动把参数单独发送，不会拼进 SQL 字符串。

**逐行拆解：**

| 片段 | 意思 |
|------|------|
| `SELECT m.*` | 取 `messages` 的所有列 |
| `FROM messages m` | 从 `messages` 表查，给它起别名 `m`（省得写全名） |
| `JOIN conversations c ON c.id = m.conversation_id` | 把每条消息连到它的父会话：`c` 是会话别名 |
| `WHERE m.conversation_id = $1` | 只看指定会话的消息 |
| `AND c.user_id = $2` | **并且**这个会话必须属于当前用户 |

`$1` / `$2` 是参数占位符，调用时按顺序填：

```js
query(sql, [conversationId, userId])
//            $1              $2
```

**用数据走一遍：**

```
conversations：c1 属于 u1，c2 属于 u2
messages：     m1、m2 属于 c1；m3 属于 c2
```

| 查询 | JOIN 后 | 结果 |
|------|---------|------|
| `$1=c1, $2=u1` | m1、m2 连到 c1，c1 属于 u1 ✅ | m1、m2 |
| `$1=c1, $2=u2` | m1、m2 连到 c1，但 c1 不属于 u2 ❌ | **0 行** |
| `$1=c2, $2=u2` | m3 连到 c2，c2 属于 u2 ✅ | m3 |

**JOIN 在这里的作用：**

> 对每条消息，找到它的会话；会话归属不对，这条消息就不出现在结果里。

所以即使调用方忘了校验，B 也查不到 A 的消息——**SQL 自己会把关**。

为什么重复校验？

> **因为「上层一定会校验」是个假设，而假设会失效。**
> 将来有人写了个新接口直接调 `listRecentMessages`，忘了先查会话——这行 JOIN 救他一命。

这叫**纵深防御**（defense in depth）：不赌单点正确。

---

## 4. 最大的坑：事务里的 client

### 4.1 先回顾事务

事务 = 一批操作要么全成功、要么全失败。

```js
await withTransaction(async (client) => {
  await createConversation({ userId }, client)
  await appendMessage({ conversationId, content }, client)
})
```

### 4.2 坑在哪

`withTransaction` 从连接池里拿了一条连接，并在它上面开了事务。

**如果仓储函数内部用的是全局 `query()`，它会从池里另拿一条连接**——那就不在事务里了。

```js
// ❌ 仓储内部硬编码全局 query
export async function createConversation({ userId }) {
  await query('INSERT ...')   // 另一条连接！
}
```

结果：事务回滚时，这条 INSERT 回滚不掉。

### 4.3 解法：让仓储接受一个「执行器」

[src/db/pool.js](../src/db/pool.js)：

```js
export function db(client) {
  if (!client) return query                       // 没传 client，用池
  return (text, params) => client.query(text, params)   // 传了就用它
}
```

仓储函数：

```js
export async function createConversation({ userId, title }, client) {
  const run = db(client)
  const { rows } = await run(`INSERT ...`, [userId, title])
  ...
}
```

调用方把 `client` 透传下去，就保证在同一个事务里。

> 面试话术：**「事务绑定在连接上，不在数据库上。所以仓储必须支持注入事务连接。」**

### 4.4 另一个坑：不要在事务里等 LLM

一个 30 秒的模型调用会把连接占住，连接池很快被打满。

**先回顾：连接池最多 10 条连接，事务会一直占着它，直到 COMMIT / ROLLBACK。**

如果在事务里调模型：

```
请求 A：BEGIN → 借连接 1 → await 模型 30 秒 ……………………
请求 B：BEGIN → 借连接 2 → await 模型 30 秒 ……………………
...
请求 J：借连接 10
请求 K：池子空了 → 等 3 秒 → 超时报错
```

10 个用户同时发消息，池子就满了；第 11 个直接失败。

> 类比：客服只有 10 条电话线。10 个人拨通后不说话、也不挂，第 11 个人永远打不进来。

**为什么不能把 `max` 调大？**

Postgres 每条连接是一个独立进程，占内存。根因是「模型慢」，加连接只是把爆的时间推迟一点。

**正确做法：把模型调用挪出事务。**

```
事务 1：写用户消息 → COMMIT（连接立刻归还）
模型调用：30 秒（不占数据库连接）
事务 2：写助手回复 → COMMIT
```

代价：如果模型调用失败，用户消息已经落库了——可接受，比把连接池打爆好。

所以对话流程是：

```
写用户消息（事务）→ 流式调模型（不在事务里）→ 写助手消息（另一个事务）
```

---

## 5. 身份来源必须唯一

> 一句话：**「我是谁」只能从 token 来；请求体、URL 里的 `userId` 一律不可信。**

改造前，请求体里有 `userId`：

```js
// ❌ 前端说他是谁就是谁
const { userId = 'anonymous' } = req.body
```

改造后，只认 token：

```js
const userId = req.user.id
```

**为什么 body 不可信？**

| 来源 | 能被用户改吗 | 有签名吗 |
|------|--------------|----------|
| token | 能改，但改了签名就失效 | ✅ |
| `req.body.userId` | 随便填，想填谁填谁 | ❌ |

> 类比：进公司刷**工牌**（token），而不是自己**报工号**（body.userId）。
> 工号谁都能报，工牌要验真。

请求体的 schema 里也删掉了 `userId`：

```js
const StreamSchema = z.object({
  message: z.string().min(1).max(4000),
  conversationId: z.string().uuid().optional(),
  role: z.string().max(32).optional(),
})
```

`validate()` 会用校验后的数据覆盖 `req.body`，**多余的字段被丢掉**。

**什么是 mass assignment（批量赋值）？**

攻击者可能发：

```json
{
  "message": "hi",
  "userId": "别人的id",
  "role": "admin",
  "isAdmin": true
}
```

`validate()` 之后，`req.body` 只剩 schema 里声明的字段：

```js
{ message: "hi", conversationId: undefined, role: "admin" }
// userId 被丢掉，isAdmin 被丢掉
```

业务代码**根本看不到** `userId` 和 `isAdmin`。

如果代码写成 `Object.assign(user, req.body)` 或者把 `req.body` 直接插库，
`isAdmin: true` 就会被写进去——这就是 mass assignment 漏洞。

同理，画像接口从 `/profile/:userId` 改成 `/profile`：

```js
chatRouter.get('/profile', (req, res) => {
  res.json(getProfile(req.user.id))   // 只返回自己的
})
```

> **任何带 `:userId` 的业务接口都是越权入口。**

**为什么 `/profile/:userId` 也危险？**

URL 里的参数同样是用户可控的：

```
GET /api/chat/profile/别人的id
```

如果接口按这个参数去查，就泄露了别人的画像。

改成 `/profile` 之后，`userId` 从 token 取，**路径里根本没有可篡改的 id**。

**那管理员要看别人的数据怎么办？**

不是加一个 `body.userId` 分支，而是：

- 单独的、显式的管理接口
- 接口内部做权限检查（谁有资格看）
- 记审计日志（谁看了谁）

> 原则：**业务接口只认 token 里的身份；跨用户操作要显式设计，不要留后门参数。**

---

## 6. 知识库也要隔离

> **先解释 RAG 的三个词：**
>
> | 词 | 意思 |
> |----|------|
> | chunk（片段） | 长文档被切成一段段小文本 |
> | embedding（向量） | 把一段文本变成一串数字；意思相近的文本，向量也接近 |
> | 检索（retrieve） | 把问题也变成向量，找出最接近的 k 个 chunk |
>
> 所以知识库的每条记录大概长这样：
>
> ```js
> { text: "薪酬方案……", embedding: [0.12, -0.03, ...], metadata: { docId, userId, title } }
> ```

RAG 的检索默认是全局的：A 上传的文档，如果不加过滤，B 提问时会被检索到并喂给模型。

**一个泄露场景：**

```
A 上传《2024 薪酬方案》
B 问：「公司的薪酬方案是什么？」
  → 检索到 A 的 chunk
  → 塞进 prompt
  → 模型把 A 的文档内容答出来
```

**为什么会这样？**

检索只做一件事：算「问题」和每条 chunk 的相似度，取前 k 名。
它**不看 metadata.userId**，所以谁的文档都可能被选中。

**两处改造：**

**① 入库时给 chunk 打上 userId**

```js
[{ docId, userId, title, category, fileName, uploadedAt }]
```

**② 检索时强制过滤**

```js
const filter = (doc) => {
  if (doc.metadata.userId !== userId) return false
  if (category && doc.metadata.category !== category) return false
  return true
}
```

**关键：过滤要发生在「排序取 top-k 之前」。**

- 先过滤：只在「我的文档」里找最接近的 k 条
- 后过滤：先把所有人的 top-k 取出来，再删掉别人的 → 我的结果可能只剩 1 条，召回变差

**用数据看：**

```js
// A 的 chunk
{ text: "薪酬方案……", metadata: { userId: "A" } }
// B 的 chunk
{ text: "报销流程……", metadata: { userId: "B" } }
```

B 检索时传 `userId: "B"` → 第一条被 `filter` 跳过，B 永远看不到它。

**为什么 Agent 的工具也要过滤？**

`read_doc` 是按 docId 读文档的。如果只校验「文档存在」，B 猜到一个 docId 就能读 A 的文档。

userId 从请求上下文取（模块 1 的 ALS），工具内部不需要额外传参：

```js
const { userId } = getContext()
const docs = await retrieveDocs(question, { userId, k: 3 })
```

---

### 6.1 为什么这个项目不做 RBAC

你在前端可能做过「角色访问控制」：管理员能看管理页，普通用户看不到。
这个项目没做，不是漏了，是**产品里没有角色差异**。

**RBAC 是什么**

RBAC = Role-Based Access Control（基于角色的访问控制）。

```
用户 → 角色 → 权限
alice → admin  → 可以删用户
bob   → member → 只能看自己的
```

它回答的是：**「你这个角色，能做什么类型的操作？」**

**RBAC 是「授权」的一种模型。**

```
认证（Authentication）：你是谁？        → 登录、token
授权（Authorization）： 你能做什么？    → RBAC / ACL / 归属隔离……
```

常见的授权模型：

| 模型 | 判断依据 | 例子 |
|------|----------|------|
| ACL | 每个资源一份名单 | 文件共享给谁 |
| **RBAC** | 角色 | admin / member |
| ABAC | 属性 | 部门、时间、IP |
| ReBAC | 关系 | 文档的 owner / editor |
| **归属隔离** | 数据的 owner | 本项目：`user_id` |

所以「RBAC 属于授权」是对的；这个项目用的是**另一种授权模型**（归属隔离），不是没做授权。

**这个项目做的是什么**

**归属隔离（ownership）**：每行数据带 `user_id`，你只能碰自己的。

它回答的是：**「这条数据是不是你的？」**

| | RBAC | 归属隔离（本项目） |
|---|---|---|
| 判断依据 | 角色 | 数据的 `user_id` |
| 粒度 | 操作类型 | 每一条数据 |
| 适用 | 管理后台、团队协作 | 个人工作区 |
| 本项目 | ❌ 没做 | ✅ 做了 |

**这个项目为什么不需要 RBAC**

- 所有用户都是同一种角色（普通用户）
- 没有管理后台、没有「管理员能看所有人」的功能
- 每个用户的数据互相独立，规则只有一条：「只能碰自己的」

**顺便分清三个「role」**

| 出现的地方 | 含义 | 是权限吗 |
|------------|------|----------|
| `messages.role` | 这条消息是谁说的（user/assistant/system） | ❌ |
| 对话的 `role` 参数 | 助手人设（default/tech/hr/legal） | ❌ 只是换 prompt |
| RBAC 的 role | 用户的权限角色（admin/member） | ✅ 但本项目没有 |

> 看到 `role` 先别急着认为是权限，先看它是哪一层的东西。

**前端做 RBAC 算安全吗？**

不算。前端的路由守卫、`v-if="role==='admin'"` 只是**体验**：

- 藏起按钮，用户看不到
- 但用户可以直接 `curl` 调接口

**真正的权限必须在服务端校验。** 前端做的是「不让他误点」，后端做的是「不让他得逞」。

**什么时候该加 RBAC**

- 有管理后台（管理员看所有用户）
- 团队空间（owner/editor/viewer）
- 共享文档（可以授权给别人）
- 企业版（SSO、审计）

那时才需要：

```js
// 在 requireAuth 之后
requireRole('admin')

// 以及资源级授权：这条数据能不能被这个角色操作
```

**面试话术**

> 「这个项目是 owner 级隔离：每条数据带 user_id，SQL 层强制过滤。
> 没有做 RBAC，因为产品里所有用户角色相同、没有管理后台。
> 如果加管理端，会在 requireAuth 后加 requireRole，并补审计日志。」

---

## 7. 动手：跑越权验收（10 分钟）

```bash
pnpm verify:authz
```

应该看到 11 项全过：

```
✓ A 创建会话 → 201
✓ A 的列表里能看到自己的会话
✓ B 的列表里看不到 A 的会话
✓ A 能读自己的会话消息
✓ B 读 A 的会话消息 → 404
✓ 返回 404 而不是 403（防止 id 枚举）
✓ B 删 A 的会话 → 404
✓ A 的会话没被 B 删掉
✓ 匿名访问会话列表 → 401
✓ A 删除自己的会话 → 200
✓ 删除后 A 也读不到 → 404
```

**这 11 项就是这一节的全部考点。** 能跑通、能讲清，就算过。

---

## 8. 练习（挑 2 个）

### 练习 1：亲手制造一次越权（10 分钟）

1. 打开 [conversations.js](../src/db/repositories/conversations.js)，把 `findConversationById` 里的 `AND user_id = $2` 删掉
2. 跑 `pnpm verify:authz`
3. 看它变红（B 能读到 A 的会话）
4. **改回来**

**你要亲眼见过漏洞长什么样。**

### 练习 2：给会话加重命名接口（20 分钟）

```js
PATCH /api/chat/conversations/:id   { title }
```

要求：

- 归属校验（只能改自己的）
- 不存在/无权 → 404
- 用 zod 校验 title（非空、最长 60）

### 练习 3（思考题）

管理员需要查看所有用户的会话，怎么设计才不破坏现在的隔离？

提示：不是加一个 `if (isAdmin)` 分支，而是加一个**显式的跨租户查询能力 + 审计日志**。

---

## 9. 小结（三句话）

```
问题：登录了不等于只能看自己的数据
做法：SQL 层带 user_id + 越权返回 404 + 纵深防御
边界：只做了 owner 级隔离，没有角色权限；多实例还要靠数据库约束
```

---

## 10. 自测

1. 为什么权限条件要写在 SQL 里，而不是查出来再判断？
2. 越权为什么返回 404 而不是 403？
3. 纵深防御在这里具体指什么？
4. 事务里调用仓储为什么会丢事务？
5. 知识库隔离要改哪两处？

---

## 11. 代码对照表

| 想看 | 打开 |
|------|------|
| 会话仓储 | [conversations.js](../src/db/repositories/conversations.js) |
| 消息仓储（JOIN 校验） | [messages.js](../src/db/repositories/messages.js) |
| 路由里的 404 | [routes/chat.js](../src/routes/chat.js) |
| 事务执行器 | [db/pool.js](../src/db/pool.js) |
| 知识库隔离 | [rag/ingest.js](../src/services/rag/ingest.js) / [rag/query.js](../src/services/rag/query.js) |
| 验收脚本 | [scripts/verify-authz.mjs](../scripts/verify-authz.mjs) |

---

## 附：设计笔记版

[sprint-01-authz-notes.md](./sprint-01-authz-notes.md)
