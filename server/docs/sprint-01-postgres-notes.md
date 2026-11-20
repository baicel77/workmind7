# 冲刺 1-A · 数据库落地（设计笔记版）

> 📌 这是密度较高的设计笔记版，适合复习和面试前速查。
> 第一次学请读零基础版：[sprint-01-postgres.md](./sprint-01-postgres.md)。

> 这一课只做地基：建表、迁移、连接池、事务、健康检查。
> 注意：**业务代码还没接上库**（下一课做 Repository），所以「重启不丢」要等 1-B 才真正生效。
> 但地基必须先打对——后面所有数据相关的问题，都从这里长出来。

---

## 0. 这一课解决什么

现在项目里所有状态都在 `Map` 里：

| 数据 | 现在存在哪 | 重启后 |
|------|-----------|--------|
| 会话历史 | `memory.js` 的 `Map` | 没了 |
| 文档元数据 | `ingest.js` 的 `Map` | 没了 |
| 向量 | 内存数组 | 没了 |
| 审批记录 | `erp.js` 的 `Map` | 没了 |

这不是「小问题」，是**根本不能用**：多实例部署时，用户在 A 实例发的消息，B 实例看不到。

本课先把「数据该长什么样」定下来（schema），下一课再让业务代码搬进去。

---

## 1. 先画 ER 图，再写 SQL

```
users
  id (uuid, PK)
  email (唯一，不区分大小写)
  password_hash
  ...
   │
   ├──< conversations ──< messages
   │      id (uuid)       id (bigint identity)
   │      user_id (FK)    conversation_id (FK)
   │
   └──< documents
          id (uuid)
          user_id (FK)
          status
```

**为什么先画图？**
因为表结构是长期契约。代码可以重构，表结构改起来要迁移、要停服、要回滚。
你现在的 `docRegistry` 是扁平对象，落库时要想清楚：文档和 chunk 是一对多，chunk 的 embedding 维度又取决于模型——这些关系画出来就清楚了。

> 我特意没建 chunk 表。因为它的 `embedding` 列维度取决于冲刺 3 选哪个 embedding 模型（智谱 1024 / OpenAI 1536）。现在写死 = 埋雷。**不知道的字段就不要建。**

---

## 2. 五个 schema 决策（每条都是面试题）

### 2.1 主键用 uuid，不用自增整数

```sql
id uuid PRIMARY KEY DEFAULT gen_random_uuid()
```

- **防遍历**：自增 id 会被人按 `/api/chat/1`、`/2` 爬数据。uuid 猜不到。
- **多端写入不冲突**：将来分库、离线同步、客户端预生成 id 都不会撞。
- **代价**：索引更大（16 字节 vs 4/8 字节），随机插入会导致 B 树页分裂。量级小无所谓。

**例外**：`messages` 用 `bigint GENERATED ALWAYS AS IDENTITY`。
因为消息是「追加写 + 按 id 排序读」，自增天然有序、索引更小，而且它不需要对外暴露。

> 面试话术：**「对外暴露的实体用 uuid，内部日志型/顺序型数据用自增，两者不冲突。」**

### 2.2 时间一律 `timestamptz`

```sql
created_at timestamptz NOT NULL DEFAULT now()
```

`timestamp`（不带时区）在服务器换时区、跨区域部署时会错。`timestamptz` 存的是 UTC 时间点，显示时按会话时区转换。

> 面试话术：**「Postgres 的 timestamptz 不是『带时区的字符串』，是 UTC 时间点。用 timestamp 等于自己放弃时区信息。」**

### 2.3 外键一律 `ON DELETE CASCADE`

```sql
user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE
```

不级联的后果：删了用户，他的会话、消息、文档全变成孤儿数据，越积越多，还违反数据合规要求。

> **代价要讲清楚**：误删用户会连带删光他的数据。生产上的成熟做法是「软删除 + 定期归档后硬删」。我们选硬删，是因为这个项目没有合规审计要求，而且级联能让「删除」的语义干净。**能说出取舍，比选哪个更重要。**

### 2.4 邮箱唯一性用 `lower(email)` 唯一索引

```sql
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));
```

否则 `Foo@x.com` 和 `foo@x.com` 会被当成两个账号，用户登录时说「我明明注册过」。

**关键细节**：登录查询必须写成

```sql
SELECT * FROM users WHERE lower(email) = lower($1)
```

否则索引不生效（表达式索引只对同样的表达式生效）。**这是最常见的「索引建了但没用上」。**

### 2.5 约束放在数据库，不只在应用层

```sql
role text NOT NULL CHECK (role IN ('user', 'assistant', 'system'))
```

应用层校验是为了给用户友好提示；数据库约束是**最后一道防线**，防的是：

- 有人绕过 API 直接连库改数据
- 你的代码有 bug，写了脏数据
- 将来接了别的服务，它不遵守你的校验规则

> 原则：**能在数据库表达的约束，就不要只写在代码里。**

