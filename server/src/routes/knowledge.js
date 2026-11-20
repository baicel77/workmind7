// server/src/routes/knowledge.js
// 知识库路由：文档管理（上传/列表/删除）+ RAG 问答（流式）
import express from 'express'
import multer from 'multer'
import path from 'path'
import fs from 'node:fs/promises'
import { ingestDocument, getDocRegistry, deleteDocument } from '../services/rag/ingest.js'
import { ragQueryStream } from '../services/rag/query.js'
import { rateLimiter, llmRateLimiter } from '../middleware/index.js'
import { AppError, sendSseError } from '../utils/errors.js'
import { assertUploadSafe, sanitizeFileName } from '../utils/file.js'
import { logger } from '../utils/logger.js'
import { recordApiCall } from './monitor.js'

export const knowledgeRouter = express.Router()

// ── multer 文件上传配置 ────────────────────────────────────────
// memoryStorage：文件先存内存，再由业务代码决定怎么处理
// diskStorage：直接存磁盘（大文件推荐）
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, './uploads/'),
    filename:    (req, file, cb) => {
      const ext  = path.extname(file.originalname)
      const name = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}${ext}`
      cb(null, name)
    },
  }),
  limits: {
    fileSize: 10 * 1024 * 1024,  // 最大 10MB
  },
  fileFilter: (req, file, cb) => {
    // 只允许这几种格式
    const allowed = ['.txt', '.md', '.pdf']
    const ext = path.extname(file.originalname).toLowerCase()
    if (allowed.includes(ext)) {
      cb(null, true)
    } else {
      cb(new Error(`不支持的文件格式 ${ext}，只支持 ${allowed.join(', ')}`))
    }
  },
})

// ── POST /api/knowledge/documents ─────────────────────────────
// 上传文档并入库
// 支持两种方式：1) 上传文件  2) 直接传文本内容
knowledgeRouter.post('/documents', rateLimiter, (req, res, next) => {
  // multer 的业务逻辑用回调形式，这里手动接住它的错误，
  // 否则会绕过统一错误处理
  upload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return next(
        new AppError('VALIDATION_FAILED', {
          message: uploadErr.message || '文件上传失败',
          expose: true,
        })
      )
    }

    const cleanup = async () => {
      if (req.file?.path) await fs.unlink(req.file.path).catch(() => {})
    }

    try {
      let docMeta

      if (req.file) {
        const originalName = sanitizeFileName(req.file.originalname)
        const ext = path.extname(originalName).toLowerCase()

        // 扩展名只是第一道门。真正的类型判断要看文件头 ——
        // 客户端可以把任何文件改名成 .pdf
        await assertUploadSafe(req.file.path, ext)

        docMeta = await ingestDocument({
          userId: req.user.id,
          filePath: req.file.path,
          fileName: originalName,
          title: req.body.title || originalName.replace(/\.[^.]+$/, ''),
          category: req.body.category || '通用',
        })
      } else if (req.body.content) {
        // 直接粘贴文本：先落临时文件，再走统一入库流程
        const tmpPath = `./uploads/tmp_${Date.now()}.txt`
        await fs.writeFile(tmpPath, req.body.content, 'utf-8')

        docMeta = await ingestDocument({
          userId: req.user.id,
          filePath: tmpPath,
          fileName: `${sanitizeFileName(req.body.title || '文本内容')}.txt`,
          title: req.body.title || '未命名文档',
          category: req.body.category || '通用',
        })
      } else {
        throw new AppError('BAD_REQUEST', {
          message: '请上传文件或提供文本内容',
          expose: true,
        })
      }

      res.json({ success: true, document: docMeta })
    } catch (err) {
      // 处理失败要删掉临时文件，否则上传目录会越积越多
      await cleanup()
      next(err)
    }
  })
})

// ── GET /api/knowledge/documents ──────────────────────────────
// 获取所有已入库的文档
knowledgeRouter.get('/documents', (req, res) => {
  const docs = getDocRegistry(req.user.id)
  const { category } = req.query

  const filtered = category
    ? docs.filter(d => d.category === category)
    : docs

  res.json({ documents: filtered })
})

// ── DELETE /api/knowledge/documents/:docId ─────────────────────
// 删除文档（从向量库和注册表中删除）
knowledgeRouter.delete('/documents/:docId', async (req, res) => {
  try {
    await deleteDocument(req.params.docId, req.user.id)
    res.json({ success: true })
  } catch (err) {
    res.status(404).json({ error: { message: err.message } })
  }
})

// ── POST /api/knowledge/query/stream ──────────────────────────
// RAG 问答（流式）：先推送来源，再流式推送回答
knowledgeRouter.post('/query/stream', llmRateLimiter, async (req, res) => {
  const { question, category } = req.body

  if (!question?.trim()) {
    return res.status(400).json({ error: { message: '问题不能为空' } })
  }

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')

  const send = (event, data) => {
    if (!res.writableEnded) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
  }

  const startMs = Date.now()

  try {
    send('status', { message: '正在检索相关文档...' })

    const { sources, streamAnswer } = await ragQueryStream(question, { category, userId: req.user.id })

    // 先推送检索到的来源（让用户看到在参考哪些文档）
    send('sources', { sources })

    if (!sources.length) {
      send('token', { token: '知识库中未找到相关内容，请尝试上传相关文档后再提问。' })
      send('done', {})
      // 无相关内容时仍记录一次调用
      const latencyMs = Date.now() - startMs
      recordApiCall({ feature: 'knowledge', latencyMs })
      return res.end()
    }

    send('status', { message: '正在生成回答...' })

    // 流式推送回答，统计输出 token
    let outputTokens = 0
    for await (const token of streamAnswer()) {
      send('token', { token })
      outputTokens += token.length // 估算：按字符数近似 token
    }

    // 估算输入 token（问题 + 检索到的文档内容）
    const inputTokens = Math.ceil(question.length / 4) +
      sources.reduce((sum, s) => sum + Math.ceil(s.content.length / 4), 0)

    const latencyMs = Date.now() - startMs
    send('done', {})
    logger.info('knowledge: query done', {
      question: question.slice(0, 40),
      sources:  sources.length,
      inputTokens,
      outputTokens,
    })
    // 记录 API 调用
    recordApiCall({
      feature: 'knowledge',
      inputTokens,
      outputTokens,
      latencyMs,
    })
  } catch (err) {
    logger.error('knowledge: query error', { error: err.message })
    sendSseError(res, err)
  } finally {
    if (!res.writableEnded) res.end()
  }
})

// ── GET /api/knowledge/categories ─────────────────────────────
// 获取所有分类（前端筛选用）
knowledgeRouter.get('/categories', (req, res) => {
  const docs = getDocRegistry(req.user.id)
  const categories = [...new Set(docs.map(d => d.category))]
  res.json({
    categories: [
      { value: '', label: '全部文档' },
      ...categories.map(c => ({ value: c, label: c })),
    ],
  })
})
