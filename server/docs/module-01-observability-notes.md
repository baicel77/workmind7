# M1 · 工程基座与可观测性（设计笔记版）

> 📌 这是**密度较高的设计笔记版**，适合复习和面试前速查。
> 如果你是第一次学，先读零基础版：[module-01-observability.md](./module-01-observability.md)。

> 这一课不写业务，但决定了你后面所有业务能不能「上生产」。
> 学完你会得到一个能力：**线上出问题时，你能在 1 分钟内定位到是哪次请求、哪一步、为什么失败。**

---

## 0. 心智模型：AI 应用像一座商场

模型是商场里的店铺，最吸引人。
但店铺能不能开，取决于**水电、消防、监控、门禁**——这些不性感，但缺一样就开不了业。

后端工程基座就是这四样：

| 基座 | 回答的问题 |
|------|------------|
| 配置校验 | 启动时发现配置错了，还是半夜被用户发现？ |
| 结构化日志 | 线上发生了什么？能不能按请求串起来？ |
| 错误契约 | 出错时用户看到什么？我能不能定位？有没有泄漏内部信息？ |
| 健康检查 + 优雅退出 | 进程挂了或被重启时，正在处理的请求怎么办？ |

**前端的类比**：你在前端一定做过「统一请求封装 + 全局错误 toast + 环境变量校验」。后端只是把同样的事做得更严格，因为后端没有用户界面可以「刷新一下试试」。

---

## 1. 配置：启动就炸，别带病运行

### 1.1 先看原来的写法有什么问题

```js
port: Number(process.env.PORT) || 3000
```

这行代码有三个坑：

| 输入 | 结果 | 问题 |
|------|------|------|
| `PORT=abc` | `NaN \|\| 3000` → 3000 | 写错了却静默用 3000，你以为改生效了 |
| `PORT=0` | `0 \|\| 3000` → 3000 | 0 是合法端口（随机端口），被当成假值吞掉 |
| `PORT=`（空） | `0 \|\| 3000` → 3000 | 同上 |

还有环境变量的经典坑：

- **空字符串 ≠ 未设置**。`.env` 里写 `API_KEY=`，读出来是 `''`，不是 `undefined`。`if (key)` 能挡住，但 `z.string().optional()` 挡不住。
- **`'false'` 是真值**。`if (process.env.FEATURE_FLAG)` 永远是 true。

### 1.2 正确做法：schema + 启动时校验

见 [`src/config/schema.js`](../src/config/schema.js)：

```js
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number({ invalid_type_error: 'PORT 必须是 1~65535 的整数' })
         .int().min(1).max(65535).default(3000),
  DEEPSEEK_API_KEY: z.preprocess(emptyToUndefined,
    z.string({ required_error: '缺少 DEEPSEEK_API_KEY' }).min(1)),
  LOG_LEVEL: z.enum(['fatal','error','warn','info','debug','trace']).default('info'),
})
```

三个关键设计，面试可以直接讲：

1. **`parseConfig(env)` 是纯函数**：不读 `process.env`、不 exit、不做 IO。
   好处是可单测——你可以传一个假 env 进去，断言它该报什么错。
   > 这是「可测试性设计」的通用套路：把副作用挤到边缘，核心逻辑保持纯函数。
2. **一次报全所有错误**：`safeParse` 会收集所有 issue 再一起输出，而不是发现一个抛一个。
3. **派生字段在配置层算好**：`isProd`、`allowedOrigins` 数组等，业务代码不用自己 `split(',')`。

### 1.3 为什么要 fail fast

「带病启动」比「启动失败」危险得多：

- 启动失败：CI 红灯，5 秒被发现
- 带病启动：服务活着、健康检查绿着，但功能坏了一半，可能三天后用户投诉才发现

所以 [`src/config/index.js`](../src/config/index.js) 里，校验失败直接 `process.exit(1)`，并打印**怎么修**（指向 `.env.example`）。

> ⚠️ 全项目唯一允许用 `console` 的地方就是这里——因为 logger 依赖 config，config 挂了 logger 还不存在。

---

## 2. 日志：从「人看得懂」到「机器能查」

### 2.1 `console.log` 到底差在哪

```js
console.log(`[INFO] POST /api/chat 200 123ms [abc12345]`)
```

人看得懂，但机器看不懂。你没法方便地回答：

- 今天 5xx 有多少？
- P95 延迟是多少？
- 用户 A 那次请求，中间调了几次模型、每次多久？

结构化日志是**键值对**：

