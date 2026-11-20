# 模块 1 · 服务端工程基座（零基础版）

> 写给：会写前端、但没写过后端服务的你。
> 怎么用：**一次只读一节**，按「读 → 跑 → 看 → 改 → 写」五步走一遍（详见 [LEARNING-GUIDE](./LEARNING-GUIDE.md)）。
> 命令（`curl`、`docker`、`node -e`）看不懂：见 [postgres 的 0.0.1 命令说明书](./sprint-01-postgres.md)。
> 术语看不懂：先查 [0.1 概念急救包](#01-先认识这些词看不懂就回来查)，再查最后的[术语表](#8-术语表前端类比)。不要停下来死磕。

---

## 0. 这一章到底在干嘛

把服务端想成一家餐厅：

- **业务功能**（对话、RAG、审批）= 菜品
- **工程基座**（配置、日志、错误、健康检查、优雅退出）= 水电、消防、监控、门禁

菜品再好，水电不通也开不了门。这一章讲的就是这四样：


| 基座   | 回答的问题                 | 这一章的第几节 |
| ---- | --------------------- | ------- |
| 配置   | 启动时就发现配置错，还是半夜被用户发现？  | 1       |
| 日志   | 线上出问题，能不能查到是哪次请求、哪一步？ | 2       |
| 分段计时 | 一次请求 2.5 秒，时间花在哪？     | 3       |
| 错误   | 出错时用户看到什么？会不会泄漏内部信息？  | 4       |
| 健康检查 | 进程活着吗？能接流量吗？          | 5       |
| 优雅退出 | 重启时，正在处理的请求怎么办？       | 6       |


**本章涉及的文件**（后面会一个个讲）：


| 文件                                                | 干什么                   |
| ------------------------------------------------- | --------------------- |
| [config/schema.js](../src/config/schema.js)       | 定义「哪些环境变量是必须的、格式对不对」  |
| [config/index.js](../src/config/index.js)         | 启动时校验，错了就退出           |
| [utils/logger.js](../src/utils/logger.js)         | 结构化日志、脱敏              |
| [utils/context.js](../src/utils/context.js)       | 让 `requestId` 自动跟着请求走 |
| [utils/trace.js](../src/utils/trace.js)           | 记录分段耗时                |
| [utils/errors.js](../src/utils/errors.js)         | 统一错误格式                |
| [middleware/index.js](../src/middleware/index.js) | 请求上下文、限流、注入检测         |
| [services/deps.js](../src/services/deps.js)       | 依赖检查注册表               |
| [routes/health.js](../src/routes/health.js)       | 健康检查接口                |
| [index.js](../src/index.js)                       | 启动和退出                 |


---



### 0.1 先认识这些词（看不懂就回来查）

这一章会反复出现这些词。**不用背，混个脸熟就行**，遇到时回来扫一眼。

| 词 | 人话 | 前端类比 |
|----|------|----------|
| 服务端 / 后端 | 跑在服务器上、7×24 不关的程序 | 你的页面跑在浏览器；后端跑在服务器 |
| 进程 | 一个正在运行的程序实例 | 开一个 `vite dev` 就是一个进程 |
| 容器 | 打包好的运行环境，里面跑着你的进程 | 一个「装好依赖的虚拟机」 |
| 线程 | 进程里真正干活的执行线；**Node 只有一条** | 浏览器主线程 |
| 中间件 | 在每个请求**前后**自动执行的函数 | axios 拦截器 |
| 路由 | 把「URL + 方法」映射到处理函数 | vue-router，但后端是 URL → 函数 |
| 依赖 | 服务要正常干活必须用到的其他东西（数据库、Redis） | 项目依赖的 npm 包 |
| 连接池 | 复用一批数据库连接，避免每次请求都新建 | 浏览器对同域名复用 TCP 连接 |
| 事务 | 一批操作要么全成功、要么全失败 | 批量更新，要么全成要么全不动 |
| 探针 | 平台定时发请求，检查你健不健康 | 心跳 |
| 流量 | 用户请求被分配给哪些实例 | 迎宾员把客人分到哪张桌子 |
| 信号 | 操作系统发给进程的通知（SIGTERM = 请退出） | 页面的 `beforeunload` |
| SSE | 服务器一点一点往回推数据的长连接 | `fetch` 的 ReadableStream 流式读 |
| 埋点 | 在代码里主动记录「发生了什么」 | 前端埋点 |
| 堆栈 | 报错时「谁调用了谁」的调用链 | 浏览器 console 里的 error stack |
| p99 | 100 个请求里第 99 慢的那个耗时 | 性能面板的 P99 |
| keep-alive | 连接用完不关，下次复用 | 浏览器连接复用 |
| 刷盘 | 把缓冲区里的日志真正写出去 | `localStorage` 的持久化 |

> 记不住没关系。**这一章的目的是让你知道「有这么个东西、它在哪」，不是背定义。**

---

## 1. 配置：启动就炸，别带病运行



### 1.1 环境变量是什么

前端你很熟：`import.meta.env.VITE_API_URL`。后端一样，只是变量放在 `.env` 文件或平台的环境变量里。

区别是：**后端的环境变量里有密钥**（模型 API Key、数据库密码、JWT 密钥），这些东西**绝不能写进代码**。

### 1.2 先看一个反例

项目最初的写法是：

```js
port: Number(process.env.PORT) || 3000
```

这行代码看起来没问题，其实有三个坑：


| 你写的        | 实际发生                              | 后果                     |
| ---------- | --------------------------------- | ---------------------- |
| `PORT=abc` | `Number('abc')` 是 `NaN`，被 `||` 吞掉 | 静默用 3000，你以为改了         |
| `PORT=0`   | `0` 是假值                           | 被当成 3000（0 其实是合法的随机端口） |
| `PORT=`（空） | 也是 0                              | 同上                     |


还有两个环境变量的经典坑：

- **空字符串 ≠ 没设置**：`.env` 里写 `API_KEY=`，读出来是 `''`，不是 `undefined`
- `'false'` **是真值**：`if (process.env.FEATURE)` 永远成立



### 1.3 解决办法：用 zod 校验

zod 是一个「数据结构校验库」。前端你用过表单校验（Element Plus 的 rules），zod 是同一类东西，只不过校验的是环境变量。

```js
const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET 至少 32 个字符'),
})
```

- `z.coerce`：环境变量永远是字符串，帮你转成数字
- `.default()`：没填时用默认值
- `.min(32)`：太短直接报错



### 1.4 项目里怎么做的

[config/schema.js](../src/config/schema.js) 里做了三件重要的事：

**① 把「解析」写成纯函数**

```js
export function parseConfig(env = process.env) { ... }
```

纯函数 = 不读全局、不写文件、不退出进程。好处是**可以单测**：传一个假 env 进去，断言它该报什么错。

**② 一次报全所有错误**

用的 `safeParse` 会收集所有问题再一起输出，而不是发现一个抛一个。

**③ 密钥打码**

```js
export function maskSecret(value) {
  if (!value) return '(未配置)'
  return `${value.slice(0, 4)}****${value.slice(-2)}`
}
```

日志里只会出现 `sk-1****cb`，不是完整密钥。

[config/index.js](../src/config/index.js) 负责「加载 `.env` + 调用校验 + 失败就退出」：

```js
try {
  return parseConfig(process.env)
} catch (err) {
  console.error('✖ 配置加载失败，服务拒绝启动')
  process.exit(1)
}
```



### 1.5 为什么要「启动就退出」

对比两种失败：

- **启动失败**：部署流水线立刻红灯，5 秒内发现
- **带病启动**：服务活着、健康检查绿着，但功能坏了一半，可能三天后用户投诉

所以宁可启动失败。

> **`process.exit(1)` 是什么？**
>
> `process` 是 Node 的全局对象，代表「当前这个进程」。
> `process.exit(1)` = **立刻结束进程**，`1` 是「退出码」。
>
> | 退出码 | 意思 |
> |--------|------|
> | `0` | 成功 |
> | 非 `0`（常用 `1`） | 失败 |
>
> 部署平台、CI、shell 脚本都靠这个数字判断「这条命令成功没有」。
>
> 验证一下：
>
> ```bash
> node scripts/check-config.mjs; echo $?
> # 正常：0
> # 缺 key：1
> ```
>
> `$?` 就是「上一条命令的退出码」。
>
> 还有一个温和的写法 `process.exitCode = 1`：只设置退出码，等当前任务自然结束后再退。
> `process.exit()` 是「立刻断电」，后者是「干完手上这单再关门」。

### 1.6 动手（5 分钟）

```bash
# 1. 正常情况：能看到打码后的配置
pnpm config:check

# 2. 故意把 key 删掉：应该拒绝启动，退出码 1
DEEPSEEK_API_KEY= node scripts/check-config.mjs

# 3. 故意把端口写错：应该报人话
PORT=abc pnpm config:check
```

预期看到类似：

```
• PORT：PORT 必须是 1~65535 的整数
• DEEPSEEK_API_KEY：缺少 DEEPSEEK_API_KEY（对话模型必填）
```



### 1.7 本节小结

> 配置错误要在**启动时**暴露，而不是第一次用到时。用 schema 校验、一次报全、密钥打码。

**自测**：`Number(PORT) || 3000` 有哪三个坑？

---



## 2. 日志：从 `console.log` 到「能查的日志」



### 2.1 `console.log` 差在哪

```js
console.log(`[INFO] POST /api/chat 200 123ms`)
```

人看得懂，机器看不懂。你没法方便地回答：

- 今天 5xx 有多少？
- 哪个接口最慢？
- 用户 A 那次请求，中间发生了什么？



### 2.2 结构化日志是什么

把日志写成**键值对**，而不是一句话：

```json
{"level":"info","msg":"http.request","method":"POST","path":"/api/chat",
 "status":200,"durationMs":123,"requestId":"abc-123"}
```

好处：可以直接按字段过滤、统计、聚合。

前端类比：你在前端打点（埋点）时也是传对象，不是拼字符串。

### 2.3 pino 是什么

一个 Node.js 的日志库。选它是因为：

- 默认输出 JSON
- 快（异步写，不阻塞业务）
- 支持脱敏（`redact`）
- 开发环境可以接 `pino-pretty` 变成彩色行

> **日志到底写去哪了？**
>
> 写到 **stdout（标准输出）**，不是文件。
> 终端里你能看到；容器里会被平台采集走。
>
> [logger.js](../src/utils/logger.js) 里的关键一行：
>
> ```js
> transport: config.app.isProd
>   ? undefined                              // 生产：用 pino 默认输出 = stdout，纯 JSON
>   : { target: 'pino-pretty', ... }         // 开发：转成彩色行
> ```
>
> `transport: undefined` 不是「不输出」，而是「用默认的 stdout，一行一个 JSON」。

**另外两个小工具：`child` 和 `flush`**

```js
child: (bindings) => bindLog(instance.child(bindings)),
flush: (cb) => instance.flush(cb),
```

**① `child`：带固定字段的子 logger**

```js
const ragLog = logger.child({ module: 'rag' })
ragLog.info('retrieved', { docs: 3 })
```

输出会多一个字段：

```
INFO: retrieved
    module: "rag"
    docs: 3
```

用处：按模块打标签，日志平台里可以直接 `module:"rag"` 过滤。
前端类比：`axios.create({ baseURL: '/api' })`——预设了配置的实例。

> 说明：这个项目目前**还没用到** `child`，它是预留的工具。
> 想用的话，可以在 `rag/`、`agent/` 里各建一个。

**② `flush`：退出前把日志写完**

日志是**异步**写出去的。如果进程立刻 `exit`，缓冲区里最后几条可能还没写出去。

```js
logger.flush(() => process.exit(0))   // 等写完了再退出
```

[src/index.js](../src/index.js) 的优雅退出里就是这么用的：

```js
logger.info('server.shutdown.complete')
logger.flush(() => process.exit(0))
```

前端类比：写完文件要 `fsync` 落盘；发请求要等 response 再关页面。

[utils/logger.js](../src/utils/logger.js) 做了封装，业务代码里这样用：

```js
logger.info('chat done', { sessionId, durationMs: 123 })
```

注意参数顺序是「消息在前，字段在后」（pino 原生是反的，封装层帮你转好了）。

### 2.4 `requestId`：给每次请求一个身份证

> 「请求」= 浏览器/客户端发过来的一次 HTTP 调用。一个页面可能同时发好几个请求。

一次请求可能经过：中间件 → 路由 → 服务 → 数据库 → 模型。
出问题时，你需要把这一路上的日志串起来。

做法：请求进来时生成一个 `requestId`（或者用上游传来的 `x-request-id`），**每条日志都带上它**。

> **先解释「上游」**
>
> 一次请求会经过一串系统：
>
> ```
> 浏览器 → CDN / 网关 / 负载均衡 → 你的服务 → 数据库
>   上游 ←───────────────┘          └── 下游 ──→
> ```
>
> 站在你的服务角度看：
> - **上游** = 把请求发给你的那一方（浏览器、网关、负载均衡、别的服务）
> - **下游** = 你去调用的东西（数据库、模型 API）
>
> **`x-request-id` 是什么？**
>
> 一个自定义的 HTTP 请求头（`x-` 开头表示「非标准、约定俗成」）。
> 网关通常会在转发请求时生成一个 id 放进这个头，比如 `x-request-id: abc123`。
>
> 你这里有两种做法：
>
> | 做法 | 结果 |
> |------|------|
> | 直接生成新的 | 网关日志是 `abc123`，你的日志是 `def456`，**串不起来** |
> | 沿用上游的 | 两边都是 `abc123`，**一次请求的完整链路能查到** |
>
> 代码就是这么写的：
>
> ```js
> const requestId = String(req.get('x-request-id') || randomUUID())
> //                              有就用上游的         没有就自己生成
> ```
>
> ⚠️ 注意：客户端可以随便伪造这个头。它**只用于追踪**，不能用来做鉴权或信任判断。

```json
{"msg":"http.request","requestId":"abc-123",...}
{"msg":"db.slow_query","requestId":"abc-123",...}
```

前端类比你很熟：一次页面会话的 sessionId，或者埋点里的 traceId。

### 2.5 `AsyncLocalStorage`：不用层层传参数

问题：`logger.info()` 在很深的函数里被调用，它怎么知道当前是哪个请求？

方案 A：给每个函数加一个 `requestId` 参数 → 所有函数签名都被污染，没人会坚持。

方案 B：用 Node 的 `AsyncLocalStorage`（简称 ALS）。

```js
// 中间件里
runWithContext({ requestId }, () => next())

// 任意深度的代码里
getContext().requestId   // 自动拿到
```

前端类比：React Context。区别是 React 的 Context 沿组件树传递，ALS 沿**异步调用链**传递——`await` 多少层都能拿到。

**「沿异步调用链传递」是什么意思？**

看这段代码（箭头是调用方向）：

```js
runWithContext({ requestId: 'abc123' }, async () => {
  await level1()          // ← 请求从这里开始
})

async function level1() {
  await level2()          // ← 第 1 层调用第 2 层
                                 // 注意：level1 没有把 requestId 当参数传下去
}
async function level2() {
  await level3()          // ← 第 2 层调用第 3 层
}
async function level3() {
  console.log(getContext())   // ← 第 3 层直接拿
}
```

实际输出：

```
第 3 层拿到: { requestId: 'abc123' }
请求外面拿到: {}
```

**level3 从来没收到过 `requestId` 参数，但它拿到了。**

这就是「沿异步调用链传递」：**上下文跟着 `await` 走下去，不需要一层层传参。**

对比一下没有 ALS 的写法：

```js
async function level3(requestId) { ... }      // 每个函数都得加参数
await level1(requestId)
async function level1(requestId) { await level2(requestId) }
async function level2(requestId) { await level3(requestId) }
```

中间任何一层忘了传，链路就断了。**ALS 解决的就是「参数污染」。**

> ⚠️ **上下文什么时候会丢？**
>
> 先说结论：**绝大多数异步操作都不会丢**。我实测过 `setTimeout`、`setImmediate`、`Promise.then`、`process.nextTick`，全都能正常拿到 `requestId`。
>
> 真正会丢的是这四种：
>
> | 情况 | 为什么丢 |
> |------|----------|
> | 跨 **worker 线程** | 另一个线程，内存和上下文都不共享 |
> | 在上下文**外面**手动 `new AsyncResource` | 它只捕获「创建时」的上下文 |
> | 原生插件 / C++ 回调 | 不在 Node 的异步追踪范围内 |
> | 请求开始**前**注册的全局回调（如全局定时器） | 注册时还没有请求上下文 |
>
> **丢了的症状**：`getStore()` 返回 `undefined`，日志里没有 `requestId`。
>
> **怎么修**：
> 1. 最稳：把 `requestId` 当参数显式传下去
> 2. 或者在边界处重新进入：先存下 `getContext()`，回来时 `als.run(savedCtx, fn)`



### 2.6 PII 和脱敏：日志里不能有「人」和「密钥」

**PII = Personally Identifiable Information（个人身份信息）**。

判断标准：**把这条日志给陌生人看，他能不能定位到某个具体的人？**


| 数据             | 算不算 PII                  |
| -------------- | ------------------------ |
| 邮箱、姓名、部门       | ✅ 算                      |
| IP 地址          | ✅ 多数法域算                  |
| `userId`（uuid） | ⚠️ 假名化标识，配合其他数据仍能定位      |
| 密码、API Key     | ❌ 不是 PII，是**凭据**，泄露后果更直接 |


为什么日志里不能有？因为日志会**长期保存、被多人查看、同步到第三方日志平台**。

项目里做了四件事：

1. **pino 的** `redact` **拦字段**

```js
redact: {
  paths: ['password','token','apiKey','*.password','*.token','*.apiKey',
          'req.headers.authorization','req.headers.cookie'],
  censor: '[REDACTED]',
}
```

1. **登录失败只记邮箱域名**

```js
logger.warn('auth.login_failed', { emailDomain: email.split('@')[1] })
```

1. **不把用户画像打进日志**（早期代码里有一行 `console.log(profile)`，已删）
2. **用** `userId` **串联，而不是邮箱**



### 2.7 日志级别怎么选


| 级别      | 什么时候用        | 例子          |
| ------- | ------------ | ----------- |
| `fatal` | 进程要挂了        | 端口被占用       |
| `error` | 需要人介入        | 5xx、依赖挂了    |
| `warn`  | 可自愈 / 用户输入问题 | 4xx、限流、注入嫌疑 |
| `info`  | 业务事件         | 请求完成、登录成功   |
| `debug` | 排查用，生产默认关    | 查询耗时、中间变量   |


判断标准：**这条日志出现时，需不需要有人半夜起来处理？**

### 2.8 动手（10 分钟）

```bash
# 1. 启动服务
pnpm dev

# 2. 另开终端，发一个请求（会 401，没关系，能看日志就行）
curl -s localhost:3000/api/chat/conversations

# 3. 看终端里的日志：应该有 requestId / method / status / durationMs
```

再验证脱敏：

```bash
node --input-type=module -e "
import { logger } from './src/utils/logger.js'
logger.info('redact.demo', { password: 'p@ss', nested: { token: 'abc' } })
setTimeout(() => process.exit(0), 300)
"
```

预期：

```
INFO: redact.demo
    password: "[REDACTED]"
    nested: { "token": "[REDACTED]" }
```



### 2.9 本节小结

> 日志要结构化、带 requestId、脱敏、按级别分流。`AsyncLocalStorage` 让 requestId 自动传播，不用改函数签名。

**自测**：为什么不能把用户画像打进日志？

---



## 3. 分段计时：一次请求的时间花在哪



### 3.1 日志不够的地方

日志能告诉你「这次请求 2.5 秒」，但**不能告诉你这 2.5 秒花在哪**。

是数据库慢？还是模型慢？还是某个非核心功能拖累？

### 3.2 span 是什么

一次请求可以拆成若干段，每段叫一个 **span**（片段）：

```
请求总时长 2564ms
├── db.query    11ms
├── llm         1040ms（首 token 944ms）
└── profile     1502ms  ← 超时被截断
```

名字叫 span 只是因为分布式追踪（OpenTelemetry）里这么叫，本质就是「带名字的计时器」。

### 3.3 项目里怎么做的

[utils/trace.js](../src/utils/trace.js) 提供三个函数：

```js
const done = beginSpan('retrieve', { k: 4 })
try { ... } finally { done({ docs: 3 }) }   // 记录耗时

recordSpan('db.query', ms)                   // 直接记

summarizeTrace()                             // 汇总成可读结构
```

数据挂在请求上下文里（复用第 2 节的 ALS），请求结束时由中间件输出一行 `trace.summary`。

> 两个词先解释一下：
> - **流式调用**：模型一边生成一边往回吐字，不是等整段写完再返回。
> - **首 token 延迟**：第一个字到达的时间。用户感觉「卡不卡」，主要看它，而不是总时长。

埋点位置：


| span       | 在哪              | 记什么                |
| ---------- | --------------- | ------------------ |
| `db.query` | 连接池 + 事务 client | 耗时、行数              |
| `retrieve` | 知识库检索           | 耗时、召回数             |
| `llm`      | 模型流式调用          | 总时长、**首 token 延迟** |
| `profile`  | 对话路由            | 等待画像提取的耗时          |

**怎么决定埋哪？三个原则：**

1. **埋边界，不埋函数**：跨网络 / 跨磁盘的调用才值得埋（数据库、模型、embedding、外部 API）。纯内存计算埋了也没信息量。
2. **埋用户能感知的阶段**：检索、生成、等待——用户能感觉到「慢」的地方。
3. **先粗后细**：先埋最可能慢的 2~3 个，发现「总耗时减去 span 还有差额」再补。

**这个项目为什么是这四处：**

| 位置 | 为什么值得埋 | 边界类型 |
|------|--------------|----------|
| `db.query` | 所有 SQL 都走它，一处覆盖全部 | 网络 + 磁盘 |
| `retrieve` | RAG 的核心阶段（embedding + 向量搜索） | 网络 + CPU |
| `llm` | 最慢、最贵的一步，首 token 影响体验 | 网络 |
| `profile` | **补的**：发现总耗时和 span 差很多，才定位到它 | 网络 |

**哪些没埋，为什么：**

- `bcrypt`（约 300ms）：知道它慢，但它是固定成本，埋了也不会去优化——等真要优化再补
- JWT 验签、zod 校验：微秒级，没有信息量
- Express 路由匹配：框架内部，通常忽略

> 埋点本身也有成本：代码侵入、每个 span 一点开销、日志变大。
> 所以 `trace.js` 里才有 100 个 span 的上限——防止异常路径把日志撑爆。




### 3.4 读一次真实输出

```json
{
  "totalMs": 2564,
  "spans": [
    { "name": "profile", "totalMs": 1502, "attrs": { "timedOut": true } },
    { "name": "llm", "totalMs": 1040, "attrs": { "firstTokenMs": 944 } },
    { "name": "db.query", "count": 5, "totalMs": 11 }
  ]
}
```

怎么读：

- 总耗时 2.5 秒
- **一半以上花在** `profile`**（画像提取）**，而且这次是超时被截断的
- 模型本身 1 秒，数据库只有 11 毫秒

**这个数字直接改变了优化方向**：该优化的是画像提取，不是模型。

### 3.5 动手（10 分钟）

```bash
# 让所有请求都输出 trace（包括快的）
LOG_LEVEL=debug pnpm dev
```

另开终端注册一个用户（bcrypt 是密码哈希算法，故意设计得很慢，约 300ms，所以会触发 info 级别的 trace）：

```bash
curl -s -X POST localhost:3000/api/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"demo@example.com","password":"Passw0rd2024"}'
```

终端里找 `trace.summary`，看 `db.query` 的耗时。

> 对话接口的 `done.timings` 里也有同样的结构，前端可以直接看到。



### 3.6 本节小结

> 日志回答「有没有问题」，span 回答「问题在哪」。先有分段数字，再决定要不要上 tracing 平台。

**「先有分段数字」是什么意思？**

分段数字 = 我们刚才记的 `db.query` / `retrieve` / `llm` / `profile` 这些耗时。
它**不需要任何外部平台**，几行代码 + 日志就能有。

**「tracing 平台」又是什么？**

Langfuse、Jaeger、Tempo、Datadog 这类系统。它们提供：

- 一次请求的**瀑布图**（谁先谁后、各占多少）
- **跨服务**的 trace（网关 → 服务 A → 服务 B）
- 按 trace 搜索、采样、长期保存
- LLM 专用：prompt、token、成本

**为什么先数字、后平台？**

因为平台有成本：

| 成本 | 说明 |
|------|------|
| 接入 | SDK、账号、collector、配置 |
| 运行 | 存储、采样、网络 |
| 维护 | 版本升级、数据保留策略 |

而这个项目**单服务、低流量**，自建 span 已经能回答「时间花在哪」——
比如就是它发现「profile 占 58%」的。**先解决这个问题，再谈平台。**

**什么时候值得上平台：**

| 情况 | 建议 |
|------|------|
| 单服务、自己排障 | 自建 span 够了 |
| 多个服务、要跨服务串 | OTel + Jaeger/Tempo |
| 要看 LLM 的 prompt / token / 成本 | Langfuse |
| 团队共享、长期留存、采样 | 平台 |

> 一句话：**先用体温计量体温，再决定要不要做 CT。**

**「单服务」和「多实例」不是一回事：**

| 词 | 意思 | 这个项目 |
|----|------|----------|
| 服务（service） | 一个可独立部署的应用（一份代码） | **1 个**：`server/` 这份代码 |
| 实例（instance） | 同一个服务跑了几份 | 本地 **1 个**（`pnpm dev`）；生产可能 2~3 个 |
| 多服务 | 拆成多个应用，各有各的代码 | 目前**没有** |

所以「单服务」不等于「单进程」：

- 本地：1 个服务 × 1 个实例
- 生产：1 个服务 × 3 个实例（还是单服务）
- 多服务：比如把「文档解析」拆成一个独立 worker，和 API 分开部署

**什么时候才会变成「多服务」？**
当你把某个模块拆出去单独部署时，比如：

- `api`：处理 HTTP 请求
- `worker`：消费队列、解析文档、跑评测
- `gateway`：鉴权、限流、路由

这时一次用户请求会跨多个服务，**tracing 平台的价值才真正体现出来**（跨服务串联）。

**自测**：总耗时 2.5s、llm 1s、db 11ms，剩下的时间最可能花在哪？怎么确认？

---



## 4. 错误：错误是一种「契约」



### 4.1 常见的三个错误

**① 把第三方错误原样返回给用户**

第三方 SDK 的报错可能带 endpoint、参数、甚至密钥片段。

> **先解释「第三方 SDK」**：你调用的外部库。比如调模型用的 OpenAI/DeepSeek SDK、连数据库用的 `pg`、发请求用的 `axios`。
>
> 它们出错时，`Error` 对象里往往不止一句人话，还带着请求上下文。示意：
>
> ```js
> // 一个典型的第三方错误（简化）
> {
>   message: '401 Incorrect API key provided: sk-abcd****wxyz',
>   status: 401,
>   config: {
>     url: 'https://api.deepseek.com/v1/chat/completions',
>     headers: { authorization: 'Bearer sk-abcd1234...' },  // ← 密钥
>     data: { model: 'deepseek-chat', messages: [...] }     // ← 用户内容
>   },
>   response: { data: { error: { message: '...' } } }
> }
> ```
>
> 如果你直接：
>
> ```js
> res.json({ error: err.message })     // ← 可能把密钥/参数返回给用户
> logger.error('failed', { err })      // ← 可能把密钥写进日志
> ```
>
> 就泄漏了。
>
> **两条泄漏路径：**
>
> | 路径 | 项目怎么防 |
> |------|------------|
> | 响应体 | `expose: false` → 5xx 统一返回「服务暂时不可用」 |
> | 日志 | 记录 `err`，但**没有**清理 message 字符串里内嵌的密钥（已知边界） |
>
> 为什么日志这条难防？因为 `redact` 是按**字段名**匹配的（`password`、`token`…），
> 而密钥可能藏在 `err.message` 这个**字符串内容**里，字段名对不上。
>
> 生产上的加固：在写日志前对 message 做一次「密钥模式清洗」（比如把 `sk-[A-Za-z0-9]{16,}` 替换掉）。

**② 401/403 当成 500**

用户没登录是「用户的问题」，不是「服务器坏了」。监控也会误报。

**③ 响应里没有 requestId**

用户截图报障，你没法定位是哪次请求。

### 4.2 错误码表

> 先记一个最简单的规则：**4xx = 你（客户端）的问题；5xx = 服务器的问题。**

[utils/errors.js](../src/utils/errors.js) 里维护一张表：

```js
export const ERROR_CODES = {
  BAD_REQUEST:       { status: 400, retryable: false, message: '请求参数有误' },
  UNAUTHORIZED:      { status: 401, retryable: false, message: '请先登录' },
  NOT_FOUND:         { status: 404, retryable: false, message: '资源不存在' },
  VALIDATION_FAILED: { status: 422, retryable: false, message: '参数校验失败' },
  RATE_LIMITED:      { status: 429, retryable: true,  message: '请求过于频繁' },
  INTERNAL:          { status: 500, retryable: true,  message: '服务内部错误' },
  UPSTREAM_TIMEOUT:  { status: 504, retryable: true,  message: '上游超时' },
}
```

三个字段各有用途：

- `status`：HTTP 状态码
- `retryable`：客户端能不能原样重试（429/5xx 可以，4xx 不该重试）
- `expose`：这条 message 能不能给用户看（默认 5xx 不给）



### 4.3 `AppError` 和 `classifyError`

`AppError` 是「我们自己的错误类型」，带着 code/status。

`classifyError` 负责**翻译**：把第三方 SDK、Node 系统错误、zod 错误，统一翻译成 `AppError`。

> 这叫「隔离边界」：外部世界千奇百怪，内部只认一套错误模型。



### 4.4 统一出口

所有错误最后都走 [errorMiddleware](../src/utils/errors.js)：

```js
logger[isServerError ? 'error' : 'warn']('http.error', { code, status, requestId, err })
res.status(appErr.statusCode).json({
  error: {
    code: appErr.code,
    message: appErr.expose ? appErr.message : '服务暂时不可用，请稍后重试',
    retryable: appErr.retryable,
    requestId,
  },
})
```

**日志里放完整堆栈，响应里只放安全信息。**

### 4.5 为什么 async 路由要包一层

> 先解释两个词：
> - **Express**：这个项目用的 Web 框架，可以理解成「后端的 Vue」——负责接请求、分发路由。
> - **Promise rejection**：`async` 函数里抛的错，会变成一个「被拒绝的 Promise」。没人接住它，就叫 unhandledRejection。

Express 4 **不会**捕获 async 函数里抛出的 Promise rejection。不包的话，错误会变成 unhandledRejection，请求一直挂着直到超时。

所以有 `asyncHandler`：

```js
router.get('/x', asyncHandler(async (req, res) => { ... }))
```



### 4.6 动手（5 分钟）

```bash
# 1. 参数校验失败 → 422，响应里有 details 和 requestId
curl -s -X POST localhost:3000/api/chat/stream \
  -H 'content-type: application/json' -d '{"message":""}'

# 2. 未知路由 → 404
curl -s localhost:3000/api/nope
```



### 4.7 本节小结

> 错误码表 + 统一出口。5xx 不泄漏内部信息，响应带 requestId，可重试性明确告诉前端。

**自测**：为什么上游返回 401 时，不该把 401 直接给用户？

---



## 5. 健康检查：`live` 和 `ready` 不是一回事

> 这一节名词最多，先记住一句话：
> **live 回答「你还活着吗」，ready 回答「你能干活吗」。**

### 5.1 先搞懂：什么是「探针」

你的服务跑在云平台上（Render、K8s、阿里云……）。平台不知道你的代码写得对不对，它只会做一件事：

> **每隔 10 秒，向你的服务发一个 HTTP 请求，看返回的状态码。**

- 返回 2xx（比如 200）→ 平台认为你健康
- 返回非 2xx（比如 500、503）→ 平台认为你不健康

这个「定时发请求检查」的动作，就叫**探针（probe）**。

就这么简单。没有什么黑魔法，就是平台在 curl 你。

> 名词解释：
> - **K8s**：Google 的容器编排系统，大公司常用
> - **负载均衡**：站在你服务前面的「调度员」，把用户请求分给多个实例
> - **Render**：我们部署用的平台，免费、支持 Docker
>
> 你不需要会用它们，只需要知道**它们都会调用健康检查接口**。

### 5.2 一个餐厅类比

把服务想成一家餐厅：

| 探针 | 餐厅里的意思 | 挂了会怎样 |
|------|--------------|------------|
| `/health/live` | **店门开着、店员在** | 商场认为店倒了，**拆掉重建**（重启容器） |
| `/health/ready` | **后厨能出菜**（食材、燃气正常） | 商场只是**暂时不往这家店引客**（摘流量） |

关键区别：

- **live 挂了 → 重启**：因为平台认为进程死了
- **ready 挂了 → 不重启，只摘流量**：因为平台认为你只是暂时忙不过来

**「流量」到底是什么？**

不是网速，是**用户请求的分配**。

```
用户请求
   ↓
负载均衡（可用列表：A ✅  B ✅  C ❌）
   ↓
只把新请求发给 A 和 B；C 暂时不接
```

- **接流量**：能接收新请求
- **摘流量**：从可用列表里移除，不再分配新请求（但实例还在跑）
- **切流量**：发布时把请求从旧版本逐步转到新版本

所以「摘流量」不是「关掉实例」，只是「迎宾员不再往这家店引客」。
数据库恢复后，ready 变回 200，它又自动回到列表里。

### 5.3 为什么 live 绝对不能查数据库

假设你偷懒，让 live 也查数据库。数据库抖动 2 秒，会发生什么？

```
数据库抖 2 秒
   ↓
所有实例的 /health/live 都失败
   ↓
平台认为「所有实例都死了」
   ↓
把全部实例重启
   ↓
重启时又要连数据库，连接数暴涨
   ↓
数据库更扛不住 → 更多实例失败 → 继续重启……
```

这叫**雪崩**。**重启治不了依赖故障，只会放大它。**

正确做法：

```
数据库抖 2 秒
   ↓
/health/ready 返回 503
   ↓
平台把流量摘走，但实例不重启
   ↓
数据库恢复 → ready 自动变 200 → 流量回来
```

**这就是为什么要有两个接口。**

### 5.4 503 是什么

HTTP 状态码，意思是 **Service Unavailable（服务暂时不可用）**。

它不是「报错」，而是一个**标准信号**，告诉前面的负载均衡：

> 「我现在接不了活，别把用户请求发给我。」

负载均衡看得懂 503，会自动把你从池子里摘掉。

### 5.5 项目里怎么写的

**第一步：注册检查项**（[services/deps.js](../src/services/deps.js)）

```js
registerCheck('postgres', async () => {
  await pool.query('SELECT 1')   // 能查通就算健康，查不通就抛错
})
```

`registerCheck` 只是把「名字 + 检查函数」存进一个 Map。
好处：以后接 Redis、接向量库，各自注册，健康检查不用改。

**第二步：跑所有检查**（同一个文件）

```js
export async function runChecks() {
  // 并发跑每一项，每项最多等 800ms
  // 全部 ok 才返回 { ok: true }
}
```

**第三步：两个接口**（[routes/health.js](../src/routes/health.js)）

```js
// live：只回 200，什么都不查
healthRouter.get('/live', (req, res) => {
  res.json({ status: 'alive' })
})

// ready：查依赖，全绿才 200，否则 503
healthRouter.get('/ready', async (req, res) => {
  const result = await runChecks()
  res.status(result.ok ? 200 : 503).json(result)
})
```

**这就是全部。** 没有隐藏逻辑。

### 5.6 事件循环延迟是什么

你可能会看到 deps.js 里还有一个 `event_loop` 检查，这也是个新名词。

**Node.js 是单线程的**：所有 JavaScript 代码在一个线程上排队执行。

如果某段同步代码跑了 500ms（比如读了一个巨大文件），这 500ms 里**所有用户请求都得排队**。

但此时：

- 进程还活着 → `/health/live` 返回 200
- 用户请求全部超时 → 实际上服务已经不可用了

所以需要一个检查来看「这个线程堵不堵」：

```js
monitorEventLoopDelay()   // 持续采样事件循环延迟
// p99 超过 200ms 就认为不健康
```

**它放在 ready 而不是 live**，因为「堵住了」不是「死了」，不该重启。

**逐行看这段代码：**

```js
const EVENT_LOOP_P99_LIMIT_MS = 200

const eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 })
eventLoopHistogram.enable()

registerCheck('event_loop', () => {
  const p99Ms = eventLoopHistogram.percentile(99) / 1e6
  if (p99Ms > EVENT_LOOP_P99_LIMIT_MS) {
    throw new Error(`事件循环延迟 p99=${p99Ms.toFixed(0)}ms，超过阈值 200ms`)
  }
})
```

| 代码 | 意思 |
|------|------|
| `monitorEventLoopDelay` | Node 内置的「事件循环延迟监视器」 |
| `{ resolution: 20 }` | 每 20ms 采样一次 |
| `.enable()` | 开始记录 |
| `percentile(99)` | 取 p99，单位是**纳秒** |
| `/ 1e6` | 纳秒 → 毫秒 |
| `registerCheck(...)` | 注册进「就绪检查」清单 |
| `throw` | 抛错 = 这项检查失败 → `/health/ready` 返回 503 |

**它怎么测延迟？**

Node 内部每 20ms 排一个定时器。如果事件循环忙，定时器会**迟到**：
本来该在 20ms 触发，结果 310ms 才触发 → 延迟 290ms。

**实测：**

```js
h.enable()
await setTimeout(300)   // 正常
busy(300)               // 同步阻塞 300ms
await setTimeout(300)

// p50: 21.1ms
// p99: 310.6ms
// max: 310.6ms
```

同步阻塞 300ms，p99 立刻变成 310ms——**这就是「线程被堵住」的直接证据。**

> 为什么看 p99 而不是平均值？平均值会把偶发卡顿稀释掉，p99 能暴露「最差的那 1%」。

### 5.7 动手（5 分钟）

```bash
# 1. 正常
curl -s localhost:3000/health/ready
# {"status":"ready","checks":[{"name":"event_loop","ok":true},{"name":"postgres","ok":true}]}

# 2. 把数据库停掉
docker stop workmind-db

# 3. 再请求：应该是 503
curl -s -w "\nHTTP %{http_code}\n" localhost:3000/health/ready
# {"status":"not_ready","checks":[{... "postgres","ok":false,"error":"connect ECONNREFUSED ..."}]}
# HTTP 503

# 4. 恢复
docker start workmind-db
```

**注意第 3 步：服务进程没有重启，只是 ready 变红了。** 数据库恢复后，它会自动变回 200。

### 5.8 本节小结（记这三句）

> 1. **live 只回答「进程还在吗」，绝不查依赖。**
> 2. **ready 回答「能接流量吗」，查数据库等依赖。**
> 3. **依赖挂了摘流量，不要重启。**

### 5.9 自测

1. 如果 live 也查数据库，数据库抖一下会发生什么？
2. ready 返回 503 时，平台会重启容器吗？为什么？
3. 事件循环延迟为什么要放在 ready，而不是 live？

---

## 6. 优雅退出：别把正在处理的请求掐断

> 一句话：**平台要关你的时候，会先打个招呼；你要趁这个招呼把手里的事做完。**

### 6.1 先搞懂：进程是怎么被「关掉」的

部署平台（Render、K8s、Docker）停止一个容器时，不是直接拔电源，而是：

```
1. 发一个 SIGTERM 信号  → 意思是「请你在 30 秒内收尾，然后自己退出」
2. 等 30 秒
3. 还没退？发 SIGKILL   → 直接强杀，没有商量
```

- **SIGTERM**：可拦截的「请退出」通知
- **SIGKILL**：强杀，拦不住

Node 里这样接住它：

```js
process.on('SIGTERM', () => shutdown('SIGTERM'))
```

**不接会怎样？** Node 默认收到 SIGTERM 就直接退出——手里的请求全被掐断。

> 你在终端按 `Ctrl+C` 发的是 **SIGINT**，性质一样，所以代码里两个都监听。

### 6.2 直接 `process.exit(0)` 的三个后果

假设你图省事，收到信号就退出：

1. **正在处理的请求被硬切断** → 用户看到连接重置
2. **数据库事务没提交** → 数据不一致
3. **日志还没写完** → 最后几条关键日志丢失（日志是异步写的）

### 6.3 餐厅打烊类比：四段式

| 步骤 | 餐厅 | 代码 |
|------|------|------|
| 1 | 挂出「今日已打烊」，不再接新客 | `server.close()` |
| 2 | 请那些「坐着但没点菜」的客人离开 | `server.closeIdleConnections()` |
| 3 | 告诉还在生成的订单「别做了」 | `abortAll()` |
| 4 | 等正在吃的客人吃完 | `await onDrained()` |
| 5 | 关厨房、关燃气 | `await closeDependencies()` |
| 6 | 锁门、关灯 | `logger.flush()` → `exit(0)` |

对应 [src/index.js](../src/index.js) 的 `shutdown` 函数。

### 6.4 每一步到底在干嘛

**① `server.close()`：不再接新连接**

注意：它**不会**掐断已有请求，只是让新的连不进来。

**② `server.closeIdleConnections()`：关掉空闲连接**

浏览器和服务器之间会保持「keep-alive」连接：用完不关，下次复用。

这些空闲连接如果不管，`server.close()` 会一直等它们超时（可能几十秒）。

**③ `abortAll()`：中止在途的模型调用 / SSE 流**（SSE 就是流式对话那种长连接）

这一步是「AI 应用特有」的。

普通请求几百毫秒就结束了，但 SSE 流式对话可能挂几分钟。
如果干等，30 秒后就被 SIGKILL 强杀，日志全丢。

所以主动中止：模型调用被取消 → SSE 结束 → 排空才能完成。

**④ `await onDrained()`：等在途请求处理完**

「在途请求」= 已经进来、还没处理完的请求。

中间件里维护了一个计数器（下一节讲），归零时这个 Promise 才 resolve。

**为什么要 `await`？看时间线：**

```
t=0.0s  收到 SIGTERM
t=0.0s  server.close()：不再接新连接
t=0.0s  但有一个请求正在处理（它要跑到 t=3s）
        ↓
        如果不 await：
t=0.0s  直接执行 closeDependencies() → 关掉数据库
        ↓
        正在处理的请求突然发现「数据库没了」→ 报错
        ↓
t=0.0s  process.exit(0) → 请求被掐断

        如果 await：
t=0.0s  await onDrained() → 挂起，等计数归零
t=3.0s  请求处理完，inFlight 变成 0 → Promise resolve
t=3.0s  继续：关数据库、刷日志、退出
```

**`onDrained()` 的实现**（[middleware/index.js](../src/middleware/index.js)）：

```js
let inFlight = 0
const drainWaiters = new Set()

export function onDrained() {
  if (inFlight === 0) return Promise.resolve()   // 已经空了，立刻返回
  return new Promise((resolve) => drainWaiters.add(resolve))  // 否则挂起
}

function settleRequest() {
  inFlight -= 1
  if (inFlight === 0) {
    for (const resolve of drainWaiters) resolve()  // 叫醒等待者
    drainWaiters.clear()
  }
}
```

**这一行怎么读？**

```js
return new Promise((resolve) => drainWaiters.add(resolve))
```

拆成三块：

| 部分 | 意思 |
|------|------|
| `new Promise((resolve) => ...)` | 创建一个 Promise，executor **立刻执行**，但 Promise 处于 **pending** |
| `resolve` | 「完成开关」。**谁调用它**，Promise 才变成 fulfilled，`await` 才会继续 |
| `drainWaiters.add(resolve)` | 把开关存进 Set，**现在不调用**，等计数归零时再由别人调用 |

**类比：取号等位。**

- 你到餐厅，前台说「没位置，留个电话吧」→ `drainWaiters.add(resolve)` 就是留电话
- 有位置了，前台打给你 → `settleRequest` 里调用 `resolve()`
- 你接到电话才进去 → `await` 后面的代码才执行

如果现在就有位置（`inFlight === 0`），就不留电话，直接进：

```js
if (inFlight === 0) return Promise.resolve()   // 已经完成
```

**实测（两个请求，分别 100ms 和 300ms 完成）：**

```
计数归零，叫醒等待者
await 结束，耗时 313 ms
```

Promise 一直 pending 到 300ms 后才完成——这就是「挂起」的效果。

**为什么用 Set，不用变量？**

可能同时有多个地方在等（比如两次 `shutdown` 调用）。
每个调用都存一个自己的 `resolve`，归零时全部叫醒，再清空。

---

一句话：**`await onDrained()` 就是「挂起自己，等计数器归零」。**

**它不等什么：**

| 不等 | 由谁处理 |
|------|----------|
| keep-alive 空闲连接 | `closeIdleConnections()` |
| SSE 长连接 | `abortAll()` 先中止 |
| 后台任务（定时器、队列） | 不属于「在途请求」，要单独处理 |

**⑤ `closeDependencies()`：关数据库连接池**

不关的话，数据库那边的连接会一直挂着，越积越多。

**⑥ `logger.flush()`：把日志刷完再退出**

日志是异步写的。直接 `exit` 可能丢掉最后几条——而最后几条往往是「为什么退出」的关键。

### 6.5 在途请求怎么统计

[src/middleware/index.js](../src/middleware/index.js) 里：

```js
inFlight += 1                              // 请求进来，+1

res.once('finish', settle)                 // 正常写完
res.once('close', settle)                  // 连接关闭（含客户端中断）

function settle() {
  inFlight -= 1                            // 不管哪种，都要 -1
  if (inFlight === 0) resolveAllWaiters()  // 归零了，通知 shutdown
}
```

**为什么两个事件都要监听？**

| 情况 | 触发哪个 |
|------|----------|
| 正常返回 | `finish` |
| 用户关页面 / 断网 | `close` |

只听 `finish` 的话，用户中途断开时计数器永远不减，**优雅退出会永远等下去**。

### 6.6 为什么还要 10 秒兜底

**问题：优雅退出也可能卡住。**

如果某个请求永远不结束（bug、卡住的 SSE、没关的连接），`await onDrained()` 就永远不 resolve，进程永远不退出。

平台不会无限等：

```
t=0s    发 SIGTERM，给你收尾
t=30s   还没退？发 SIGKILL，强杀
```

被 SIGKILL 时，日志缓冲区里最后几条会丢——而最后几条往往就是「为什么退出」。

**所以自己设一个闹钟：**

```js
setTimeout(() => process.exit(1), 10_000).unref()
```

时间线：

```
t=0s     收到 SIGTERM
t≈0.2s   正常情况：已经退完了
t=10s    卡住时：闹钟响，自己 exit(1)（比被 SIGKILL 多一次写日志的机会）
t=30s    平台 SIGKILL（我们早退了，不会走到这）
```

**为什么是 10 秒？**

平台宽限期默认 30 秒，10 秒留出足够余量，又不会让用户等太久。
这个值可以按平台配置调整。

**卡住时，进程确实会等满 10 秒才退**——这是故意的：

- 前 10 秒是给**正常请求**的收尾时间（普通请求 <1s，SSE 可能几秒）
- 10 秒是上限：再久就不值得等，主动退比被 SIGKILL 好
- 如果没有任何请求在跑，`onDrained()` 立刻完成，**一秒都不等**

**为什么是 `exit(1)` 而不是 `exit(0)`？**

`0` = 正常结束，非 `0` = 异常结束。

- 正常路径：日志刷完 → `exit(0)` → 平台认为「正常停止」
- 兜底路径：10 秒还没收尾 → `exit(1)` → 平台知道「这次关得不干净」

**关于「至少日志刷出去」——这句话要更准确：**

`process.exit()` **本身不保证**异步日志写完。它只是「立刻结束进程」。

真正发生的是对比：

| 结束方式 | 最后一条日志的命运 |
|----------|--------------------|
| 30 秒被 SIGKILL | 直接断电，缓冲区里的全丢 |
| 10 秒自己 `exit(1)` | 至少执行到了「写日志」那一行，有机会写出去 |
| `logger.flush(() => exit(1))` | **等写完再退**，最稳 |

所以严格说法是：**主动退出比被强杀多一次机会，但不等于保证。**

> 当前代码是「先 `logger.error`，再 `process.exit(1)`」。

**那为什么不写成 `logger.flush(() => process.exit(1))`？**

可以写，但要明白代价：

`flush` 是**异步**的——它等 transport 把缓冲区写完，再调用回调。
如果 transport 本身卡住了（worker 挂了、管道堵了），**回调永远不会执行，进程就退不出去**。

而 10 秒兜底的职责恰恰是「**保证一定能退出**」。让它依赖一个可能卡住的异步操作，等于把保险交给了另一个保险。

三种写法对比：

| 写法 | 日志 | 退出保证 |
|------|------|----------|
| `logger.error(); process.exit(1)` | 可能丢最后一条 | ✅ 一定退 |
| `logger.flush(() => process.exit(1))` | ✅ 更稳 | ❌ 可能被 flush 拖住 |
| `flush + 二次硬超时` | ✅ 更稳 | ✅ 有双保险 |

第三种长这样（伪代码）：

```js
logger.flush(() => process.exit(1))
setTimeout(() => process.exit(1), 2_000).unref()   // flush 卡住也不怕
```

**本项目选了第一种**：兜底路径优先「保证退出」，日志那条是尽力而为。
10 秒到 30 秒之间还有 20 秒余量，如果你更在意日志，可以改成第三种。

**`unref()` 是什么？**

Node 的定时器默认会**撑住事件循环**：只要还有定时器没触发，进程就不退出。

```js
// 不加 unref：进程会活满 2 秒
setTimeout(() => console.log('fired'), 2000)

// 加 unref：进程立刻退出，定时器不会阻止它
setTimeout(() => console.log('fired'), 2000).unref()
```

实测：

```
不加 unref：进程存活 2016 ms
加 unref：  进程存活 0 ms
```

**为什么这里要 unref？**

正常路径下，代码最后会 `logger.flush(() => process.exit(0))`，本来就会退出。
但万一某条路径忘了退出，这个 10 秒定时器不该成为「最后一个吊着进程的东西」。

**两个实验，看清 `unref` 到底改了什么：**

实验 A：只有这个 unref 定时器

```js
setTimeout(() => console.log('10 秒闹钟响了'), 10_000).unref()
```

结果：

```
进程立刻退出，存活 1 ms
```

闹钟**根本没响**——因为没有任何理由让进程等 10 秒。

实验 B：unref 定时器 + 别的事情撑住进程

```js
setTimeout(() => { console.log('闹钟响了'); process.exit(1) }, 1_000).unref()
setTimeout(() => console.log('别的工作'), 3_000)   // 这个默认是 ref
```

结果：

```
闹钟在 1001 ms 响了
```

**闹钟照常响**——因为另一个定时器撑住了进程。

所以结论是：

> `unref()` **不改变「什么时候触发」**，只改变「进程要不要为它保持存活」。

**那为什么还要这个定时器？**

| 情况 | 定时器会怎样 |
|------|--------------|
| 正常退出（0.2s 就退完） | 进程主动 `exit(0)`，闹钟没机会响 |
| 卡住（请求不结束、连接没关） | 有别的东西撑住进程 → 10s 闹钟响 → `exit(1)` |
| 忘写 exit，但也没别的事 | 进程自然退出，不用白等 10 秒 |

**定时器是给「卡住」准备的**——卡住时一定有别的东西撑着进程，所以闹钟能响；
没卡住时，进程本来就该走，闹钟不该拦它。

> 一句话：`unref()` = 「闹钟照设，但不拦着我走；如果别的事让我留下，到点它会提醒我」。

### 6.7 动手（5 分钟）

```bash
node src/index.js
# 按 Ctrl+C
```

预期看到：

```
INFO: server.shutdown.start   { signal: 'SIGINT', inFlight: 0 }
INFO: server.shutdown.drained
INFO: server.shutdown.complete
```

再试一次「有请求正在处理」的情况（用第 11 节的练习 5：加一个 3 秒慢路由），1 秒内按 Ctrl+C，会看到 `inFlight: 1`，并且进程等请求返回后才退出。

### 6.8 本节小结（记这三句）

> 1. **平台先发 SIGTERM 打招呼，30 秒后才 SIGKILL 强杀。**
> 2. **优雅退出 = 停新连接 → 中止长流 → 等在途 → 关依赖 → 刷日志。**
> 3. **只监听 `finish` 不够，客户端中断走的是 `close`。**

### 6.9 自测

1. 直接 `process.exit(0)` 会丢哪三样东西？
2. 为什么 `server.close()` 之后还要 `closeIdleConnections()`？
3. 为什么必须监听 `close`，不能只监听 `finish`？
4. 10 秒兜底定时器为什么要 `unref()`？

---

## 7. 一页速查


| 概念         | 一句话                                   | 在哪                 |
| ---------- | ------------------------------------- | ------------------ |
| 配置校验       | 启动时用 zod 校验，错了就退出                     | `config/`          |
| 结构化日志      | JSON 字段，可过滤可统计                        | `utils/logger.js`  |
| requestId  | 每次请求一个 id，串起所有日志                      | `middleware/`      |
| ALS        | 隐式传递请求上下文，不用改函数签名                     | `utils/context.js` |
| PII        | 能定位到具体人的信息，不能进日志                      | `utils/logger.js`  |
| redact     | 日志字段脱敏                                | `utils/logger.js`  |
| span       | 带名字的计时器，回答「时间花在哪」                     | `utils/trace.js`   |
| 错误契约       | code + status + retryable + requestId | `utils/errors.js`  |
| live/ready | 进程活着 vs 能接流量                          | `routes/health.js` |
| 优雅退出       | 停新连接 → 等排空 → 关依赖                      | `index.js`         |


---



## 8. 术语表（前端类比）

| 术语 | 人话 | 前端类比 |
|------|------|----------|
| 环境变量 | 部署时注入的配置 | `import.meta.env` |
| schema 校验 | 校验数据结构 | 表单 rules |
| 纯函数 | 同样输入永远同样输出、不改外部状态 | Redux reducer |
| 副作用 | 函数里做了「改外部世界」的事 | 发请求、写 localStorage |
| 结构化日志 | 键值对日志 | 埋点对象 |
| PII | 个人身份信息 | 用户隐私数据 |
| 脱敏 | 把敏感字段替换成 `***` | 手机号打码 |
| requestId | 一次请求的身份证 | 埋点 traceId |
| ALS | 沿异步链传递的上下文 | React Context |
| 中间件 | 请求前后的处理链 | axios 拦截器 |
| 路由 | URL → 处理函数 | vue-router |
| span | 一段耗时 | Performance 面板里的分段 |
| 容器 | 打包好的运行环境 | 装好依赖的虚拟机 |
| 依赖 | 服务干活必须用到的外部系统 | npm 包 |
| 连接池 | 复用数据库连接 | 浏览器连接复用 |
| 事务 | 一批操作全成或全败 | 批量更新 |
| 探针 | 平台定时健康询问 | 心跳 |
| 信号 | 系统发给进程的通知 | `beforeunload` |
| keep-alive | 连接复用 | 浏览器连接复用 |
| SSE | 服务器流式推数据 | ReadableStream |
| 堆栈 | 调用链 | console 的 error stack |
| 兜底超时 | 等太久就强制退出 | 请求 timeout |
| 刷盘 | 把缓冲日志真正写出去 | 持久化 |

## 9. 常见误解

**「日志是给自己看的」**
→ 日志会被长期保存、多人查看、同步到第三方平台。写的时候假设「明天会被截图发群里」。

**「健康检查挂了就重启」**
→ 依赖故障重启没用，只会放大问题。live 和 ready 要分开。

**「超时就是 Promise.race」**
→ 那只是「不等了」，请求没取消、还在计费。要用 AbortController（模块 2 会讲）。

**「错误处理就是 try/catch」**
→ 关键是「用户看到什么」和「日志里有什么」要分开。

---



## 10. 验收清单

全部跑通，这一章就算过：

```bash
# 1. 配置：正常 / 缺 key / 端口写错
pnpm config:check
DEEPSEEK_API_KEY= node scripts/check-config.mjs   # 退出码 1
PORT=abc pnpm config:check                         # 报人话

# 2. 服务启动，健康检查正常
pnpm dev
curl -s localhost:3000/health/live
curl -s localhost:3000/health/ready

# 3. 错误契约
curl -s localhost:3000/api/nope
curl -s -X POST localhost:3000/api/chat/stream \
  -H 'content-type: application/json' -d '{"message":""}'

# 4. 脱敏
node --input-type=module -e "import('./src/utils/logger.js').then(m => { m.logger.info('t', { password: 'x' }); setTimeout(() => process.exit(0), 300) })"

# 5. 优雅退出：Ctrl+C 看三段日志

# 6. 全量验收
pnpm verify:all
```

---



## 11. 练习（挑 2 个做，做完记得改回）

「改」这一步的具体任务。每个都遵循：**故意做错 → 看它怎么坏 → 修好 → 想清楚为什么。**

### 练习 1：加一个环境变量（15 分钟，对应第 1 节）

1. 在 [config/schema.js](../src/config/schema.js) 的 `EnvSchema` 里加一行：

```js
FEATURE_DEMO: z.enum(['on', 'off']).default('on'),
```

2. 在 `.env` 里写 `FEATURE_DEMO=maybe`
3. 跑 `pnpm config:check`，应该启动失败并指出这个字段
4. 改成 `FEATURE_DEMO=on`，应该通过

**验证**：错误信息里能看到 `FEATURE_DEMO`。
**为什么**：体会「非法值在启动时就暴露」。

### 练习 2：给日志加一个脱敏字段（10 分钟，对应第 2.6 节）

1. 在 [utils/logger.js](../src/utils/logger.js) 的 `REDACT_PATHS` 里加 `'email'`
2. 启动服务，注册一个用户（参考第 3 节的 curl）
3. 看日志：`email` 字段应该变成 `[REDACTED]`
4. **改回**（因为登录失败日志要记 `emailDomain`，不能把字段全禁掉）

**验证**：改之前能看到邮箱，改之后看不到。
**为什么**：知道 redact 在哪、怎么加规则。

### 练习 3：体验日志级别（10 分钟，对应第 2.7 节）

```bash
# debug：连快请求的 trace.summary 都能看到
LOG_LEVEL=debug pnpm dev

# error：info 级别的请求日志全部消失
LOG_LEVEL=error pnpm dev
```

各发一个请求，对比终端输出。

**为什么**：级别不是「写死」的，是运行时过滤。

### 练习 4：验证 5xx 不会泄漏内部信息（15 分钟，对应第 4 节）

1. 在任意路由里临时加一行：

```js
throw new AppError('INTERNAL', { message: '数据库密码是 secret123' })
```

2. `curl` 这个接口，看响应：应该是「服务暂时不可用，请稍后重试」，**不是**那句话
3. 看终端日志：完整的 `message` 在日志里
4. 删掉这行

**验证**：响应里搜不到 `secret123`，日志里搜得到。
**为什么**：理解 `expose` 的作用。

### 练习 5：观察优雅退出（20 分钟，对应第 6 节）

1. 在 [src/app.js](../src/app.js) 里临时加一个慢路由：

```js
app.get('/slow', async (req, res) => {
  await new Promise((r) => setTimeout(r, 3000))
  res.json({ ok: true })
})
```

2. 启动服务，请求 `curl localhost:3000/slow`
3. 1 秒内按 `Ctrl+C`
4. 观察：进程不会立刻退出，会打印 `shutdown.start` → `drained` → `complete`
5. 删掉这个路由

**验证**：请求返回之后进程才退出。
**为什么**：理解「在途请求」和 `onDrained`。

---

## 附：想看更细的设计说明

这一版刻意讲慢、讲浅。如果你要复习或准备面试，可以看密度更高的设计笔记版：
[module-01-observability-notes.md](./module-01-observability-notes.md)