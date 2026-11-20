# 冲刺 1-C · 资源归属与越权（把「你是谁」变成「你只能碰自己的」）

> 📌 这是密度较高的设计笔记版，适合复习和面试前速查。
> 第一次学请读零基础版：[sprint-01-authz.md](./sprint-01-authz.md)。

> 1-B 解决了身份，这一课解决授权。
> 没有这一课，登录只是个装饰——任何登录用户都能读别人的对话。

---

## 0. 这一课解决什么

改造前：

```js
const { userId = 'anonymous' } = req.body   // 用户自己说他是谁
```

改造后：

```js
const userId = req.user.id                  // 从 JWT 里解出来的
```

但「知道你是谁」和「只让你碰自己的东西」是两件事。这一课做后者。

---

## 1. 核心原则：在 SQL 里过滤，而不是查出来再判断

```js
// ❌ 反面教材
const conv = await query('SELECT * FROM conversations WHERE id = $1', [id])
if (conv.user_id !== userId) throw new Error('403')
```

问题：

1. **忘判断就漏了**。越权漏洞 90% 是「某个分支忘了加判断」，不是设计错。
2. **数据已经进内存了**。日志、异常堆栈、调试工具、将来的缓存，都可能把它带出去。
3. **多一个语句**。查出来再判断，白白多一次 IO。

正确写法（[conversations.js](../src/db/repositories/conversations.js)）：

```sql
SELECT id, user_id, title, created_at, updated_at
  FROM conversations
 WHERE id = $1 AND user_id = $2
```

查不到就是 `null`，上层翻译成 404。**权限条件永远和查询条件在一起。**

---

## 2. 为什么越权要返回 404，而不是 403

这是本课最反直觉、也最容易被面试问的点。

| 返回 | 攻击者得知 |
|------|-----------|
| 403 禁止访问 | 「这个 id **存在**，只是我没权限」→ 可以枚举出系统里有哪些会话 |
| 404 不存在 | 「不存在」和「无权访问」无法区分 → 枚举不到任何信息 |

所以：

```js
if (!conversation) throw new AppError('NOT_FOUND', { message: '会话不存在', expose: true })
```

> 面试话术：**「授权失败一律 404，避免通过状态码泄漏资源存在性。这是防枚举的基本操作。」**

代价是调试时不好区分「真不存在」和「没权限」——所以要在**日志里**区分（内部知道，外部不知道）。

---

## 3. 纵深防御：消息查询也带归属

即使上层已经校验过会话归属，`messages` 仓储仍然 JOIN 一次：

```sql
SELECT m.*
  FROM messages m
  JOIN conversations c ON c.id = m.conversation_id
 WHERE m.conversation_id = $1 AND c.user_id = $2
```

为什么重复校验？

> **因为「上层一定会校验」是个假设，而假设会失效。**
> 将来有人写了个新接口直接调 `listRecentMessages`，忘了先查会话——这行 JOIN 救他一命。

这叫纵深防御（defense in depth）：不赌单点正确。

---

## 4. 必须踩的坑：Repository 要能注入事务 client

写这课时差点翻车的地方。

`withTransaction` 给了你一个 `client`，但仓储内部用的是**全局 query（连接池）**：

```js
await withTransaction(async (client) => {
  await createConversation({ userId })   // ← 内部用的是池里的另一个连接！
  await appendMessage({ ... })
})
```

结果：这两条 INSERT **根本不在事务里**，回滚也回滚不掉。

解法（[pool.js](../src/db/pool.js)）：

```js
export function db(client) {
  if (!client) return query
  return (text, params) => client.query(text, params)
}
```

仓储统一接受可选 client：

```js
export async function createConversation({ userId, title }, client) {
  const run = db(client)
  const { rows } = await run(`INSERT ...`, [userId, title])
  ...
}
```

调用侧：

```js
conversation = await withTransaction(async (client) => {
  const created = await createConversation({ userId, title }, client)
  await appendMessage({ conversationId: created.id, role: 'user', content: message }, client)
  return created
})
```

> 面试话术：**「事务绑定在连接上，不在数据库上。所以仓储层必须支持传入事务连接，否则组合调用会静默失去事务语义。」**

---

## 5. 不要在事务里等 LLM

另一个反直觉的点：**LLM 调用绝对不能包在数据库事务里**。

```js
// ❌ 一个 30 秒的流式响应会占着一个数据库连接
await withTransaction(async (client) => {
  await appendMessage(...)
  const reply = await chatModel.invoke(...)   // 30s
  await appendMessage(...)
})
```

后果：连接池（max=10）很快被占满，其他请求全部排队超时。

正确做法是**把事务拆小**：

```js
// 1. 写用户消息（事务）
// 2. 流式调用模型（不在事务里）
// 3. 写助手消息 + 更新会话时间（另一个事务）
```

代价：第 3 步失败时，用户消息已经落库了。这是**可接受的**——用户确实说过那句话，重试即可；比「连接池被打爆」好得多。

> 原则：**事务只包数据库写，绝不包网络 IO。**

---

## 6. 身份来源必须唯一

改造后，chat 请求体里不再有 `userId`：

```js
const StreamSchema = z.object({
  message: z.string().min(1).max(4000),
  conversationId: z.string().uuid().optional(),
  role: z.string().max(32).optional(),
})
```

`validate()` 会用校验后的数据覆盖 `req.body`，**多余字段被丢掉**——这也顺手防了 mass assignment。

