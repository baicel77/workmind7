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

你会用到 4 个网站：

| 网站 | 干什么 | 现在有账号吗 |
|------|--------|--------------|
| GitHub | 存代码 | ✅ 已有 |
| **Neon** | 托管 PostgreSQL | ❌ 要注册 |
| **Render** | 跑 API（Docker） | ❌ 要注册（可用 GitHub 登录） |
| **Vercel** | 跑前端 | ❌ 要注册（可用 GitHub 登录） |

建议顺序：**Neon → 本地验证迁移 → Render → Vercel → 冒烟**。

---

### 2.1 创建数据库（Neon）

#### 2.1.1 注册

1. 打开 https://neon.tech
2. 点 **Sign up**
3. 选 **Continue with GitHub**（最省事）
4. 授权后进入 Console

> Neon 是独立公司，不是 Render 的一部分；数据库和 API 分开选，是为了 pgvector 扩展。

#### 2.1.2 新建项目

登录后：

1. 点 **New Project**（或 **Create project**）
2. 填写：

| 项 | 建议值 |
|----|--------|
| Project name | `workmind` |
| Postgres version | 17（默认即可） |
| Region | **AWS ap-southeast-1**（Singapore，离你近） |

3. 点 **Create**

创建完成后，Neon 会给你一个默认数据库：

```
数据库名：neondb
用户：neondb_owner
```

#### 2.1.3 复制连接串

在项目首页找 **Connect** 按钮（也可能叫 **Connection string**）。

弹窗里选：

| 项 | 值 |
|----|-----|
| Branch | `main` |
| Database | `neondb` |
| Role | `neondb_owner` |
| Connection pooling | 先关掉（用 Direct） |

复制出来长这样：

```
postgresql://neondb_owner:你的密码@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
```

**三个注意：**

1. **`sslmode=require` 不能丢**，否则连接会被拒绝
2. 密码里如果有 `@ : / #`，需要 URL 编码；Neon 生成的密码通常是字母数字
3. 这个串等于数据库密码，**不要提交到 git、不要发群里**

> 迁移用 **Direct** 连接；应用可以用同一个，也可以之后换 Pooled（主机名里带 `-pooler`）。

#### 2.1.4 本地验证迁移（关键）

先确认 Neon 上能建 pgvector 扩展。

```bash
cd server

DATABASE_URL='postgresql://neondb_owner:密码@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require'   pnpm migrate
```

预期输出：

```
✓ 001_init 完成
✓ 002_idempotency 完成
```

**如果报错：**

| 报错 | 原因 | 解决 |
|------|------|------|
| `extension "vector" is not available` | 该库不支持 pgvector | 换 Neon 项目 / 用 SQL Editor 手动 `CREATE EXTENSION vector;` |
| `password authentication failed` | 密码错 / 复制不完整 | 回 Neon 重新复制 |
| `getaddrinfo ENOTFOUND ...neon.tech` | 系统 DNS 解析不了 Neon | 把 DNS 改成 `8.8.8.8`，刷新缓存（见下方） |
| `self-signed certificate` | SSL 参数问题 | 确认带 `?sslmode=require` |

> **迁移显示「已执行，跳过」，但 Neon 的 Tables 是空的？**
>
> 说明 `DATABASE_URL` 没传进去，`pnpm migrate` 用的是 `server/.env` 里的本地库。
>
> 正确写法是**把 URL 作为环境变量**放在命令前面：
>
> ```bash
> DATABASE_URL='postgresql://...' pnpm migrate
> ```
>
> 不要单独粘一行 URL。

> **DNS 报 `SERVFAIL` / `ENOTFOUND`？**
>
> macOS 的系统 DNS 可能解析不了 `*.neon.tech`。
>
> 1. 系统设置 → 网络 → Wi-Fi → 详细信息 → DNS
> 2. 删除现有 DNS，添加 `8.8.8.8` 和 `8.8.4.4`
> 3. 刷新缓存：
>
> ```bash
> sudo dscacheutil -flushcache
> sudo killall -HUP mDNSResponder
> ```
>
> 4. 验证：
>
> ```bash
> nslookup neon.tech
> ```

迁移成功后，Neon 的 **Tables** 里应该能看到：

```
users
conversations
messages
idempotency_keys
schema_migrations
...
```

#### 2.1.5 把连接串存好

放到密码管理器，或本地 `.env.prod.local`（已 gitignore）。

Render 部署时还要再填一次。

---

### 2.2 部署 API（Render）

#### 2.2.1 注册

1. 打开 https://render.com
2. 点 **Get Started**
3. 选 **GitHub** 登录
4. 授权 Render 读取你的仓库

#### 2.2.2 用 Blueprint 创建（推荐）

1. 登录后点右上角 **New +**
2. 选 **Blueprint**
3. 第一次会让你 **Connect GitHub**：
   - 选 **Configure account**
   - 授权仓库 `baicel77/workmind7`
4. 回到 Render，选择仓库 `workmind7`
5. **Branch 选 `feat/cy-workmind7`**（不要选 main）
6. 点 **Apply** / **Create**

Render 会读取仓库根目录的 `render.yaml`，自动创建 Web Service。

接着它会让你填环境变量（见 2.2.4）。

#### 2.2.3 手动创建（Blueprint 不让选分支时）