```json
{"level":"info","time":"2026-11-07T11:23:59.426Z","service":"workmind-server",
 "requestId":"0229fba2-...","msg":"http.request","method":"GET","path":"/health/live",
 "status":200,"durationMs":3.5,"aborted":false}
```

用 jq 一行就能统计：`jq -r 'select(.status>=500) | .path' app.log | sort | uniq -c`

### 2.2 为什么选 pino

- 结构化 JSON 是默认行为
- 性能好（异步 transport，日志不阻塞事件循环）
- 内置脱敏 `redact`
- 生态成熟（ELK / Loki / CloudWatch 都能直接吃）

### 2.3 最关键的一招：请求上下文（AsyncLocalStorage）

**问题**：`logger.info()` 在 service 层被调用时，它不知道当前是哪个请求。不用 ALS 的话，你得给每个函数加一个 `requestId` 参数，签名全被污染。

**解法**：见 [`src/utils/context.js`](../src/utils/context.js)

```js
import { AsyncLocalStorage } from 'node:async_hooks'
const storage = new AsyncLocalStorage()
export const runWithContext = (ctx, fn) => storage.run(ctx, fn)
export const getContext = () => storage.getStore() ?? {}
```

中间件里：

```js
runWithContext({ requestId }, () => next())
```

logger 里（[`src/utils/logger.js`](../src/utils/logger.js)）：

```js
pino({
  mixin() {
    const ctx = getContext()
    return ctx.requestId ? { requestId: ctx.requestId } : {}
  },
})
```

**效果**：任意深度的代码，只要调 `logger.info('xxx')`，日志自动带 `requestId`。你在验收输出里看到的 `requestId`，代码里一次都没手动传过。

> 面试点：这是 Node 版「隐式上下文传递」。Java 里对应 ThreadLocal + MDC，Go 里对应 context.Context。
> 它的价值是：**可观测性不需要每个函数配合**——否则没人会坚持加参数。

**注意**：`AsyncLocalStorage` 会跟着异步调用链走，但如果你用 `setImmediate`、手动 new 的 `AsyncResource`、或者跨 worker 线程，上下文可能丢。这是它唯一的坑。

### 2.4 脱敏：日志里绝不能有密钥和 PII

`redact` 配置：

```js
redact: {
  paths: ['password','token','apiKey','*.password','*.token','*.apiKey',
          'req.headers.authorization','req.headers.cookie'],
  censor: '[REDACTED]',
}
```

实测输出：

```
password: "[REDACTED]"
apiKey: "[REDACTED]"
nested: { "token": "[REDACTED]", "normal": "visible" }
```

顺手修掉的真实问题：`memory.js` 里原来有一行
`console.log('extractAndUpdateProfile result', result)`
——它会把**用户画像（姓名、部门、技术栈）**打到你服务器 stdout。这就是 PII 泄漏。

> 原则：**日志是会被长期保存、被多人查看、被同步到第三方的**。
> 往里写什么，等于把什么交给了运维平台和日志供应商。


### 2.5 日志级别的使用规范

| 级别 | 什么时候用 | 例子 |
|------|------------|------|
| `fatal` | 进程要挂了 | 端口被占用、未捕获异常 |
| `error` | 需要人介入 | 5xx、依赖不可用、数据不一致 |
| `warn` | 可自愈 / 用户输入问题 | 4xx、限流、注入嫌疑 |
| `info` | 业务事件 | 请求完成、任务开始/结束 |
| `debug` | 排查用，生产默认关 | 中间变量、第三方原始响应 |

**判断标准**：这条日志出现时，需不需要有人半夜起来处理？需要 → error，不需要 → info/warn。

### 2.6 请求内 span 计时（trace）

日志能告诉你有一次请求、耗时 2.5s，但**不能告诉你这 2.5s 花在哪**。
所以补了一层零依赖的 span 计时。

**为什么不上 Langfuse / OTel？**
单实例项目，接外部 tracing 的复杂度大于收益，还要多一个账号和网络依赖。
先拿到确定性的分段数字，再决定要不要导出。

**实现**（[trace.js](../src/utils/trace.js)）：

- `createTrace()` 挂在请求上下文里（复用 M1 的 AsyncLocalStorage）
- `recordSpan(name, ms, attrs)` 记录一个 span；不在请求里调用是 no-op
- `summarizeTrace()` 按 name 聚合，按总耗时降序，第一行就是瓶颈

埋点位置：

| span | 位置 | 记录什么 |
|------|------|----------|
| `db.query` | 连接池 + 事务 client | 每次 SQL 的耗时、行数、是否事务内 |
| `retrieve` | `retrieveDocs` | 检索耗时、k、召回文档数 |
| `llm` | `streamChat` | 总时长、**首 token 延迟**、字数 |
| `profile` | chat 路由 | 等待画像提取的耗时、是否超时 |

