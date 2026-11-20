# 冲刺 2-A · 超时、重试、取消与限流（设计笔记版）

> 📌 这是密度较高的设计笔记版，适合复习和面试前速查。
> 第一次学请读零基础版：[sprint-02-resilience.md](./sprint-02-resilience.md)。

> 上一课让服务「有身份、有数据」。这一课让它在**上游变慢、抖动、被打**的时候还能活。

---

## 0. 这一课解决什么

模型 API 是不受你控制的：它会慢、会 502、会 429、会在你流式输出的中途断掉。
没有这一层，你的服务就是「上游一抖，全站超时」。

四个问题，四道防线：

| 问题 | 手段 |
|------|------|
| 上游一直不返回 | 超时（真取消，不是假超时） |
| 上游偶发失败 | 重试（只对可重试 + 幂等） |
| 用户关了页面，模型还在生成 | 取消（停止计费） |
| 有人刷接口 | 分级限流（按用户分桶） |

---

## 1. 超时：`Promise.race` 是假超时

```js
// ❌ 常见的假超时
Promise.race([callModel(), sleep(30000)])
```

30 秒后你确实不再等了，**但请求没有取消**：连接还开着、模型还在生成、token 还在计费，结果直接丢弃。

真超时必须用 `AbortController`：

```js
const controller = new AbortController()
const stream = await chatModel.stream(messages, { signal: controller.signal })
// 到点或用户断开 → controller.abort()
```

### 流式场景要区分三种超时

| 类型 | 含义 | 我们的值 |
|------|------|----------|
| 连接/首 token | 上游到底有没有在干活 | 30s |
| 总时长 | 防止极端长尾占着连接 | 120s |
| 请求体超时 | SDK 的 `timeout` | 120s |

**踩过的坑**：`ChatOpenAI` 的 `timeout` 对**流式请求是整个请求的总时长**。
原来设的 30s 会把长回答硬切断。现在改成 120s，真正的「首 token 超时」由 `services/llm.js` 负责。

> 面试话术：**「超时要分层：连接超时、首字节超时、总时长超时。流式响应不能用总时长做短超时，否则会把正常的长回答切断。」**

---

## 2. 重试：先问「能不能重试」，再问「重试几次」

### 2.1 什么错能重试

```js
if (status === 429) return true      // 上游限流，等会儿再来
if (status >= 500) return true       // 上游临时故障
if (status >= 400) return false      // 你的请求就是错的，重试一百次也一样
if (RETRYABLE_CODES.has(err.code)) return true   // ECONNRESET / ETIMEDOUT ...
```

`AbortError` 永远不重试——那是你主动取消的。

### 2.2 为什么必须加 jitter

假设上游挂了，1000 个客户端同时失败、同时 `sleep(1s)`、同时重试。
上游刚恢复，又被打垮一次。这叫**重试风暴**。

全抖动（full jitter）：

```js
const ceiling = Math.min(maxMs, baseMs * 2 ** attempt)
return Math.floor(Math.random() * ceiling)
```

等待时间随机化，把重试流量打散。

### 2.3 流式输出的致命细节

**一旦已经吐过字，就绝不能重试。** 否则用户会看到前半段回答重复两遍。

```js
for await (const chunk of stream) {
  if (chunk.content) emitted = true
  ...
}
// 出错时：if (emitted) throw  // 不重试
```

实测验证：

```
✓ 流式：首 token 前失败可重试  (created=3)
✓ 流式：吐字后失败不重试（避免重复输出）  (created=1)
```

### 2.4 重试的前提是幂等

「发一条消息再重试」会产生两条消息。「扣款再重试」会扣两次。
所以**重试只能用在幂等操作上**——这是下一课幂等键要解决的问题。

---

## 3. 取消：用户走了，就别再烧钱

```js
const controller = new AbortController()
const untrack = trackAbort(controller)

res.once('close', () => {
  if (!res.writableFinished) controller.abort(new Error('客户端已断开'))
})
```

浏览器关闭页面、手机切后台、网络断开，都会触发 `close`。
不取消的话，模型会继续生成完整回答——**你为一个没人看的结果付钱**。

### 关停时也要取消

M1 的优雅退出有个坑：SSE 长连接会让 `onDrained()` 一直等，最后只能靠 10 秒兜底强杀。

现在加了全局登记表（[abort.js](../src/utils/abort.js)）：

```js
const streamCount = activeAborts()
if (streamCount > 0) {
  abortAll(new Error('服务正在关闭'))
}
```

关停 → 中止所有在途流 → 请求快速结束 → 进程按时退出。

---

## 4. 限流：从「全局一个桶」到「按用户分桶」

### 4.1 原来的实现是个 bug

```js
const bucket = new TokenBucket()   // 全进程共享
```

后果：**一个人刷接口，能把所有人的额度耗光**。这不是限流，这是单点故障。

### 4.2 按 key 分桶 + 分级

```js
const key = keyBy === 'ip' ? req.ip : req.user?.id || req.ip || 'anonymous'
```

三档：

| 限流器 | 容量 | 恢复 | 用在哪 |
|--------|------|------|--------|
| `rateLimiter` | 120 | 20/s | 普通接口、上传 |
| `llmRateLimiter` | 12 | 0.5/s | chat / agent / workflow / erp / RAG |
| `loginLimiter` | 5 | 0.2/s，按 IP | 登录 |

**AI 接口单独限流**，因为它既慢又贵。这是「成本控制」最直接的一道闸。

### 4.3 `Retry-After`

