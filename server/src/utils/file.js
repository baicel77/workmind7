// server/src/utils/file.js
// ─────────────────────────────────────────────────────────────
// 上传文件校验。
//
// 为什么光看扩展名不够？
// 因为扩展名是客户端说了算的。攻击者可以把一个 HTML/EXE/脚本改名成 .pdf，
// 如果你后面用解析器处理它，可能触发解析器漏洞；如果直接对外提供下载，
// 就是存储型 XSS。
//
// 正确做法：读文件头（magic bytes），用内容判断类型。
// 「永远不要相信客户端声明的类型」——这是上传功能的铁律。
// ─────────────────────────────────────────────────────────────
import { open } from 'node:fs/promises'
import path from 'node:path'
import { AppError } from './errors.js'

const PDF_MAGIC = Buffer.from('%PDF-')

async function readHead(filePath, bytes = 8) {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/**
 * 校验上传文件内容与扩展名是否一致。不一致直接抛 422。
 * @param {string} filePath 磁盘上的临时路径
 * @param {string} ext      扩展名（小写，带点）
 */
export async function assertUploadSafe(filePath, ext) {
  const head = await readHead(filePath)

  if (head.length === 0) {
    throw new AppError('VALIDATION_FAILED', { message: '文件内容为空', expose: true })
  }

  if (ext === '.pdf') {
    if (!head.subarray(0, 5).equals(PDF_MAGIC)) {
      throw new AppError('VALIDATION_FAILED', {
        message: '文件内容不是合法 PDF（扩展名不可信）',
        expose: true,
      })
    }
    return
  }

  // .txt / .md：包含 NUL 字节说明是二进制文件改了扩展名
  if (head.includes(0)) {
    throw new AppError('VALIDATION_FAILED', {
      message: '文本文件包含二进制内容',
      expose: true,
    })
  }
}

/**
 * 清洗文件名：去掉路径分隔符和控制字符。
 * multer 落盘用的是随机名，但原始文件名会写进数据库、显示在页面，
 * 不洗的话至少有两个风险：路径穿越（如果将来用它拼路径）、XSS（如果前端 v-html）。
 */
export function sanitizeFileName(name) {
  return path
    .basename(String(name || 'file'))
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 200)
}
