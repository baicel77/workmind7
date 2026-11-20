// server/src/config/schema.js
// ─────────────────────────────────────────────────────────────
// 配置 schema：把「环境变量字典」解析成强类型配置对象。
//
// 设计要点（面试会问）：
// 1. 这是纯函数：不读 process.env、不做 IO、不 exit。输入什么、输出什么，可单测。
// 2. 校验发生在「启动时」而不是「第一次用到时」——fail fast，别让错误等到半夜。
// 3. 一次把所有错误列全，而不是发现一个报一个。
// ─────────────────────────────────────────────────────────────
import { z } from 'zod'

// 环境变量永远有「空字符串 ≠ 未设置」的坑。
// .env 里写 `FOO=` 传进来是 ''，不是 undefined。
// 如果直接 z.string().optional()，'' 会被当成合法值放过去。
const emptyToUndefined = (v) =>
  typeof v === 'string' && v.trim() === '' ? undefined : v

const EnvSchema = z.object({
  // ── 运行环境 ────────────────────────────────────────────────
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // z.coerce：环境变量是字符串，必须显式转换。
  // 注意：不要写 Number(PORT) || 3000 —— PORT=0 是合法端口，但 0 || 3000 = 3000，
  // 而且 PORT=abc 会变成 NaN 再被 || 吞掉，你会以为自己监听在 3000。
  PORT: z.coerce
    .number({ invalid_type_error: 'PORT 必须是 1~65535 的整数' })
    .int('PORT 必须是整数')
    .min(1, 'PORT 不能小于 1')
    .max(65535, 'PORT 不能大于 65535')
    .default(3000),

  ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),

  // ── AI 供应商 ───────────────────────────────────────────────
  DEEPSEEK_API_KEY: z.preprocess(
    emptyToUndefined,
    z
      .string({ required_error: '缺少 DEEPSEEK_API_KEY（对话模型必填）' })
      .min(1, 'DEEPSEEK_API_KEY 不能为空')
  ),
  OPENAI_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  ZHIPU_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  PRIMARY_MODEL: z.string().min(1).default('deepseek-chat'),
  EMBED_MODEL: z.string().min(1).default('BAAI/bge-m3'),
  EMBED_BASE_URL: z.string().url().default('https://api.siliconflow.cn/v1'),
  // 向量化供应商：auto=有 key 用云端，没有则退化为本地确定式哈希向量
  // local 用于 CI/离线评测，保证结果可复现、不依赖第三方
  EMBEDDING_PROVIDER: z.enum(['auto', 'local', 'zhipu', 'openai']).default('auto'),

  // ── 运行时参数 ──────────────────────────────────────────────
  CACHE_TTL: z.coerce.number().int().positive().default(1_800_000),

  // 日志级别同样是枚举：写 LOG_LEVEL=verbose 应该启动失败，而不是静默降级成 info
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
    .default('info'),

  // ── 数据库 ──────────────────────────────────────────────────
  // 不给默认值：生产环境绝不允许「连不上就悄悄连 localhost」，
  // 那种默认值会让你以为在操作测试库，实际写的是线上库。
  DATABASE_URL: z
    .string({ required_error: '缺少 DATABASE_URL（数据库连接串必填）' })
    .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL 必须是 postgres:// 或 postgresql:// 开头'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  // ── RAG 切分参数（评测时要能改，才能做对照实验）────────────
  RAG_CHUNK_SIZE: z.coerce.number().int().min(100).max(2000).default(300),
  RAG_CHUNK_OVERLAP: z.coerce.number().int().min(0).max(500).default(40),

  // ── 鉴权 ────────────────────────────────────────────────────
  // 故意不设默认值：默认密钥 = 所有人都能伪造 token。
  // 占位符 change-me 长度不够，会直接启动失败，逼你换掉。
  JWT_SECRET: z
    .string({ required_error: '缺少 JWT_SECRET（用 openssl rand -hex 32 生成）' })
    .min(32, 'JWT_SECRET 至少 32 个字符（用 openssl rand -hex 32 生成）'),
  JWT_TTL: z.string().min(1).default('7d'),
})

/**
 * 解析并校验环境变量。失败时抛错，由调用方决定怎么展示、要不要退出。
 * @param {Record<string, string | undefined>} env
 */
export function parseConfig(env = process.env) {
  const result = EnvSchema.safeParse(env)

  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `  • ${issue.path.join('.') || '(root)'}：${issue.message}`)
      .join('\n')

    const err = new Error(`环境变量校验失败：\n${detail}`)
    err.name = 'ConfigError'
    throw err
  }

  const e = result.data

  return {
    app: {
      port: e.PORT,
      env: e.NODE_ENV,
      // 派生字段集中算好，业务代码不用到处写 env === 'production'
      isProd: e.NODE_ENV === 'production',
      isTest: e.NODE_ENV === 'test',
      allowedOrigins: e.ALLOWED_ORIGINS.split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    },
    ai: {
      deepseekKey: e.DEEPSEEK_API_KEY,
      openaiKey: e.OPENAI_API_KEY,
      zhipuKey: e.ZHIPU_API_KEY,
      primaryModel: e.PRIMARY_MODEL,
      embedModel: e.EMBED_MODEL,
      embeddingProvider: e.EMBEDDING_PROVIDER,
      baseURL: 'https://api.deepseek.com/v1',
      embedBaseURL: e.EMBED_BASE_URL,
    },
    cache: {
      ttl: e.CACHE_TTL,
    },
    db: {
      url: e.DATABASE_URL,
      poolMax: e.DB_POOL_MAX,
    },
    rag: {
      chunkSize: e.RAG_CHUNK_SIZE,
      chunkOverlap: e.RAG_CHUNK_OVERLAP,
    },
    auth: {
      jwtSecret: e.JWT_SECRET,
      jwtTtl: e.JWT_TTL,
    },
    log: {
      level: e.LOG_LEVEL,
    },
  }
}

/**
 * 把密钥打码后再输出。日志、启动摘要、错误上报都只能用打码后的值。
 * @param {string | undefined} value
 */
export function maskSecret(value) {
  if (!value) return '(未配置)'
  if (value.length <= 8) return '****'
  return `${value.slice(0, 4)}****${value.slice(-2)}`
}

/**
 * 数据库连接串里带密码，打日志前必须打码。
 * 不要用正则硬替换 —— URL 里的密码可能包含 @、: 等字符，用 URL 解析更可靠。
 */
export function maskDatabaseUrl(url) {
  try {
    const parsed = new URL(url)
    if (parsed.password) parsed.password = '****'
    return parsed.toString()
  } catch {
    return '(invalid url)'
  }
}
