# 关闭连接冲刺 2-A · 超时、重试、取消与限流（零基础版）

> 前置：读完 [auth](./sprint-01-auth.md) / [authz](./sprint-01-authz.md)，会 `async/await`。
> 这一节对应代码：
> [services/resilience.js](../src/services/resilience.js)、
> [services/llm.js](../src/services/llm.js)、
> [utils/abort.js](../src/utils/abort.js)、
> [middleware/index.js](../src/middleware/index.js)、
> [routes/knowledge.js](../src/routes/knowledge.js)

---

## 0.0 先认识这些词


| 词             | 人话                            | 前端类比                |
| ------------- | ----------------------------- | ------------------- |
| 上游 / 下游       | 你调用的外部服务 / 调用你的服务             | 你请求的 API / 请求你的浏览器  |
| 超时            | 等太久就不等了                       | `axios` 的 `timeout` |
| 取消            | 主动让一个进行中的操作停下来                | `AbortController`   |
| 幂等            | 同样的操作做多次，结果和做一次一样             | `PUT` vs `POST`     |
| 重试            | 失败后再试一次                       | 请求失败自动重发            |
| 退避（backoff）   | 每次重试等更久                       | 越等越久                |
| jitter（抖动）    | 在等待时间上加随机                     | 错峰                  |
| 重试风暴          | 所有人同时重试，把刚恢复的上游再打垮            | 全体同时刷新              |
| 限流            | 限制单位时间内的请求数                   | 按钮防连点               |
| 令牌桶           | 一种限流算法：桶里有令牌才能发请求             | 游戏体力                |
| 429           | HTTP 状态码：请求太频繁                | —                   |
| `Retry-After` | 告诉客户端「多久后再试」的响应头              | —                   |
| 流式 / SSE      | 服务器一点一点往回推数据                  | `ReadableStream`    |
| 首 token       | 流式输出里第一个字到达的时间                | 首屏时间                |
| magic bytes   | 文件开头的固定字节，用来判断真实类型            | 文件指纹                |
| 进程            | 一个正在运行的程序实例                   | 开一个 dev server      |
| 容器            | 打包好的运行环境，里面跑着进程               | 装好依赖的虚拟机            |
| 负载均衡          | 把请求分给多个实例的调度器                 | 迎宾员                 |
| NAT           | 多个内网 IP 共用一个公网 IP             | 公司总机                |
| 背压            | 下游处理不过来，数据在缓冲区堆积              | 水管堵了                |
| Redis         | 跑在内存里的数据库，常做共享计数/缓存           | 大家都看得到的一块白板         |
| 原子性           | 操作要么全做、要么不做，中间不被打断            | 事务                  |
| Lua 脚本        | 发给 Redis 执行的一小段脚本，执行期间不处理别的命令 | 一次做完的批处理            |


---



## 0. 这一课解决什么

模型 API **不受你控制**：它会慢、会 502、会 429、会在流式输出中途断掉。

没有这一层，你的服务就是「上游一抖，全站超时」。

四个问题，四道防线：


| 问题      | 现象             | 手段                 |
| ------- | -------------- | ------------------ |
| 上游一直不返回 | 用户干等，连接被占      | **超时**（真取消）        |
| 上游偶发失败  | 一次抖动就报错        | **重试**（只对可重试 + 幂等） |
| 用户关了页面  | 模型还在生成，你在付钱    | **取消**             |
| 有人刷接口   | 一个人把全站额度耗光     | **限流**（按用户分桶）      |
| 上传假文件   | 改名成 `.pdf` 就能传 | **校验内容**，不信扩展名     |


---



## 1. 超时：`Promise.race` 是假超时



### 1.1 先看一个反例

```js
// ❌ 常见的假超时
await Promise.race([callModel(), sleep(30_000)])
```

30 秒后你确实**不再等了**，但请求**没有取消**：

- 连接还开着
- 模型还在生成
- token 还在计费
- 结果直接丢弃

> 类比：打电话给客服，等了 30 秒你**把听筒放在桌上**，但电话没挂——对方还在说话，话费还在扣。
>
> `Promise.race` 就是「不听了」，不是「挂断」。

我实测过：

```
不等了 502 ms
上游还在跑 2002 ms     ← 超时之后，上游还在继续
```



### 1.2 真取消：`AbortController`

`AbortController` 是 JS 内置的「取消开关」：

```js
const controller = new AbortController()

// 把 signal 传给支持取消的 API（fetch、模型 SDK……）
const stream = await chatModel.stream(messages, { signal: controller.signal })

// 到点 / 用户断开 → 真正取消
controller.abort(new Error('超时'))
```

- `controller.abort()` 会触发 `signal` 上的 `abort` 事件
- 支持取消的 API 收到后，会**停止工作、关闭连接**
- 没传 `signal` 的 API 不会理你

实测对比：

```
=== 假超时（Promise.race）===
不等了 502 ms
上游还在跑 2002 ms

=== 真取消（AbortController）===
已取消 505 ms          ← 上游的定时器被清掉了，不会再有输出
```

还有两个常用工具：

```js
AbortSignal.timeout(30_000)          // 30 秒后自动 abort
AbortSignal.any([signalA, signalB])  // 任意一个触发就取消
```



### 1.3 流式场景要分三种超时


| 类型         | 含义                | 项目里的值 |
| ---------- | ----------------- | ----- |
| 首 token 超时 | 上游到底有没有在干活        | 30s   |
| 总时长超时      | 防止极端长尾一直占着连接      | 120s  |
| SDK 请求超时   | SDK 自己的 `timeout` | 120s  |


**为什么一个超时不够？**

流式有两种完全不同的「慢」：


| 现象              | 该怎么做            |
| --------------- | --------------- |
| 上游根本没开始（一个字都没吐） | **快速失败**，30 秒就够 |
| 上游正常在吐字，只是回答很长  | **不能砍断**，要给它时间  |


