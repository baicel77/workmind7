import { describe, it, expect } from 'vitest'
import {
  assertNotifyTarget,
  assertNotifyPayload,
  assertReportContent,
} from '../../src/services/agent/policy.js'

describe('通知目标策略', () => {
  it.each(['all', 'everyone', 'EVERYONE', '所有人', '全员', '*', 'all-users'])(
    '拒绝群发目标：%s',
    (target) => {
      expect(() => assertNotifyTarget(target)).toThrow(/群发/)
    }
  )

  it('拒绝外部邮箱域', () => {
    expect(() => assertNotifyTarget('a@evil.com')).toThrow(/外部域/)
  })

  it('允许内部域名与团队名', () => {
    expect(assertNotifyTarget('tech-team')).toBe('tech-team')
    expect(assertNotifyTarget('a@workmind.dev')).toBe('a@workmind.dev')
  })

  it('拒空目标与超长目标', () => {
    expect(() => assertNotifyTarget('')).toThrow()
    expect(() => assertNotifyTarget('x'.repeat(101))).toThrow()
  })
})

describe('内容长度策略', () => {
  it('拒绝超长主题与正文', () => {
    expect(() => assertNotifyPayload('x'.repeat(201), 'hi')).toThrow()
    expect(() => assertNotifyPayload('hi', 'x'.repeat(2001))).toThrow()
  })

  it('拒绝超长报告', () => {
    expect(() => assertReportContent('t', 'x'.repeat(20001))).toThrow()
  })
})
