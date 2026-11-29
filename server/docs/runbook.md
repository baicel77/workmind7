# Runbook（出问题时先看这个）

> 目标：任何一个「服务不正常」的报警，都能在 5 分钟内定位到方向，而不是从头猜。

---

## 0. 一分钟定位

```bash
# 1. 进程活着吗？
curl -s localhost:3000/health/live

# 2. 依赖正常吗？
curl -s localhost:3000/health/ready

# 3. 最近日志（结构化 JSON，按 level 过滤）
docker compose -f docker-compose.prod.yml logs --since=10m app | grep '"level":"error"'

# 4. 数据库能连吗？
docker compose -f docker-compose.prod.yml exec db pg_isready -U workmind
```

判断顺序：**live → ready → 依赖 → 业务**。
`live` 挂 = 进程问题；`live` 正常但 `ready` 红 = 依赖问题；都正常但用户报错 = 业务/数据问题。

### 线上（Render + Neon）

线上没有 compose 命令，改用 URL + Render 控制台：

```bash
curl -s https://workmind-api.onrender.com/health/live
curl -s https://workmind-api.onrender.com/health/ready
```

日志：Render → 服务 → **Logs**。

| 现象 | 先看 |
|------|------|
| `live` 200 / `ready` 503 | Neon 连接、`DATABASE_URL` |
| 页面刷新 404 | Vercel 的 SPA fallback（`frontend/vercel.json`） |
| 上传 404 | 请求打到了 Vercel，检查 `VITE_API_BASE_URL` |
| 上传 401 | token 没带/过期，重新登录 |
| 冷启动慢 | Render 免费实例休眠，首次请求可能 **60~120 秒**；超时先重试，不要立刻判定故障 |

### 线上完全无响应（curl 超时）

DNS/TLS 正常，但 20~90 秒没有任何响应：

1. 打开 Render → 服务 → 看状态：`Live` / `Deploying` / `Failed` / `Suspended`
2. 看 **Logs** 最近 50 行：
   - 停在 `[start] running migrations...` → 迁移卡住，查 `DATABASE_URL` / Neon
   - `sh: ... not found` → Docker Command 没改成 `/app/scripts/start.sh`
   - 反复重启 → 看退出码和错误
3. Settings → **Docker Command** 应为 `/app/scripts/start.sh`
4. Manual Deploy → **Clear build cache & deploy**
5. 免费实例额度用完 / 被挂起 → 看 Render 账单页

---

## 1. 常见故障

### 1.1 容器起不来，日志里 `✖ 配置加载失败`

原因：环境变量缺失或格式错。日志会列出具体字段：

```
环境变量校验失败：
  • JWT_SECRET：JWT_SECRET 至少 32 个字符
```

处理：补环境变量后重启。**不要用「先启动再说」的方式绕过**——带病启动比启动失败更难查。

### 1.2 启动报 `EADDRINUSE`

端口被占。检查是否有旧进程：

```bash
lsof -nP -iTCP:3000 -sTCP:LISTEN
docker compose -f docker-compose.prod.yml ps
```

### 1.3 `/health/ready` 返回 503，`postgres.ok=false`

看 `error` 字段：

- `ECONNREFUSED` → 数据库没起 / 地址端口错
- `password authentication failed` → 密码错
- `timeout` → 网络不通 / 连接数打满

处理：

```bash
docker compose -f docker-compose.prod.yml logs db | tail -50
docker compose -f docker-compose.prod.yml exec db psql -U workmind -c 'select count(*) from pg_stat_activity;'
```

连接数打满时，检查应用侧 `DB_POOL_MAX` × 实例数 是否超过数据库上限。

### 1.4 迁移失败

```bash
docker compose -f docker-compose.prod.yml logs migrate
```

- `checksum 不一致` → 已执行的迁移文件被改过：
  - **只改了注释/空白**：确认 `git diff` 后，更新 `schema_migrations.checksum`（一次性）
  - **改了 SQL**：不要改回去，新增一个迁移做补偿

  只改注释时，可以这样算新 checksum 并更新：

  ```bash
  node -e "const fs=require('fs'),c=require('crypto');console.log(c.createHash('sha256').update(fs.readFileSync('migrations/001_init.sql','utf8')).digest('hex').slice(0,16))"

  # 在目标库执行
  UPDATE schema_migrations
     SET checksum = '<新 checksum>'
   WHERE version = '001_init';
  ```
- `extension "vector" is not available` → 数据库不支持 pgvector，换库或先移除该扩展依赖
- `advisory lock` 等待 → 有另一个迁移进程在跑，确认没有卡死的实例

### 1.5 模型调用大量超时 / 429

看日志：

```bash
docker compose -f docker-compose.prod.yml logs app | grep 'resilience.retry'
```

- 全部超时 → 检查出口网络 / 供应商状态
- 大量 429 → 触发了上游限流，降低并发或升级配额
- 用户侧看到 429 + `Retry-After` → 是我们的限流在起作用，正常

### 1.6 事件循环延迟告警（`event_loop.ok=false`）

说明有同步代码阻塞了主线程。常见原因：

- 大文件同步读写（应改流式/异步）
- JSON.parse 巨大对象
- 正则灾难性回溯

排查：看 p99 出现的时间点，对照当时的慢查询日志（`db.slow_query`）。

---

## 2. 回滚

### 应用

```bash
# 本地 compose
docker compose -f docker-compose.prod.yml up -d --build

# Render：Deploys → 选上一个成功版本 → Redeploy
```

### 数据库

**迁移不回滚，只补偿。**

- 已执行的迁移不允许修改（checksum 会拦）
- 出问题写 `003_fix_xxx.sql` 做修正
- 破坏性变更必须分三步走：先加新列 → 双写/切读 → 再删旧列

---

## 3. 日志与指标

| 项 | 位置 |
|----|------|
| 应用日志 | stdout（JSON），平台日志面板 |
| 请求追踪 | 响应头 `X-Request-Id`，日志字段 `requestId` |
| 慢查询 | 日志 `msg=db.slow_query`（>200ms） |
| 重试 | 日志 `msg=resilience.retry` |
| 限流 | 响应 429 + `Retry-After` |
| 成本 | `/api/monitor/stats`（需登录） |

---

## 4. 发布检查清单

发布前：

- [ ] CI 绿（test + eval:ci + build）
- [ ] 新迁移已在预发库跑过
- [ ] 环境变量已配置（尤其是新加的）
- [ ] 回滚方案明确（上一个镜像 tag / 上一个 Deploy）

发布后：

- [ ] `/health/live` 200
- [ ] `/health/ready` 200
- [ ] 关键链路手工验证一次（注册/登录/发一条消息）
- [ ] 观察 10 分钟错误率与 P95 延迟

---

## 5. 值班三问（每次故障后写进复盘）

1. 怎么发现的？（监控 / 用户报障 / 自己看到）
2. 根因是什么？（不要停在「重启好了」）
3. 怎么防止再次发生？（加监控 / 加测试 / 改设计）
