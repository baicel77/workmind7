// server/src/services/embeddings.js
// ─────────────────────────────────────────────────────────────
// 向量化服务：可插拔供应商。
//
// 为什么需要「本地哈希向量」这种看起来不高级的东西？
// 因为**评测必须可复现**。
// 如果每次跑评测都要调第三方 embedding API，会出现：
// - 网络抖动 → 评测失败，CI 红灯但不是代码问题
// - 供应商升级模型 → 指标漂移，你分不清是代码变了还是模型变了
// - 花钱、慢、并发受限
//
// 本地实现用「字符 2-gram + 哈希桶」：不联网、确定性、对中文的词汇重叠很敏感。
// 它不代表生产效果，但足以让 CI 验证「检索链路没坏、排序没退化」。
// 真实指标用 EMBEDDING_PROVIDER=zhipu 跑。
// ─────────────────────────────────────────────────────────────
import { ZhipuAIEmbeddings } from '@langchain/community/embeddings/zhipuai'
import { OpenAIEmbeddings } from '@langchain/openai'
import { config } from '../config/index.js'
import { logger } from '../utils/logger.js'

const LOCAL_DIMENSIONS = 512

function hashToken(token) {
  // FNV-1a：简单、快、分布够均匀
  let hash = 2166136261
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/**
 * 中英混合分词：
 * - 英文/数字按单词切
 * - 中文按 2-gram 切（中文没有空格，bigram 是最实用的近似）
 */
export function tokenizeForEmbedding(text) {
  const normalized = String(text ?? '')
    .toLowerCase()
    .normalize('NFKC')

  const tokens = []

  for (const word of normalized.match(/[a-z0-9_]+/g) || []) tokens.push(word)

  for (const segment of normalized.match(/[\u4e00-\u9fff]+/g) || []) {
    if (segment.length === 1) {
      tokens.push(segment)
      continue
    }
    for (let i = 0; i < segment.length - 1; i += 1) {
      tokens.push(segment.slice(i, i + 2))
    }
  }

  return tokens
}

export class LocalHashEmbeddings {
  constructor({ dimensions = LOCAL_DIMENSIONS } = {}) {
    this.dimensions = dimensions
  }

  async embedDocuments(texts) {
    return texts.map((text) => this.embed(text))
  }

  async embedQuery(text) {
    return this.embed(text)
  }

  embed(text) {
    const vector = new Array(this.dimensions).fill(0)

    for (const token of tokenizeForEmbedding(text)) {
      vector[hashToken(token) % this.dimensions] += 1
    }

    // L2 归一化：之后余弦相似度就等价于点积，计算更快
    let norm = 0
    for (const value of vector) norm += value * value
    norm = Math.sqrt(norm) || 1

    return vector.map((value) => value / norm)
  }
}

function build() {
  const provider = config.ai.embeddingProvider

  if (provider === 'local') {
    return { provider: 'local', model: `hash-${LOCAL_DIMENSIONS}`, instance: new LocalHashEmbeddings() }
  }

  if ((provider === 'zhipu' || provider === 'auto') && config.ai.zhipuKey) {
    return {
      provider: 'zhipu',
      model: 'embedding-3',
      instance: new ZhipuAIEmbeddings({
        apiKey: config.ai.zhipuKey,
        modelName: 'embedding-3',
      }),
    }
  }

  if ((provider === 'openai' || provider === 'auto') && config.ai.openaiKey) {
    return {
      provider: 'openai',
      model: config.ai.embedModel,
      instance: new OpenAIEmbeddings({
        model: config.ai.embedModel,
        apiKey: config.ai.openaiKey,
        configuration: { baseURL: config.ai.embedBaseURL },
      }),
    }
  }

  logger.warn('embeddings.fallback_local', {
    reason: '未配置可用的云端 embedding，退化为本地哈希向量',
  })
  return { provider: 'local', model: `hash-${LOCAL_DIMENSIONS}`, instance: new LocalHashEmbeddings() }
}

const selected = build()

export const embeddings = selected.instance

/** 用于评测报告：记录这次用的是哪个供应商、哪个模型 */
export const embeddingInfo = {
  provider: selected.provider,
  model: selected.model,
}