---

## 3. 迁移系统：为什么不能手改数据库

你现在可以直接 `psql` 敲 SQL 改表。但生产上不行，因为：

- 你本地改了，测试环境没改 → 上线炸
- 三个实例同时启动，都去 `CREATE TABLE` → 冲突
- 出了事要回滚，但你不知道当时改了什么

### 3.1 三种「幂等」实现，只有一种是正确的

| 做法 | 问题 |
|------|------|
| `CREATE TABLE IF NOT EXISTS` | 表已存在时**不会应用新字段**，你会以为改成功了 |
| 手写 if 判断 | 迟早漏 |
| **迁移表（schema_migrations）** | ✅ 记录「执行过哪些版本」，与 DDL 内容无关 |

我们用的是第三种。见 [`scripts/migrate.mjs`](../scripts/migrate.mjs)：

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    text PRIMARY KEY,
  checksum   text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)
```

### 3.2 三个工业级细节

**① checksum：已执行的迁移不许改**

每个文件算 sha256 存进去。下次执行时比对，不一致就报错：

> 「迁移 001_init 已执行过，但文件内容被修改过。已执行的迁移不允许改写，请新增一个迁移文件。」

这就是为什么**改表必须新增 002**，不能回头改 001。我刚才为了改一句注释，是直接清库重跑的——因为还没上线，这是唯一合法的做法。

**② advisory lock：多实例同时启动只跑一次**

```sql
SELECT pg_advisory_lock(hashtext('workmind:migrations'))
```

K8s 滚动发布时，3 个 Pod 同时启动。没有锁的话，3 个都去执行迁移，轻则报错，重则死锁。
advisory lock 是 Postgres 提供的「应用层互斥锁」，不占表、不阻塞业务。

**③ 每个迁移独立事务**

```js
await client.query('BEGIN')
await client.query(sql)
await client.query('INSERT INTO schema_migrations ...')
await client.query('COMMIT')
```

失败就 `ROLLBACK`，不会留下「表建了一半」的状态。

### 3.3 为什么迁移脚本不 import 完整的 config

[`scripts/migrate.mjs`](../scripts/migrate.mjs) 只读 `process.env.DATABASE_URL`，没有 import `src/config`。

因为完整 config 要求 `DEEPSEEK_API_KEY`。**迁移只需要数据库，不该依赖模型密钥**——否则 CI 里跑迁移还得配一个假的 AI key。

> 工程素养：**配置按需加载，依赖最小化。** 一个脚本需要的环境变量越少，它能在越多场景下跑。

---

## 4. 连接池与事务

### 4.1 为什么必须用池

每次请求 `new Client()` 要经历 TCP 三次握手 + 认证 + 会话初始化，几毫秒到几十毫秒。QPS 一高，数据库连接数先爆。

池 = 复用一批长连接 + 排队 + 超时。

参数（[`src/db/pool.js`](../src/db/pool.js)）：

```js
new Pool({
  connectionString,
  max: 10,                    // 池上限
  idleTimeoutMillis: 30_000,  // 空闲 30s 释放
  connectionTimeoutMillis: 3_000, // 拿连接最多等 3s
  application_name: 'workmind-server', // pg_stat_activity 里能认出是谁
})
```

**max 怎么定？** 不是越大越好。Postgres 每个连接是一个独立进程，有内存开销。
经验公式：`实例数 × poolMax < max_connections × 0.8`。
3 个实例、DB 默认 100 连接 → 每个实例 max 设 20 左右，不是 100。

### 4.2 事务：最容易踩的坑

```js
export async function withTransaction(fn) {
  const client = await pool.connect()
  await client.query('BEGIN')
  const result = await fn(client)   // ← 必须传 client
  await client.query('COMMIT')
  // ...
}
```

**坑**：如果 `fn` 内部调用的是全局 `query()`（从池里另拿一个连接），那么你的 `INSERT` 根本不在这个事务里，回滚也回滚不掉它。

> 面试话术：**「事务绑定在连接上，不是绑定在数据库上。用池的时候必须把同一个 client 透传下去。」**

---

## 5. 把数据库接进健康检查

[`src/db/pool.js`](../src/db/pool.js) 在加载时做了两件事：

```js
registerCheck('postgres', async () => {
  const { rows } = await pool.query('SELECT 1 AS ok')
  if (rows[0].ok !== 1) throw new Error('postgres 探活返回异常')
})

onShutdown('postgres', async () => {
  await pool.end()
})
```

`src/index.js` 里一行副作用导入即可：

```js
import './db/pool.js'
```

于是：

- `/health/ready` 会自动多一项 `postgres` 检查
- 优雅退出时会自动关闭连接池（否则连接泄漏，数据库连接数只增不减）

**实测效果**（把数据库停掉）：

```json
{"status":"not_ready","uptime":2,
 "checks":[
   {"name":"event_loop","ok":true,"latencyMs":10},
   {"name":"postgres","ok":false,"latencyMs":14,
    "error":"connect ECONNREFUSED ::1:5433; connect ECONNREFUSED 127.0.0.1:5433"}
 ]}