- 只设 30 秒总时长 → 长回答被切断
- 只设 120 秒总时长 → 上游挂了，用户干等 2 分钟

所以要拆成两个：

```
首 token 超时 30s  → 管「有没有开始」
总时长超时 120s    → 管「别无限长」
```

**时间线：**

```
正常：
t=0 请求 → t=0.5s 首 token（首 token 定时器取消）→ 持续吐字 → t=80s 结束 ✅

上游挂了：
t=0 请求 → t=30s 还没首 token → abort → 重试

回答太长：
t=0 请求 → t=1s 首 token → 一直吐 → t=120s 总定时器 abort
```

**实测（把超时缩短到 300ms / 800ms 跑）：**

```
A 首 token 不来  失败 { created: 2, got: 0, error: '模型首 token 超时' }
B 一直吐字      失败 { created: 1, got: 7, error: '模型总时长超时' }
```

- A：第一次 300ms 没等到首 token → 超时 → **重试了一次**（created=2）
- B：已经吐了 7 个字 → 800ms 总时长到 → abort，**不重试**（created=1）

**那 SDK 的** `timeout` **为什么也算一种？**

> **先解释「SDK」**
>
> SDK = Software Development Kit（软件开发工具包）。
> 在这里特指**模型厂商提供的客户端库**——你不用自己拼 HTTP 请求，调它的方法就行。
>
> 这个项目用的是 **OpenAI SDK**（`openai` 这个 npm 包），LangChain 的 `ChatOpenAI` 内部会用它。
>
> 调用链：
>
> ```
> 我们的代码
>   → ChatOpenAI（LangChain 的封装）
>     → openai SDK（OpenAI 官方 JS 包）
>       → fetch / undici（Node 的 HTTP 客户端）
>         → DeepSeek API
> ```
>
> `model.js` 里的 `timeout: 120000` 就是传给这个 SDK 的选项，由 **SDK 自己计时**并中止 HTTP 请求。
> 它和我们在 `llm.js` 里写的 `setTimeout` 是两套独立的计时器。

它管的是「整个 HTTP 请求」的最长时间，和我们的两个定时器不在同一层：


| 层         | 谁管                  | 值          |
| --------- | ------------------- | ---------- |
| 业务层       | 我们的首 token / 总时长定时器 | 30s / 120s |
| HTTP 客户端层 | SDK 的 `timeout`     | 120s       |


SDK 的 30s 会把正常长回答切断，所以设成 120s，和总时长对齐；
「首 token 30 秒」由我们自己的定时器负责。

**同一个 120s，怎么区分？**


|        | `llm.js` 的 `TOTAL_TIMEOUT_MS`        | `model.js` 的 `timeout`                  |
| ------ | ------------------------------------ | --------------------------------------- |
| 属于哪层   | **业务代码**                             | **SDK / HTTP 客户端**                      |
| 怎么计时   | 我们的 `setTimeout` + `AbortController` | SDK 自己计时                                |
| 计时起点   | 每次尝试调用 `createStream()` 之前           | HTTP 请求真正发出时                            |
| 触发后的报错 | `模型总时长超时`                            | SDK 的 timeout 错误（如 `Request timed out`） |
| 重试时    | 每次重试**重新计时**                         | 每次请求重新计时                                |


**关键：定时器是「每次尝试」各一份，不是整个请求共用一份。**

看代码就明白了——定时器建在**循环里面**：

```js
while (true) {                                  // 每次重试进一轮
  const attemptController = new AbortController()
  const totalTimer = setTimeout(                  // ← 每轮都新建
    () => attemptController.abort(new Error('模型总时长超时')),
    totalTimeoutMs
  )
  ...
}
```

所以每次重试，120 秒都**重新开始算**。

**流式：最坏时间线**

```
attempt 1：0s ────── 30s 还没首 token → 超时 → 重试
                      （首 token 超时先触发，不用等 120s）

退避等待：30s ── 30.3s

attempt 2：30.3s ──────────────── 150.3s
           这次正常吐字，一直吐到 120s 总时长上限 → 结束

最坏 ≈ 30s + 120s ≈ 150s
```

> 为什么不是 240s？
> 第一次尝试在 30s 就被「首 token 超时」打断了，没等到 120s。

`invokeChat`**：最坏时间线**

```js
retry(() => {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)  // ← 每次尝试新建
  return chatModel.invoke(messages, { signal: timeoutSignal })
}, { retries: 2 })
```

```
attempt 1：0 ────── 120s → 超时
attempt 2：120 ──── 240s → 超时
attempt 3：240 ──── 360s → 超时 → 抛出

最坏 ≈ 3 × 120s ≈ 360s（还没算退避等待）
```

**注意** `retries: 2` **的含义：**


| 写法           | 总尝试次数             |
| ------------ | ----------------- |
| `retries: 0` | 1 次（不重试）          |
| `retries: 1` | 2 次（第一次 + 重试 1 次） |
| `retries: 2` | 3 次（第一次 + 重试 2 次） |


`retries` 是「重试次数」，不是「总次数」。

**为什么不能让所有尝试共用一个定时器？**

因为重试的意义是「重新来一次」。如果共用：
第一次等了 119 秒失败，重试只剩 1 秒——等于没重试。

**那用户实际会等多久？**

上面的 150s / 360s 是**理论最坏值**，需要连续多次超时才会发生。
真实情况通常几秒内就成功或失败。

如果你想要一个「用户最多等 30 秒」的硬上限，需要在外层**再加一个 deadline**，
不能只靠这里的 per-attempt 定时器。

**踩过的坑**：`ChatOpenAI` 的 `timeout` 对**流式请求是整个请求的总时长**。

原来设 30s，会把正常的长回答硬切断。现在改成 120s；真正的「首 token 超时」由 [services/llm.js](../src/services/llm.js) 自己控制。

> 面试话术：**「超时要分层：连接超时、首 token 超时、总时长超时。流式响应不能用总时长做短超时，否则会把正常的长回答切断。」**



