// server/scripts/eval-rag.mjs
// ─────────────────────────────────────────────────────────────
// RAG 检索评测。
//
// 回答一个问题：**我的检索到底好不好？好多少？**
//
// 指标：
// - Recall@5：正确答案所在的文档有没有进前 5
// - MRR@5：第一个正确结果排在第几（1/rank 的平均）
// - Hit@1：第一个结果就对的比例
// - Abstention：语料里没有答案时，系统能不能「检索不到」
//
// 用法：
//   pnpm eval                     使用配置里的 embedding（默认云端）
//   EMBEDDING_PROVIDER=local pnpm eval   离线可复现（CI 用）
//   pnpm eval --k=10              调整 top-k
// ─────────────────────────────────────────────────────────────
import 'dotenv/config'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 评测不需要业务日志，只保留警告/错误
if (!process.env.LOG_LEVEL) process.env.LOG_LEVEL = 'warn'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CORPUS_DIR = path.join(ROOT, 'eval/corpus')
const DATASET_PATH = path.join(ROOT, 'eval/datasets/workmind-qa.jsonl')
const REPORTS_DIR = path.join(ROOT, 'eval/reports')

const EVAL_USER_ID = 'eval-user'

// 动态 import：确保上面的 LOG_LEVEL 在 config 加载前生效
const { ingestCorpus, loadDataset, average, round, parseArg } = await import('./lib/eval-helpers.mjs')
const { retrieveDocs, SIMILARITY_THRESHOLD } = await import('../src/services/rag/query.js')
const { embeddingInfo } = await import('../src/services/embeddings.js')
const { config } = await import('../src/config/index.js')

const TOP_K = Number(parseArg('k', 5))

async function evaluate(cases) {
  const details = []

  for (const testCase of cases) {
    const docs = await retrieveDocs(testCase.question, {
      userId: EVAL_USER_ID,
      k: TOP_K,
      minScore: 0, // 评测要看完整排序，不能被阈值截断
    })

    const rank = testCase.source
      ? docs.findIndex((doc) => doc.fileName === testCase.source) + 1
      : 0

    // 语料里没有答案时，检索结果是否全部低于阈值（= 正确弃答）
    const aboveThreshold = docs.filter((doc) => doc.score > SIMILARITY_THRESHOLD).length

    details.push({
      id: testCase.id,
      type: testCase.type,
      question: testCase.question,
      expectedSource: testCase.source,
      rank: rank || null,
      hitAt1: rank === 1,
      hitAtK: rank > 0,
      reciprocalRank: rank > 0 ? 1 / rank : 0,
      top1Source: docs[0]?.fileName || null,
      top1Score: docs[0]?.score ?? 0,
      aboveThreshold,
      abstained: aboveThreshold === 0,
    })
  }

  return details
}

/**
 * 用评测集校准相似度阈值。
 *
 * 为什么必须校准？不同 embedding 模型的相似度分布完全不同：
 * 智谱对无关问题的 Top1 分数也有 0.4 左右，阈值 0.3 等于「永不弃答」。
 * 这里扫描 [0.05, 0.85]，选出让「答对 + 正确弃答」总数最高的阈值。
 */
function calibrateThreshold(details) {
  const answerable = details.filter((d) => d.type !== 'unanswerable')
  const unanswerable = details.filter((d) => d.type === 'unanswerable')

  let best = null

  for (let t = 0.05; t <= 0.8501; t += 0.01) {
    const threshold = round(t, 2)

    // 可回答：Top1 必须命中，且分数要过阈值（否则会被误弃答）
    const answerableOk = answerable.filter(
      (d) => d.hitAt1 && d.top1Score > threshold
    ).length
    // 不可回答：Top1 必须低于阈值（正确弃答）
    const unanswerableOk = unanswerable.filter((d) => d.top1Score <= threshold).length

    const accuracy = (answerableOk + unanswerableOk) / details.length

    if (!best || accuracy > best.accuracy) {
      best = {
        threshold,
        accuracy: round(accuracy),
        answerableOk,
        unanswerableOk,
      }
    }
  }

  return best
}