同理，画像接口从 `/profile/:userId` 改成 `/profile`，只返回当前用户。**任何带 `:userId` 的业务接口都是越权入口。**

---

## 7. 知识库也要隔离（容易被忘）

RAG 的检索是全局的：A 上传的文档，如果不加过滤，B 提问时会被检索到并喂给模型。

两处改造：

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

> 这是「多租户」的最小版本：**每条数据都有归属，每次查询都带归属。**

Agent 的 `read_doc` 工具也复用同一套隔离——它从 `AsyncLocalStorage` 里拿 userId：

```js
const { userId } = getContext()
const docs = await retrieveDocs(question, { userId, k: 3 })
```

M1 埋的上下文，在这里第二次派上用场。

---

## 8. 验收

### 8.1 越权脚本（11 项）

```bash
# 终端 1
pnpm dev
# 终端 2
pnpm verify:authz
```

实测：

```
✓ A 创建会话 → 201
✓ A 的列表里能看到自己的会话
✓ B 的列表里看不到 A 的会话  (B 有 0 个会话)
✓ A 能读自己的会话消息
✓ B 读 A 的会话消息 → 404
✓ 返回 404 而不是 403（防止 id 枚举）
✓ B 删 A 的会话 → 404
✓ A 的会话没被 B 删掉
✓ 匿名访问会话列表 → 401
✓ A 删除自己的会话 → 200
✓ 删除后 A 也读不到 → 404

全部通过（11 项检查）
```

### 8.2 端到端（真实模型）

```
注册: e2e_x5r371@test.local
SSE 事件序列: start → token → profile_updated → done
done 载荷: {"conversationId":"c7a84176-...","inputTokens":23,"outputTokens":17}
落库消息: user(9字), assistant(37字)
助手回复: 我是 WorkMind AI，一个智能办公助手...
```

**这一条证明「重启不丢」终于成立了。**

---

## 9. 前端会 401，怎么办

后端强制鉴权后，原来的前端没有 token，所有请求都会 401。这是预期行为。

补丁在 [frontend-auth.md](./frontend-auth.md)，6 个文件，约 10 分钟：

1. `stores/user.js`（新增）：token 存取、登录注册
2. `utils/http.js`：请求带 Authorization、401 跳登录、SSE 带 token
3. `views/LoginView.vue`（新增）
4. `router/index.js`：路由守卫
5. `stores/chat.js`：会话从服务端拉、`sessionId` → `conversationId`
6. `AppHeader.vue`：退出登录

> 这一步我没法替你做——前端目录不在我的工作区权限内。
> 但你是前端出身，这正好是你最该顺手拿下的部分。

---

## 10. 面试话术

**Q：怎么做权限隔离？**
> 两层：第一层在 SQL 里就带 user_id 条件，不是查出来再判断；第二层在关联查询里再做一次 JOIN 校验，纵深防御。授权失败统一返回 404，避免用状态码泄漏资源存在性。

**Q：为什么用 404 而不是 403？**
> 403 等于确认「这个资源存在，你只是没权限」，攻击者可以据此枚举 id。404 让「不存在」和「无权」不可区分。

**Q：多租户要注意什么？**
> 每条数据都要有归属字段，每次查询都要带归属条件；缓存、检索、导出、日志这些「旁路」也要隔离，越权漏洞经常出在旁路上。RAG 的向量检索尤其容易漏——检索是全局的，不加过滤就会把别人的文档喂给模型。

**Q：事务里调用外部 API 会怎样？**
> 会占着数据库连接。连接池是有限的，一个 30 秒的 LLM 调用就能把池占满，其他请求全部超时。所以事务只包 DB 写，网络 IO 放在事务外。

---

## 11. 练习

1. **复现一次越权**：把 `findConversationById` 的 `AND user_id = $2` 删掉，跑 `pnpm verify:authz`，看它变红。然后加回来。**你要亲眼见过漏洞长什么样。**
2. 给 `GET /api/chat/conversations/:id/messages` 加一个 `limit` 查询参数（默认 50，最大 200），用 zod 校验。
3. 给会话加一个 `PATCH /:id` 重命名接口，注意归属校验和 404 语义。
4. **思考题**：管理员需要查看所有用户的会话，怎么设计才不破坏现在的隔离？（提示：不是加一个 `if (isAdmin)` 分支，而是加一个显式的「跨租户查询」能力，并且审计）

---

## 12. 自测

- [ ] 为什么权限条件要写在 SQL 里？
- [ ] 越权为什么返回 404？
- [ ] 纵深防御在这里具体指什么？
- [ ] `withTransaction` 里调用仓储为什么会丢事务？
- [ ] 为什么不能在事务里等 LLM？
- [ ] 知识库隔离要改哪两处？
- [ ] 为什么要把 `/profile/:userId` 改成 `/profile`？

---

## 13. 冲刺 1 收口

已完成：

| 能力 | 状态 |
|---|---|
| Postgres + 迁移 + 事务 | ✅ |
| Repository 模式 | ✅ |
| 注册/登录/JWT/bcrypt | ✅ |
| 会话与消息落库 | ✅ |
| 资源归属（会话/消息/文档/RAG） | ✅ |
| 越权测试 | ✅ 11 项 |

剩下：**前端登录补丁**（[frontend-auth.md](./frontend-auth.md)）。

做完补丁，冲刺 1 就完整了。下一站是冲刺 2：可靠性与 AI 安全。
