# WorkMind AI · 智能办公 Agent 平台

> 📌 **这个是模板**：复制到仓库根目录作为 `README.md` 后，下面的相对链接才有效。
> `cp server/docs/README-template.md README.md`

> 多用户 AI 办公平台：智能对话、RAG 知识库、任务 Agent、内容工作流、ERP 审批。
> 后端已完成工程化改造：权限隔离、可靠性、检索评测、容器化交付。

---

## 亮点（都有数字支撑）

| 能力 | 结果 |
|------|------|
| RAG 检索评测 | 30 条评测集，Recall@5 **1.0**、Hit@1 **0.90**、MRR **0.95** |
| 拒答能力 | 阈值校准 0.3 → 0.53，不可回答题正确拒答 **10/10** |
| 生成质量 | 忠实度 **5.0/5**、幻觉率 **0%**（LLM-as-Judge，含评判器自检） |
| 参数选型 | chunk 300 vs 500 对照实验，量化精度/召回权衡 |
| 测试 | **45** 个 vitest 用例 + **88** 项脚本验收 |
| 安全 | 注入三层防御、工具权限最小化、移除 eval |
| 交付 | 多阶段镜像 **550MB**、非 root、compose 一键起 |
| 线上 | Render API + Neon + Vercel，18 项冒烟通过 |

---

## 架构

```mermaid
flowchart LR
    FE[Vue3 SPA] -->|Bearer| API[Express]
    API --> AUTH[requireAuth]
    API --> RT[Routes]
    RT --> SVC[Services]
    SVC --> RES[可靠性层<br/>超时/重试/取消/限流]
    RES --> LLM[DeepSeek]
    SVC --> EMB[智谱 embedding]
    SVC --> DB[(PostgreSQL)]
```

详细设计：[docs/architecture.md](docs/architecture.md)

---

## 快速开始

```bash
cd server

# 1. 依赖
pnpm install

# 2. 环境变量
cp .env.example .env
# 填写 DEEPSEEK_API_KEY、JWT_SECRET（openssl rand -hex 32）

# 3. 数据库
pnpm db:up
pnpm migrate

# 4. 启动
pnpm dev
```

前端：

```bash
cd frontend
pnpm install
pnpm dev
```

> 后端已强制鉴权，前端需要先应用 [docs/frontend-auth.md](docs/frontend-auth.md) 的登录补丁。

---

## 评测

```bash
pnpm eval        # 云端 embedding，真实指标（约 10s）
pnpm eval:ci     # 本地确定性 embedding，CI 用（毫秒级）
```

当前基线（`eval/reports/latest.md`）：

| 指标 | 数值 |
|------|------|
| Recall@5 | 1.0 |
| Hit@1 | 0.90 |
| MRR@5 | 0.95 |
| 校准阈值 | 0.53（综合准确率 0.833） |
| 不可回答题正确拒答 | 10/10 |

---

## 质量门禁

```bash
pnpm test              # 45 个用例
pnpm verify:db         # 迁移/约束/事务（5 项）
pnpm verify:auth       # 认证安全（15 项）
pnpm verify:authz      # 越权隔离（11 项）
pnpm verify:resilience # 超时/重试/限流/上传（20 项）
pnpm verify:security   # 幂等/注入/工具权限/求值（37 项）
```

CI 流水线见 [ci/ci.yml](ci/ci.yml)（需复制到仓库根 `.github/workflows/`）。

---

## 部署

```bash
cd server
cp .env.prod.example .env.prod.local
docker compose -f docker-compose.prod.yml --env-file .env.prod.local up -d --build
```

步骤与平台选择：[docs/deploy.md](docs/deploy.md)（含 Render Blueprint 一键创建）
线上验收：`BASE_URL=https://your-api.onrender.com pnpm smoke`（18 项检查）
出问题先看：[docs/runbook.md](docs/runbook.md)

---

## 文档

| 文档 | 内容 |
|------|------|
| [课程路线](docs/COURSE.md) | 四个冲刺的学习路径 |
| [架构说明](docs/architecture.md) | 数据流、失败路径、部署拓扑 |
| [工程基座](docs/module-01-observability.md) | 配置/日志/错误/健康检查/优雅退出 |
| [数据与鉴权](docs/sprint-01-postgres.md) | 迁移、事务、Repository、JWT、越权 |
| [可靠性](docs/sprint-02-resilience.md) | 超时、重试、取消、限流 |
| [AI 安全](docs/sprint-02-security.md) | 幂等、注入防御、工具权限、安全求值 |
| [质量与评测](docs/sprint-03-eval.md) | 测试体系、评测集、指标、对照实验 |
| [生成侧评测](docs/sprint-03b-faithfulness.md) | LLM-as-Judge、评判器自检、幻觉分析 |
| [交付上线](docs/sprint-04-delivery.md) | 镜像、编排、CI、回滚 |
| [面试指南](docs/interview-guide.md) | 演示脚本、深挖讲稿、20 问 |

---

## 已知边界（演进路线）

| 项 | 现在 | 下一步 |
|----|------|--------|
| 向量检索 | 进程内存 | pgvector |
| 限流 | 进程内计数 | Redis 原子计数 |
| 会话缓存 | 已禁用精确缓存 | 语义缓存 |
| 文件存储 | 容器卷 | 对象存储 |
| 生成侧评测 | 已完成（人工门禁，未进 CI） | 压缩样本后进 CI |

> 这些不是遗漏，是**按顺序做**。知道系统在哪里会坏，比假装它不会坏更重要。