### 1.4 代码在哪

[services/llm.js](../src/services/llm.js)：

```js
const FIRST_TOKEN_TIMEOUT_MS = 30_000
const TOTAL_TIMEOUT_MS = 120_000

export async function* streamChat({ messages, signal, retries = 1 } = {}) {
  for await (const chunk of streamWithRetry(
    (attemptSignal) => chatModel.stream(messages, { signal: attemptSignal }),
    { retries, signal, firstTokenTimeoutMs: FIRST_TOKEN_TIMEOUT_MS, totalTimeoutMs: TOTAL_TIMEOUT_MS }
  )) {
    ...
  }
}
```

[services/resilience.js](../src/services/resilience.js) 的 `streamWithRetry`：

```js
const totalTimer = setTimeout(() => attemptController.abort(...), totalTimeoutMs)
const firstTokenTimer = setTimeout(() => attemptController.abort(...), firstTokenTimeoutMs)

for await (const chunk of stream) {
  if (!emitted && chunk?.content) {
    emitted = true
    clearTimeout(firstTokenTimer)   // 已经吐字，首 token 超时不再适用
  }
  yield chunk
}
```

**两个定时器分别管两件事**：

- 30 秒内一个字都没吐 → 首 token 超时
- 总时长超过 120 秒 → 强制结束



### 1.5 动手：亲眼看「假超时」和「真取消」

```bash
node --input-type=module -e "
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const t = Date.now()
await Promise.race([
  new Promise(r => setTimeout(() => { console.log('上游还在跑', Date.now()-t, 'ms'); r() }, 2000)),
  sleep(500),
])
console.log('不等了', Date.now()-t, 'ms')
"
```

输出：

```
不等了 502 ms
上游还在跑 2002 ms
```

```bash
node --input-type=module -e "
const t = Date.now()
const c = new AbortController()
const p = new Promise((resolve, reject) => {
  const timer = setTimeout(() => { console.log('上游跑完', Date.now()-t); resolve() }, 2000)
  c.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) })
})
setTimeout(() => c.abort(), 500)
try { await p } catch (e) { console.log('已取消', Date.now()-t, 'ms', e.message) }
"
```

输出：

```
已取消 505 ms aborted
```

**区别：第二种没有任何「上游跑完」的输出——它真的被取消了。**

### 1.6 自测

1. `Promise.race` 为什么是假超时？
2. `AbortController` 的 `signal` 是干什么的？
3. 流式请求为什么不能设 30 秒总时长？
4. 首 token 超时和总时长超时分别防什么？

---



## 2. 重试：先问「能不能重试」，再问「重试几次」



### 2.1 什么错能重试

不是所有错误都值得重试：


| 错误                 | 能重试吗 | 为什么       |
| ------------------ | ---- | --------- |
| 429（限流）            | ✅    | 上游让你等会儿再来 |
| 5xx（上游故障）          | ✅    | 可能是临时故障   |
| 4xx（你的请求错）         | ❌    | 重试一百次也一样  |
| 网络错误（ECONNRESET 等） | ✅    | 典型瞬时故障    |
| `AbortError`       | ❌    | 是你主动取消的   |


代码在 [resilience.js](../src/services/resilience.js)：

```js
export function isRetryable(err) {
  if (err.name === 'AbortError' || err.code === 'ABORT_ERR') return false

  const status = err.status ?? err.statusCode
  if (status === 429) return true
  if (status >= 500 && status < 600) return true
  if (status >= 400 && status < 500) return false

  if (RETRYABLE_CODES.has(err.code)) return true
  return /timeout|socket hang up|ECONNRESET/i.test(err.message || '')
}
```

> `ECONNRESET` **是什么？**
>
> 全称 **Error: Connection Reset**——连接被对方**突然重置**，不是正常关闭。
>
> 正常关闭是「挥手告别」（FIN），重置是直接「摔电话」（RST）。
>
> 常见原因：
>
> - 上游进程崩溃 / 重启
> - 代理、防火墙空闲超时
> - keep-alive 连接被服务端先关了，客户端还在用
> - 网络抖了一下
>
> 为什么可重试：换一条新连接可能就好了。
> 但如果是写操作，重试前要确认幂等（可能已经执行了）。
>
> 其他常见网络错误码：
>
>
> | code           | 意思                        |
> | -------------- | ------------------------- |
> | `ECONNRESET`   | 连接被对方重置                   |
> | `ECONNREFUSED` | 端口没人监听（服务没起）              |
> | `ETIMEDOUT`    | 连接超时                      |
> | `ENOTFOUND`    | DNS 解析不到这个域名              |
> | `EAI_AGAIN`    | DNS 临时失败，可以重试             |
> | `UND_ERR_*`    | Node 的 undici（fetch）特有的错误 |
>



### 2.2 重试几次、隔多久：指数退避 + jitter

**指数退避**：每次重试等更久，给上游恢复时间。

```js
const ceiling = Math.min(maxMs, baseMs * 2 ** attempt)
// attempt=0 → 最多 300ms
// attempt=1 → 最多 600ms
// attempt=2 → 最多 1200ms
// 上限 5000ms
```

**jitter**：在 `[1, ceiling]` 里取随机值，而不是固定等 ceiling。

```js
return Math.max(1, Math.floor(Math.random() * ceiling))
```

**为什么必须随机？**

假设上游挂了，1000 个客户端同时失败、同时等 1 秒、同时重试——上游刚恢复，又被打垮一次。这叫**重试风暴**。

随机化等待时间，把重试流量打散。

### 2.3 流式输出的致命细节

**一旦已经吐过字，就绝不能重试。**

否则用户会看到前半段回答重复两遍：

```
用户看到：
你好，我是 WorkMind……你好，我是 WorkMind……
```

代码里用一个 `emitted` 标记：

```js
let emitted = false

for await (const chunk of stream) {
  if (!emitted && chunk?.content) emitted = true
  yield chunk
}

// 出错时
const canRetry = !emitted && (abortedByTimeout || isRetryable(err))
```

