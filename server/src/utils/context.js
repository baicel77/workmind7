// server/src/utils/context.js
// ─────────────────────────────────────────────────────────────
// 请求上下文：用 AsyncLocalStorage 把 requestId / userId 这类「请求级信息」
// 隐式地传给任意深度的函数，而不是一路当参数透传。
//
// 前端你熟悉的类比：React Context。区别是这里不经过组件树，而是跟着
// 一次异步调用链走 —— 无论 await 多少层、回调多少层，拿到的都是同一个 store。
//
// 为什么需要它？
//   logger.info('xxx') 在 service 层被调用时，它并不知道当前是哪个请求。
//   如果不用 ALS，就得给每个函数都加一个 requestId 参数，最终签名全被污染。
//   用了 ALS，logger 自己就能从上下文里取出来。
// ─────────────────────────────────────────────────────────────
import { AsyncLocalStorage } from 'node:async_hooks'

const storage = new AsyncLocalStorage()

/**
 * 在一个新的上下文里执行 fn。之后的同步/异步调用链都能读到 ctx。
 * @template T
 * @param {object} ctx
 * @param {() => T} fn
 * @returns {T}
 */
export function runWithContext(ctx, fn) {
  return storage.run(ctx, fn)
}

/** 读取当前上下文；不在请求里时返回空对象 */
export function getContext() {
  return storage.getStore() ?? {}
}

/**
 * 原地补充上下文。
 * 典型场景：鉴权中间件校验 JWT 之后，把 userId 塞进来，
 * 后面所有日志就自动带上 userId，不需要改任何函数签名。
 */
export function setContext(patch) {
  const store = storage.getStore()
  if (store) Object.assign(store, patch)
}