HTTP 503
```

数据库恢复后自动变回 200。**这就是「就绪」的意义：依赖挂了，把我从负载均衡摘掉，但别重启我。**

---

## 6. 验收（全部跑通才算完成）

```bash
cd server

# 1. 启动数据库
pnpm db:up
docker inspect -f '{{.State.Health.Status}}' workmind-db   # healthy

# 2. 执行迁移
pnpm migrate
# ✓ 001_init 完成

# 3. 再执行一次 → 幂等
pnpm migrate
# = 001_init 已执行，跳过
# 没有待执行的迁移

# 4. 查看状态
pnpm migrate:status

# 5. 约束验收
pnpm verify:db
# ✓ 邮箱唯一性不区分大小写
# ✓ 删除用户级联清理会话与消息
# ✓ CHECK 约束拦住非法 role
# ✓ 事务抛错后自动回滚
# ✓ 事务提交后数据可见
# 全部通过（5 项检查）

# 6. 就绪探针带上 postgres
curl -s localhost:3000/health/ready
# {"status":"ready",...,"checks":[{"name":"event_loop",...},{"name":"postgres","ok":true,...}]}

# 7. 停库 → 503；恢复 → 200
docker stop workmind-db && curl -s -o /dev/null -w "%{http_code}\n" localhost:3000/health/ready
docker start workmind-db
```

---

## 7. 面试话术（用你自己的话重写）

**Q：为什么用 uuid 做用户 id？**
> 自增 id 会被遍历爬数据，uuid 不可枚举；同时多端/分库写入不会冲突。代价是索引更大、随机插入有页分裂，所以内部顺序型数据（消息）我仍然用 identity 自增。

**Q：迁移怎么做？多实例同时启动会不会冲突？**
> 用 schema_migrations 表记录已执行版本，每个迁移在独立事务里跑，失败回滚。多实例用 Postgres 的 advisory lock 串行化。另外每个迁移存 checksum，已执行的迁移被改动会直接报错，防止本地改了线上没改。

**Q：连接池大小怎么定？**
> 按「实例数 × poolMax < max_connections × 0.8」估，不是越大越好，因为 Postgres 每个连接是一个进程。同时设置 connectionTimeout，拿不到连接就快速失败，不让请求无限挂起。

**Q：事务里最容易出错的地方？**
> 用连接池时，事务绑在 client 上。如果事务函数内部调用了全局 query，会从池里拿另一个连接，事务就不生效了。所以必须把 client 透传。

**Q：为什么用 timestamptz？**
> timestamp 不带时区，服务器换时区数据就错。timestamptz 存的是 UTC 时间点，展示时再转换。

---

## 8. 练习（不许看答案）

1. **新增一个迁移** `002_add_message_metadata.sql`：给 `messages` 加 `metadata jsonb NOT NULL DEFAULT '{}'`。
   要求：不改 001，跑 `pnpm migrate` 只执行 002。
2. **验证 checksum 保护**：随便改 001 里一个空格，跑 `pnpm migrate`，确认报错；然后改回来。
3. **验证迁移失败会回滚**：写一个 `003_bad.sql`，里面第一条 SQL 合法、第二条非法。跑迁移，确认：
   - 报错
   - `schema_migrations` 里**没有** 003
   - 第一条 SQL 的副作用也不存在
   做完删掉 003。
4. **看执行计划**：插入一个用户和 100 条会话，然后
   `EXPLAIN ANALYZE SELECT * FROM conversations WHERE user_id = '...' ORDER BY updated_at DESC LIMIT 10;`
   确认走了 `conversations_user_updated_idx`。

---

## 9. 自测

- [ ] 为什么迁移不能用 `CREATE TABLE IF NOT EXISTS` 来保证幂等？
- [ ] checksum 解决的是什么问题？
- [ ] advisory lock 和普通行锁有什么区别？
- [ ] 连接池 max 为什么不能设很大？
- [ ] `withTransaction` 里为什么必须用传入的 client？
- [ ] `lower(email)` 唯一索引要求查询怎么写才走索引？
- [ ] 为什么删除用户要用 CASCADE？代价是什么？
- [ ] 为什么这课没建 chunk 表？

---

## 10. 下一课预告：1-B 鉴权与权限隔离

- bcrypt 哈希（为什么不能用 md5/sha256）
- JWT 的 payload 里该放什么、不该放什么
- `requireAuth` 中间件 + 把 `userId` 塞进 M1 的 AsyncLocalStorage 上下文
- 资源归属校验：别人的会话 id 传进来会怎样
- 越权测试脚本：**先写攻击，再写防御**

到那时你会发现：`Message` 表里的 `user_id` 不是装饰，是权限边界。
