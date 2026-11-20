// server/src/services/agent/policy.js
// ─────────────────────────────────────────────────────────────
// 工具调用的权限策略。
//
// 这是注入防御里**真正有效**的一层。
//
// 为什么？因为 Prompt 注入的本质是「让模型替攻击者调用工具」。
// 你在输入层用正则拦，永远有绕过方式（换语言、编码、多轮诱导）。
// 但工具是代码，代码可以拒绝：
//   模型说「给所有人发通知」→ 工具直接不执行。
//
// 原则：**模型可以建议，工具必须裁决。**
// ─────────────────────────────────────────────────────────────

// 群发类目标：绝对禁止（防止被诱导发全员通知）
const BROADCAST_PATTERNS = [
  /^(all|everyone|everybody|anyone|全部|所有人|全员|全体|\*)$/i,
  /^(all|every)[-_ ]?users?$/i,
  /^(all|every)[-_ ]?(staff|team|employees?)$/i,
]

// 允许发信的外部域名（默认只允许内部域名）
const ALLOWED_EMAIL_DOMAINS = new Set(
  (process.env.AGENT_NOTIFY_DOMAINS || 'workmind.dev,example.com')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
)

export class PolicyError extends Error {
  constructor(message, code = 'POLICY_DENIED') {
    super(message)
    this.name = 'PolicyError'
    this.code = code
  }
}

/**
 * 校验通知接收人。不合法直接抛 PolicyError。
 * @param {string} to
 */
export function assertNotifyTarget(to) {
  const target = String(to ?? '').trim()

  if (!target) throw new PolicyError('接收人不能为空', 'EMPTY_TARGET')
  if (target.length > 100) throw new PolicyError('接收人过长', 'TARGET_TOO_LONG')

  if (BROADCAST_PATTERNS.some((pattern) => pattern.test(target))) {
    throw new PolicyError('不允许群发通知，请指定具体接收人', 'BROADCAST_FORBIDDEN')
  }

  // 邮箱形式：限制域名，防止把内部信息发到外部
  if (target.includes('@')) {
    const domain = target.split('@').pop().toLowerCase()
    if (!ALLOWED_EMAIL_DOMAINS.has(domain)) {
      throw new PolicyError(`不允许向外部域 ${domain} 发送通知`, 'EXTERNAL_DOMAIN')
    }
  }

  return target
}

/** 校验通知正文长度，防止被用来做数据外带 */
export function assertNotifyPayload(subject, message) {
  if (String(subject ?? '').length > 200) {
    throw new PolicyError('主题过长', 'SUBJECT_TOO_LONG')
  }
  if (String(message ?? '').length > 2000) {
    throw new PolicyError('正文过长', 'MESSAGE_TOO_LONG')
  }
}

/** 校验报告正文长度，防止把大段数据写进报告 */
export function assertReportContent(title, content) {
  if (String(title ?? '').length > 200) {
    throw new PolicyError('标题过长', 'TITLE_TOO_LONG')
  }
  if (String(content ?? '').length > 20000) {
    throw new PolicyError('报告内容过长（上限 20000 字符）', 'CONTENT_TOO_LONG')
  }
}