验收里专门测了：

```
✓ 流式：首 token 前失败可重试  (created=3)
✓ 流式：吐字后失败不重试（避免重复输出）
```



### 2.4 重试的前提是幂等

**幂等 = 同样的操作做多次，结果和做一次一样。**

- 查询：幂等（查两次结果一样）
- 「发一条消息」：**不幂等**（重试会发两条）
- 「扣款」：**不幂等**（重试会扣两次）

所以：

> **只对幂等操作重试。** 不幂等的写操作，要用「幂等键」解决——那是冲刺 2-B 的内容。



### 2.5 代码在哪

[resilience.js](../src/services/resilience.js)：

```js
export async function retry(fn, { retries = 2, baseMs = 300, maxMs = 5000, signal, onRetry } = {}) {
  let attempt = 0
  while (true) {
    try {
      return await fn(attempt)
    } catch (err) {
      if (signal?.aborted) throw err
      if (!isRetryable(err) || attempt >= retries) throw err

      const delay = backoffDelay(attempt, { baseMs, maxMs })
      onRetry?.({ attempt: attempt + 1, delay, err })
      await sleep(delay, signal)
      attempt += 1
    }
  }
}
```

[llm.js](../src/services/llm.js) 的 `invokeChat` 用它（非流式，幂等，重试 2 次）：

```js
return await retry(() => chatModel.invoke(messages, { signal }), { retries, signal })
```



### 2.6 动手

```bash
# 终端 1：起服务
pnpm dev

# 终端 2：跑验收
pnpm verify:resilience
```

看这几行：

```
✓ 瞬时失败后重试成功  (calls=3)
✓ 不可重试错误直接抛出（只调用 1 次）
✓ 重试耗尽后抛出
```

再亲手看 jitter 的分布：

```bash
node --input-type=module -e "
import { backoffDelay } from './src/services/resilience.js'
console.log(Array.from({ length: 20 }, () => backoffDelay(2)))
"
```

你会看到 20 个 1~1200 之间的随机数——**不是固定的 1200**。

### 2.7 自测

1. 哪些错误不该重试？举 3 个。
2. 指数退避的「指数」体现在哪？
3. jitter 解决什么问题？
4. 为什么流式输出吐字后不能重试？
5. 为什么「发消息」不能随便重试？

---



## 3. 取消：用户走了，就别再烧钱



### 3.1 用户关页面

浏览器关闭、手机切后台、网络断开，都会让响应的 `close` 事件触发：

```js
const controller = new AbortController()
const untrack = trackAbort(controller)

res.once('close', () => {
  if (!res.writableFinished) controller.abort(new Error('客户端已断开'))
})
```

**先解释几个东西：**


| 名字                 | 是什么                        |
| ------------------ | -------------------------- |
| `res`              | Express 的响应对象，代表这条 HTTP 连接 |
| `close` 事件         | 连接关闭时触发（正常结束 / 客户端断开都会触发）  |
| `writableFinished` | 响应是否已经**完整写完**             |
| `AbortController`  | 取消开关（§1.2 讲过）              |


**完整生命周期**（[routes/chat.js](../src/routes/chat.js)）：

```js
const controller = new AbortController()
const untrack = trackAbort(controller)     // 登记，服务关停时统一 abort

const onClientClose = () => {
  if (!res.writableFinished) controller.abort(new Error('客户端已断开'))
}
res.once('close', onClientClose)

try {
  for await (const chunk of streamChat({ messages, signal: controller.signal })) {
    ...
  }
} finally {
  res.off('close', onClientClose)   // 注销监听
  untrack()                          // 从登记表移除
  if (!res.writableEnded) res.end()
}
```

**signal 是怎么传到模型的：**

```
res close
  → controller.abort()
    → controller.signal 触发 abort
      → streamChat({ signal })
        → streamWithRetry(..., { signal })
          → chatModel.stream(messages, { signal })
            → SDK 取消 HTTP 请求
              → 不再生成、不再计费
```

`writableEnded` **和** `writableFinished` **的区别**


| 属性                 | 回答的问题               | 什么时候变 `true`             |
| ------------------ | ------------------- | ------------------------ |
| `writableEnded`    | 我**调用** `end()` 了吗？ | `res.end()` 之后立刻         |
| `writableFinished` | 数据**真的写完了**吗？       | 数据全部 flush、`finish` 事件之后 |


顺序：

```
res.end()  →  writableEnded = true
   ↓（数据可能还在缓冲区里）
数据 flush 完  →  emit 'finish'  →  writableFinished = true
   ↓
连接关闭  →  emit 'close'
```

用慢速流实测：

```
write 之后   ended=false finished=false
end() 之后   ended=true  finished=false   ← 调了 end，但还没写完
finish 事件  ended=true  finished=true
```

> 小响应经常「end() 一调用就 flush 完了」，两个值同时变 true，看不出差别；
> 大响应 / 慢客户端 / 背压（下游处理不过来，数据积压在缓冲区）时，中间那段 `ended=true, finished=false` 就会持续存在。

**项目里三处分别用哪个：**

```js
// 1. 写数据前：已经 end 了就别再写
if (!res.writableEnded) res.write(...)

// 2. 连接关闭时：没写完就断 = 客户端提前跑了，要 abort
if (!res.writableFinished) controller.abort(...)

// 3. finally：还没 end 就补一个
if (!res.writableEnded) res.end()
```

**为什么判断** `writableFinished`**？**

正常返回时 `close` 也会触发（连接用完关闭）。如果响应已经写完了，就不该再 abort。

**实测：客户端 3 秒后断开**

```bash
# 客户端：3 秒后主动断开
curl -N --max-time 3 -X POST .../api/chat/stream ...
```

服务端日志：

```
ERROR: chat.stream_error
    requestId: "ae3736fc-..."
    err: {
      "message": "Aborted",
      "stack": "Error: Aborted at AbortSignal.listener ..."
    }
```

