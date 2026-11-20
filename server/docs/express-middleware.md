# Express 中间件速览（零基础）

> 读 [auth §4](./sprint-01-auth.md) 或 [security §1.8](./sprint-02-security.md) 卡在 `next()` 时，先看这一页。

---

## 1. 中间件是什么

一个函数，签名固定：

```js
function middleware(req, res, next) {
  // 1. 可以改 req / res
  // 2. 可以提前返回响应（短路）
  // 3. 也可以调用 next() 继续
}
```

Express 把请求当成一条流水线，中间件按**注册顺序**一个个过。

> 前端类比：axios 拦截器。请求前、响应后各跑一段逻辑。

---

## 2. 执行顺序：按注册顺序

```js
app.use((req, res, next) => { console.log('1 全局'); next() })
app.use('/api', (req, res, next) => { console.log('2 /api 前缀'); next() })

app.get('/api/demo',
  (req, res, next) => { console.log('3 路由中间件 A'); next() },
  (req, res, next) => { console.log('4 路由中间件 B'); next() },
  (req, res) => { console.log('5 handler'); res.json({ ok: true }) }
)
```

请求 `GET /api/demo`，实际输出：

```
1 全局
2 /api 前缀
3 路由中间件 A
4 路由中间件 B
5 handler
```

**规则：**

- `app.use(fn)`：所有请求都过
- `app.use('/api', fn)`：只过路径以 `/api` 开头的请求
- `app.get('/api/demo', fn1, fn2, fn3)`：只过这个路由，按顺序执行

---

## 3. `next()` 的三种用法

### ① `next()`：继续下一个

```js
app.use((req, res, next) => {
  console.log('before')
  next()
  console.log('after')   // 注意：这行在下一个中间件之后才执行
})
```

> `next()` 不是 `return`。它把控制权交出去，等下游跑完，还会回来执行后面的代码。

### ② 不调用 `next()`：停在这里

```js
app.use('/blocked', (req, res) => {
  res.status(403).json({ blocked: true })
  // 没有 next() → 后面的中间件和 handler 都不会执行
})
```

**必须自己把响应发出去**，否则请求会一直挂着，直到超时。

### ③ `next(err)`：跳到错误中间件

```js
app.get('/boom', (req, res) => {
  throw new Error('炸了')
})

app.use((err, req, res, next) => {   // 4 个参数 = 错误中间件
  res.status(500).json({ error: err.message })
})
```

输出：

```
E 错误中间件: 炸了
status: 500
```

---

## 3.1 `return next()` 和 `next()` 的区别

**`next()` 不会中断当前函数。**

```js
app.use((req, res, next) => {
  console.log('A before')
  next()
  console.log('A after')   // ← 仍然执行
})
```

实测：

```
A before
handler
A after   ← next() 没有中断我
```

`return next()` 才会立刻结束当前函数。

**漏写 `return` 的后果：**

```js
app.use((req, res, next) => {
  if (req.path === '/protected') {
    res.status(401).json({ error: 'unauthorized' })
    // ← 忘了 return
  }
  next()
})
```

实测：

```
handler 仍然执行了
error middleware: Cannot set headers after they are sent to the client
```

客户端收到 401，但 handler 又跑了一遍，还想再发一次响应 → 报错。

**规则：**

| 场景 | 写法 |
|------|------|
| 条件短路（401/429/422） | `return next(err)` 或 `return res.json(...)` |
| 函数最后一句是 `next()` | 加不加 `return` 都一样（习惯上加） |
| `next()` 之后还有代码 | 几乎总是错的，除非你明确要「下游跑完再回来」 |

> `return` 返回的是 `next()` 的返回值（undefined），所以它只用于**控制流程**，不是用来取值的。

---

## 4. 短路：鉴权、限流都是这么做的

```js
// 鉴权：没 token 直接返回 401，不往下走
if (!token) {
  return next(new AppError('UNAUTHORIZED', ...))
}

// 限流：额度用完直接 429
if (!buckets.consume(key)) {
  return next(new AppError('RATE_LIMITED', ...))
}
```

`next(err)` 会跳过后面所有**普通**中间件，直接进错误中间件。

---

## 5. 错误中间件

