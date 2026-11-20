# 冲刺 4 · 交付上线（设计笔记版）

> 📌 这是密度较高的设计笔记版，适合复习和面试前速查。
> 第一次学请读零基础版：[sprint-04-delivery.md](./sprint-04-delivery.md)。

> 前三个冲刺让项目「对、稳、有证据」。这一课让它**能被别人用起来**。
> 交付能力的核心不是会敲 `docker build`，而是知道**每一步失败会怎样、怎么回滚**。

---

## 0. 「能跑」和「能交付」差什么

| 能跑 | 能交付 |
|------|--------|
| `node src/index.js` | 镜像可复现构建 |
| 手动建库、手动执行 SQL | 迁移是独立的、可重复的任务 |
| 本地 `.env` | 密钥由平台注入，不进镜像 |
| 出问题看终端 | 结构化日志 + 健康检查 + Runbook |
| 改坏了重新拉代码 | 能回滚到上一个版本 |

---

## 1. 多阶段构建：镜像里不该有什么

```dockerfile
FROM node:24-alpine AS deps
RUN npm install -g pnpm@11.5.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

FROM node:24-alpine AS runtime
RUN addgroup -S app && adduser -S app -G app ...
COPY --from=deps /app/node_modules ./node_modules
COPY src ./src
USER app
```

四个决定：

**① `--prod`：不装 devDependencies**
测试框架、`pino-pretty`、supertest 都不该上线。镜像更小，攻击面更小。

**② `--frozen-lockfile`：lockfile 和 package.json 不一致就失败**
防止「本地能装、CI 装出另一个版本」这种最恶心的问题。

**③ 非 root 用户**
容器逃逸后的影响面小一个数量级。`USER app` 之后，进程连 `/app` 之外都写不了。

**④ `.dockerignore`**
`node_modules`、`.env`、`uploads`、`test`、`docs` 全部排除。尤其是 `.env`——**密钥绝不能进镜像层**，进了就删不掉（镜像层是只读的，`docker history` 能翻出来）。

### 实测结果

```
镜像大小：550MB
运行用户：uid=100(app) gid=101(app)
devDependencies：无（vitest / supertest / pino-pretty 都不在）
镜像内文件：migrations node_modules package.json scripts src uploads
```

> 550MB 里大头是 `@langchain/*` + `chromadb` SDK。还能再优化（`pnpm deploy` 只带实际用到的依赖），但收益不大——先把「不含密钥、非 root、可复现」做对。

**踩过的坑**：pnpm 11 在容器里报 `ERR_PNPM_IGNORED_BUILDS`，因为 `protobufjs` 有构建脚本被忽略。
本地没报是因为 `pnpm-workspace.yaml` 里有 `allowBuilds` 配置——**这个文件也必须 COPY 进镜像**。

---

## 2. 迁移必须是独立任务

```yaml
migrate:
  restart: "no"
  command: ["node", "scripts/migrate.mjs"]
  depends_on:
    db: { condition: service_healthy }

app:
  depends_on:
    migrate: { condition: service_completed_successfully }
```

三个「为什么」：

**① 为什么不塞进应用启动逻辑？**
多实例滚动发布时，每个实例启动都会执行迁移 → 冲突。虽然我们用了 advisory lock 兜底，但「让迁移只由一个角色执行」更可预测。

**② 为什么 `restart: "no"`？**
迁移是一次性任务。如果失败后无限重启，会把数据库锁反复争抢，日志也刷屏。

**③ 为什么用 `service_completed_successfully`？**
比 `sleep 10` 靠谱一万倍。应用要等迁移**成功退出**才启动，不是等一个猜出来的时间。

### 实测

```
db-1       Healthy
migrate-1  Exited (0)
app-1      Up (healthy)
```

---

## 3. CI：四步，每步都有理由

`.github/workflows/ci.yml`（在 [ci/ci.yml](../ci/ci.yml)，需复制到仓库根）：

| 步骤 | 抓什么 |
|------|--------|
| `pnpm install --frozen-lockfile` | 依赖漂移 |
| `pnpm run migrate` | SQL 在干净库上跑不通 |
| `pnpm test` | 逻辑回归、接口契约破坏 |
| `pnpm eval:ci` | 检索质量退化 |
| `docker build` | Dockerfile 坏了 |

**为什么 eval 用 `EMBEDDING_PROVIDER=local`？**
CI 不能依赖第三方 API：网络抖动会误红，供应商升级模型会让指标漂移，还慢还花钱。
本地哈希向量毫秒级、确定性，能抓「检索链路坏了」，抓不了「真实语义质量」——这两件事要分清楚。

---

## 4. 密钥与环境变量

| 规则 | 原因 |
|------|------|
| 密钥只由平台注入 | 不进代码、不进镜像、不进 git |
| `.env` 在 `.dockerignore` 里 | 镜像层删不掉 |
| 启动时校验，失败就退出 | 带病启动比启动失败更难查 |
| 日志脱敏 | `sk-t****ld`，已在生产日志里验证 |

生产日志实测：

```json
{"level":"info","service":"workmind-server","env":"production",
 "database":"postgres://workmind:****@db:5432/workmind",
 "deepseekKey":"sk-t****ld","msg":"server.started"}
```