**Aborted 就是取消生效的证据。**

**一个边界：SPA 内部跳转不一定会断开**

- 关闭标签页 / 刷新 / 断网 → 浏览器关闭连接 → 触发 `close` ✅
- SPA 内部路由跳转 → fetch 可能还开着（取决于前端有没有主动 abort）

本项目前端目前没有在组件卸载时 abort 流式请求。
要更精确，可以在 `ChatView` 卸载时取消 fetch——这是一个可改进点。

不取消的话：

- 模型继续生成完整回答
- **你为一个没人看的结果付钱**



### 3.2 服务关停时也要取消

模块 1 的优雅退出有个坑：SSE 是长连接，`onDrained()` 会一直等它，最后只能靠 10 秒兜底强杀。

现在加了全局登记表 [utils/abort.js](../src/utils/abort.js)：

```js
const active = new Set()

export function trackAbort(controller) {
  active.add(controller)
  return () => active.delete(controller)
}

export function abortAll(reason) {
  for (const controller of active) controller.abort(reason)
  active.clear()
}
```

关停流程：

```
收到 SIGTERM
  → abortAll()：中止所有在途模型调用
  → SSE 结束
  → onDrained() 很快归零
  → 进程按时退出
```



### 3.3 代码在哪

- 登记/注销：[routes/chat.js](../src/routes/chat.js) 的 `trackAbort(controller)`
- 关停时统一中止：[src/index.js](../src/index.js) 的 `abortAll(...)`
- 登记表本身：[utils/abort.js](../src/utils/abort.js)



### 3.4 自测

1. 用户关页面后，不取消会浪费什么？
2. `trackAbort` 返回的函数是干嘛的？
3. 关停时为什么要先 `abortAll()` 再等 `onDrained()`？

---



## 4. 限流：从「全局一个桶」到「按用户分桶」



### 4.1 为什么要限流


| 目的   | 说明              |
| ---- | --------------- |
| 保护自己 | 一个人刷接口，会把服务打满   |
| 控制成本 | AI 接口又慢又贵，不能无限调 |
| 公平   | 一个人不能把所有人的额度耗光  |
| 防攻击  | 登录接口防撞库         |




### 4.2 令牌桶是什么

想象一个桶：

- 桶最多装 `capacity` 个令牌
- 每秒恢复 `refillRate` 个
- 每来一个请求，拿走 1 个
- 桶空了 → 拒绝（429）

```js
consume(key) {
  // 按过去的时间补充令牌
  bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillRate)

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1
    return true
  }
  return false
}
```

> 类比：游戏体力。上限 120 点，每 0.05 秒恢复 1 点（20/s），放技能扣 1 点；没体力就不能放。

**四个变量：**


| 变量           | 意思             | 例子             |
| ------------ | -------------- | -------------- |
| `capacity`   | 桶最多装几个令牌       | 12             |
| `refillRate` | **每秒**补充几个     | 0.5（每 2 秒 1 个） |
| `tokens`     | 现在有几个（可以是小数）   | 3.5            |
| `lastRefill` | 上次补充的时间戳       | 毫秒             |
| `elapsed`    | 距离上次补充**过了几秒** | 1.5            |


`elapsed` 就是这里算出来的：

```js
const elapsed = (now - bucket.lastRefill) / 1000
//              毫秒差                     转成秒
```

**为什么叫「懒补充」？**

没有后台定时器每秒加令牌。只有请求进来时，才按 `elapsed` 算「这段时间该补多少」。

省资源，也不用担心定时器泄漏。

**用数字走一遍（capacity=2，refillRate=0.5）：**

```
t=0s    elapsed=0s    2.00 + 0.00 → 2.00   通过，剩 1.00
t=0s    elapsed=0s    1.00 + 0.00 → 1.00   通过，剩 0.00
t=0.5s  elapsed=0.5s  0.00 + 0.25 → 0.25   拒绝（429）
t=2s    elapsed=1.5s  0.25 + 0.75 → 1.00   通过，剩 0.00
t=10s   elapsed=8s    0.00 + 4.00 → 2.00   通过，剩 1.00
```

三个细节：

1. **0.25 个令牌不能通过**：必须 `>= 1` 才能拿走 1 个
2. **空闲久了会封顶**：`t=10s` 时算出来该补 4 个，但 `capacity=2`，所以最多 2 个
3. **小数会保留**：`0.25` 不会丢，下次 `+0.75` 就够 1 个了

**三档的** `refillRate` **换成「多久 1 个」：**


| refillRate | 含义        |
| ---------- | --------- |
| 20         | 每秒 20 个   |
| 0.5        | 每 2 秒 1 个 |
| 0.2        | 每 5 秒 1 个 |




### 4.3 原来的实现是个 bug

```js
const bucket = new TokenBucket()   // 全进程共享一个桶
```

后果：**一个人刷接口，能把所有人的额度耗光。**

这不是限流，这是单点故障。

### 4.4 按 key 分桶 + 分级

```js
const key = keyBy === 'ip'
  ? req.ip || 'unknown'
  : req.user?.id || req.ip || 'anonymous'
```

**「key」是什么？**

key 就是「按谁分桶」的标识。每个 key 对应一个**独立的桶**：

```js
buckets: Map {
  "user-A"   → { tokens: 12, lastRefill: ... },
  "user-B"   → { tokens: 12, lastRefill: ... },
  "1.2.3.4"  → { tokens: 5,  lastRefill: ... }
}
```

A 把自己的桶用空，**只影响 A 的 key**；B 的桶还是满的。

`keyBy` **的两种取值：**


| keyBy      | key 是什么                    | 用在哪             |
| ---------- | -------------------------- | --------------- |
| `user`（默认） | 优先 `req.user.id`，没登录时退回 IP | 需要登录的接口         |
| `ip`       | 永远用 `req.ip`               | 登录接口（这时还没有用户身份） |


