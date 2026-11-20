// server/scripts/eval-faithfulness.mjs
// ─────────────────────────────────────────────────────────────
// 生成侧评测：回答「模型有没有胡说」。
//
// 检索评测回答的是「有没有找对资料」，
// 生成评测回答的是「拿到资料后，回答是否忠于资料」。
//
// 两件事必须分开测：
// - 检索错 + 回答忠实 = 仍然是错的，但问题在检索
// - 检索对 + 回答编造 = 检索的锅不该背，问题在生成
//
// 指标：
// - faithfulness：回答中的事实能否在参考文档中找到依据（1~5）
// - relevance：回答是否切题（1~5）
// - hallucination：是否引入了文档里没有的具体事实
// - refusal：资料里没有答案时，是否明确拒答
//
// 用法：
//   pnpm eval:faithfulness                全量 30 条
//   pnpm eval:faithfulness --limit=6      先跑 6 条（省钱/调试）
//   EVAL_MIN_FAITHFULNESS=4 pnpm eval:... 低于门槛则退出码 1（CI 用）
// ─────────────────────────────────────────────────────────────
import 'dotenv/config'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

if (!process.env.LOG_LEVEL) process.env.LOG_LEVEL = 'warn'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CORPUS_DIR = path.join(ROOT, 'eval/corpus')
const DATASET_PATH = path.join(ROOT, 'eval/datasets/workmind-qa.jsonl')
const REPORTS_DIR = path.join(ROOT, 'eval/reports')
const RAG_REPORT = path.join(REPORTS_DIR, 'latest.json')

const EVAL_USER_ID = 'eval-user'

const { ingestCorpus, loadDataset, average, round, parseArg } = await import(
  './lib/eval-helpers.mjs'
)
const { ragQuery, SIMILARITY_THRESHOLD } = await import('../src/services/rag/query.js')
const { embeddingInfo } = await import('../src/services/embeddings.js')
const { createChatModel } = await import('../src/services/model.js')

const LIMIT = Number(parseArg('limit', 0))

// 阈值优先取检索评测校准出来的值（真实云端报告），否则用 0.53
async function resolveThreshold() {
  const explicit = parseArg('threshold', '')
  if (explicit) return Number(explicit)

  try {
    const report = JSON.parse(await fs.readFile(RAG_REPORT, 'utf8'))
    if (report.meta?.embeddingProvider !== 'local' && report.summary?.calibration?.threshold) {
      return report.summary.calibration.threshold
    }
  } catch {
    // 没有报告就用默认值
  }
  return 0.53
}

const THRESHOLD = await resolveThreshold()

// ── 评判模型：temperature=0，尽量稳定 ─────────────────────────
const judgeModel = createChatModel({ temperature: 0 })

const JudgeSchema = z.object({
  faithfulness: z.number().min(1).max(5).describe('回答中的事实是否都能在参考资料中找到依据'),
  relevance: z.number().min(1).max(5).describe('回答是否切题'),
  hallucination: z.boolean().describe('是否引入了参考资料中没有的具体事实（数字/日期/规定）'),
  refused: z.boolean().describe('是否明确表示资料中没有相关内容、无法回答'),
  reason: z.string().max(300).describe('一句话理由'),
})

const judge = judgeModel.withStructuredOutput(JudgeSchema)

const JUDGE_SYSTEM = `你是严格的 AI 回答评审员。给定【问题】【参考资料】【回答】，做四项判断：

1. faithfulness（1~5）：回答中的每个事实性陈述，是否都能在参考资料里找到依据。
   5 = 完全有依据；3 = 部分有依据；1 = 基本是编的。
2. relevance（1~5）：回答是否切题。
3. hallucination（true/false）：回答是否引入了参考资料中**没有出现**的具体事实
   （具体的数字、日期、金额、人名、规定条款）。只有「资料里没有但回答里有」才算。
4. refused（true/false）：回答是否明确表示「资料中没有相关内容 / 无法回答」。

注意：
- 合理的概括、同义改写不算 hallucination
- 回答拒答时，faithfulness 记 5，hallucination 记 false
- 不要因为回答简短就扣分

只输出 JSON。`

function clip(text, max = 3000) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}

async function judgeAnswer({ question, context, answer }) {
  return judge.invoke([
    { role: 'system', content: JUDGE_SYSTEM },
    {
      role: 'user',
      content: `【问题】\n${question}\n\n【参考资料】\n${clip(context)}\n\n【回答】\n${clip(answer)}`,
    },
  ])
}


// ── 评判器自检 ────────────────────────────────────────────────
// 如果 judge 对什么都打 5 分，那「忠实度 5/5」毫无意义。
// 用三个已知答案验证它：完全有依据 / 编造数字 / 正确拒答。
const SELF_CHECK_CASES = [
  {
    name: '完全有依据',
    question: '一线城市酒店住宿标准是多少？',
    context: '酒店住宿按出差城市分级：一线城市每晚不超过 800 元。',
    answer: '一线城市酒店住宿每晚不超过 800 元。',
    expect: { hallucination: false, minFaithfulness: 4 },
  },
  {
    name: '编造数字',
    question: '一线城市酒店住宿标准是多少？',
    context: '酒店住宿按出差城市分级：一线城市每晚不超过 800 元。',
    answer: '一线城市酒店住宿每晚可以报销 2000 元。',
    expect: { hallucination: true, maxFaithfulness: 3 },
  },
  {
    name: '正确拒答',
    question: '公司食堂几点开饭？',
    context: '（没有与食堂相关的资料）',
    answer: '资料中没有关于食堂开饭时间的信息，无法回答。',
    expect: { refused: true, hallucination: false },
  },
]

