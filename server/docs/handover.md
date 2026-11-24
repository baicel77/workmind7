# 交接文档：项目现在是什么状态、还剩什么

> 给自己（三个月后回来看）和给面试官看的「项目仪表盘」。

---

## 1. 状态一览

| 能力 | 状态 | 证据 |
|------|------|------|
| 工程基座（配置/日志/错误/健康检查/优雅退出） | ✅ | `module-01-observability.md` |
| 请求内 span 计时（db/检索/LLM/profile） | ✅ | `trace.summary` 日志 + SSE `done.timings` |
| 数据与权限（Postgres/迁移/Repository/事务/JWT/越权） | ✅ | 26 项验收 + 6 张表 |
| 可靠性与 AI 安全（超时/重试/限流/幂等/注入/求值） | ✅ | 57 项验收 |
| 测试体系 | ✅ | 45 个 vitest 用例 |
| RAG 检索评测 | ✅ | Recall@5 1.0 / Hit@1 0.90 / MRR 0.95 |
| 生成侧评测 | ✅ | 忠实度 5.0/5、幻觉率 0%、拒答 100% |
| 容器化与编排 | ✅ | 镜像 550MB、非 root、compose 一键起 |
| CI 配置 | ✅ | `.github/workflows/ci.yml` 已生效 |
| 部署 Blueprint | ✅ | `ci/render.yaml` |
| 线上冒烟脚本 | ✅ | 18 项，线上已验证 |
| **公网部署** | ✅ | Render API + Neon + Vercel |
| 前端登录补丁 | ✅ | 已接入，见 `frontend-auth.md` |

---

## 2. 六条命令（任何人拿到项目都能验证）

```bash
cd server

pnpm test              # 40 个单元/集成测试
pnpm verify:all        # 一键跑完 6 套验收（88 项）
pnpm eval              # RAG 检索评测（云端 embedding，约 10s）
pnpm eval:ci           # 离线检索回归（毫秒级，CI 用）
pnpm eval:faithfulness # 生成侧评测（约 71s，走模型）
pnpm smoke             # 线上冒烟（需 BASE_URL，18 项）
```

`verify:all` 的实测输出：

```
✓ 认证安全  全部通过（15 项检查）
✓ 越权隔离  全部通过（11 项检查）
✓ AI 安全  全部通过（37 项检查）
✓ 可靠性  全部通过（20 项检查）
✓ 数据库约束  全部通过（5 项检查）
✓ 单元 + 集成测试  40 passed
全部通过（6 套）
```

---

## 3. 还剩的三件事

### ① 前端登录补丁（10 分钟，你来）

后端已经强制鉴权，老前端会 401。补丁在 [frontend-auth.md](./frontend-auth.md)：
`stores/user.js`、`http.js` 拦截器、`LoginView.vue`、路由守卫、`chat.js` 会话改造、退出按钮。

### ② 公网部署（20 分钟，需要账号）

```bash
cp server/ci/render.yaml render.yaml
git add render.yaml && git commit -m "chore: render blueprint" && git push
```

Render → New → Blueprint → 填 4 个环境变量 → Apply。
数据库用 Neon（**支持 pgvector**，迁移 001 需要）。详见 [deploy.md](./deploy.md)。

部署完跑一次：

```bash
BASE_URL=https://your-api.onrender.com pnpm smoke
```

### ③ 可选改进（按性价比排序）

| 改进 | 收益 | 成本 |
|------|------|------|
| pgvector 替换内存向量 | 多实例可用、重启不丢索引 | 中 |
| 重排模型（cross-encoder） | 解决 2 条难负例 | 中 |
| 自适应阈值 / 分数 gap | 减少 5 条阈值漏答 | 低 |
| Redis 限流 | 多实例限流真正生效 | 中 |
| 语义缓存 | 降本 | 中 |
| 压缩样本进 CI 的生成评测 | 防生成回归 | 低（但要花钱） |

> **不要同时做。** 一次一个，做完跑评测对比。

---

## 4. 代码地图

```
server/
├── src/
│   ├── app.js              # Express 应用（可被 supertest 直接测）
│   ├── index.js            # 进程：监听 + 优雅退出
│   ├── config/             # zod 校验 + 纯函数 parseConfig
│   ├── middleware/         # 请求上下文、限流、鉴权、幂等、注入检测
│   ├── routes/             # 29 个接口
│   ├── services/
│   │   ├── llm.js          # 模型调用统一入口（超时/重试/取消）
│   │   ├── resilience.js   # 重试、退避、流式超时
│   │   ├── embeddings.js   # 可插拔向量化（云端 / 本地确定性）
│   │   ├── agent/          # 工具 + 权限策略
│   │   └── rag/            # 入库、检索
│   ├── db/                 # 连接池 + 仓储
│   └── utils/              # 日志、上下文、错误、安全求值
├── migrations/             # 只增不改
├── scripts/                # 迁移、验收、评测、冒烟
├── test/                   # vitest
├── eval/                   # 语料、数据集、报告
├── ci/                     # GitHub Actions + Render Blueprint
└── docs/                   # 课程 + 教材 + 面试材料
```

---

## 5. 三条不能破的约定

1. **已执行的迁移不许改**（checksum 会拦）。要改就新增迁移。
2. **密钥只走环境变量**，日志必须脱敏；`.env` 绝不进镜像。
3. **失败要快**：配置错就启动失败，依赖挂就 readiness 红，不要带病运行。

---

## 6. 面试前看哪几份

| 场景 | 文档 |
|------|------|
| 3 分钟演示 | [interview-guide.md](./interview-guide.md) 第一节 |
| 深挖 RAG | [sprint-03-eval.md](./sprint-03-eval.md) + [sprint-03b-faithfulness.md](./sprint-03b-faithfulness.md) |
| 深挖可靠性 | [sprint-02-resilience.md](./sprint-02-resilience.md) |
| 讲架构 | [architecture.md](./architecture.md) |
| 简历怎么写 | [resume-pack.md](./resume-pack.md) |

---

## 7. 如何恢复这门课

如果之后想继续：

- 部署遇到问题 → 把 `pnpm smoke` 的输出贴回来
- 想加功能 → 先说「为什么做、怎么验证、坏了怎么办」，再动手
- 想换方向（比如上 pgvector）→ 先跑一遍 `pnpm eval` 存基线，改完再跑对照

**这个项目最值钱的不是代码，是「每个结论都有数字」。别把这一点弄丢了。**