> `req.user.id` **是客户端传的吗？**
>
> 不是。客户端传的是 **token**；`requireAuth` 验签后，把 token 里的 `sub` 放进 `req.user.id`：
>
> ```js
> const payload = verifyAccessToken(token)
> req.user = { id: payload.sub }
> ```
>
> 客户端改 token → 签名对不上 → 401。所以这个 id **伪造不了**。
>
>
> | 值                 | 来源             | 客户端能改吗                                           |
> | ----------------- | -------------- | ------------------------------------------------ |
> | `req.user.id`     | JWT 验签后的 `sub` | ❌                                                |
> | `req.body.userId` | 请求体            | ✅ 想填谁填谁                                          |
> | `req.ip`          | TCP 连接源地址      | 默认不能；开了 `trust proxy` 要看代理是否清洗 `X-Forwarded-For` |
>
>
> 所以限流的 key 用 `req.user.id`，不用 `req.body.userId`。

**先解释：IP 是什么**

IP 就是设备在网络上的**门牌号**。

服务器收到请求时，能看到「这条连接是从哪个 IP 来的」。

```
没有代理：
用户（1.2.3.4） ──────────────→ 你的服务
                                 req.ip = 1.2.3.4  ✅

有代理：
用户（1.2.3.4） → 代理（10.0.0.5） → 你的服务（10.0.0.6）
                                      req.ip = 10.0.0.5  ❌ 只看到代理
```

代理转发时，会在请求头里补一句「原始用户是谁」：

```
X-Forwarded-For: 1.2.3.4
```

`trust proxy` **就是回答一个问题：要不要信这个头？**


| 配置          | `req.ip`   | 含义            |
| ----------- | ---------- | ------------- |
| `false`（默认） | `10.0.0.5` | 只信 TCP 连接，不信头 |
| `true`      | `1.2.3.4`  | 信头里的原始 IP     |


**为什么默认不信？** 因为头是客户端可以伪造的。
**为什么上线要开？** 因为不开的话，所有用户都显示成代理 IP，限流桶合并成一个。

`req.ip` **又是从哪来的？**

默认：**TCP 连接的源地址** `req.socket.remoteAddress`，不看任何请求头。

> **所以请求头里能看到 IP 吗？默认看不到。**
>
> 普通请求的 headers 里只有 `host`、`user-agent`、`accept` 这些，**没有 ip 字段**。
> IP 是 TCP 连接层的信息，由操作系统提供，不在 HTTP 头里。
>
> 头里的 `X-Forwarded-For` 是**代理额外写上去的备注**：
> 可能没有（直连时），也可能被客户端伪造。

开了 `trust proxy`：Express 会去解析 `X-Forwarded-For`，取最左边的 IP。

实测（同一个请求，手动带 `X-Forwarded-For: 1.2.3.4`）：

```
trust proxy=false  { ip: '::1',    remote: '::1', xff: '1.2.3.4' }
trust proxy=true   { ip: '1.2.3.4', remote: '::1', xff: '1.2.3.4' }
```

- 默认：`req.ip` 是真实连接地址 `::1`，**头里的 1.2.3.4 被忽略**
- 开了 trust proxy：`req.ip` 变成了头里的 `1.2.3.4`（因为 Express 信任了代理）

**为什么上线必须处理？**

部署在 Render / Nginx 后面时：

```
用户 → 代理 → 你的服务
```

所有请求的 `remoteAddress` 都是**代理的 IP**。不配 `trust proxy`，所有人共用一个桶——限流等于没做。

**但也不能无脑设** `trust proxy: true`：

- 它信任「所有」代理
- 如果客户端能直接连到你的服务并伪造 `X-Forwarded-For`，就能换 IP 绕过限流

正确做法：只信任你自己的代理（按跳数或网段配置），例如 `app.set('trust proxy', 1)`。

> 本项目目前没有设置 `trust proxy`，部署到有代理的平台时必须补上。

为什么优先按用户，而不是按 IP？

- 同一个公司 / 同一个 NAT（网络地址转换，多个内网 IP 共用一个公网 IP）后面，很多用户共享一个出口 IP
- 按 IP 限流会「误伤」：一个人刷，全公司被限
- 登录后按用户更公平，也更容易追溯

每个 key 一个桶，三档：


| 限流器              | 容量  | 恢复                    | 用在哪                           |
| ---------------- | --- | --------------------- | ----------------------------- |
| `rateLimiter`    | 120 | 20/s                  | 普通接口、上传                       |
| `llmRateLimiter` | 12  | 0.5/s（每 2 秒 1 个）      | chat / agent / workflow / RAG |
| `loginLimiter`   | 5   | 0.2/s（每 5 秒 1 个），按 IP | 登录                            |


**AI 接口单独限流**，因为它既慢又贵——这是成本控制最直接的一道闸。

**这些限流器挂在哪？**

不是全局挂一个，而是**按路由挂**——不同接口成本不同：


| 限流器              | 挂载位置                                                       |
| ---------------- | ---------------------------------------------------------- |
| `rateLimiter`    | 注册、上传                                                      |
| `llmRateLimiter` | chat / agent / workflow / erp / prompt / knowledge 的 AI 路由 |
| `loginLimiter`   | 登录                                                         |


```js
// app.js：先鉴权，再进路由
app.use('/api/chat', requireAuth, chatRouter)

// chat.js：路由级限流
chatRouter.post('/stream', llmRateLimiter, securityCheck, handler)
```

**用 A / B 走一遍：**

```
A、B 都登录了，容量都是 12

A 连续发 12 条 → A 的桶空 → A 再发 → 429
B 发第 1 条    → B 的桶还是 12 → 正常
```

**这就是「按 key 分桶」的意义：一个人的用量，不影响另一个人。**

### 4.5 `Retry-After`

```js
res.setHeader('Retry-After', String(Math.max(1, Math.ceil(1 / refillRate))))
```