**输出两处**：

1. 请求结束时一行 `trace.summary` 日志（慢请求 info，快请求 debug，避免健康检查刷屏）
2. SSE `done` 事件里的 `timings`，前端/调试可以直接看

**实测样本**（一次真实对话）：

```json
{
  "totalMs": 2564,
  "spans": [
    { "name": "profile",  "totalMs": 1502, "attrs": { "timedOut": true } },
    { "name": "llm",      "totalMs": 1040, "attrs": { "firstTokenMs": 944 } },
    { "name": "db.query", "count": 5, "totalMs": 11 }
  ]
}
```

**它抓到的真问题**：画像提取占了请求的 **58%**，而且这次还是超时被截断的。
没有分段计时，你只会看到「这个接口要 2.5 秒」，然后去乱猜。

于是给画像提取加了 1.5s 硬上限（超时就先返回），并把等待时间记成 `profile` span。

**边界**：只有单请求内、单进程；没有跨服务传播（没有 traceparent）；span 上限 100 条防止异常路径打爆内存。

> 面试话术：**「我先用 span 计时定位瓶颈，再决定要不要上 tracing 平台。结果是画像提取占 58%，所以我优化的是它，不是模型。」**

---

## 3. 错误：错误是一种契约

### 3.1 原来的三个错误

1. **401/403 被映射成 500**
   ```js
   if (status === 401 || status === 403) return new AppError('认证失败', { statusCode: 500 })
   ```
   上游说「你密钥不对」，你回给用户「服务器 500」。语义全错，监控也会误报。

2. **5xx 把内部 message 返回给用户**
   第三方 SDK 的报错可能包含 endpoint、参数、甚至 key 片段。

3. **响应里没有 requestId**
   用户截图报障，你没法定位是哪次请求。

### 3.2 设计：错误码表 + 统一出口

见 [`src/utils/errors.js`](../src/utils/errors.js)

```js
export const ERROR_CODES = {
  VALIDATION_FAILED: { status: 422, retryable: false, message: '参数校验失败' },
  RATE_LIMITED:      { status: 429, retryable: true,  message: '请求过于频繁' },
  UPSTREAM_TIMEOUT:  { status: 504, retryable: true,  message: '上游超时' },
  INTERNAL:          { status: 500, retryable: true,  message: '服务内部错误' },
  // ...
}
```

三个字段各有用途：

- `status`：给 HTTP 和监控用
- `retryable`：告诉前端「能不能原样重试」——前端可以据此自动重试 429/504，但绝不该重试 422
- `expose`：这条 message 能不能给用户看。默认规则：4xx 可以，5xx 不行

统一响应：

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "消息不能为空",
             "retryable": false, "requestId": "8649fd9f-...",
             "details": [{ "field": "message", "message": "消息不能为空" }] } }