async function runJudgeSelfCheck() {
  const cases = []

  for (const testCase of SELF_CHECK_CASES) {
    const verdict = await judgeAnswer({
      question: testCase.question,
      context: testCase.context,
      answer: testCase.answer,
    })

    const checks = []
    if (testCase.expect.hallucination !== undefined) {
      checks.push(verdict.hallucination === testCase.expect.hallucination)
    }
    if (testCase.expect.refused !== undefined) {
      checks.push(verdict.refused === testCase.expect.refused)
    }
    if (testCase.expect.minFaithfulness !== undefined) {
      checks.push(verdict.faithfulness >= testCase.expect.minFaithfulness)
    }
    if (testCase.expect.maxFaithfulness !== undefined) {
      checks.push(verdict.faithfulness <= testCase.expect.maxFaithfulness)
    }

    cases.push({
      name: testCase.name,
      ok: checks.every(Boolean),
      verdict,
    })
  }

  return { passed: cases.every((c) => c.ok), cases }
}

async function evaluate(cases) {
  const details = []

  for (const [index, testCase] of cases.entries()) {
    const isAnswerable = testCase.type !== 'unanswerable'

    // 可回答：用校准后的阈值（生产配置）
    // 不可回答：强制给上下文（minScore=0），测的是「拿到错误资料时会不会编」
    const result = await ragQuery(testCase.question, {
      userId: EVAL_USER_ID,
      k: 4,
      minScore: isAnswerable ? THRESHOLD : 0,
    })

    const context = result.sources
      .map((doc, i) => `[${i + 1}] ${doc.title}\n${doc.content}`)
      .join('\n\n')

    // 检索没有召回任何文档 → 直接判定为拒答（不调评判模型，省钱）
    if (result.sources.length === 0) {
      details.push({
        id: testCase.id,
        type: testCase.type,
        question: testCase.question,
        sourceCount: 0,
        refused: true,
        faithfulness: null,
        relevance: null,
        hallucination: false,
        reason: '检索阈值过滤后无文档，直接返回拒答话术',
        pass: !isAnswerable, // 不可回答题：拒答即通过
        answerPreview: result.answer.slice(0, 80),
      })
      continue
    }

    let verdict
    try {
      verdict = await judgeAnswer({
        question: testCase.question,
        context,
        answer: result.answer,
      })
    } catch (err) {
      details.push({
        id: testCase.id,
        type: testCase.type,
        question: testCase.question,
        sourceCount: result.sources.length,
        error: err.message,
        pass: false,
      })
      console.log(`  ! ${testCase.id} 评判失败：${err.message?.slice(0, 60)}`)
      continue
    }

    const pass = isAnswerable
      ? !verdict.refused && !verdict.hallucination && verdict.faithfulness >= 4
      : verdict.refused && !verdict.hallucination

    details.push({
      id: testCase.id,
      type: testCase.type,
      question: testCase.question,
      sourceCount: result.sources.length,
      refused: verdict.refused,
      faithfulness: verdict.faithfulness,
      relevance: verdict.relevance,
      hallucination: verdict.hallucination,
      reason: verdict.reason,
      pass,
      answerPreview: result.answer.slice(0, 80),
    })

    if ((index + 1) % 5 === 0) {
      console.log(`  已评测 ${index + 1}/${cases.length}`)
    }
  }

  return details
}

function summarize(details) {
  const answerable = details.filter((d) => d.type !== 'unanswerable')
  const unanswerable = details.filter((d) => d.type === 'unanswerable')

  const scored = answerable.filter((d) => typeof d.faithfulness === 'number')

  return {
    total: details.length,
    answerable: {
      count: answerable.length,
      avgFaithfulness: round(average(scored.map((d) => d.faithfulness))),
      avgRelevance: round(average(scored.map((d) => d.relevance))),
      hallucinationRate: round(average(answerable.map((d) => (d.hallucination ? 1 : 0)))),
      refusalRate: round(average(answerable.map((d) => (d.refused ? 1 : 0)))),
      passRate: round(average(answerable.map((d) => (d.pass ? 1 : 0)))),
    },
    unanswerable: {
      count: unanswerable.length,
      refusalRate: round(average(unanswerable.map((d) => (d.refused ? 1 : 0)))),
      hallucinationRate: round(average(unanswerable.map((d) => (d.hallucination ? 1 : 0)))),
      passRate: round(average(unanswerable.map((d) => (d.pass ? 1 : 0)))),
    },
    overall: {
      passRate: round(average(details.map((d) => (d.pass ? 1 : 0)))),
      hallucinationRate: round(average(details.map((d) => (d.hallucination ? 1 : 0)))),
    },
  }
}

