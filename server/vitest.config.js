import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
    // 集成测试会连同一个数据库，串行跑避免互相干扰
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
})