```

### 3.3 `classifyError`：把外部世界的千奇百怪收进一个模型

第三方 SDK 会抛：`ETIMEDOUT`、`ECONNRESET`、HTTP 429、`ZodError`、`MulterError`……
如果不翻译，你的 catch 里会写满 if-else，而且每接一个 SDK 就要改一次。

`classifyError(err)` 是**隔离边界**：外部随便乱，内部只认 `AppError`。

### 3.4 顺手修掉的两个真 bug

- `async` 路由的错误 Express 4 捕获不到 → 加 `asyncHandler` 包装，否则请求会挂到超时
- SSE 里的错误没法改 HTTP 状态码（200 已经发出去了）→ 只能在流里发 `error` 事件，而且**必须保持前端已约定的字段名**（前端读的是 `data.message`，不是 `data.error.message`）

> 这是「改接口契约」的经典教训：**改格式要同步改消费方，或者做兼容**。
> 这次我们选择保持 `message` 在顶层，只新增字段——向后兼容。

---

## 4. 健康检查：liveness 和 readiness 不是一回事

这是 K8s 面试高频题，也是最容易做错的地方。

| 探针 | 问的问题 | 该不该查依赖 | 失败后果 |
|------|----------|--------------|----------|
| `/health/live` | 进程还活着吗？ | **绝不** | 容器重启 |
| `/health/ready` | 能接流量吗？ | 要 | 从负载均衡摘掉，不重启 |

**为什么 liveness 不能查数据库？**
数据库抖一下 → 所有实例 liveness 失败 → K8s 把所有实例重启 → 数据库连接风暴 → 雪崩。
**重启治不了依赖故障，只会放大它。**

实现见 [`src/services/deps.js`](../src/services/deps.js)：依赖检查用注册表，谁接入谁注册。
M2 接 Postgres 时，只要 `registerCheck('postgres', ...)`，不用改 health 路由。

内置了一个真实检查：**事件循环延迟**。Node 是单线程，同步代码一阻塞，所有请求都卡，但 CPU 可能看着很正常。`perf_hooks.monitorEventLoopDelay` 采样 p99，超过 200ms 就认为不健康。

每个检查还有独立超时（800ms）——**依赖卡死不能把探针也拖死**，否则 K8s 会误判。

---

## 5. 优雅退出：不丢请求

### 5.1 直接 `process.exit(0)` 会发生什么

- 正在处理的请求被硬切断 → 用户看到连接重置
- 数据库事务没提交 → 数据不一致
- 日志缓冲没刷盘 → 最后几条关键日志丢失

### 5.2 正确姿势（四段式）

```js
server.close()                    // 1. 停止接收新连接
server.closeIdleConnections()     // 2. 关掉空闲 keep-alive 连接
await onDrained()                 // 3. 等在途请求处理完
await closeDependencies()         // 4. 关数据库/Redis 连接池
logger.flush(() => process.exit(0)) // 5. 日志刷盘后退出
```

外加一个**兜底定时器**：10 秒还没退完就强制退出。
因为 K8s 默认 30 秒后 SIGKILL，你不主动退，日志就永远丢了。

### 5.3 在途请求怎么统计

[`src/middleware/index.js`](../src/middleware/index.js) 里维护一个计数：

```js
inFlight += 1
res.once('finish', settle)  // 正常写完
res.once('close', settle)   // 客户端中断也要减，否则永远不归零
```

> 细节：必须同时监听 `finish` 和 `close`。只监听 `finish` 的话，客户端中途断开（用户关页面）时计数不减，优雅退出会永远等下去。

### 5.4 一个诚实的边界

SSE 是长连接，可能挂几分钟。`onDrained()` 会一直等它。
所以生产环境还需要「主动结束 SSE」的逻辑（给每个流注册一个 abort 回调）。
这属于 M4 的内容，现在先知道这个坑存在。

---

## 6. 改动清单

| 文件 | 做了什么 | 为什么 |
|------|----------|--------|
| `src/config/schema.js` | 新增：zod schema + 纯函数 `parseConfig` | 可测试 + 一次报全错误 |
| `src/config/index.js` | 重写：启动校验 + 打码摘要 | fail fast，密钥不进日志 |
| `src/utils/context.js` | 新增：AsyncLocalStorage | requestId 自动传播 |
| `src/utils/logger.js` | 重写：pino + mixin + redact | 结构化、可检索、可脱敏 |
| `src/utils/errors.js` | 重写：错误码表 + 统一契约 | 不泄漏、可定位、可重试 |
| `src/utils/async.js` | 新增：`withTimeout` | 依赖检查不能被卡死 |
| `src/services/deps.js` | 新增：检查注册表 + 关停钩子 | 控制反转，后续模块直接注册 |
| `src/middleware/index.js` | 重写：上下文/访问日志/在途计数 | 可观测 + 优雅退出的基础 |
| `src/routes/health.js` | 重写：live / ready / summary | 探针语义正确 |
| `src/index.js` | 重写：中间件顺序 + 优雅退出 | 可上线 |
| `scripts/check-config.mjs` | 新增：配置自检 | 放进 CI 第一步 |

---

## 7. 验收（必须全部通过）

```bash
cd server

# 1. 配置自检通过，密钥打码
pnpm config:check
# 预期：✓ 配置校验通过，deepseekKey 显示为 sk-1****cb

# 2. 缺 key 时拒绝启动（退出码 1）
DEEPSEEK_API_KEY= node scripts/check-config.mjs; echo "exit=$?"
# 预期：✖ 配置加载失败 / 缺少 DEEPSEEK_API_KEY

# 3. PORT 写错时报人话
PORT=abc pnpm config:check
# 预期：• PORT：PORT 必须是 1~65535 的整数

# 4. 启动
pnpm dev

# 5. 存活探针
curl -s localhost:3000/health/live
# 预期：{"status":"alive","uptime":4}

# 6. 就绪探针（含依赖检查）
curl -s localhost:3000/health/ready
# 预期：{"status":"ready","uptime":4,"checks":[{"name":"event_loop","ok":true,"latencyMs":0}]}

# 7. 错误契约 + requestId
curl -s -i localhost:3000/api/nope | grep -i "x-request-id\|{"
# 预期：X-Request-Id: xxx  以及 {"error":{"code":"NOT_FOUND",...,"requestId":"xxx"}}