function summarize(details) {
  const answerable = details.filter((d) => d.type !== 'unanswerable')
  const unanswerable = details.filter((d) => d.type === 'unanswerable')

  const byType = {}
  for (const type of ['fact', 'paraphrase']) {
    const group = details.filter((d) => d.type === type)
    byType[type] = {
      total: group.length,
      recallAtK: round(average(group.map((d) => (d.hitAtK ? 1 : 0)))),
      hitAt1: round(average(group.map((d) => (d.hitAt1 ? 1 : 0)))),
      mrr: round(average(group.map((d) => d.reciprocalRank))),
      avgTop1Score: round(average(group.map((d) => d.top1Score))),
    }
  }

  return {
    total: details.length,
    answerable: answerable.length,
    unanswerable: unanswerable.length,
    recallAtK: round(average(answerable.map((d) => (d.hitAtK ? 1 : 0)))),
    hitAt1: round(average(answerable.map((d) => (d.hitAt1 ? 1 : 0)))),
    mrr: round(average(answerable.map((d) => d.reciprocalRank))),
    abstentionRate: round(average(unanswerable.map((d) => (d.abstained ? 1 : 0)))),
    avgTop1ScoreAnswerable: round(average(answerable.map((d) => d.top1Score))),
    avgTop1ScoreUnanswerable: round(average(unanswerable.map((d) => d.top1Score))),
    byType,
    calibration: calibrateThreshold(details),
  }
}

function toMarkdown(report) {
  const { meta, summary, details } = report
  const lines = []

  lines.push('# RAG 检索评测报告')
  lines.push('')
  lines.push(`- 时间：${meta.timestamp}`)
  lines.push(`- Embedding：${meta.embeddingProvider} / ${meta.embeddingModel}`)
  lines.push(`- 语料：${meta.documents} 篇文档，${meta.chunks} 个 chunk（size=${meta.chunkSize}, overlap=${meta.chunkOverlap}）`)
  lines.push(`- 数据集：${meta.dataset}（${summary.total} 条）`)
  lines.push(`- Top-K：${meta.topK}，相似度阈值：${meta.threshold}`)
  lines.push('')
  lines.push('## 汇总')
  lines.push('')
  lines.push('| 指标 | 数值 |')
  lines.push('|------|------|')
  lines.push(`| Recall@${meta.topK}（可回答） | **${summary.recallAtK}** |`)
  lines.push(`| Hit@1（可回答） | ${summary.hitAt1} |`)
  lines.push(`| MRR@${meta.topK}（可回答） | ${summary.mrr} |`)
  lines.push(`| 弃答率（不可回答） | ${summary.abstentionRate} |`)
  lines.push(`| Top1 平均分（可回答） | ${summary.avgTop1ScoreAnswerable} |`)
  lines.push(`| Top1 平均分（不可回答） | ${summary.avgTop1ScoreUnanswerable} |`)
  lines.push('')
  lines.push('## 阈值校准')
  lines.push('')
  lines.push('| 项 | 值 |')
  lines.push('|----|----|')
  lines.push(`| 当前阈值 | ${meta.threshold} |`)
  lines.push(`| 推荐阈值 | **${summary.calibration.threshold}** |`)
  lines.push(`| 该阈值下综合准确率 | ${summary.calibration.accuracy} |`)
  lines.push(`| 可回答命中数 | ${summary.calibration.answerableOk} |`)
  lines.push(`| 正确弃答数 | ${summary.calibration.unanswerableOk} |`)
  lines.push('')
  lines.push('## 分题型')
  lines.push('')
  lines.push('| 题型 | 数量 | Recall@K | Hit@1 | MRR | Top1 均分 |')
  lines.push('|------|------|----------|-------|-----|-----------|')
  for (const [type, m] of Object.entries(summary.byType)) {
    lines.push(`| ${type} | ${m.total} | ${m.recallAtK} | ${m.hitAt1} | ${m.mrr} | ${m.avgTop1Score} |`)
  }
  lines.push('')
  lines.push('## 明细')
  lines.push('')
  lines.push('| id | 类型 | 命中 | 排名 | Top1 来源 | 分数 | 问题 |')
  lines.push('|----|------|------|------|-----------|------|------|')
  for (const d of details) {
    const hit = d.type === 'unanswerable' ? (d.abstained ? '✓弃答' : '✗误检') : d.hitAtK ? '✓' : '✗'
    lines.push(
      `| ${d.id} | ${d.type} | ${hit} | ${d.rank ?? '-'} | ${d.top1Source ?? '-'} | ${d.top1Score} | ${d.question} |`
    )
  }

  return lines.join('\n') + '\n'
}

