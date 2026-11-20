// server/src/services/model.js
// 模型工厂：统一创建模型实例，业务代码不直接 new ChatOpenAI
import { ChatOpenAI } from '@langchain/openai'
import { config } from '../config/index.js'
import { logger } from '../utils/logger.js'

/**
 * 创建对话模型
 * @param {object} options
 * @param {number}  options.temperature  - 随机性，0=确定，1=创意
 * @param {boolean} options.streaming    - 是否流式输出
 * @param {array}   options.callbacks    - LangChain 回调（如成本追踪）
 */
export function createChatModel({ temperature = 0.7, maxTokens, streaming = false, callbacks = [] } = {}) {
  const instance = new ChatOpenAI({
    model:         config.ai.primaryModel,
    apiKey:        config.ai.deepseekKey,
    configuration: { baseURL: config.ai.baseURL },
    temperature,
    maxTokens,
    streaming,
    callbacks,
    // OpenAI SDK 的 timeout 对「流式请求」是整个请求的总时长。
    // 设 30s 会把长回答硬切断；这里放宽到 120s，
    // 真正的「首 token 超时」由 services/llm.js 负责。
    timeout: 120000,
  })
  // modelName 仅用于 tiktoken token 计数查表，不影响实际 API 调用的 model 字段
  // DeepSeek 与 gpt-3.5-turbo 同用 cl100k_base 编码，数量估算是准确的
  instance.modelName = 'gpt-3.5-turbo'
  return instance
}

// 单例：应用启动时创建一次，全局复用
// 不每次请求都 new，节省内存
export const chatModel = createChatModel({ temperature: 0.7, streaming: true })