# 8. 参数校验
curl -s -X POST localhost:3000/api/chat/stream \
  -H 'content-type: application/json' -d '{"message":""}'
# 预期：{"error":{"code":"VALIDATION_FAILED","message":"消息不能为空",...}}

# 9. 透传上游 requestId（跨服务链路）
curl -s -i -H 'x-request-id: trace-abc-123' localhost:3000/health/live | grep -i x-request-id
# 预期：X-Request-Id: trace-abc-123

# 10. 优雅退出：Ctrl+C 后应看到三段日志且退出码 0
```

真实退出日志：

```
INFO: server.shutdown.start   { signal: 'SIGTERM', inFlight: 0 }
INFO: server.shutdown.drained
INFO: server.shutdown.complete
```

---

## 8. 面试话术（用你自己的话重写一遍）

**Q：你们线上日志是怎么设计的？**
> 用 pino 输出结构化 JSON，生产走 stdout 交给采集平台。每个请求生成或透传 `x-request-id`，用 AsyncLocalStorage 把 requestId 注入日志上下文，所以业务代码不用透传参数也能串起整条链路。密钥、token、cookie 走 redact 脱敏，级别上 5xx 用 error、4xx 用 warn，避免噪音淹没真实故障。

**Q：健康检查为什么要分 liveness 和 readiness？**
> liveness 只判断进程是否还能处理请求，不查外部依赖；readiness 才查 DB/Redis。因为依赖抖动时重启实例治不了问题，反而会造成连接风暴雪崩。readiness 失败只需要把流量摘掉，等依赖恢复。

**Q：服务发布时怎么保证不丢请求？**
> 收到 SIGTERM 后先停止接收新连接、关掉空闲 keep-alive 连接，再等在途请求排空，然后关闭连接池，最后日志刷盘退出。还有一个 10 秒兜底定时器，防止 K8s 30 秒 SIGKILL 时日志丢失。

**Q：配置错误怎么尽早发现？**
> 用 zod 在启动时校验全部环境变量，一次报全所有缺失项，失败直接退出并提示怎么修。CI 里有一步 `config:check`，让配置问题在构建阶段暴露，而不是部署后。

---

## 9. 练习（先别看答案）

1. **加一个开关**：新增 `ENABLE_CACHE`（默认 true），要求 `ENABLE_CACHE=false` 时缓存层不生效。
   提示：注意 `'false'` 是真值，要用 `z.coerce.boolean()` 或自己写 transform。

2. **验证 readiness 会变红**：
   临时把 `EVENT_LOOP_P99_LIMIT_MS` 改成 `0`，启动后请求 `/health/ready`，确认返回 **503** 和 `not_ready`。
   改完记得改回来。

3. **制造一次 500，检查响应里没有 stack**：
   在任意路由里临时 `throw new Error('数据库密码是 xxx')`，用 curl 看响应体。
   确认：用户只看到「服务暂时不可用」，日志里才有完整 stack 和原始 message。

4. **（进阶）验证在途请求排空**：
   加一个临时路由 `GET /slow`，`await sleep(3000)` 后返回。启动后请求它，2 秒内按 Ctrl+C。
   观察：进程不会立刻退出，会等 `/slow` 返回后再打印 `shutdown.complete`。

---

## 10. 自测（答不出来就回去重读）

- [ ] `Number(PORT) || 3000` 有哪三个坑？
- [ ] 为什么 `parseConfig` 要做成纯函数？
- [ ] AsyncLocalStorage 解决了什么问题？前端有什么类似物？
- [ ] 日志里为什么不能出现用户画像？
- [ ] 上游返回 401 时，应该给用户 401 还是 502？为什么？
- [ ] liveness 为什么不查数据库？
- [ ] 优雅退出为什么必须监听 `close` 而不只是 `finish`？
- [ ] 为什么需要一个 10 秒兜底定时器？

---

## 11. 常见坑（你大概率会踩）

| 坑 | 现象 | 解法 |
|----|------|------|
| pino transport 导致进程不退出 | Ctrl+C 后卡住 | 退出前 `logger.flush(cb)` |
| ALS 上下文丢失 | 日志里没有 requestId | 检查是否用了 `setImmediate` / 手动 AsyncResource |
| `res.on('finish')` 触发两次 | inFlight 变负数 | 用 `settled` 标志位防重 |
| 生产环境用了 dev 依赖 | `pino-pretty` 找不到 | 生产走 `transport: undefined`，devDependency 不打进镜像 |
| 改了 SSE 错误格式 | 前端 toast 不弹 | 保持 `data.message` 顶层字段 |
