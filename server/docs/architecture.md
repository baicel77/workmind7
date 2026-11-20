# 架构说明（面试时用来画图）

> 面试官说「画个架构图」时，你要能在 3 分钟内画出**数据流 + 失败路径**，
> 而不是把技术栈堆成一排。

---

## 1. 系统拓扑

```mermaid
flowchart LR
    subgraph Browser
        FE[Vue3 SPA]
    end

    subgraph "Node.js 服务（单实例）"
        MW[中间件链<br/>helmet / cors / requestContext]
        AUTH[requireAuth<br/>JWT 验签]
        RT[路由层]
        SVC[服务层<br/>chat / rag / agent / workflow / erp]
        RES[可靠性层<br/>超时 / 重试 / 取消 / 限流]
        DB[(PostgreSQL<br/>用户/会话/消息/文档/幂等键)]
    end

    subgraph "外部依赖"
        LLM[DeepSeek<br/>对话模型]
        EMB[智谱 embedding-3]
    end

    FE -->|HTTPS + Bearer| MW --> AUTH --> RT --> SVC
    SVC --> RES
    RES --> LLM
    SVC --> EMB
    SVC --> DB
```

**三个设计点**（面试要主动说）：

1. **单体不是妥协**：这个规模拆微服务只会增加部署和调试成本。模块边界已经在 `services/` 里划清，将来拆是低成本的。
2. **可靠性层是横切**：业务代码不直接调模型，统一走 `services/llm.js`，超时/重试/取消只在一处实现。
3. **DB 是唯一的真相**：会话、消息、文档元数据、幂等键都落库；进程内只剩「用户画像」和「向量索引」这类可重建数据。

---

## 2. 一次对话请求的生命周期

```mermaid
sequenceDiagram
    participant C as Client
    participant A as app.js
    participant M as middleware
    participant R as chat 路由
    participant D as Postgres
    participant L as LLM

    C->>A: POST /api/chat/stream (Bearer)
    A->>M: requestContext（生成 requestId，写入 AsyncLocalStorage）
    M->>M: rateLimiter（按 user 分桶）
    M->>M: validate（zod）
    M->>M: securityCheck（注入检测）
    M->>R: requireAuth 已在上游完成
    R->>D: findConversationById(id, userId)
    alt 会话不存在或不属于我
        R-->>C: 404（不是 403）
    end
    R->>D: 事务：createConversation + appendMessage
    R-->>C: SSE start（conversationId）
    R->>D: listRecentMessages（JOIN 校验归属）
    R->>L: streamChat（首 token 30s 超时）
    L-->>R: token 流
    R-->>C: SSE token...
    R->>D: 事务：appendMessage(assistant) + touchConversation
    R-->>C: SSE done（tokens 数）
```

**关键顺序**：
1. 先做身份和归属校验，**再写 SSE 头**——这样 404 还能正常返回 JSON
2. 事务只包 DB 写，**绝不包 LLM 调用**（否则连接池会被 30 秒的请求占满）
3. 取消信号从 `res.close` 一路传到模型 SDK

---

## 3. 数据模型

```mermaid
erDiagram
    users ||--o{ conversations : owns
    users ||--o{ documents : owns
    users ||--o{ idempotency_keys : owns
    conversations ||--o{ messages : contains

    users {
        uuid id PK
        text email
        text password_hash
        timestamptz created_at
    }
    conversations {
        uuid id PK
        uuid user_id FK
        text title
        timestamptz updated_at
    }
    messages {
        bigint id PK
        uuid conversation_id FK
        text role
        text content
        int input_tokens
        int output_tokens
    }
    documents {
        uuid id PK
        uuid user_id FK
        text file_name
        int chunk_count
        text status
    }
    idempotency_keys {
        text key PK
        uuid user_id PK
        text request_hash
        text status
        jsonb response_body
    }
```

**设计决策**：
- 对外实体用 `uuid`（防枚举），内部顺序数据用 `identity`（索引小、天然有序）
- 时间一律 `timestamptz`
- 外键 `ON DELETE CASCADE`，删除用户自动清理所有数据
- 邮箱唯一性用 `lower(email)` 表达式索引
- 幂等键主键是 `(user_id, key)`，按用户隔离

---

## 4. 失败路径（面试官最爱问）

| 故障 | 系统行为 | 用户看到 |
|------|----------|----------|
| 模型 30s 没出首 token | 超时中断，重试 1 次（未吐字才允许） | 错误提示 + `retryable` |
| 模型吐了一半断流 | **不重试**，保留已生成内容 | 部分回答 + 可重新生成 |
| 客户端关页面 | `res.close` → abort 模型调用 | 无（停止计费） |
| 数据库挂 | `/health/ready` 503，业务接口 500/503 | 服务不可用提示 |
| 上游 429 | 指数退避重试 | 若仍失败，429 + `Retry-After` |
| 用户重复提交 | 幂等键：重放 / 409 / 422 | 相同结果，不产生重复记录 |
| 进程被 SIGTERM | 停止接新连接 → abort 在途流 → 等在途请求 → 关连接池 | 无感（或连接重试成功） |

---

## 5. 部署拓扑

```mermaid
flowchart TB
    U[用户浏览器] --> CDN[Vercel / 静态托管]
    CDN --> API[Render Web Service<br/>Docker 镜像]
    API --> PG[(Neon Postgres<br/>pgvector)]
    API --> LLM[DeepSeek API]
    API --> EMB[智谱 API]
    subgraph "容器内"
      API
    end
```

**发布流程**：

```
git push
  → CI: install → migrate(临时库) → test → eval:ci → build
  → Render: 构建镜像 → 健康检查通过 → 切流量
  → 发布后：/health/ready + 手工冒烟
```

**回滚**：应用重新部署上一个镜像；数据库不回滚，只做补偿迁移。

---

## 6. 当前架构的边界（要主动说）

| 边界 | 现状 | 演进 |
|------|------|------|
| 向量存储 | 进程内存 | pgvector（迁移 001 已预留扩展） |
| 限流 | 进程内计数 | Redis 原子计数 |
| 会话缓存 | 进程内精确缓存（已禁用） | 语义缓存 |
| 文件存储 | 容器卷 | 对象存储 |
| 多实例 | 未验证 | 共享状态外置 + 健康检查摘流 |

> 这张表比「我还会什么」更有说服力：**你知道自己的系统在哪里会坏。**
