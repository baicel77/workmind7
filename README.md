# WorkMind AI · 智能办公 Agent 平台

多用户 AI 办公平台：智能对话、RAG 知识库、任务 Agent、内容工作流、ERP 审批。

在原有 Demo 基础上完成后端工程化改造：**权限隔离、LLM 调用可靠性、RAG 评测体系、容器化交付**。

---

## 在线体验


| 入口       | 地址                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------ |
| 前端       | `https://workmind7-frontend.onrender.com`                                                          |
| API 健康检查 | [https://workmind-api.onrender.com/health/ready](https://workmind-api.onrender.com/health/ready) |


> Render 免费实例会休眠，**首次打开等 30~120 秒**是正常的；先访问 `/health/live` 唤醒。

---

## 亮点（都有数字支撑）


| 能力       | 结果                                                   |
| -------- | ---------------------------------------------------- |
| RAG 检索评测 | 30 条评测集，Recall@5 **1.0**、Hit@1 **0.90**、MRR **0.95** |
| 拒答能力     | 阈值校准 0.3 → 0.53，不可回答题正确拒答 **10/10**                  |
| 生成质量     | 忠实度 **5.0/5**、幻觉率 **0%**（LLM-as-Judge，含评判器自检）        |
| 参数选型     | chunk 300 vs 500 对照实验，量化精度/召回权衡                      |
| 测试       | **45** 个 vitest 用例 + **88** 项脚本验收                    |
| 安全       | 注入三层防御、工具权限最小化、移除 `eval`                             |
| 交付       | 多阶段镜像 **550MB**、非 root、compose 一键起                   |
| 线上       | Render API + Neon + Vercel，18 项冒烟通过                  |


---



## 技术栈


| 层   | 选型                                                        |
| --- | --------------------------------------------------------- |
| 前端  | Vue 3、Vite、Pinia、Vue Router                               |
| 后端  | Node.js 24、Express、PostgreSQL 17（已启用 pgvector，检索当前用内存向量库） |
| AI  | LangChain.js / LangGraph、DeepSeek（对话）、智谱 embedding-3      |
| 交付  | Docker、GitHub Actions、Render、Neon、Vercel                  |


---



## 架构

```mermaid
flowchart LR
    subgraph Client
        FE[Vue3 SPA<br/>Vercel]
    end

    subgraph API[Express · Render Docker]
        MW[中间件<br/>helmet / cors / requestId]
        AUTH[requireAuth<br/>JWT]
        RT[Routes]
        SVC[Services<br/>chat / rag / agent / workflow / erp]
    end

    DB[(Neon PostgreSQL)]
    LLM[DeepSeek]
    EMB[智谱 embedding-3]

    FE -->|HTTPS + Bearer| MW --> AUTH --> RT --> SVC
    SVC --> DB
    SVC --> LLM
    SVC --> EMB
```



更完整的数据流、失败路径、部署拓扑：[server/docs/architecture.md](server/docs/architecture.md)

---



## 项目结构

```text
workmind7/
├── frontend/                 Vue3 + Vite + Pinia
├── server/                   Express + PostgreSQL
│   ├── src/                  路由 / 中间件 / 服务 / 工具
│   ├── migrations/           SQL 迁移（版本 + checksum）
│   ├── test/                 vitest 单元 + 集成测试
│   ├── scripts/              迁移、冒烟、评测、验收脚本
│   ├── docs/                 课程、架构、部署、Runbook
│   └── Dockerfile
├── .github/workflows/ci.yml  CI 流水线
└── render.yaml               Render Blueprint
```

---



## 快速开始



### 后端

```bash
cd server

# 1. 依赖
pnpm install

# 2. 环境变量
cp .env.example .env
# 至少填：DEEPSEEK_API_KEY、JWT_SECRET（openssl rand -hex 32）

# 3. 数据库
pnpm db:up
pnpm migrate

# 4. 启动
pnpm dev
```



### 前端

```bash
cd frontend
pnpm install
pnpm dev
```

打开 [http://localhost:5173，注册/登录即可。](http://localhost:5173，注册/登录即可。)

> 登录页与路由守卫已内置，不需要再打补丁。

---



## 评测

```bash
cd server

pnpm eval               # 云端 embedding，真实指标（约 10s）
pnpm eval:ci            # 本地确定性 embedding，CI 用（毫秒级）
pnpm eval:faithfulness  # 生成侧评测（LLM-as-Judge，约 70s）
```

当前基线（`server/eval/reports/latest.md`）：


| 指标        | 数值                |
| --------- | ----------------- |
| Recall@5  | 1.0               |
| Hit@1     | 0.90              |
| MRR@5     | 0.95              |
| 校准阈值      | 0.53（综合准确率 0.833） |
| 不可回答题正确拒答 | 10/10             |
| 忠实度 / 幻觉率 | 5.0/5，0%          |


---



## 质量门禁

```bash
cd server

pnpm test               # 45 个 vitest 用例
pnpm verify:db          # 迁移 / 约束 / 事务（5 项）
pnpm verify:auth        # 认证安全（15 项）
pnpm verify:authz       # 越权隔离（11 项）
pnpm verify:resilience  # 超时 / 重试 / 限流 / 上传（20 项）
pnpm verify:security    # 幂等 / 注入 / 工具权限 / 求值（37 项）
```

CI 流水线：[.github/workflows/ci.yml](.github/workflows/ci.yml)

改动 `server/**` 或 workflow 时，每次 push / PR 跑 6 个检查：

```
安装依赖 → 迁移 → 测试 → 离线评测 → compose 配置校验 → 构建镜像
```

---



## 部署

本地生产栈：

```bash
cd server
cp .env.prod.example .env.prod.local
# 填 POSTGRES_PASSWORD、JWT_SECRET、DEEPSEEK_API_KEY

docker compose -f docker-compose.prod.yml --env-file .env.prod.local up -d --build
```

线上：

- API：Render（Docker）
- 数据库：Neon（PostgreSQL + pgvector）
- 前端：Vercel

完整步骤：[server/docs/deploy.md](server/docs/deploy.md)

线上验收：

```bash
cd server
BASE_URL=https://workmind-api.onrender.com pnpm smoke   # 18 项检查
```

出问题先看：[server/docs/runbook.md](server/docs/runbook.md)

---



## 文档


| 文档                                              | 内容                         |
| ----------------------------------------------- | -------------------------- |
| [课程路线](server/docs/COURSE.md)                   | 四个冲刺的学习路径                  |
| [架构说明](server/docs/architecture.md)             | 数据流、失败路径、部署拓扑              |
| [工程基座](server/docs/module-01-observability.md)  | 配置 / 日志 / 错误 / 健康检查 / 优雅退出 |
| [数据与鉴权](server/docs/sprint-01-postgres.md)      | 迁移、事务、Repository、JWT、越权    |
| [可靠性](server/docs/sprint-02-resilience.md)      | 超时、重试、取消、限流                |
| [AI 安全](server/docs/sprint-02-security.md)      | 幂等、注入防御、工具权限、安全求值          |
| [质量与评测](server/docs/sprint-03-eval.md)          | 测试体系、评测集、指标、对照实验           |
| [生成侧评测](server/docs/sprint-03b-faithfulness.md) | LLM-as-Judge、评判器自检、幻觉分析    |
| [交付上线](server/docs/sprint-04-delivery.md)       | 镜像、编排、CI、回滚                |
| [面试指南](server/docs/interview-guide.md)          | 演示脚本、深挖讲稿、20 问             |


---



## 已知边界（演进路线）


| 项     | 现在          | 下一步              |
| ----- | ----------- | ---------------- |
| 向量检索  | 进程内存        | pgvector / 托管向量库 |
| 限流    | 进程内计数       | Redis 原子计数       |
| 文件存储  | 容器卷         | 对象存储（S3 / OSS）   |
| 生成侧评测 | 人工门禁，未进 CI  | 压缩样本后进 CI        |
| 部署    | 单实例（免费版会休眠） | 常驻实例 + 滚动发布      |


> 这些不是遗漏，是**按顺序做**。知道系统在哪里会坏，比假装它不会坏更重要。

