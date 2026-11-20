// server/scripts/lib/eval-helpers.mjs
// 评测脚本共用的工具：语料入库、数据集加载、聚合函数。
import fs from 'node:fs/promises'
import path from 'node:path'
import { ingestDocument, getDocRegistry } from '../../src/services/rag/ingest.js'

/**
 * 把 eval/corpus 下的文档入库。
 * 注意：ingestDocument 成功后会把文件删掉，所以先复制到 uploads。
 */
export async function ingestCorpus({ root, corpusDir, userId }) {
  const files = (await fs.readdir(corpusDir)).filter((f) => f.endsWith('.md')).sort()

  // CI 是干净环境，uploads/ 被 gitignore，不存在；先建目录再拷贝
  const uploadsDir = path.join(root, 'uploads')
  await fs.mkdir(uploadsDir, { recursive: true })

  for (const file of files) {
    const tmpPath = path.join(uploadsDir, `eval_${Date.now()}_${file}`)
    await fs.copyFile(path.join(corpusDir, file), tmpPath)

    await ingestDocument({
      userId,
      filePath: tmpPath,
      fileName: file,
      title: file.replace(/\.md$/, ''),
      category: 'eval',
    })
  }

  const docs = getDocRegistry(userId)
  return {
    documents: docs.length,
    chunks: docs.reduce((sum, d) => sum + d.chunks, 0),
  }
}

export async function loadDataset(filePath) {
  const raw = await fs.readFile(filePath, 'utf8')
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

export function average(values) {
  if (values.length === 0) return 0
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

export function round(value, digits = 3) {
  return Number(value.toFixed(digits))
}

export function parseArg(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.find((a) => a.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}
