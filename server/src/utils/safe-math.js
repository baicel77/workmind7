// server/src/utils/safe-math.js
// ─────────────────────────────────────────────────────────────
// 安全的四则运算求值器。
//
// 为什么不用 Function/eval？
// 哪怕你先做了字符白名单，也不安全：
// - 白名单写漏一个字符就可能被绕过
// - Function 构造的代码跑在当前进程里，拥有你的一切权限
// - 这类漏洞在历史上反复出现（Node 的 vm 也有逃逸案例）
//
// 正确做法：**不执行代码，只解析语法**。
// 40 行的递归下降解析器，比任何「过滤 + eval」都可靠。
// ─────────────────────────────────────────────────────────────

const MAX_LENGTH = 200
const MAX_DEPTH = 20

function tokenize(input) {
  const tokens = []
  let i = 0

  while (i < input.length) {
    const ch = input[i]

    if (/\s/.test(ch)) {
      i += 1
      continue
    }

    if (/[0-9.]/.test(ch)) {
      let raw = ''
      while (i < input.length && /[0-9.]/.test(input[i])) raw += input[i++]
      if ((raw.match(/\./g) || []).length > 1) throw new Error(`数字格式错误：${raw}`)
      if (raw === '.') throw new Error('数字格式错误')
      tokens.push({ type: 'number', value: Number(raw) })
      continue
    }

    if ('+-*/%()'.includes(ch)) {
      tokens.push({ type: ch })
      i += 1
      continue
    }

    throw new Error(`不支持的字符：${ch}`)
  }

  return tokens
}

/**
 * 计算四则运算表达式。支持 + - * / % 和括号、小数、一元负号。
 * 非法输入抛错，不会执行任何代码。
 */
export function evaluateExpression(input) {
  const expr = String(input ?? '').trim()

  if (!expr) throw new Error('表达式为空')
  if (expr.length > MAX_LENGTH) throw new Error(`表达式过长（最多 ${MAX_LENGTH} 字符）`)

  const tokens = tokenize(expr)
  if (tokens.length === 0) throw new Error('表达式为空')

  let pos = 0
  let depth = 0

  function peek() {
    return tokens[pos]
  }

  function eat(type) {
    if (tokens[pos]?.type !== type) throw new Error('表达式语法错误')
    pos += 1
  }

  // expr := term (('+' | '-') term)*
  function parseExpression() {
    let value = parseTerm()
    while (peek()?.type === '+' || peek()?.type === '-') {
      const op = tokens[pos++].type
      const rhs = parseTerm()
      value = op === '+' ? value + rhs : value - rhs
    }
    return value
  }

  // term := factor (('*' | '/' | '%') factor)*
  function parseTerm() {
    let value = parseFactor()
    while (['*', '/', '%'].includes(peek()?.type)) {
      const op = tokens[pos++].type
      const rhs = parseFactor()
      if ((op === '/' || op === '%') && rhs === 0) throw new Error('除数不能为 0')
      if (op === '*') value *= rhs
      else if (op === '/') value /= rhs
      else value %= rhs
    }
    return value
  }

  // factor := ('+' | '-') factor | number | '(' expr ')'
  function parseFactor() {
    const token = peek()

    if (token?.type === '+') {
      pos += 1
      return parseFactor()
    }
    if (token?.type === '-') {
      pos += 1
      return -parseFactor()
    }
    if (token?.type === 'number') {
      pos += 1
      return token.value
    }
    if (token?.type === '(') {
      depth += 1
      if (depth > MAX_DEPTH) throw new Error('括号嵌套过深')
      pos += 1
      const value = parseExpression()
      eat(')')
      depth -= 1
      return value
    }

    throw new Error('表达式语法错误')
  }

  const result = parseExpression()

  // 还有剩余 token 说明是 "1+2 3" 这种非法输入
  if (pos !== tokens.length) throw new Error('表达式语法错误')

  if (!Number.isFinite(result)) throw new Error('计算结果不是有限数字')

  // 避免浮点误差：0.1+0.2 这类结果保留 10 位小数
  return Math.round(result * 1e10) / 1e10
}
