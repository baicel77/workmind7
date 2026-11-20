// server/src/utils/async.js
// 异步小工具。别小看 withTimeout —— 没有它，一个卡住的上游依赖
// 会把你的连接池、事件循环、健康检查全部拖死。

/**
 * 给任意 Promise 加超时。
 * 被超时拒绝后，原 Promise 并不会自动取消，
 * 所以调用方仍应尽量使用支持 AbortSignal 的 API（M4 会讲）。
 */
export function withTimeout(promise, ms, label = 'operation') {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} 超时（${ms}ms）`)
      err.code = 'ETIMEDOUT'
      reject(err)
    }, ms)
    // 不要让这个定时器单独吊住进程
    timer.unref?.()
  })

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
