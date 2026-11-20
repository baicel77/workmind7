// server/scripts/verify-all.mjs
// ─────────────────────────────────────────────────────────────
// 一键跑完所有验收：启动服务 → 逐套执行 → 汇总。
//
// 为什么要重启两次服务？
// 因为登录限流是「5 次失败后 429」，认证脚本和可靠性脚本都会消耗同一个桶。
// 不隔离的话，第二套会因为「桶已经被上一套用掉」而误报失败。
//
// 用法：pnpm verify:all
// ─────────────────────────────────────────────────────────────
import { spawn } from 'node:child_process'
import process from 'node:process'

const PORT = Number(process.env.VERIFY_PORT || 3999)
const BASE = `http://127.0.0.1:${PORT}`

const results = []
let server = null

function startServer() {
  server = spawn(process.execPath, ['src/index.js'], {
    env: { ...process.env, PORT: String(PORT), LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  server.stderr.on('data', (chunk) => {
    const text = String(chunk)
    if (text.includes('ERROR') || text.includes('FATAL')) process.stderr.write(text)
  })
}

async function waitForServer(timeoutMs = 15_000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/health/live`, { signal: AbortSignal.timeout(1000) })
      if (res.ok) return
    } catch {
      // 还没起来
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`服务在 ${timeoutMs}ms 内没有就绪`)
}

async function stopServer() {
  if (!server) return
  server.kill('SIGTERM')
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      server?.kill('SIGKILL')
      resolve()
    }, 5000)
    server.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  server = null
}

function runSuite(name, script, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, BASE_URL: BASE, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let output = ''
    child.stdout.on('data', (c) => {
      output += c
    })
    child.stderr.on('data', (c) => {
      output += c
    })

    child.on('exit', (code) => {
      const passed = code === 0
      const lastLine = output.trim().split('\n').filter(Boolean).pop() || ''
      results.push({ name, passed, detail: lastLine })
      console.log(`${passed ? '✓' : '✗'} ${name}  ${lastLine}`)
      if (!passed) console.log(output.split('\n').slice(-15).join('\n'))
      resolve(passed)
    })
  })
}

async function main() {
  console.log('\n=== 一键验收 ===\n')

  // 第一轮：认证 / 越权 / 安全（共享限流桶，但都不依赖登录限流配额）
  startServer()
  await waitForServer()
  await runSuite('认证安全', 'scripts/verify-auth.mjs')
  await runSuite('越权隔离', 'scripts/verify-authz.mjs')
  await runSuite('AI 安全', 'scripts/verify-security.mjs')
  await stopServer()

  // 第二轮：可靠性（需要干净的登录限流桶）
  startServer()
  await waitForServer()
  await runSuite('可靠性', 'scripts/verify-resilience.mjs')
  await stopServer()

  // 不需要服务：数据库约束 + 单元/集成测试
  await runSuite('数据库约束', 'scripts/verify-db.mjs')

  await new Promise((resolve) => {
    const child = spawn('pnpm', ['test'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })

    child.on('exit', (code) => {
      const passed = code === 0
      const match = output.match(/Tests\s+(\d+) passed/)
      const detail = passed ? `${match ? match[1] : '?'} passed` : '失败'
      results.push({ name: '单元 + 集成测试', passed, detail })
      console.log(`${passed ? '✓' : '✗'} 单元 + 集成测试  ${detail}`)
      resolve()
    })
  })

  const failed = results.filter((r) => !r.passed)
  console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 套失败`}（${results.length} 套）`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main()
  .catch(async (err) => {
    console.error('✖ 验收失败：', err.message)
    await stopServer()
    process.exit(1)
  })
  .finally(stopServer)
