// server/src/utils/trace.js
// ─────────────────────────────────────────────────────────────
// 请求内 span 计时：回答「这次请求的时间花在哪」。
//
// 不引入外部 tracing 服务，原因：
// - 单实例项目，接 Langfuse/OTel 的复杂度大于收益
// - 外部依赖会带来账号/网络不确定性，而这里要的是「确定性」
// - 先有分段耗时数字，再决定要不要导出
//
// 用法：
//   const done = beginSpan('retrieve', { k: 4 })
//   try { ... } finally { done({ docs: 3 }) }
//
// 数据挂在请求上下文的 trace 上，请求结束时由中间件汇总成一行日志。
// 不在请求里调用时全部是 no-op，所以迁移脚本、CLI 也能安全调用。
// ─────────────────────────────────────────────────────────────
import { getContext } from './context.js'

// 单请求最多记 100 个 span：防止异常路径把内存打爆
const MAX_SPANS = 100

export function createTrace() {
  return {
    startedAt: performance.now(),
    spans: [],
    dropped: 0,
  }
}

/** 当前请求的 trace；不在请求上下文里返回 null */
export function currentTrace() {
  return getContext()?.trace ?? null
}

/**
 * 记录一个已完成的 span。
 * @param {string} name 例如 'retrieve' / 'llm' / 'db.query'
 * @param {number} durationMs
 * @param {object} [attrs]
 */
export function recordSpan(name, durationMs, attrs = {}) {
  const trace = currentTrace()
  if (!trace) return

  if (trace.spans.length >= MAX_SPANS) {
    trace.dropped += 1
    return
  }

  trace.spans.push({
    name,
    durationMs: Math.max(0, Math.round(durationMs)),
    attrs,
  })
}

/**
 * 开始一个 span，返回结束函数。
 * 结束函数可以传入额外属性（会在汇总时和开始的属性合并）。
 */
export function beginSpan(name, attrs = {}) {
  const startedAt = performance.now()
  return (extra = {}) => {
    recordSpan(name, performance.now() - startedAt, { ...attrs, ...extra })
  }
}

/**
 * 按 name 聚合 span，返回可直接写日志的结构。
 * 排序按总耗时降序 —— 第一行就是瓶颈。
 */
export function summarizeTrace(trace = currentTrace()) {
  if (!trace || trace.spans.length === 0) return null

  const byName = new Map()

  for (const span of trace.spans) {
    let agg = byName.get(span.name)
    if (!agg) {
      agg = { name: span.name, count: 0, totalMs: 0, maxMs: 0, attrs: {} }
      byName.set(span.name, agg)
    }
    agg.count += 1
    agg.totalMs += span.durationMs
    agg.maxMs = Math.max(agg.maxMs, span.durationMs)
    agg.attrs = { ...agg.attrs, ...span.attrs }
  }

  return {
    totalMs: Math.round(performance.now() - trace.startedAt),
    spanCount: trace.spans.length,
    dropped: trace.dropped,
    spans: [...byName.values()].sort((a, b) => b.totalMs - a.totalMs),
  }
}
