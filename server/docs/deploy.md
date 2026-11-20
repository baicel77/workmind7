# 部署指南（免费额度版）

> 目标：10 分钟内把 API 部署到公网，并且能验证「数据不丢、健康检查正常、迁移可重复」。

---

## 0. 先做本地验证（必做）

部署到云上之前，先在本地把生产镜像跑通。**本地跑不通，云上一定跑不通，而且排查成本高 10 倍。**

```bash
cd server

# 1. 准备生产环境变量
cp .env.prod.example .env.prod.local
# 编辑 .env.prod.local，至少填：POSTGRES_PASSWORD、JWT_SECRET、DEEPSEEK_API_KEY

# 2. 构建 + 启动（db + migrate + app）
docker compose -f docker-compose.prod.yml --env-file .env.prod.local up -d --build

# 3. 看迁移是否成功
docker compose -f docker-compose.prod.yml --env-file .env.prod.local logs migrate

# 4. 健康检查（如果 APP_PORT 改成 3100，这里也换成 3100）
curl -s localhost:3100/health/ready

# 5. 注册 + 调接口
curl -s -X POST localhost:3100/api/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"demo@example.com","password":"Passw0rd2024"}'
```

**验收标准**：
- `migrate` 日志出现 `✓ 001_init 完成` 和 `✓ 002_idempotency 完成`
- `/health/ready` 返回 200，且 `checks` 里有 `postgres`
- 重启 app 容器后，注册的用户还在（`docker compose restart app` 再查）

---

## 1. 云上架构怎么选

推荐组合：**App 跑 Render（Docker），数据库用 Neon（免费 Postgres）**。

为什么不用平台自带数据库？
因为迁移 001 里有 `CREATE EXTENSION vector`（为后续 pgvector 检索预留）。
Neon 免费版支持 pgvector；部分平台的免费 Postgres 不支持，会在迁移阶段直接失败。

| 组件 | 选型 | 免费额度 | 说明 |
|------|------|----------|------|
| API | Render Web Service (Docker) | 750 小时/月 | 闲置会休眠，冷启动约 30s |
| DB | Neon Postgres | 0.5GB 存储 | 支持 pgvector |
| 前端 | Vercel / Netlify | 充足 | 注意把 API 地址配成 Render 的域名 |

> 备选：Fly.io（`fly launch` + `fly postgres`）、Railway（模板化，但免费额度经常调整）。

---

## 2. 步骤

### 2.1 创建数据库（Neon）

1. 注册 neon.tech → New Project → 区域选 Singapore（离你近）
2. 复制连接串，形如：
   `postgresql://user:pass@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`
3. **注意 `sslmode=require` 不能丢**，否则连接会被拒绝

先在本地用它跑一次迁移，确认扩展能建：

```bash
cd server
DATABASE_URL='postgresql://...?sslmode=require' pnpm migrate
```

> 如果这里报 `extension "vector" is not available`，说明该库不支持 pgvector，
> 换 Neon 或改用支持该扩展的库（Supabase 也可以）。

### 2.2 部署 API（Render）

**方式 A：Blueprint 一键创建（推荐）**

```bash
# 在仓库根目录
cp server/ci/render.yaml render.yaml
git add render.yaml && git commit -m "chore: add render blueprint" && git push
```

然后 Render → **New → Blueprint** → 选仓库 → Apply。
它会自动创建 Web Service，并提示你填四个值：`DATABASE_URL`、`DEEPSEEK_API_KEY`、`ZHIPU_API_KEY`、`ALLOWED_ORIGINS`。
`JWT_SECRET` 由 Render 自动生成，不用手填。

**方式 B：手动创建**

1. 把代码推到 GitHub（`server/` 在仓库里）
2. Render → New → Web Service → 选仓库
3. 配置：
   - **Runtime**: Docker
   - **Dockerfile Path**: `server/Dockerfile`
   - **Docker Context**: `server`
   - **Health Check Path**: `/health/ready`
4. 环境变量（Environment）：

```
NODE_ENV=production
PORT=3000
DATABASE_URL=<Neon 连接串，带 sslmode=require>
JWT_SECRET=<openssl rand -hex 32>
DEEPSEEK_API_KEY=<你的 key>
ZHIPU_API_KEY=<你的 key>
EMBEDDING_PROVIDER=zhipu
ALLOWED_ORIGINS=https://<你的前端域名>
LOG_LEVEL=info
```

