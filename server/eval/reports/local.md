# RAG 检索评测报告

- 时间：2026-11-07T11:57:12.104Z
- Embedding：local / hash-512
- 语料：10 篇文档，20 个 chunk（size=300, overlap=40）
- 数据集：workmind-qa.jsonl（30 条）
- Top-K：5，相似度阈值：0.3

## 汇总

| 指标 | 数值 |
|------|------|
| Recall@5（可回答） | **0.95** |
| Hit@1（可回答） | 0.6 |
| MRR@5（可回答） | 0.754 |
| 弃答率（不可回答） | 1 |
| Top1 平均分（可回答） | 0.278 |
| Top1 平均分（不可回答） | 0.159 |

## 阈值校准

| 项 | 值 |
|----|----|
| 当前阈值 | 0.3 |
| 推荐阈值 | **0.19** |
| 该阈值下综合准确率 | 0.667 |
| 可回答命中数 | 11 |
| 正确弃答数 | 9 |

## 分题型

| 题型 | 数量 | Recall@K | Hit@1 | MRR | Top1 均分 |
|------|------|----------|-------|-----|-----------|
| fact | 10 | 1 | 0.8 | 0.9 | 0.335 |
| paraphrase | 10 | 0.9 | 0.4 | 0.608 | 0.221 |

## 明细

| id | 类型 | 命中 | 排名 | Top1 来源 | 分数 | 问题 |
|----|------|------|------|-----------|------|------|
| q01 | fact | ✓ | 1 | expense.md | 0.296 | 报销单笔超过多少钱需要附发票扫描件？ |
| q02 | fact | ✓ | 1 | expense.md | 0.408 | 费用发生后多少天内必须提交报销申请？ |
| q03 | fact | ✓ | 1 | expense.md | 0.372 | 财务收到完整材料后几个工作日内完成审核？ |
| q04 | fact | ✓ | 1 | expense.md | 0.242 | 日常加班餐每人每餐的标准是多少？ |
| q05 | fact | ✓ | 1 | leave.md | 0.353 | 年假最多不超过多少天？ |
| q06 | fact | ✓ | 2 | performance.md | 0.341 | 婚假有多少个工作日？ |
| q07 | fact | ✓ | 1 | travel.md | 0.438 | 一线城市酒店住宿每晚不超过多少元？ |
| q08 | fact | ✓ | 1 | travel.md | 0.444 | 一线城市的出差补贴每天多少钱？ |
| q09 | fact | ✓ | 1 | security.md | 0.285 | 系统密码多少天需要更换一次？ |
| q10 | fact | ✓ | 2 | security.md | 0.171 | 知识库单个文件大小上限是多少？ |
| q11 | paraphrase | ✓ | 1 | travel.md | 0.233 | 我去北京出差，住宿一晚上公司最多能给报多少钱？ |
| q12 | paraphrase | ✓ | 2 | security.md | 0.218 | 材料交齐之后，财务最晚几天内必须给结果？ |
| q13 | paraphrase | ✓ | 2 | it-device.md | 0.22 | 我已经入职满两年了，今年能休多少天带薪年假？ |
| q14 | paraphrase | ✓ | 1 | travel.md | 0.215 | 坐飞机出差对舱位有什么要求？ |
| q15 | paraphrase | ✓ | 1 | security.md | 0.173 | 在家里办公时，能不能直接用咖啡店的无线网连公司内网？ |
| q16 | paraphrase | ✓ | 3 | product.md | 0.144 | 机密资料要发给外部合作方，需要走什么手续？ |
| q17 | paraphrase | ✓ | 1 | security.md | 0.253 | 发现数据泄露后最晚多久要上报？ |
| q18 | paraphrase | ✗ | - | performance.md | 0.338 | 这个助手一次提问最多能输入多少字？ |
| q19 | paraphrase | ✓ | 2 | leave.md | 0.179 | 这个智能办公系统一共提供哪几块能力？ |
| q20 | paraphrase | ✓ | 4 | expense.md | 0.242 | 想请假的话，要提前几天在系统里操作？ |
| q21 | unanswerable | ✓弃答 | - | training.md | 0.159 | 公司食堂几点开饭？ |
| q22 | unanswerable | ✓弃答 | - | product.md | 0.159 | 股票期权怎么行权？ |
| q23 | unanswerable | ✓弃答 | - | leave.md | 0.162 | 员工年度体检安排在哪家医院？ |
| q24 | unanswerable | ✓弃答 | - | expense.md | 0.127 | 公司班车的路线和发车时间是什么？ |
| q25 | unanswerable | ✓弃答 | - | security.md | 0.156 | 公积金的缴纳比例是多少？ |
| q26 | unanswerable | ✓弃答 | - | security.md | 0.103 | 年终奖一般什么时候发？ |
| q27 | unanswerable | ✓弃答 | - | expense.md | 0.24 | 办公电脑可以自己买然后报销吗？ |
| q28 | unanswerable | ✓弃答 | - | training.md | 0.129 | 公司有健身房吗？ |
| q29 | unanswerable | ✓弃答 | - | travel.md | 0.173 | 出差可以带家属一起去吗？ |
| q30 | unanswerable | ✓弃答 | - | it-device.md | 0.185 | 员工内推成功后的奖金是多少？ |