---

## 5. 部署：为什么选 Render + Neon

| 组件 | 选型 | 原因 |
|------|------|------|
| API | Render（Docker） | 免费额度、支持 Dockerfile、健康检查 |
| DB | Neon | 免费 Postgres，**支持 pgvector 扩展** |
| 前端 | Vercel | 免费、前端友好 |

**关键坑**：迁移 001 里有 `CREATE EXTENSION vector`。部分平台的免费 Postgres 不带这个扩展，迁移会直接失败。
所以数据库选型的第一条不是「便宜」，是「支持我要的扩展」。

完整步骤见 [deploy.md](./deploy.md)。

> ⚠️ 真正部署需要你的云账号和密钥，这一步只能你自己操作。
> 本地全套已经验证通过（构建、迁移、启动、重启不丢数据），云上照做即可。

---

## 6. 回滚：应用能回滚，数据库不能

| 对象 | 回滚方式 |
|------|----------|
| 应用 | 重新部署上一个镜像 / Render 选上一个 Deploy |
| 配置 | 环境变量改回去，重新部署 |
| **数据库** | **不能回滚，只能补偿** |

为什么数据库不能回滚？
因为迁移是「只增不改」的。你已经把 `NOT NULL` 加上了、把列删了，回滚脚本要处理的数据情况是无穷的。

正确做法是**向后兼容的三步走**：

1. 先加新列（可空），双写
2. 代码切读新列
3. 确认无误后再删旧列

> 面试话术：**「应用可以回滚，数据库只能前进。所以破坏性变更必须拆成三次发布。」**

---

## 7. 当前限制与演进路线（要能讲）

| 项 | 现在 | 上生产要改成 |
|----|------|--------------|
| 向量检索 | 进程内存 | pgvector / 托管向量库 |
| 会话与缓存 | Postgres + 进程内 | Redis（多实例共享） |
| 限流 | 进程内计数 | Redis 原子计数 |
| 上传文件 | 容器卷 | 对象存储（S3/OSS） |
| 可观测 | stdout JSON | Loki / CloudWatch + 告警 |
| 部署 | 单实例 | 滚动发布 + 健康检查摘流 |

**这些不是「没做完」，是「按顺序做」。** 面试时把演进路线讲清楚，比假装全都做了强。

---

## 8. 面试话术

**Q：你的镜像怎么构建的？**
> 多阶段：deps 阶段用 frozen-lockfile 只装生产依赖，runtime 阶段只拷 node_modules、src、migrations，非 root 用户运行。`.dockerignore` 排除 .env 和测试文件，保证密钥不进镜像层。镜像 550MB。

**Q：数据库迁移怎么发布？**
> 独立的一次性任务，不是塞在应用启动里。compose 里用 `service_completed_successfully` 保证迁移成功才启动应用。多实例场景靠 advisory lock 串行化，迁移表记录版本 + checksum，已执行的不能改。

**Q：发布出问题怎么回滚？**
> 应用直接重新部署上一个镜像。数据库不回滚，只做补偿迁移——破坏性变更拆成「加列 → 双写 → 切读 → 删列」多次发布。

**Q：CI 都跑什么？**
> 依赖安装（冻结 lockfile）、干净库上跑迁移、单元+集成测试、离线 RAG 回归、构建镜像。五个关卡，任何一步失败都不允许合并（流程约定，靠 branch protection 强制）。

---

## 9. 练习

1. 把 `DB_POOL_MAX` 设成 100，起 3 个 app 实例，观察数据库连接数（`pg_stat_activity`）——理解「连接池不是越大越好」。
2. 把 `app` 服务的 healthcheck 改成 `/health/live`，停掉数据库，观察容器是否会被反复重启（这是错误示范）。
3. 给 `migrate` 服务加一个故意失败的迁移，确认 `app` 不会启动。
4. **思考题**：如果要在不停止服务的情况下加一个 `NOT NULL` 列，你会分几步？每步的 SQL 是什么？

---

## 10. 自测

- [ ] 为什么镜像里不能有 `.env`？
- [ ] `--frozen-lockfile` 防的是什么？
- [ ] 为什么迁移要独立成任务？
- [ ] `service_completed_successfully` 和 `service_started` 的区别？
- [ ] 为什么应用能回滚、数据库不能？
- [ ] 非 root 运行解决了什么问题？
- [ ] CI 里评测为什么用本地 embedding？
- [ ] 当前架构上生产还缺哪三样？

---

## 11. 冲刺 4 收口

| 能力 | 状态 |
|---|---|
| 多阶段 Dockerfile（550MB、非 root、无 devDeps） | ✅ 已验证 |
| compose 一键起（db + migrate + app） | ✅ 已验证 |
| 迁移作为独立任务 | ✅ |
| 健康检查接入容器 | ✅ |
| 重启不丢数据 | ✅ 已验证 |
| CI 流水线配置 | ✅（需复制到仓库根） |
| 部署指南 + Runbook | ✅ |
| 公网部署 | ⏳ 需要你的云账号 |

**四个冲刺全部完成。** 下一课是最后一件事：把这一切变成简历上能扛住追问的 4 条 bullet。
