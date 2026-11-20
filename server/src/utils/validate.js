// server/src/utils/validate.js
// ─────────────────────────────────────────────────────────────
// 用一个 zod schema 生成 Express 校验中间件。
//
// 为什么要抽成工厂函数？
// 因为每个接口都写一遍 safeParse + 拼错误信息，既啰嗦又容易不一致。
// 校验失败的输出必须统一（422 + details 数组），前端才能统一处理。
// ─────────────────────────────────────────────────────────────
import { AppError } from './errors.js'

/**
 * @param {import('zod').ZodTypeAny} schema
 */
export function validate(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body)

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      }))

      return next(
        new AppError('VALIDATION_FAILED', {
          message: details[0]?.message || '参数校验失败',
          details,
        })
      )
    }

    // 用「校验后的数据」覆盖 req.body：
    // zod 会丢掉未声明的字段，避免攻击者塞额外参数（mass assignment）
    req.body = result.data
    next()
  }
}