| 项 | 值 |
|----|-----|
| Type | Web Service |
| Repository | `baicel77/workmind7` |
| Branch | `feat/cy-workmind7` |
| Runtime | Docker |
| Dockerfile Path | `server/Dockerfile` |
| Docker Context | `server` |
| Health Check Path | `/health/ready` |
| Docker Command | `/app/scripts/start.sh` |
| Plan | Free |

> **多实例会冲突吗？**
>
> 当前 `plan: free` 是**单实例**，启动脚本只跑一次，不会冲突。
>
> 如果以后扩容到多实例：
>
> - `migrate.mjs` 用 PostgreSQL **advisory lock**，只有一个实例能执行迁移，其余等待
> - 但锁只保证「不并发写」，不解决「迁移失败导致所有新实例起不来」
> - 滚动发布时旧实例还在跑，迁移必须**向后兼容**
>
> 更规范的做法：把迁移拆成独立 Job / pre-deploy，应用启动只做检查。
>
> **单实例 + 锁是当前简化；多实例要独立迁移任务。**

#### 2.2.4 填环境变量

| 变量 | 值 |
|------|-----|
| `DATABASE_URL` | 2.1.3 复制的 Neon 连接串 |
| `JWT_SECRET` | Blueprint 自动生成；手动则 `openssl rand -hex 32` |
| `DEEPSEEK_API_KEY` | 你的 DeepSeek key |
| `ZHIPU_API_KEY` | 你的智谱 key（RAG 用） |
| `EMBEDDING_PROVIDER` | `zhipu` |
| `ALLOWED_ORIGINS` | 先填 `http://localhost:5173`，前端上线后改 |
| `NODE_ENV` | `production` |
| `PORT` | `3000` |
| `LOG_LEVEL` | `info` |

#### 2.2.5 看构建日志

点进服务 → **Logs**，重点看：

```
✓ 001_init 完成
✓ 002_idempotency 完成
server.started
```

如果迁移失败，应用不会启动。

构建完成后，页面顶部会给一个 URL：

```
https://workmind-api.onrender.com
```

#### 2.2.6 先验证健康检查

```bash
curl -s https://workmind-api.onrender.com/health/live
# {"status":"alive"}

curl -s https://workmind-api.onrender.com/health/ready
# {"status":"ready","checks":[{"name":"postgres","ok":true},...]}
```

> 免费实例会休眠，第一次请求可能要等 30 秒。

---

### 2.3 部署前端（Vercel）

#### 2.3.1 导入项目

1. 打开 https://vercel.com
2. 用 GitHub 登录
3. **Add New → Project**
4. 选仓库 `workmind7`
5. 配置：

| 项 | 值 |
|----|-----|
| Framework Preset | Vite |
| Root Directory | `frontend` |
| Build Command | `pnpm build` |
| Output Directory | `dist` |

#### 2.3.2 填 API 地址

在 **Environment Variables** 加：

```
VITE_API_BASE_URL=https://workmind-api.onrender.com/api
```

点 **Deploy**。

部署完成后，Vercel 给你一个域名：

```
https://workmind7-xxx.vercel.app
```

#### 2.3.3 回到 Render 改 CORS

把 Vercel 域名填进 Render 的 `ALLOWED_ORIGINS`：

```
ALLOWED_ORIGINS=https://workmind7-xxx.vercel.app
```

- 多个域名用逗号分隔
- **不要用 `*`**
- 改完点 **Save**，Render 会自动重新部署

#### 2.3.4 验证前端

打开 Vercel 域名：

- 能打开登录页
- 注册/登录成功
- 浏览器 Network 里 `/api` 请求打到 `workmind-api.onrender.com`

---

#### 2.3.5 备选：Render 静态站点（国内可访问）

Vercel 的 `*.vercel.app` 在国内可能被重置。换成 Render 静态站点，域名是 `*.onrender.com`，和 API 同一套网络。

| 项 | 值 |
|----|-----|
| Type | Static Site |
| Branch | `feat/cy-workmind7` |
| Root Directory | `frontend` |
| Build Command | `pnpm install --frozen-lockfile && pnpm build` |
| Publish Directory | `dist` |
| 环境变量 | `VITE_API_BASE_URL=https://workmind-api.onrender.com/api` |
| Rewrite | `/*` → `/index.html`（Action: Rewrite） |

> ⚠️ **不要写 `npm install -g pnpm`**：Render 构建环境的 `/usr/lib/node_modules` 是只读的，会报 `EROFS`。
> Render 已经预装 pnpm，直接用即可。

部署完成后，把新域名加进 API 的 `ALLOWED_ORIGINS`：

```bash
ALLOWED_ORIGINS=https://workmind7-frontend.onrender.com,http://localhost:5173
```

### 2.4 线上冒烟（18 项自动检查）

```bash
cd server

# 免费实例会休眠，先唤醒（否则第一次请求可能超过 15s 超时）
curl -s https://workmind-api.onrender.com/health/live

BASE_URL=https://workmind-api.onrender.com pnpm smoke
```

预期最后一行：

```
上线验收全部通过（18 项检查）
```

覆盖：健康检查、错误契约、注册/登录、401/404、越权隔离、幂等重放。

> 线上跑会留下两个 `@test.local` 账号，不影响使用；介意的话在 Neon 的 SQL Editor 里删掉。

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
