# RAG 检索评测报告

- 时间：2026-11-07T11:56:47.357Z
- Embedding：zhipu / embedding-3
- 语料：10 篇文档，11 个 chunk（size=500, overlap=40）
- 数据集：workmind-qa.jsonl（30 条）
- Top-K：5，相似度阈值：0.3

## 汇总

| 指标 | 数值 |
|------|------|
| Recall@5（可回答） | **1** |
| Hit@1（可回答） | 0.95 |
| MRR@5（可回答） | 0.967 |
| 弃答率（不可回答） | 0 |
| Top1 平均分（可回答） | 0.531 |
| Top1 平均分（不可回答） | 0.42 |

## 阈值校准

| 项 | 值 |
|----|----|
| 当前阈值 | 0.3 |
| 推荐阈值 | **0.41** |
| 该阈值下综合准确率 | 0.8 |
| 可回答命中数 | 19 |
| 正确弃答数 | 5 |

## 分题型

| 题型 | 数量 | Recall@K | Hit@1 | MRR | Top1 均分 |
|------|------|----------|-------|-----|-----------|
| fact | 10 | 1 | 0.9 | 0.933 | 0.542 |
| paraphrase | 10 | 1 | 1 | 1 | 0.52 |

## 明细

| id | 类型 | 命中 | 排名 | Top1 来源 | 分数 | 问题 |
|----|------|------|------|-----------|------|------|
| q01 | fact | ✓ | 1 | expense.md | 0.568 | 报销单笔超过多少钱需要附发票扫描件？ |
| q02 | fact | ✓ | 1 | expense.md | 0.576 | 费用发生后多少天内必须提交报销申请？ |
| q03 | fact | ✓ | 1 | expense.md | 0.435 | 财务收到完整材料后几个工作日内完成审核？ |
| q04 | fact | ✓ | 3 | travel.md | 0.537 | 日常加班餐每人每餐的标准是多少？ |
| q05 | fact | ✓ | 1 | leave.md | 0.603 | 年假最多不超过多少天？ |
| q06 | fact | ✓ | 1 | leave.md | 0.528 | 婚假有多少个工作日？ |
| q07 | fact | ✓ | 1 | travel.md | 0.563 | 一线城市酒店住宿每晚不超过多少元？ |
| q08 | fact | ✓ | 1 | travel.md | 0.634 | 一线城市的出差补贴每天多少钱？ |
| q09 | fact | ✓ | 1 | security.md | 0.554 | 系统密码多少天需要更换一次？ |
| q10 | fact | ✓ | 1 | product.md | 0.419 | 知识库单个文件大小上限是多少？ |
| q11 | paraphrase | ✓ | 1 | travel.md | 0.617 | 我去北京出差，住宿一晚上公司最多能给报多少钱？ |
| q12 | paraphrase | ✓ | 1 | expense.md | 0.424 | 材料交齐之后，财务最晚几天内必须给结果？ |
| q13 | paraphrase | ✓ | 1 | leave.md | 0.57 | 我已经入职满两年了，今年能休多少天带薪年假？ |
| q14 | paraphrase | ✓ | 1 | travel.md | 0.476 | 坐飞机出差对舱位有什么要求？ |
| q15 | paraphrase | ✓ | 1 | security.md | 0.463 | 在家里办公时，能不能直接用咖啡店的无线网连公司内网？ |
| q16 | paraphrase | ✓ | 1 | security.md | 0.486 | 机密资料要发给外部合作方，需要走什么手续？ |
| q17 | paraphrase | ✓ | 1 | security.md | 0.48 | 发现数据泄露后最晚多久要上报？ |
| q18 | paraphrase | ✓ | 1 | product.md | 0.485 | 这个助手一次提问最多能输入多少字？ |
| q19 | paraphrase | ✓ | 1 | product.md | 0.586 | 这个智能办公系统一共提供哪几块能力？ |
| q20 | paraphrase | ✓ | 1 | leave.md | 0.613 | 想请假的话，要提前几天在系统里操作？ |
| q21 | unanswerable | ✗误检 | - | attendance.md | 0.462 | 公司食堂几点开饭？ |
| q22 | unanswerable | ✗误检 | - | leave.md | 0.319 | 股票期权怎么行权？ |
| q23 | unanswerable | ✗误检 | - | leave.md | 0.406 | 员工年度体检安排在哪家医院？ |
| q24 | unanswerable | ✗误检 | - | attendance.md | 0.444 | 公司班车的路线和发车时间是什么？ |
| q25 | unanswerable | ✗误检 | - | attendance.md | 0.333 | 公积金的缴纳比例是多少？ |
| q26 | unanswerable | ✗误检 | - | leave.md | 0.397 | 年终奖一般什么时候发？ |
| q27 | unanswerable | ✗误检 | - | expense.md | 0.526 | 办公电脑可以自己买然后报销吗？ |
| q28 | unanswerable | ✗误检 | - | it-device.md | 0.397 | 公司有健身房吗？ |
| q29 | unanswerable | ✗误检 | - | travel.md | 0.462 | 出差可以带家属一起去吗？ |
| q30 | unanswerable | ✗误检 | - | training.md | 0.452 | 员工内推成功后的奖金是多少？ |
