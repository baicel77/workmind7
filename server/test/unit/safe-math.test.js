import { describe, it, expect } from 'vitest'
import { evaluateExpression } from '../../src/utils/safe-math.js'

describe('safe-math 安全求值', () => {
  it('支持四则运算与括号', () => {
    expect(evaluateExpression('1+2*3')).toBe(7)
    expect(evaluateExpression('(1+2)*3')).toBe(9)
    expect(evaluateExpression('10%3')).toBe(1)
    expect(evaluateExpression('-5+2')).toBe(-3)
    expect(evaluateExpression('2*-3')).toBe(-6)
  })

  it('处理小数且不产生浮点尾巴', () => {
    expect(evaluateExpression('0.1+0.2')).toBe(0.3)
    expect(evaluateExpression('1.5*2')).toBe(3)
  })

  it('拒绝除零', () => {
    expect(() => evaluateExpression('1/0')).toThrow('除数不能为 0')
  })

  const invalidCases = [
    ['1+2;process.exit()', '分号注入'],
    ['require("fs")', '函数调用'],
    ['__proto__', '原型访问'],
    ['(1+2', '括号不匹配'],
    ['1+2 3', '多余 token'],
    ['1+', '语法不完整'],
    ['', '空表达式'],
  ]

  for (const [input, label] of invalidCases) {
    it(`拒绝非法输入：${label}`, () => {
      expect(() => evaluateExpression(input)).toThrow()
    })
  }

  it('拒绝超长表达式（防 DoS）', () => {
    expect(() => evaluateExpression('1+'.repeat(120) + '1')).toThrow('表达式过长')
  })
})