```js
app.use((err, req, res, next) => {
  // 4 个参数，Express 才认它是错误处理
})
```

- 必须放在**最后**
- 同步 `throw` 会被 Express 接住
- **async 函数里 `throw` 不会**（Express 4 的坑），所以项目里用 `asyncHandler` 包一层

```js
router.get('/x', asyncHandler(async (req, res) => {
  throw new AppError(...)   // asyncHandler 会帮你 next(err)
}))
```

---

## 6. 路径与 `req.baseUrl` / `req.path`

```js
app.use('/api/chat', chatRouter)
```

在 `chatRouter` 内部：

```js
req.baseUrl   // '/api/chat'
req.path      // '/conversations'
req.originalUrl // '/api/chat/conversations'
```

**为什么幂等键要用 `req.baseUrl + req.path`？**

因为它要算「完整请求路径」的指纹。只算 `req.path`，不同路由可能撞车。

---

## 7. 这个项目的真实顺序

```
请求
  → helmet（安全响应头）
  → cors
  → requestContext（生成 requestId、inFlight 计数）
  → express.json（解析 body）
  → /api/chat 路由
      → requireAuth（验 token，设置 req.user）
      → llmRateLimiter（按用户限流）
      → validate(schema)（校验 body）
      → idempotency()（幂等键）
      → handler（业务）
  → notFoundHandler（404）
  → errorMiddleware（统一错误）
```

**顺序不是随便排的：**

- `requestContext` 要在最前：后面所有日志都要 requestId
- `express.json` 要在路由前：否则 `req.body` 是 undefined
- `requireAuth` 要在限流前：限流要按 `req.user.id` 分桶
- `validate` 要在业务前：脏数据不进 handler
- 错误中间件要在最后

---

## 8. 进阶：中间件可以包装 `res.json`

幂等中间件就是这么做的：

```js
const originalJson = res.json.bind(res)

res.json = async (body) => {
  // 业务 handler 调 res.json 时，先执行这里
  await saveResponse(body)
  return originalJson(body)
}

next()   // 继续去执行业务
```

流程：

```
幂等中间件：包装 res.json → next()
  → 业务 handler：res.json(result)
    → 包装后的函数：先存结果，再真正返回
```

**这就是为什么它要调用 `next()`**：不继续，业务 handler 根本不会执行。

**最小例子：**

```js
app.use((req, res, next) => {
  const originalJson = res.json.bind(res)   // 保存原来的

  res.json = (body) => {                     // 换成我们的版本
    console.log('wrapper 拿到 body:', body, 'status:', res.statusCode)
    body.wrapped = true
    return originalJson(body)                // 再调用原来的，真正发出去
  }

  next()
})

app.get('/', (req, res) => {
  res.json({ ok: true })
})
```

输出：

```
handler 执行，调用 res.json
wrapper 拿到 body: { ok: true } status: 200
客户端收到: { ok: true, wrapped: true }
```

**顺序：**

```
handler 调 res.json
  → 实际调用的是 wrapper
    → wrapper 做额外的事（存库 / 加字段）
      → wrapper 调 originalJson
        → 响应真正发出去
```

**两个关键点：**

1. **要 `bind(res)`**
   `res.json` 内部用到 `this`。不 bind 就保存下来，调用时 `this` 会丢。

2. **只包了 `res.json`**
   如果 handler 用 `res.send()` / `res.end()`，wrapper 不会触发。
   这个项目的接口都用 `res.json()`，所以没问题。

---

## 9. 常见错误

| 错误 | 后果 |
|------|------|
| 忘了 `next()` | 请求挂起，直到超时 |
| `res.send()` 后又 `next()` | 后面的中间件可能再次写响应，报 `headers already sent` |
| async 函数里直接 `throw` | Express 4 接不住，请求挂起 |
| 错误中间件没放最后 | 错误接不住 |
| 鉴权放在路由之后 | 未鉴权的请求已经进业务了 |
| `express.json` 放在路由之后 | `req.body` 是 undefined |

---

## 10. 一句话

> **中间件 = 按注册顺序执行的函数链；`next()` 往下走，不调用就停，`next(err)` 直接跳到错误处理。**