5. Create → 等构建完成

> **迁移怎么办？**
>
> Blueprint 里已经配了：
>
> ```yaml
> dockerCommand: sh -c "node scripts/migrate.mjs && exec node src/index.js"
> ```
>
> 容器启动时**先迁移，成功后才启动应用**。
>
> 如果是手动创建服务，把 **Docker Command** 填成上面这行。
>
> - 多实例部署时，迁移脚本里的 advisory lock 会串行化
> - 迁移失败 → 应用不启动 → 看 Render 的 Logs
>
> 也可以在本地手动跑一次：
>
> ```bash
> DATABASE_URL='<Neon 连接串>' pnpm migrate
> ```

### 2.3 前端

前端补丁见 [frontend-auth.md](./frontend-auth.md)。

**Vercel 配置：**

| 项 | 值 |
|----|-----|
| Root Directory | `frontend` |
| Build Command | `pnpm build` |
| Output Directory | `dist` |
| 环境变量 | `VITE_API_BASE_URL=https://workmind-api.onrender.com/api` |

> 代码已支持这个变量：`frontend/src/utils/http.js` 会用它作为 API 基地址；
> 不填时默认 `/api`，走本地 vite proxy。

**Render 的 CORS：**

```bash
ALLOWED_ORIGINS=https://your-app.vercel.app
```

- 多个域名用逗号分隔
- **不要用 `*`**
- 改完环境变量要重新部署
- Vercel 改完 `VITE_API_BASE_URL` 也要重新构建

---

### 2.4 线上冒烟（18 项自动检查）

部署完成后，用一条命令跑完上线验收：

```bash
cd server

# 免费实例会休眠，先唤醒（否则第一次请求可能超过 15s 超时）
curl -s https://workmind-api.onrender.com/health/live

BASE_URL=https://workmind-api.onrender.com pnpm smoke
```

覆盖：健康检查、错误契约、注册/登录、401/404、越权隔离、幂等重放。

```
✓ 存活探针 200
✓ 就绪探针 200 + 数据库依赖正常
✓ 未知路由 404 / 错误体含 requestId
✓ 未登录 401
✓ 注册 201 / 登录 200 / 密码错误 401
✓ B 读 A 的会话 → 404
✓ 幂等：重放返回同一 id
上线验收全部通过（18 项检查）
```

> 线上跑会留下两个 `@test.local` 账号，不影响使用；介意的话在数据库里删掉。

---

## 3. 上线验收清单

- [ ] `GET /health/live` → 200
- [ ] `GET /health/ready` → 200，`checks.postgres.ok = true`
- [ ] 注册 → 登录 → 带 token 访问 `/api/auth/me` → 200
- [ ] 不带 token 访问 `/api/chat/conversations` → 401
- [ ] 用别人的 token 读我的会话 → 404
- [ ] 平台重启实例后，数据还在
- [ ] 日志里能看到结构化 JSON，且没有密钥
- [ ] 429 时响应带 `Retry-After`

---

## 4. 回滚

1. **应用回滚**：Render → Deploys → 选上一个成功的 Deploy → Redeploy
2. **数据库回滚**：迁移是「只增不改」的。已执行的迁移不要改，出问题就写一个新的补偿迁移
3. **配置回滚**：环境变量在 Render 有历史记录，改回去重新部署即可

> 记住：**回滚应用不会回滚数据库**。所以迁移必须向后兼容（先加列、再切代码、最后删旧列）。

---

## 5. 成本与限制（要能跟面试官讲）

| 项 | 现状 | 生产建议 |
|----|------|----------|
| 应用实例 | 免费版闲置休眠，冷启动 30s | 至少 1 个常驻实例 + 健康检查 |
| 数据库连接 | Render 免费实例连 Neon，需 SSL | 连接池 + `sslmode=require` |
| 上传文件 | 容器本地卷 | 换对象存储（S3/OSS），多实例共享 |
| 向量检索 | 进程内存 | 换 pgvector 或托管向量库 |
| 限流 | 进程内计数 | Redis 原子计数（多实例） |
| 日志 | stdout | 接 Loki/CloudWatch |

这些「当前限制」写进 README，比藏着强——面试官问「你怎么上生产」，你有清晰的演进路线。