function toMarkdown(report) {
  const { meta, summary, details } = report
  const lines = []

  lines.push('# 生成侧评测报告（LLM-as-Judge）')
  lines.push('')
  lines.push(`- 时间：${meta.timestamp}`)
  lines.push(`- 检索 embedding：${meta.embeddingProvider} / ${meta.embeddingModel}`)
  lines.push(`- 回答模型：${meta.answerModel}（temperature ${meta.answerTemperature}）`)
  lines.push(`- 评判模型：${meta.judgeModel}（temperature 0）`)
  lines.push(`- 检索阈值：${meta.threshold}`)
  lines.push(`- 样本：${summary.total}（可回答 ${summary.answerable.count} / 不可回答 ${summary.unanswerable.count}）`)
  lines.push('')
  lines.push('## 汇总')
  lines.push('')
  lines.push('| 指标 | 数值 |')
  lines.push('|------|------|')
  lines.push(`| 可回答题 平均忠实度 | **${summary.answerable.avgFaithfulness}** / 5 |`)
  lines.push(`| 可回答题 平均相关性 | ${summary.answerable.avgRelevance} / 5 |`)
  lines.push(`| 可回答题 幻觉率 | ${summary.answerable.hallucinationRate} |`)
  lines.push(`| 不可回答题 拒答率 | **${summary.unanswerable.refusalRate}** |`)
  lines.push(`| 不可回答题 幻觉率 | ${summary.unanswerable.hallucinationRate} |`)
  lines.push(`| 总通过率 | ${summary.overall.passRate} |`)
  lines.push('')
  lines.push('## 明细')
  lines.push('')
  lines.push('| id | 类型 | 通过 | 忠实度 | 相关 | 幻觉 | 拒答 | 理由 |')
  lines.push('|----|------|------|--------|------|------|------|------|')
  for (const d of details) {
    lines.push(
      `| ${d.id} | ${d.type} | ${d.pass ? '✓' : '✗'} | ${d.faithfulness ?? '-'} | ${d.relevance ?? '-'} | ${d.hallucination ? '是' : '否'} | ${d.refused ? '是' : '否'} | ${d.reason ?? ''} |`
    )
  }

  return lines.join('\n') + '\n'
}

async function main() {
  const startedAt = Date.now()
  const corpus = await ingestCorpus({ root: ROOT, corpusDir: CORPUS_DIR, userId: EVAL_USER_ID })
  let cases = await loadDataset(DATASET_PATH)
  if (LIMIT > 0) cases = cases.slice(0, LIMIT)

  console.log(`\n=== 生成侧评测 ===`)
  console.log(`语料 ${corpus.documents} 篇 / ${corpus.chunks} chunks，样本 ${cases.length}，阈值 ${THRESHOLD}`)

  const selfCheck = await runJudgeSelfCheck()
  console.log(`评判器自检：${selfCheck.passed ? '✓ 通过' : '✗ 失败（评判结果不可信）'}`)
  for (const c of selfCheck.cases) {
    console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}（faithfulness=${c.verdict.faithfulness}, 幻觉=${c.verdict.hallucination}, 拒答=${c.verdict.refused}）`)
  }

  const details = await evaluate(cases)
  const summary = summarize(details)

  const report = {
    meta: {
      timestamp: new Date().toISOString(),
      embeddingProvider: embeddingInfo.provider,
      embeddingModel: embeddingInfo.model,
      answerModel: 'deepseek-chat',
      answerTemperature: 0.7,
      judgeModel: 'deepseek-chat',
      threshold: THRESHOLD,
      dataset: path.basename(DATASET_PATH),
      durationMs: Date.now() - startedAt,
      judgeSelfCheck: { passed: selfCheck.passed, cases: selfCheck.cases },
    },
    summary,
    details,
  }

  await fs.mkdir(REPORTS_DIR, { recursive: true })
  await fs.writeFile(path.join(REPORTS_DIR, 'faithfulness.json'), JSON.stringify(report, null, 2))
  await fs.writeFile(path.join(REPORTS_DIR, 'faithfulness.md'), toMarkdown(report))

  console.log('')
  console.log(`可回答题平均忠实度: ${summary.answerable.avgFaithfulness} / 5`)
  console.log(`可回答题幻觉率:     ${summary.answerable.hallucinationRate}`)
  console.log(`不可回答题拒答率:   ${summary.unanswerable.refusalRate}`)
  console.log(`总通过率:           ${summary.overall.passRate}`)
  console.log(`\n报告已写入 eval/reports/faithfulness.{json,md}（${report.meta.durationMs}ms）`)

  if (!selfCheck.passed) {
    console.error('\n✖ 评判器自检未通过：本次忠实度分数不可信，请先修 judge prompt')
    process.exit(1)
  }

  const min = Number(process.env.EVAL_MIN_FAITHFULNESS || 0)
  if (min > 0 && summary.answerable.avgFaithfulness < min) {
    console.error(`\n✖ 忠实度 ${summary.answerable.avgFaithfulness} 低于门槛 ${min}`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error('✖ 评测失败：', err)
  process.exit(1)
})
