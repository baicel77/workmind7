# 收尾路线：从「部署完成」到「能面试」

> 你已经走完：`module-01` + 4 个 sprint + `deploy.md`，线上能跑。
>
> 剩下 6 份文档不是「再学一遍」，而是**把已有事实整理成面试能用的材料**。
> 这一份告诉你：按什么顺序看、每天产出什么、什么算过关。

---

## 0. 你现在在哪

| 项 | 状态 |
|----|------|
| 后端工程化（配置/日志/错误/健康检查/优雅退出） | ✅ |
| 数据库 / 迁移 / JWT / 越权 | ✅ |
| 可靠性 / 安全 / 幂等 / 限流 | ✅ |
| RAG 检索评测 + 生成侧评测 | ✅ |
| Docker / compose / CI | ✅ |
| Render + Neon + Vercel 线上部署 | ✅ |
| 知识库上传 / 前端刷新 404 | ✅ 已修 |

**代码已经够了。接下来是「证明 + 表达」。**

---

## 1. 剩余文档地图

| 文档 | 作用 | 哪天看 | 面试必须 |
|------|------|--------|----------|
| [README-template.md](./README-template.md) | 项目门面，面试官第一眼 | Day 1 | ✅ |
| [architecture.md](./architecture.md) | 3 分钟画架构图 | Day 2 | ✅ |
| [runbook.md](./runbook.md) | 出问题怎么查 | Day 3 | ✅ |
| [resume-pack.md](./resume-pack.md) | 4 条简历 bullet | Day 4 | ✅ |
| [interview-guide.md](./interview-guide.md) | 演示脚本 + 深挖点 + 20 问 | Day 5 | ✅ |
| [handover.md](./handover.md) | 项目状态仪表盘 | Day 6 | 选读 |

---

## 2. 七天计划

### Day 1：线上验收 + README

**做什么：**

1. 过一遍线上验收：

```bash
# 免费实例可能休眠，先循环唤醒（每次最多等 120 秒）
for i in 1 2 3 4 5; do
  curl -s --max-time 120 https://workmind-api.onrender.com/health/live && break
  echo "第 $i 次未响应，10 秒后重试..."
  sleep 10
done

# 就绪检查
curl -s --max-time 30 https://workmind-api.onrender.com/health/ready

# 冒烟
cd server
BASE_URL=https://workmind-api.onrender.com pnpm smoke
```

2. 浏览器走一遍：

- 注册 / 登录
- 刷新 `/chat` 不 404
- 知识库上传文档
- RAG 提问，看引用
- SSE 聊天，看流式

3. 生成 README：

```bash
cd /Users/chenyong/Downloads/workmind7
cp server/docs/README-template.md README.md
# 填线上地址、当前指标
git add README.md && git commit -m "docs: add project README"
git push
```

**产出：**

- 仓库根 `README.md`
- 线上地址
- 验收截图（可选）

**过关标准：**

- 5 项访问检查全过
- `pnpm smoke` 18 项全过
- README 能在 1 分钟内让陌生人知道「这是什么、怎么跑、亮点是什么」

---

### Day 2：architecture

**读什么：**

[architecture.md](./architecture.md)

**做什么：**

1. 照着画一遍架构图（纸笔/白板）
2. 不看文档，凭记忆再画一遍
3. 用 3 分钟讲：

```
浏览器 → 中间件 → JWT → 路由 → 服务层 → PostgreSQL / LLM
失败路径：live / ready / 429 / 超时 / 回滚
```

**过关标准：**

- 能画出「数据流 + 失败路径」
- 能解释每个框为什么存在，而不是堆技术栈

---

### Day 3：runbook + 线上故障演练

**读什么：**

[runbook.md](./runbook.md)

**做什么：**

1. 把命令换成线上版本：

```bash
# 健康
curl -s https://workmind-api.onrender.com/health/live
curl -s https://workmind-api.onrender.com/health/ready

# 日志：Render 控制台 → Logs
```

2. 模拟两个故障：

| 故障 | 你要能说出 |
|------|------------|
| `live` 200 / `ready` 503 | 依赖问题，不是进程问题 |
| 登录 401 | token 缺失/过期，不是密码错 |
| 上传 404 | 请求打到了 Vercel，不是 Render |

**过关标准：**

- 5 分钟内能判断「进程 / 依赖 / 业务」哪一层
- 知道去哪个平台看日志

---

### Day 4：resume-pack

**读什么：**

[resume-pack.md](./resume-pack.md)

**直接填：** [RESUME-TEMPLATE.md](./RESUME-TEMPLATE.md)

**做什么：**

1. 从 5 条 bullet 里选 4 条
2. 用你自己的话改写，不许照抄
3. 每条都写「三问」：

```
为什么这么做？
怎么证明有效？
坏了怎么恢复？
```

**过关标准：**

- 每条 bullet 都有数字
- 每条都能说出一个取舍
- 没有「精通」「百万级」「高并发」这类空词

---

### Day 5：interview-guide

**读什么：**

[interview-guide.md](./interview-guide.md)

**做什么：**

1. 用**线上 URL** 练 3 分钟演示，掐表
2. 选一个深挖点，讲 10 分钟：
   - RAG 评测
   - 或 服务可靠性
3. 20 问里挑 5 个最容易卡的，写下短答

**过关标准：**

- 3 分钟演示不超时
- 深挖点能讲到「数字 + 取舍 + 边界」
- 被追问时不翻文档

---

### Day 6：模拟面试 + handover

**做什么：**

1. 找人（或录音）模拟 30 分钟：

```
自我介绍 3 分钟
项目深挖 15 分钟
场景题 10 分钟
反问 2 分钟
```

2. 把答不顺的问题记下来
3. 更新 [handover.md](./handover.md) 的状态表（把「⏳」改成「✅」）

**过关标准：**

- 没有「完全答不上来」的问题
- 答不顺的，能定位到哪份文档

---

### Day 7：缓冲

只做三件事：

1. 补 Day 6 暴露的洞
2. 再跑一次线上验收
3. 简历 / README / 演示脚本定稿

---

## 3. 面试前检查清单

- [ ] 线上 URL 能打开
- [ ] 登录 / 刷新 / 上传 / 聊天 都正常
- [ ] `pnpm smoke` 18 项通过
- [ ] CI 最新一次是绿的
- [ ] README 有架构图 + 数字
- [ ] 简历 4 条 bullet 能扛三问
- [ ] 3 分钟演示能脱稿
- [ ] 一个深挖点能讲 10 分钟
- [ ] 5 个高频问题有短答
- [ ] 知道出问题去哪个平台看日志

---

## 4. 现在不要做

| 不要做 | 原因 |
|--------|------|
| 加新功能 | 面试看深度，不看功能数 |
| 上 K8s | 规模不到，讲不清反而扣分 |
| 拆微服务 | 单人项目，复杂度不是亮点 |
| 迁 TypeScript | 和 AI 应用岗不直接相关 |
| 背答案 | 追问一层就露馅 |

---

## 5. 一句话

> **Day 1~3 把「线上事实」固定下来，Day 4~5 把事实变成「简历和话术」，Day 6~7 查漏补缺；做完这七天，就可以投简历了。**
