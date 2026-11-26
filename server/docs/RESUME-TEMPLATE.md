# [你的姓名]

> **求职意向：AI 应用开发 / 后端开发（Node.js）**
>
> [手机号] · [邮箱] · [GitHub 地址] · [在线 Demo 地址]

---

## 个人概述

[X] 年前端开发经验，具备 Vue3 工程化与 Node.js 后端实践。

在 WorkMind 项目中完成后端工程化改造：多用户权限隔离、LLM 调用可靠性、RAG 评测体系、Docker / CI 交付。习惯用指标和取舍说明方案，而不只是堆功能。

---

## 技术栈

| 方向 | 技术 |
|------|------|
| 前端 | Vue3、Pinia、Vite、JavaScript / TypeScript |
| 后端 | Node.js、Express、PostgreSQL、SQL、Redis（了解） |
| AI | LangChain.js、LangGraph、RAG、Embedding、LLM-as-Judge |
| 工程 | Docker、GitHub Actions、Render、Neon、Vercel、pino |
| 安全 | JWT、bcrypt、幂等键、限流、Prompt 注入防御 |

---

## 项目经历

### WorkMind AI · 多用户智能办公 Agent 平台（个人项目）

`Vue3 · Node.js · Express · PostgreSQL · LangChain · Docker · Render`

[在线 Demo] · [GitHub]

在原有 Demo 基础上完成后端工程化改造，覆盖智能对话、RAG 知识库、任务 Agent、内容工作流与 ERP 审批。

- **RAG 评测体系**：自建 30 条评测集（事实 / 改写 / 不可回答），检索侧 **Recall@5 1.0、Hit@1 0.90、MRR 0.95**；生成侧用 LLM-as-Judge 测得**忠实度 5.0/5、幻觉率 0%**，端到端通过率 83.3%。

- **阈值校准**：发现默认相似度阈值 0.3 对该 embedding 等于「永不弃答」；校准到 **0.53** 后，不可回答题正确拒答从 **0/10 提升到 10/10**，代价是 3 条误弃答，作为明确的 precision / recall 取舍。

- **LLM 调用可靠性**：AbortController 真取消（首 token 30s / 总时长 120s）；仅吐字前重试，指数退避 + full jitter；按用户分级限流（429 + `Retry-After`）；用 PostgreSQL 唯一约束实现幂等键，覆盖重放 / 409 / 422。

- **多用户隔离与 AI 安全**：JWT + bcrypt；所有仓储 SQL 强制携带 `user_id`，越权统一返回 404 防枚举；输入层 NFKC + 零宽字符归一化，工具层权限最小化，移除 `eval` 改用递归下降求值器。

- **交付与可观测**：多阶段 Docker 镜像 **550MB**、非 root；compose 编排 `db → migrate → app`；GitHub Actions 六道关卡；Render + Neon + Vercel 上线，**18 项线上冒烟**通过；**45 个 vitest + 88 项脚本验收**。

**难点与边界**：报销与采购制度存在「工作日 / 付款」语义相近的难负例，调 chunk 无法解决；明确下一步是 rerank 或更细粒度元数据，而不是继续调参。

---

## 工作经历

### [公司名称] · [前端工程师 / 全栈工程师]（[开始时间] – [结束时间]）

- [负责什么业务 / 模块，用 1~2 个数字说明结果，例如：重构 XX 页面，首屏从 3.2s 降到 1.8s]
- [与后端 / 产品 / 设计如何协作，解决了什么具体问题]
- [可选：AI 相关实践，例如接入大模型、做 RAG、做效果评测]

### [公司名称] · [职位]（[时间]，可选）

- [同上，最多 2 条]

---

## 教育经历

**[学校名称]** · [专业] · [学历]（[时间]）

---

## 其他

- [证书 / 开源 / 技术博客 / 英语能力，可选]
- [如果前置学历非计算机，可写：系统学习 CS 基础、数据库、网络]

<!--
填写说明（不会显示在简历里）：

1. 第一行姓名、联系方式、GitHub、Demo 必须替换。
2. [X] 年前端经验按真实情况写；不满一年写「1 年」或「近一年」。
3. 项目 bullet 按投递方向排序：
   - AI 应用岗：RAG 评测 → 阈值校准 → 可靠性 → 安全 → 交付
   - 后端岗：隔离与安全 → 可靠性 → 交付 → RAG 评测
4. 工作经历不要编造；没有量化结果就先写职责，面试前补数字。
5. 简历控制在 1 页；项目 bullet 最多 5 条。
6. 不要写「精通」「高并发」「百万级」「微服务」。
-->