- 普通接口：1 秒
- AI 接口：2 秒
- 登录：5 秒

这是标准头，SDK 和网关都认，比在 body 里写「请稍后重试」更专业。

### 4.6 诚实边界：多实例

**先解释「多实例」**：生产上同一个服务可能跑 3 份（3 个进程/容器，容器 = 打包好的运行环境），前面有负载均衡（把请求分给多个实例的调度器），把请求轮流分给它们。

```
用户请求 → 负载均衡 → [实例1] [实例2] [实例3]
```

**问题：每个实例的限流桶在各自内存里，互不共享。**

```
用户 A 连续发 40 次请求
  → 负载均衡轮流分
    → 实例1：用掉 12 个 → 限流
    → 实例2：用掉 12 个 → 限流
    → 实例3：用掉 12 个 → 限流
  → A 实际能发 36 次，而不是 12 次
```

`KeyedTokenBucket` 里的 `buckets` 是**进程内的** `Map`，3 个实例就有 3 份 Map。

**先解释三个词：Redis、原子性、Lua**

> **Redis**：一个跑在**内存**里的数据库，常用来做缓存、计数器、分布式锁。
>
>
> |      | Postgres | Redis   |
> | ---- | -------- | ------- |
> | 数据存哪 | 磁盘       | 内存      |
> | 速度   | 毫秒级      | 微秒级     |
> | 适合   | 业务数据、事务  | 计数、缓存、锁 |
>
>
> 为什么限流用它：多个实例能读写**同一份**计数。
> 类比：前台的一块白板，所有人都能看到、都能改——而不是每人手里一个小本子。
>
> **原子性（atomic）**：一个操作「要么全做完，要么全不做，中间不会被打断」。
>
> 反例（不原子）：
>
> ```
> 实例1 读到 tokens = 1
> 实例2 读到 tokens = 1        ← 两个都以为还有 1 个
> 实例1 写回 tokens = 0
> 实例2 写回 tokens = 0        ← 实际发了 2 次，超发
> ```
>
> 数据库事务是原子性；Redis 的**单条命令**也是原子（它单线程执行命令）。
> 但「读 + 判断 + 减」是三步，不是单条命令——所以需要 Lua。
>
> **Lua 脚本**：发给 Redis 执行的一小段脚本。
> Redis 保证**脚本执行期间不处理别的命令**，所以整段逻辑是原子的。
>
> 类比：把「看白板、算数、改白板」写在一张纸上，交给一个不会被打断的人一次做完。
>
> **滑动窗口**：另一种限流算法——记录最近 N 秒的每次请求时间，数一数有没有超。
> 令牌桶看「桶里有没有令牌」，滑动窗口看「最近 60 秒一共几次」。

**怎么解决：把计数放到共享存储**

```
实例1 ─┐
实例2 ─┼→ Redis（唯一的一份计数）
实例3 ─┘
```

Redis 的好处：

- 所有实例读写同一份数据
- 命令单线程执行，天然原子
- 复杂逻辑用 Lua 脚本，保证「检查 + 扣减」不会被并发打断

> 滑动窗口 = 用有序集合（Redis 里可按分数排序的集合，可存时间戳）记录每次请求时间，数「最近 60 秒有多少次」；
> 令牌桶也可以放 Redis，用 Lua 做「补充 + 扣减」。

**还有两个边界：**

1. **进程重启**：进程内计数会清零，重启后额度恢复（单实例也一样）
2. `trust proxy`：反向代理后 `req.ip` 是代理 IP，要配 `trust proxy`，否则所有人共用一个桶（详见 4.4）

**为什么现在不改 Redis？**

项目留了 `createRateLimiter` 工厂，换实现只改一处。单实例部署时进程内计数完全够用；多实例再换 Redis——这是有意的取舍，不是遗漏。

**面试怎么说：**

> 「限流现在是进程内的，单实例有效；多实例会放大 N 倍。
> 生产上要换成 Redis + Lua 保证原子性，工厂函数已经留好扩展点。」

**另一个边界：公司 / 学校共用一个公网 IP**

`loginLimiter` 是按 **IP** 分桶的（登录时还没有用户身份）：

```
容量 5，恢复 0.2/s（每 5 秒 1 个）
```

一个 30 人的公司，早上同时登录：

```
全公司共用一个公网 IP → 共用一个桶
前 5 次能过，第 6 次开始 429
```

**这不是 bug，是「按 IP 限流」的固有代价。**

生产上更合理的组合：


| 维度       | 作用         | 例子                |
| -------- | ---------- | ----------------- |
| 按 IP 粗限流 | 防机器人、防单点爆破 | 100 次/分钟          |
| 按账号失败计数  | 防撞库        | 同一邮箱失败 5 次 → 加验证码 |
| CAPTCHA  | 区分人机       | 失败几次后出现           |


只按 IP，会误伤整个公司；只按账号，会被用来锁死别人的账号（DoS）。
**两个维度一起用，才平衡。**

### 4.7 代码在哪

[middleware/index.js](../src/middleware/index.js)：

- `KeyedTokenBucket`：按 key 分桶的令牌桶
- `createRateLimiter({ capacity, refillRate, keyBy })`：工厂
- `rateLimiter` / `llmRateLimiter` / `loginLimiter`：三档实例



### 4.8 动手

验收里会测：

```
✓ A 超出额度被限流
✓ A 被限流不影响 B（按用户分桶）
✓ 登录连续失败会被限流（第 6 次 429）
✓ 429 返回 Retry-After 头
```

手动体验登录限流：

```bash
for i in $(seq 1 6); do
  curl -s -o /dev/null -w "%{http_code}\n" \
    -X POST localhost:3000/api/auth/login \
    -H 'content-type: application/json' \
    -d '{"email":"nobody@example.com","password":"wrong"}'
done
```

预期：

```
401
401
401
401
401
429     ← 第 6 次被限流
```

> 限流器有恢复时间：跑完等几秒，或重启服务再试。