```js
res.setHeader('Retry-After', String(Math.max(1, Math.ceil(1 / refillRate))))
```

标准的退避提示，SDK 和网关都认。比在 body 里写「请稍后重试」更专业。

### 4.4 诚实边界：多实例

进程内计数在多实例部署时会失效——3 个实例，每个都算 12 次，用户实际能发 36 次。

真正的做法是 Redis + 滑动窗口/Lua 脚本（原子性）。
**现在留了工厂函数，换实现只改一处。** 面试被问到「多实例怎么限流」时，你要能说出这个边界，而不是假装它不存在。

（还有个细节：`req.ip` 在反向代理后面拿到的是代理 IP，需要配 `trust proxy`。上线时必须处理，否则所有人共用一个桶。）

---

## 5. 上传：扩展名是客户端说了算的

```js
fileFilter: (req, file, cb) => {
  if (['.txt', '.md', '.pdf'].includes(ext)) cb(null, true)   // ← 只看了扩展名
}
```

攻击者可以把任意文件改名成 `.pdf`。正确做法是**读文件头**：

```js
if (ext === '.pdf' && !head.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
  throw new AppError('VALIDATION_FAILED', { message: '文件内容不是合法 PDF（扩展名不可信）' })
}
if (ext !== '.pdf' && head.includes(0)) {
  throw new AppError('VALIDATION_FAILED', { message: '文本文件包含二进制内容' })
}
```

再加两件事：
- **失败要删临时文件**，否则上传目录会越积越多（验收里专门测了文件数不变）
- **文件名要清洗**（`basename` + 去控制字符），因为原始文件名会进数据库、会显示在页面上

> 面试话术：**「上传校验必须信任内容而不是元数据。扩展名、Content-Type 都是客户端可控的。」**

---

## 6. 验收（20 项）

```bash
# 终端 1
pnpm dev
# 终端 2
pnpm verify:resilience
```

```
✓ 429 可重试 / 5xx 可重试 / 4xx 不可重试 / AbortError 不可重试
✓ 退避时间在 [1, ceiling] 内（有 jitter 上界）
✓ 瞬时失败后重试成功  (calls=3)
✓ 不可重试错误直接抛出（只调用 1 次）
✓ 重试耗尽后抛出
✓ 流式：首 token 前失败可重试  (created=3)
✓ 流式：吐字后失败不重试（避免重复输出）
✓ 首 token 超时：中断并重试一次  (created=2, 213ms)
✓ 外部取消立即停止且不重试
✓ A 超出额度被限流
✓ A 被限流不影响 B（按用户分桶）
✓ 伪装成 PDF 的文本 → 422
✓ 含 NUL 字节的文本 → 422
✓ 上传失败后临时文件被清理
✓ 登录连续失败会被限流（第 6 次 429）
✓ 429 返回 Retry-After 头
全部通过（20 项检查）
```

这些测试**不依赖模型 API**——用假的异步生成器验证语义。这是关键：可靠性逻辑必须能离线测。

---

## 7. 面试话术

**Q：怎么防止上游超时拖垮服务？**
> 三层超时：连接/首 token 30s、总时长 120s、SDK 请求超时。用 AbortController 真取消，而不是 Promise.race 假超时——否则连接和计费都还在。

**Q：重试策略怎么设计？**
> 只重试可重试错误（429/5xx/网络），4xx 不重试；指数退避 + full jitter 防止重试风暴；且只对幂等操作重试。流式响应一旦吐字就不能重试，否则用户会看到重复内容。

**Q：用户关闭页面后，后端还在跑吗？**
> 不会。响应关闭时触发 AbortController，取消在途的模型调用，避免继续计费。服务关停时也会统一 abort 所有在途流。

**Q：限流怎么做？**
> 按用户/IP 分桶，而不是全局限流；按接口重要性分档，AI 接口额度远小于普通接口；返回 429 + Retry-After。多实例场景需要换 Redis 做原子计数，进程内计数会失效。

**Q：上传功能怎么防攻击？**
> 不信扩展名和 Content-Type，读 magic bytes 判断真实类型；文本文件检测 NUL 字节；文件名做清洗；失败清理临时文件。

---

## 8. 练习

1. **把重试次数调成 0**，重跑验收，看哪几项变红——理解「重试不是越多越好」。
2. **给 `invokeChat` 加一个「只重试一次」的开关**，并解释为什么结构化输出可以放心重试。
3. **模拟重试风暴**：把 jitter 去掉，跑 100 次 `backoffDelay(2)`，看延迟分布。
4. **思考题**：如果上游返回 200 但内容是错误 JSON，你的重试逻辑会生效吗？应该怎么处理？

---

## 9. 自测

- [ ] `Promise.race` 为什么是假超时？
- [ ] 流式请求为什么不能用 30s 总时长？
- [ ] 什么错误不能重试？举 3 个。
- [ ] jitter 解决什么问题？
- [ ] 流式输出为什么吐字后不能重试？
- [ ] 全局一个令牌桶有什么问题？
- [ ] 多实例限流为什么进程内计数不够？
- [ ] 上传为什么要读文件头？

---

## 10. 下一课：2-B 幂等与 AI 安全

- `Idempotency-Key`：提交类接口重复提交只生效一次（用 Postgres 唯一约束实现）
- 注入防御三层：输入规则 → **工具权限最小化** → 输出护栏
- 工具参数校验与「危险动作」白名单

到时你会发现：**安全不是一个中间件，是一组边界。**
