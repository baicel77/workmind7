// server/src/services/chat/memory.js
// ─────────────────────────────────────────────────────────────
// 会话历史已经搬到 Postgres（见 db/repositories/messages.js）。
// 这个文件只剩两件事：
// 1. Token 感知的历史裁剪（trimmer）
// 2. 用户画像（跨会话的轻量记忆）
//
// 画像为什么还放内存？
// 它不是核心业务数据，丢了不影响正确性；而且画像的正确形态是「定期批量抽取」，
// 不是每条消息都更新。冲刺 6 做成本与可观测时会一起整理，现在先标注边界。
// ─────────────────────────────────────────────────────────────

// ── Token 估算（不调 API，本地估算）────────────────────────────
// 粗略规则：中文 1 字 ≈ 0.6 token，英文 1 字符 ≈ 0.25 token。
// 精确值应该来自模型返回的 usage，这里只用于「裁剪历史」这种不要求精确的场景。
function estTokens(text = '') {
  const cn = (text.match(/[\u4e00-\u9fff]/g) || []).length
  return Math.ceil(cn * 0.6 + (text.length - cn) * 0.25)
}

/**
 * Token 感知截取：从最新消息往前，塞满为止。
 * 注意返回的是「最近的一段」，顺序仍然是从旧到新。
 */
export function trimHistory(history, maxTokens = 2000) {
  const result = []
  let total = 0

  for (let i = history.length - 1; i >= 0; i--) {
    const t = estTokens(history[i].content || '')
    if (total + t > maxTokens) break
    result.unshift(history[i])
    total += t
  }

  return result
}

// ── 用户画像（跨会话记忆）──────────────────────────────────────
const profileStore = new Map() // userId → profile object

export function getProfile(userId) {
  return profileStore.get(userId) || {}
}

/** 把画像转成 system 上下文片段 */
export function profileToContext(profile) {
  if (!profile || !Object.keys(profile).length) return ''

  const parts = []
  if (profile.name) parts.push(`用户姓名：${profile.name}`)
  if (profile.dept) parts.push(`部门：${profile.dept}`)
  if (profile.techLevel) parts.push(`技术水平：${profile.techLevel}`)
  if (profile.primaryStack?.length) parts.push(`技术栈：${profile.primaryStack.join(', ')}`)
  if (profile.currentGoal) parts.push(`当前目标：${profile.currentGoal}`)
  if (profile.prefersShort) parts.push('偏好简短回答')
  if (profile.prefersCode) parts.push('偏好带代码示例的回答')

  return parts.length ? `\n\n用户背景：\n${parts.map((p) => `- ${p}`).join('\n')}` : ''
}

/**
 * 从对话中异步提取用户信息，更新画像。
 * 用 withStructuredOutput 保证返回 JSON 格式。
 *
 * 为什么必须有超时？
 * 画像是「增强功能」，不是核心链路。没有超时的话，
 * 模型一次抖动就能把用户的主回复阻塞几十秒 —— trace 里会表现为
 * 「总耗时 60s，但 llm 只有 700ms」的诡异数字。
 * 失败不抛错：画像只是增强，不能影响主流程。
 */
export async function extractAndUpdateProfile(userId, userMsg, aiReply, { timeoutMs = 3000 } = {}) {
  try {
    const current = getProfile(userId)
    const { chatModel } = await import('../model.js')

    const extractModel = chatModel.withStructuredOutput({
      type: 'object',
      properties: {
        hasInfo: { type: 'boolean' },
        name: { type: 'string' },
        dept: { type: 'string' },
        techLevel: { type: 'string', enum: ['初级', '中级', '高级', '架构师'] },
        primaryStack: { type: 'array', items: { type: 'string' } },
        currentGoal: { type: 'string' },
        prefersShort: { type: 'boolean' },
        prefersCode: { type: 'boolean' },
      },
      required: ['hasInfo'],
    })

    // 注意：这里不记录 span，由调用方记录「等待画像提取」的耗时。
    // 因为调用方有 1.5s 的硬上限，真正影响用户的是「等了多久」，不是模型内部跑了多久。
    const result = await extractModel.invoke(
      [
        {
          role: 'system',
          content: `从对话中提取用户信息，只填写有明确依据的字段。
当前已知画像：${JSON.stringify(current)}
如果没有新信息，hasInfo 返回 false。`,
        },
        {
          role: 'user',
          content: `用户说：${userMsg}\nAI回复：${aiReply.slice(0, 200)}`,
        },
      ],
      { signal: AbortSignal.timeout(timeoutMs) }
    )

    if (!result.hasInfo) return

    const updated = { ...current }
    if (result.name) updated.name = result.name
    if (result.dept) updated.dept = result.dept
    if (result.techLevel) updated.techLevel = result.techLevel
    if (result.currentGoal) updated.currentGoal = result.currentGoal
    if (result.prefersShort !== undefined) updated.prefersShort = result.prefersShort
    if (result.prefersCode !== undefined) updated.prefersCode = result.prefersCode
    if (result.primaryStack?.length) {
      updated.primaryStack = [
        ...new Set([...(current.primaryStack || []), ...result.primaryStack]),
      ]
    }

    profileStore.set(userId, updated)
  } catch {
    // 静默失败：画像提取是增强功能
  }
}
