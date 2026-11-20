import { describe, it, expect } from 'vitest'
import {
  createTrace,
  recordSpan,
  beginSpan,
  summarizeTrace,
} from '../../src/utils/trace.js'
import { runWithContext } from '../../src/utils/context.js'

function withTrace(fn) {
  const trace = createTrace()
  runWithContext({ requestId: 'test-request', trace }, fn)
  return trace
}

describe('trace 汇总', () => {
  it('没有 span 时返回 null', () => {
    expect(summarizeTrace(createTrace())).toBeNull()
  })

  it('按 name 聚合，并按总耗时降序', async () => {
    const trace = withTrace(() => {
      recordSpan('db.query', 5)
      recordSpan('db.query', 15)
      recordSpan('llm', 300, { firstTokenMs: 120 })
      recordSpan('retrieve', 20, { docs: 3 })
    })

    const summary = summarizeTrace(trace)

    expect(summary.spanCount).toBe(4)
    expect(summary.spans[0].name).toBe('llm')
    expect(summary.spans[0].totalMs).toBe(300)
    expect(summary.spans[0].attrs.firstTokenMs).toBe(120)

    const db = summary.spans.find((s) => s.name === 'db.query')
    expect(db.count).toBe(2)
    expect(db.totalMs).toBe(20)
    expect(db.maxMs).toBe(15)
  })

  it('beginSpan 记录耗时并合并属性', async () => {
    const trace = createTrace()
    await runWithContext({ requestId: 'test-request', trace }, async () => {
      const done = beginSpan('retrieve', { k: 4 })
      await new Promise((r) => setTimeout(r, 12))
      done({ docs: 2 })
    })

    const summary = summarizeTrace(trace)
    const span = summary.spans.find((s) => s.name === 'retrieve')
    expect(span.count).toBe(1)
    expect(span.totalMs).toBeGreaterThanOrEqual(10)
    expect(span.attrs).toMatchObject({ k: 4, docs: 2 })
  })

  it('超过上限时丢弃并计数', () => {
    const trace = withTrace(() => {
      for (let i = 0; i < 150; i += 1) recordSpan('db.query', 1)
    })

    expect(trace.spans.length).toBe(100)
    expect(trace.dropped).toBe(50)
  })

  it('不在请求上下文里调用是 no-op', () => {
    expect(() => recordSpan('db.query', 1)).not.toThrow()
    const done = beginSpan('llm')
    expect(() => done()).not.toThrow()
  })
})