### 4.9 自测

1. 令牌桶的「容量」和「恢复速率」分别控制什么？
2. 全局一个桶有什么问题？
3. 为什么 AI 接口的额度要比普通接口小？
4. 多实例部署时，进程内计数为什么会失效？
5. `Retry-After` 有什么用？

---



## 5. 上传：扩展名是客户端说了算的



### 5.1 只校验扩展名 = 没校验

```js
const ext = path.extname(file.originalname).toLowerCase()
if (['.txt', '.md', '.pdf'].includes(ext)) cb(null, true)
```

攻击者可以把任意文件改名成 `.pdf`，照样通过。

**扩展名和** `Content-Type` **都是客户端可控的，不能信。**

### 5.2 读文件头（magic bytes）

PDF 文件开头固定是 `%PDF-`：

```js
if (ext === '.pdf' && !head.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
  throw new AppError('VALIDATION_FAILED', {
    message: '文件内容不是合法 PDF（扩展名不可信）',
  })
}
```

> magic bytes = 文件开头的固定字节，像文件的「指纹」。
> 图片、PDF、zip 都有。



### 5.3 文本文件里有 NUL 字节

文本文件不应该包含 `0x00`（NUL）。如果包含，说明它其实是二进制文件：

```js
if (ext !== '.pdf' && head.includes(0)) {
  throw new AppError('VALIDATION_FAILED', { message: '文本文件包含二进制内容' })
}
```



### 5.4 文件名清洗 + 失败清理

**文件名**：原始文件名会进数据库、显示在页面上，要清洗：

- `path.basename()` 去掉路径
- 去掉控制字符

**临时文件**：校验失败要把已写入的临时文件删掉，否则上传目录会越积越多。

代码在 [routes/knowledge.js](../src/routes/knowledge.js)：

```js
const cleanup = async () => {
  if (req.file?.path) await fs.unlink(req.file.path).catch(() => {})
}
```



### 5.5 动手

验收里会测：

```
✓ 伪装成 PDF 的文本 → 422
✓ 含 NUL 字节的文本 → 422
✓ 上传失败后临时文件被清理
```



### 5.6 自测

1. 为什么不能只校验扩展名？
2. magic bytes 是什么？
3. 文本文件里出现 NUL 字节说明什么？
4. 上传失败后不清理临时文件会怎样？

---



## 6. 完整验收（20 项）

```bash
# 终端 1
pnpm dev

# 终端 2
pnpm verify:resilience
```

预期：

```
✓ 429 可重试 / 5xx 可重试 / 4xx 不可重试 / AbortError 不可重试
✓ 退避时间在 [1, ceiling] 内（有 jitter 上界）
✓ 瞬时失败后重试成功  (calls=3)
✓ 不可重试错误直接抛出（只调用 1 次）
✓ 重试耗尽后抛出
✓ 流式：首 token 前失败可重试  (created=3)
✓ 流式：吐字后失败不重试（避免重复输出）
✓ 首 token 超时：中断并重试一次  (created=2, 约 160ms)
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

**这些测试不依赖模型 API**：用假的异步生成器验证语义。
可靠性逻辑必须能离线测——这是它能进 CI 的前提。

**「假异步生成器」是什么？**

真实的模型流式返回的是一个 **async iterable**（能用 `for await` 消费）。
测试里我们写一个**接口一样、但不联网**的替代品：

```js
async function* gen(items) {
  for (const item of items) yield { content: item }
}
```

它不花钱、不联网、不会因为网络抖动而失败——而且**想什么时候抛错，就什么时候抛**。

**看一个真实测试**（[verify-resilience.mjs](../scripts/verify-resilience.mjs)）：

```js
let created = 0
const chunks = []

for await (const chunk of streamWithRetry(
  async () => {
    created += 1
    if (created < 3) throw errWith('ECONNRESET')  // 前两次失败
    return gen(['a', 'b'])                         // 第三次成功
  },
  { retries: 2 }
)) {
  chunks.push(chunk.content)
}

// 断言：重试了 3 次，最终拿到 'ab'
check('首 token 前失败可重试', chunks.join('') === 'ab' && created === 3)
```

**这个测试验证的是「语义」**：

- 失败后有没有重试？
- 重试了几次？
- 最终结果对不对？

它**不验证**模型回答得好不好——那是评测（eval）的事。

**为什么不用真模型？**


| 问题        | 后果             |
| --------- | -------------- |
| 慢         | 20 项检查要跑几分钟    |
| 贵         | 每次 CI 都花钱      |
| 要 API key | CI 机器上没有你的 key |
| 网络抖动      | CI 随机失败（flaky） |
| 输出不确定     | 没法断言具体内容       |


**「离线测」和「进 CI 的前提」是什么意思？**

- **离线测**：不依赖任何外部服务，纯本地逻辑
- **进 CI**：GitHub Actions 这类机器上，没有模型 key、网络也可能受限

只有「不依赖外部」的测试，才能每次提交都自动跑。

> 模型回答质量用**评测**测（需要真模型、单独跑）；
> 可靠性逻辑用**单测/脚本**测（假数据、进 CI）。两者分工不同。

---



## 7. 练习

1. **把重试次数调成 0**，重跑验收，看哪几项变红——理解「重试不是越多越好」。
2. **给** `invokeChat` **加一个「只重试一次」的开关**，并解释为什么结构化输出可以放心重试。
3. **模拟重试风暴**：把 jitter 去掉，跑 100 次 `backoffDelay(2)`，看延迟分布。
4. **思考题**：上游返回 200，但内容是错误 JSON，重试逻辑会生效吗？应该怎么处理？

---



## 8. 小结（三句话）

```
问题：上游会慢、会挂、用户会走、有人会刷
做法：AbortController 真取消 + 指数退避/jitter + 按用户令牌桶 + 文件头校验
边界：限流是进程内的，多实例要换 Redis；重试只对幂等操作
```

---