async function main() {
  const startedAt = Date.now()
  const corpus = await ingestCorpus({ root: ROOT, corpusDir: CORPUS_DIR, userId: EVAL_USER_ID })
  const cases = await loadDataset(DATASET_PATH)

  const details = await evaluate(cases)
  const summary = summarize(details)

  const report = {
    meta: {
      timestamp: new Date().toISOString(),
      embeddingProvider: embeddingInfo.provider,
      embeddingModel: embeddingInfo.model,
      documents: corpus.documents,
      chunks: corpus.chunks,
      chunkSize: config.rag.chunkSize,
      chunkOverlap: config.rag.chunkOverlap,
      dataset: path.basename(DATASET_PATH),
      topK: TOP_K,
      threshold: SIMILARITY_THRESHOLD,
      durationMs: Date.now() - startedAt,
    },
    summary,
    details,
  }

  await fs.mkdir(REPORTS_DIR, { recursive: true })
  await fs.writeFile(path.join(REPORTS_DIR, 'latest.json'), JSON.stringify(report, null, 2))
  await fs.writeFile(path.join(REPORTS_DIR, 'latest.md'), toMarkdown(report))

  console.log('\n=== RAG 检索评测 ===')
  console.log(`embedding: ${embeddingInfo.provider}/${embeddingInfo.model}`)
  console.log(`语料: ${corpus.documents} 篇 / ${corpus.chunks} chunks`)
  console.log(`样本: ${summary.total}（可回答 ${summary.answerable}，不可回答 ${summary.unanswerable}）`)
  console.log('')
  console.log(`Recall@${TOP_K}: ${summary.recallAtK}`)
  console.log(`Hit@1:       ${summary.hitAt1}`)
  console.log(`MRR@${TOP_K}:      ${summary.mrr}`)
  console.log(`弃答率:      ${summary.abstentionRate}（阈值 ${SIMILARITY_THRESHOLD}）`)
  console.log(
    `推荐阈值:    ${summary.calibration.threshold}（综合准确率 ${summary.calibration.accuracy}，可回答命中 ${summary.calibration.answerableOk}/${summary.answerable}，正确弃答 ${summary.calibration.unanswerableOk}/${summary.unanswerable}）`
  )
  console.log(
    `Top1 均分:   可回答 ${summary.avgTop1ScoreAnswerable} / 不可回答 ${summary.avgTop1ScoreUnanswerable}`
  )
  console.log('')
  console.log(`报告已写入 eval/reports/latest.{json,md}（${report.meta.durationMs}ms）`)

  // 给 CI 用：低于门槛就非 0 退出
  const MIN_RECALL = Number(process.env.EVAL_MIN_RECALL || 0)
  if (MIN_RECALL > 0 && summary.recallAtK < MIN_RECALL) {
    console.error(`\n✖ Recall@${TOP_K} ${summary.recallAtK} 低于门槛 ${MIN_RECALL}`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error('✖ 评测失败：', err)
  process.exit(1)
})
