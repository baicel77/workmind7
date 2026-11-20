// server/scripts/check-config.mjs
// ─────────────────────────────────────────────────────────────
// 配置自检脚本：不启动服务，只验证环境变量。
//
// 用途：放进 CI 或部署流水线的第一步。
// 让「密钥没配」在构建阶段就暴露，而不是部署完成后用户点了才发现。
//
// 用法：node scripts/check-config.mjs
// ─────────────────────────────────────────────────────────────
import { describeConfig } from '../src/config/index.js'

console.log('✓ 配置校验通过')
console.log(JSON.stringify(describeConfig(), null, 2))
