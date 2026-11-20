// server/src/utils/abort.js
// ─────────────────────────────────────────────────────────────
// 全局「在途下游请求」登记表。
//
// 解决 M1 留下的一个问题：SSE 是长连接，优雅退出时 onDrained() 会一直等它。
// 有了这个登记表，关停时可以把所有在途的模型调用 abort 掉，
// 让请求快速结束，进程就能按时退出。
// ─────────────────────────────────────────────────────────────
const active = new Set()

/**
 * 登记一个 AbortController，返回注销函数。
 * @param {AbortController} controller
 * @returns {() => void}
 */
export function trackAbort(controller) {
  active.add(controller)
  return () => active.delete(controller)
}

export function activeAborts() {
  return active.size
}

/** 关停时调用：中止所有在途下游请求 */
export function abortAll(reason = new Error('server shutting down')) {
  for (const controller of active) {
    try {
      controller.abort(reason)
    } catch {
      // 忽略：单个 abort 失败不影响其他
    }
  }
  active.clear()
}
