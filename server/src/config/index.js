// server/src/config/index.js
// 统一配置入口：业务代码只 import { config }，永远不要直接读 process.env。
//
// 这个文件只做三件事：
// 1. 加载 .env
// 2. 调用纯函数 parseConfig 校验
// 3. 校验失败时打印人话并拒绝启动
//
// 为什么校验失败必须退出？
// 因为「带病启动」比「启动失败」危险得多：
// - 启动失败：部署流水线立刻红灯，5 秒内发现
// - 带病启动：服务活着但功能坏了一半，可能几天后才被用户发现
import 'dotenv/config'
import { parseConfig, maskSecret, maskDatabaseUrl } from './schema.js'

function loadConfig() {
  try {
    return parseConfig(process.env)
  } catch (err) {
    // ⚠️ 这里是全项目唯一允许用 console 的地方：
    // 日志系统依赖 config，config 失败时 logger 还不存在，只能直接写 stderr。
    console.error('\n✖ 配置加载失败，服务拒绝启动\n')
    console.error(err.message)
    console.error('\n对照 server/.env.example 检查 server/.env：')
    console.error('  cp server/.env.example server/.env\n')
    process.exit(1)
  }
}

export const config = loadConfig()

// 启动摘要：把关键配置打出来，方便排查「到底加载的是哪份配置」
// 密钥一律打码，绝不落日志
export function describeConfig() {
  return {
    port: config.app.port,
    logLevel: config.log.level,
    allowedOrigins: config.app.allowedOrigins,
    database: maskDatabaseUrl(config.db.url),
    dbPoolMax: config.db.poolMax,
    jwtTtl: config.auth.jwtTtl,
    primaryModel: config.ai.primaryModel,
    embedModel: config.ai.embedModel,
    deepseekKey: maskSecret(config.ai.deepseekKey),
    zhipuKey: config.ai.zhipuKey ? '已配置' : '未配置',
    openaiKey: config.ai.openaiKey ? '已配置' : '未配置',
  }
}
